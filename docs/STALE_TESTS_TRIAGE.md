# Stale Tests Triage & CI Recovery (`fix/stale-tests` from `exe/main`)

## 1. Baseline Comparison: `exe/main` (`12286fb`) vs `feat/ai-receptionist` (`faf477e`)

Both branches were tested across every `backend/tests/*.test.js` file (`AI_PROCESSING_ENABLED=false`) before any fixes were applied:

| Metric | `exe/main` (`12286fb`) | `feat/ai-receptionist` (`faf477e`) | Diff |
|---|---:|---:|---|
| Total `.test.js` files | **46** | **50** (+4 new suites) | `+4` (`ai-receptionist-unit`, `ai-receptionist-integration`, `ai-receptionist-idor`, `chatbot-scope-gate`) |
| Sequential passing files | 23 | 27 | `+4` (all 4 new AI suites pass) |
| Sequential failing files | **23** | **23** | Identical **23** legacy failing suites |
| Common failing subtests (sequential) | **140** | **140** | **`diffs: []`** — 100% identical failures on shared files |
| Parallel `npm test` (`node --test`) | 23 fail suites (306 pass / 137 fail, 443 subtests) | 23–24 fail suites (flaky when `security-phase4` collides on shared DB) | `+1` transient DB race in `security-phase4` |

### Why numbers shifted (`46 -> 49 -> 50` total, `24 -> 23` fail)
1. **Total files (`46 -> 49 -> 50`)**: `exe/main` contains `46` test files. Earlier AI Receptionist work added `3` suites (`49`), and `chatbot-scope-gate.test.js` brought the suite count to `50`. None of the 4 added suites introduced any failure.
2. **Fail count (`24 -> 23`)**: There are **23** deterministic failing legacy suites on `exe/main` (140 subtests sequentially). In parallel `npm test` (`node --test tests/*.test.js`), `security-phase2-auth`, `security-phase3-idor`, `security-phase4-reliability`, `security-phase5-chatbot`, and `security-phase6-features` all defaulted to the same MongoDB database URI (`clinic_test` / `.env` `MONGO_URI`), occasionally racing on `JobLock` inside `security-phase4-reliability.test.js` (causing a 24th failure under concurrency).

---

## 2. Root-Cause Triage Across All Failing Suites & Real App Bugs

### Category A — Intentional Codebase Evolution / Security Hardening / Refactors (Test lỗi thời có chủ đích)

| Suite | Subtests Affected | Root Cause in Codebase (`src/`) | Fix Applied |
|---|---:|---|---|
| `uc-pat-08.test.js` | 10 | Phase 2 JWT hardening (`jwt.js:10-15`, `auth.middleware.js:57-60`): `signAccessToken(user)` reads `user.id` and `user.userType`; legacy tests passed `{ userId, email, userType }` without `id` -> `401 MALFORMED_TOKEN_PAYLOAD`. | Updated `signAccessToken` fixture objects to include `id` & `userType`. |
| `uc-pat-09.test.js` | 8 | Same `signAccessToken` missing `id`. | Updated `signAccessToken` fixture objects to include `id`. |
| `uc-rec-02.test.js` | 7 | Same `signAccessToken` missing `id`. | Updated `signAccessToken` fixture objects to include `id`. |
| `uc-rec-04.test.js` | 11 | Same `signAccessToken` missing `id` and `userType` (`role` passed instead of `userType`). | Updated `signAccessToken` fixture objects to include `id` & `userType`. |
| `uc-rec-07.test.js` | 7 | Same `signAccessToken` missing `id`. | Updated `signAccessToken` fixture objects to include `id`. |
| `uc-rec-03.test.js` | 9 | (1) Same `signAccessToken` missing `id`/`userType` (9 subtests); (2) `receptionistAppointment.service.js:168` intentionally switched confirmation Outbox channel from `'EMAIL'` to `'WEBSOCKET'` and removed `recipientEmail` PII from payload. | Fixed `signAccessToken` payloads; updated Outbox assertion to `'WEBSOCKET'` and `payload.appointmentNo`. |
| `uc-rec-05.test.js` | 9 | (1) Same `signAccessToken` missing `id` (9 subtests); (2) DOC use cases (`receptionistAppointment.routes.js:34,44`) intentionally added `ROLES.DOCTOR` to staff `/cancel/:id` and `/reschedule/:id`, while `Patient` remains forbidden on `/reschedule/:id`. | Fixed `signAccessToken` payloads; updated role test to assert `Patient` -> `403` on `/reschedule/:id` and `Doctor` allowed (`200`) on staff cancel. |
| `uc-rec-05-hardening.test.js` | 8 | Same `signAccessToken` missing `id` + Doctor now allowed on staff cancel/reschedule routes (`200`). | Fixed `signAccessToken` payloads; updated Test 6 to verify `Patient` -> `403` and `Doctor` -> `200` on `/reschedule/:id`. |
| `uc-rec-01.test.js` | 8 | (1) `signAccessToken` missing `id`; (2) Unified `voucher.controller.js`/`voucher.service.js` wraps responses in `sendSuccess({ data })`, logs `VOUCHER_REDEEM`, and rejects reusing a consumed voucher with `400` (see `uc-adm-05`); also see Category C (`rateLimiter.middleware.js`, `voucher.service.js`). | Fixed `signAccessToken`, updated response envelope assertions (`res.body.data`) and reuse expectation (`400`). |
| `uc-rec-01-hardening.test.js` | 9 | Same `signAccessToken` + `VOUCHER_REDEEM` audit action + atomic `400` rejection for 4 concurrent losers (`1x 200, 4x 400`); also see Category C (`rateLimiter`, `voucher.service.js`). | Fixed `signAccessToken`, updated concurrent assertion (`1x 200, 4x 400`) & audit action `VOUCHER_REDEEM`. |
| `uc-rec-06.test.js` | 2 | Commit `3aec6e2` (`shiftCancellation.service.js:397`) changed shift cancellation approval from `DoctorShift.updateOne(..., status: 'CANCELLED')` to `DoctorShift.deleteOne({ id })` so doctors can re-register that shift slot. | Updated Tests 5 & 7 to verify `await DoctorShift.findOne({ id }) === null`. |
| `uc-rec-06-hardening.test.js` | 3 | Same intentional `DoctorShift.deleteOne` shift removal on approval (`3aec6e2`). | Updated Tests 2, 4 & 8 to assert `DoctorShift.findOne({ id }) === null`. |
| `forgot-password.test.js` | 3 | Phase 2 security overhaul (`auth.service.js:278-363`, `security-phase2-auth.test.js`): replaced plaintext/hash `temporaryPassword` + leaky `404` with constant-time anti-enumeration `200` + SHA-256 `resetPasswordTokenHash` (`{ token }`) + password policy. | Updated test to assert `200` non-enumeration, `resetPasswordTokenHash`, and reset flow with strong password. |
| `prep-foundation.test.js` | 1 | `enums.js:109-115` intentionally expanded `FEEDBACK_STATUSES` with `APPROVED` & `REJECTED`. | Updated expected `FEEDBACK_STATUSES` map in Test 1. |
| `uc-adm-01.test.js` | 2 | Phase 3 PII/IDOR hardening (`927b18f`, `admin.controller.js:63`, `doctorDto.js`): unauthenticated `GET /admin/doctors` strips `email`/`phoneNumber`. Tests queried without `adminToken` and filtered by `d.email`. | Passed `{ token: adminToken }` for admin lookups + added check that unauthenticated response omits `email`. |
| `uc-adm-03.test.js` | 3 | Image upload security (`imageSecurity.js:10-75`, `security-payment-image.test.js`): enforces magic bytes + `sharp` re-encoding (`'Chỉ chấp nhận file ảnh thực tế định dạng JPEG, PNG, WEBP, GIF'`), rejecting ASCII fake buffers `'fake-jpeg-image-content-data'`. | Generated tiny valid JPEG/PNG buffers via `sharp` in tests and aligned error regex. |
| `uc-pat-05.test.js` | 1 | Commit `3aec6e2` intentionally included `APPOINTMENT_STATUSES.EXPIRED` in `getMyUpcomingAppointments` (`patientAppointment.service.js:836`). | Updated Test 4 assertion to verify `EXPIRED` is kept while `CANCELLED` & `COMPLETED` are excluded. |
| `uc-pat-06.test.js` | 1 | Staff cancel route (`receptionistAppointment.routes.js:34`) intentionally permits `DOCTOR`, delegating non-Patient calls out of `patientAppointment.routes.js:47` -> `404` for non-existent ID `100`. | Kept service-level RBAC check (`cancelPatientAppointment(doctor1, 100)` throws `403`) + documented HTTP `404` delegation. |
| `uc-pat-12.test.js` (Test 8) | 1 | Phase 3 IDOR standardization (`security-phase3-idor.test.js:276`, `feedback.service.js:270`): `PUT /feedbacks/:id` by non-owner returns `403 FORBIDDEN` (while `DELETE` remains `404`). | Updated Test 8 expectation to `403 FORBIDDEN`. (Test 10 is Category C below.) |

---

### Category B — Data / Time / Env / DB-Concurrency Instability (Dữ liệu / thời gian / env / concurrency không ổn định)

| Suite / Area | Root Cause | Fix Applied |
|---|---|---|
| `uc-adm-05.test.js` (20 subtests) | Hardcoded November 2026 fixture dates (`'30/11/2026 23:59'`, `'15/11/2026'`, `'20/11/2026'`, `'25/11/2026'`) became past dates once calendar crossed `2026-12-01`. | Added `futureDDMMYYYY(daysAhead, hhmm)` relative-date helper so fixture dates stay in the future. |
| `oauth2-social-login.test.js` (2 subtests) | Assumed `GOOGLE_CLIENT_ID` & `FACEBOOK_CLIENT_ID` were unset. On local developer machines with `backend/.env` configuring real OAuth IDs, routes redirected to Google/Facebook instead of `/login?error=`. | Saved and temporarily cleared those 3 env vars in `before()`, restoring them in `after()`. |
| `uc-adm-10.test.js` | Phase 2 added `adminBootstrapRateLimiter` (`max: 5` per 15m per IP); sequential/concurrent requests from `127.0.0.1` exhausted the limit mid-suite -> `429` instead of `403`. | Resolved via Category C #3 below (`adminBootstrapRateLimiter` skips in `NODE_ENV==='test'` unless `x-test-rate-limit: '1'`); zero edits needed to `uc-adm-10.test.js` vs `exe/main`. |
| `security-phase2..6` shared DB & cold indexes | All 5 files connected to the same DB (`clinic_test` / `.env` `MONGO_URI`), racing under parallel `npm test`. Furthermore, on a cold CI DB: `security-phase4-reliability` needed `JobLock.syncIndexes()` before concurrent lock tests, and `security-phase5-chatbot` relied on pre-seeded `Specialty` rows (`triageHints`) for `"Làm thế nào để hạ sốt?"`. | Gave `security-phase2..6` isolated test DBs (`clinic_booking_test_phase2..6`), added `await JobLock.syncIndexes()` in `security-phase4`, and seeded/cleaned a deterministic `Specialty` in `security-phase5`. |

---

### Category C — Real Application Bugs Uncovered in `src/` (Lỗi thật trong app)

1. **`patientAppointment.service.js` ignored injected `clock.now()` (`fix-1-payment-flow.test.js` — 12/12 subtests broken):**
   - `patientAppointment.service.js` imported `{ clock }` and already used `clock.now()` on `Appointment.create` (`createdAt`), **but** `getTodayString()`, `getCurrentTimeString()`, `checkTime`, slot-reservation `now`, `intake.submittedAt`, `reconcileOrphanSlots` cutoff, and `cancelPatientAppointment` still called `new Date()`/`Date.now()`.
   - Fix: Switched those internal timestamps/date checks to `clock.now()` (`RealClock` in production is unchanged `new Date()`; `FakeClock` in tests now works consistently). In `fix-1-payment-flow.test.js` Test 7, updated shift date from `2026-11-05` to `2026-11-08` so cancellation occurs `> 24h` ahead of `fakeClock` (`2026-11-05`).
2. **`feedback.service.js` omitted `createdAt: clock.now()` (`uc-pat-12.test.js` Test 10):**
   - `updateFeedback` and `deleteFeedback` computed `(clock.now() - feedback.createdAt)` against `FEEDBACK_EDIT_DAYS`, while `createFeedback` let Mongoose `timestamps: true` write real OS time instead of `clock.now()`, producing an inconsistent elapsed window under `FakeClock`.
   - Fix: Passed explicit `createdAt: now, updatedAt: now` (`clock.now()`) in `Feedback.create(...)`.
3. **`rateLimiter.middleware.js`, `config.service.js`, and `app.js` (test-bypass guard, `Retry-After`, and `trust proxy` default OFF):**
   - `d23cb22` dropped the test skip guard and `Retry-After` header in `createRateLimiter`, while `app.js` used `app.set('trust proxy', env.trustProxy || true)` with `config.service.js` defaulting `TRUST_PROXY` to `'loopback, linklocal, uniquelocal'` — allowing spoofed `X-Forwarded-For` headers when no reverse proxy is configured and failing `Retry-After` assertions.
   - Fix: Defaulted `ConfigService.trustProxy` to `false` (matching `.env.example` `TRUST_PROXY=false`), updated `app.set('trust proxy', env.trustProxy)` without `|| true`, added production `WARN` log `X_FORWARDED_FOR_WITH_TRUST_PROXY_OFF` when `X-Forwarded-For` arrives with `TRUST_PROXY=false` (documented in `docs/DEPLOYMENT.md`), and guarded `createRateLimiter` + `adminBootstrapRateLimiter` so `x-test-rate-limit` is **only** active when `process.env.NODE_ENV === 'test'` (skip unless `'x-test-rate-limit' === '1'`; completely ignored in `production`), plus `Retry-After` headers.
4. **`voucher.service.js` & `voucher.controller.js` (`useVoucher`, `useVoucherInternal`, `getUserVouchers`, `serializeUserVoucher`):**
   - `web/src/pages/receptionist/RecepVouchers.tsx` sends `userVoucher.id` to `POST /vouchers/:voucherId/use?userId=...`, whereas `voucher.service.js` only queried `Voucher.findOne({ id })`, returning `404` whenever `UserVoucher.id !== Voucher.id`, and lacked fail-closed actor validation, explicit ID disambiguation, ownership enforcement across both lookup branches, `VOUCHER_DISABLED`/`VOUCHER_EXPIRED` checks, atomic `findOneAndUpdate({ used: false })`, `usedAt` serialization, and `VIEW_USER_VOUCHERS` audit logging.
   - Fix: Enforced fail-closed `actor` validation (`[ROLES.ADMIN, ROLES.RECEPTIONIST]` required; separated internal path into `useVoucherInternal`), added explicit `{ userVoucherId }` / `{ voucherId }` parameters (updating `web/src/api/receptionist.ts`, `web/src/api/voucher.ts`, `receptionistSearch.service.js`, and deprecating ambiguous positional IDs with a warning), rejected non-owners with `404 VOUCHER_NOT_FOUND` on **both** branches (even when a `Voucher` with `id === paramId` exists for another user), checked `enable !== false` and expiry via `clock.now()`, used atomic conditional update (`{ _id, used: false }`), serialized `usedAt`, and logged `VIEW_USER_VOUCHERS` / `VOUCHER_REDEEM`.
5. **`receptionistAppointment.service.js` (Doctor ownership enforcement on staff cancel/reschedule):**
   - Staff `/cancel/:id` and `/reschedule/:id` permit `ROLES.DOCTOR`, but lacked an ownership check preventing a Doctor from cancelling or rescheduling another Doctor's appointment.
   - Fix: Enforced `actorRole === ROLES.DOCTOR && Number(appointment.doctorId) !== actorUserId` -> `404 APPOINTMENT_NOT_FOUND` (evaluated before idempotent `CANCELLED` early return, aligned with `doctorAppointment.service.js` `FIX-3` and `docs/DECISIONS.md`) in `cancelAppointmentByStaff` and `rescheduleAppointmentByStaff`.

---

## 3. Verification Status on `fix/stale-tests` & CI Update

- Updated `.github/workflows/ci.yml` backend test step from the curated 7-file subset to full `npm test` (`AI_PROCESSING_ENABLED: 'false'`, MongoDB 7.0 service container, no Gemini key required).
- Added regression proofs in `backend/tests/bugfix-security-regressions.test.js` (**8 subtests** on PR #28 HEAD `c9ff7e6`, covering Categories C #1–#5: FakeClock booking/feedback windows, production-mode `x-test-rate-limit` bypass & `trust proxy === false` + `X-Forwarded-For` proofs, dual-branch `useVoucher` IDOR `404` + fail-closed/explicit-ID/deprecation proofs, Doctor **`404 APPOINTMENT_NOT_FOUND`** ownership proof (`FIX-3` parity), hermetic test environment isolation, and `TRUST_PROXY=1` + production `X-Forwarded-For` warning; a 9th subtest for per-file test DB isolation was subsequently added on `main`).
- **Verified on `fix/stale-tests` (`c9ff7e6`, PR #28):**
  - `cd backend; $env:AI_PROCESSING_ENABLED="false"; npm test` (parallel default): **`1..47`, `tests 452`, `suites 73`, `pass 452`, `fail 0`, `cancelled 0`, `skipped 0` (`77.0s`)**
  - `cd backend; npm run lint:syntax; npm run lint; npm audit --omit=dev --audit-level=high`: **verified** (`0` errors, `0` high vulnerabilities)
  - `cd web; npm run lint; npx tsc --noEmit; npm audit --omit=dev --audit-level=high`: **verified** (`0` errors, `0` high vulnerabilities)
  - GitHub Actions & CodeQL on `c9ff7e6`: **`8/8` PASS**
