# BÁO CÁO AUDIT & KẾ HOẠCH TRIỂN KHAI: AI LỄ TÂN 24/7 (PART A)

**Ngày đánh giá:** 2026-11-30  
**Phạm vi:** Backend (`backend/src/**`), Web Frontend (`web/src/**`), Tài liệu & Bảo mật (`docs/**`), Kiểm thử (`backend/tests/**`).  
**Mục tiêu:** Đánh giá hiện trạng hệ thống ClinicBooking so với yêu cầu bài toán **AI Lễ tân 24/7** (chatbot hỗ trợ Gemini Tool Calling vào lịch thật + Knowledge Base có grounding + quy trình xác nhận 2 bước + chuyển lễ tân/handoff + thống kê admin).

---

## 1. Bảng chấm điểm theo Rubric (Baseline Audit)

Thang điểm từng hạng mục: `0` (chưa có / mới ở mức rời rạc bên ngoài chat), `0.5` (có một phần nền tảng hoặc mới đáp ứng bước sơ khai), `1` (đáp ứng đầy đủ).

| Mã    | Hạng mục                                                                            | Trọng số | Điểm (0 / 0.5 / 1) | Điểm quy đổi | Bằng chứng hiện có (File + Hàm)                                                                                                                                                                                                                                                                                                                                                                         | Còn thiếu gì so với yêu cầu                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ----- | ----------------------------------------------------------------------------------- | -------: | -----------------: | -----------: | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **A** | Hiểu ý định tự do (đổi, hủy, hỏi đáp, gặp người, đặt lịch)                          |       10 |            **0.5** |      **5.0** | - `backend/src/services/chatbot.service.js`: `processChatMessage`, `ruleBasedDynamicFallback`<br>- `backend/src/services/geminiTriage.service.js`: `callGeminiDynamicTriage`, `buildZodSchema`<br>- `backend/src/services/chatbotOps.service.js`: `answerClinicOperations`<br>- `backend/src/utils/chatEmergency.js`: `checkEmergencyTrigger`                                                           | Mới hỗ trợ 7 intent phân luồng triage/chào hỏi/lạc đề + 6 mẫu từ khóa vận hành tĩnh (`clinic_hours`, `clinic_address`, `clinic_pricing`, `clinic_voucher`, `clinic_specialties`, `clinic_booking_guide`). **Chưa có** ý định đổi lịch (`reschedule`), hủy lịch (`cancel`), tra lịch cá nhân, yêu cầu gặp người thật / khiếu nại / ngoại lệ chính sách; `gemini.client.js` chưa hỗ trợ Gemini tool calling (`functionDeclarations`).                                                                                 |
| **B** | Tra cứu lịch của tôi qua chat (cần đăng nhập)                                       |        8 |              **0** |      **0.0** | - `backend/src/routes/chat.routes.js`: gắn `optionalAuthenticate`<br>- `backend/src/controllers/chatbot.controller.js`: `askQuestion` (đọc `req.user?.id` để log)<br>- `backend/src/services/patientAppointment.service.js`: `getMyUpcomingAppointments`, `getMyCompletedAppointments`<br>- `web/src/api/http.ts`: interceptor gắn Bearer JWT                                                           | `chatbot.controller.js:33` **chưa truyền `req.user`** vào `chatbotService.processChatMessage`. Chưa có session `chat_sessions`, chưa có tool `get_my_appointments()`, chưa đánh số lịch `1..n` trong phiên để thao tác gián tiếp, và chưa có phản hồi mời đăng nhập kèm `returnUrl` cho khách vãng lai.                                                                                                                                                                                                             |
| **C** | Tìm slot theo ngôn ngữ tự nhiên ("thứ Sáu chiều")                                   |       12 |            **0.5** |      **6.0** | - `backend/src/services/chatbotSlot.service.js`: `getSuggestedSlotsForSpecialty`<br>- `backend/src/utils/timezone.js`: `toClinicDateString`, `toClinicTimeString`, `parseClinicDateTimeToUtc`<br>- `backend/src/utils/dateParser.js`: `parseFlexibleDate` (chỉ parse `DD/MM/YYYY` & ISO)<br>- `backend/src/services/patientShift.service.js`: `getShiftsByDoctorAndDate`                                | Chưa có `utils/viDateParser.js` để hiểu tiếng Việt tự nhiên ("mai", "ngày kia", "thứ Sáu chiều", "tuần sau", "cuối tuần", "sau 3h chiều", "trước 10h"). `chatbotSlot.service.js:34` đang dùng `new Date().toISOString().slice(0, 10)` (UTC thay vì `Asia/Ho_Chi_Minh` + `ClockService`), chưa lọc slot đã qua giờ trong ngày hôm nay, chưa lọc theo `doctorId`/`dateFrom`/`dateTo`/`partOfDay`/số slot liên tiếp cho lịch nhiều người, và trả về raw `shiftId`/`slotId` thay vì `optionId` mờ.                      |
| **D** | Đổi lịch bệnh nhân: đề xuất → xác nhận → thực thi, giữ-slot-trước-nhả-sau, waitlist |       15 |              **0** |      **0.0** | - `backend/src/services/receptionistAppointment.service.js`: `rescheduleAppointmentByStaff` (chỉ cho `RECEPTIONIST`/`DOCTOR`/`ADMIN`)<br>- `backend/src/services/appointmentSlot.service.js`: `holdSlot`, `releaseSlot`<br>- `backend/src/services/appointmentState.service.js`: `AppointmentStateService.transition`<br>- `backend/src/services/waitlist.service.js`: `processWaitlistForReleasedSlot` | Bệnh nhân **chưa có** chức năng đổi lịch (`rescheduleAppointmentByPatient`) cả trên REST API, Web UI (`PatientAppointments.tsx`) lẫn Chatbot. `rescheduleAppointmentByStaff` hiện ép cùng bác sĩ (`doctorId`), chưa kiểm tra quy tắc `CANCEL_MIN_HOURS`/`MAX_PATIENT_RESCHEDULES`/chênh lệch phí thanh toán, và **chưa gọi `processWaitlistForReleasedSlot`** sau `releaseSlot`. Chưa có luồng `propose_reschedule` → `pendingAction` → `POST /api/chat/actions/:pendingActionId/confirm` + nút UI xác nhận.        |
| **E** | Hủy lịch qua chat: kiểm tra chính sách + xác nhận                                   |        8 |              **0** |      **0.0** | - `backend/src/services/patientAppointment.service.js`: `cancelPatientAppointment` (có ownership, idempotency, rule 24h `cancelMinHours`, đếm ngưỡng khóa `cancelLockThreshold`, nhả slot & voucher, AuditLog, notification)                                                                                                                                                                            | Đã có logic hủy ở REST endpoint `PUT /api/appointments/cancel/:id`, nhưng **chưa có trong chatbot**: chưa có tool `propose_cancel`, chưa có `pendingAction` xác nhận 2 bước qua nút UI, chưa cảnh báo trước cho người dùng tỷ lệ hủy `(n/ngưỡng)` trước khi bấm xác nhận; đồng thời `cancelPatientAppointment` cũng chưa gọi `processWaitlistForReleasedSlot` khi nhả slot.                                                                                                                                         |
| **F** | Hỏi đáp dựa KB (admin quản lý, truy xuất, không bịa, ghi lại câu chưa trả lời)      |       15 |              **0** |      **0.0** | - `backend/src/services/chatbotOps.service.js`: `answerClinicOperations` (trả lời mẫu cứng 6 chủ đề bằng `matchesWordBoundary`)<br>- `web/src/components/specialty/FAQAccordion.tsx`: `FAQ_DATA` (hardcode trong file frontend cho 3 chuyên khoa)                                                                                                                                                       | Chưa có model `KnowledgeEntry` và `UnansweredQuestion`, chưa có truy xuất KB chuẩn hóa tiếng Việt top-3, chưa có nội suy biến `{{CANCEL_MIN_HOURS}}`/`{{OPEN_HOURS}}`/`{{ADDRESS}}`, chưa có LLM trả lời tự nhiên có grounding từ KB + validator kiểm tra số liệu (giờ/giá) chống bịa, chưa có CRUD UI cho Admin/Lễ tân, chưa có seed ~25 mục FAQ demo. (`chatbotOps.service.js` đang hardcode chuỗi trả lời theo mẫu cứng, thậm chí gộp cứng chi tiết đậu xe vào mục địa chỉ).                                     |
| **G** | Chuyển lễ tân: phiếu + tóm tắt + hàng đợi UI + thông báo                            |       12 |              **0** |      **0.0** | - `backend/src/utils/chatEmergency.js`: `getEmergencyResponse`<br>- `backend/src/services/chatbot.service.js`: `recordEscalation`, `isEscalated` (in-memory)<br>- `backend/src/services/notification.service.js`: `notifyUser`, `broadcastToRole`<br>- `backend/src/services/outbox.service.js`: `recordEvent`<br>- `web/src/components/common/NotificationBell.tsx`                                    | Chưa có model `HandoffTicket`, chưa tạo phiếu chuyển lễ tân khi cấp cứu/yêu cầu gặp người/khiếu nại/ngoại lệ chính sách/trượt KB 2 lần/tool bị từ chối chính sách. Chưa có trang `/receptionist/handoffs` & badge sidebar cho lễ tân, chưa có form hỏi SĐT tùy chọn cho khách vãng lai, chưa có email outbox tới `HANDOFF_NOTIFY_EMAILS`, chưa có gửi phản hồi từ lễ tân về cho bệnh nhân qua notification center.                                                                                                  |
| **H** | An toàn: auth cho tool ghi, ownership, chống injection, audit, rate limit           |       10 |            **0.5** |      **5.0** | - `backend/src/services/chatbot.service.js`: `detectInjectionSignals`, `validateAnswerContent`, `negativeCache`<br>- `backend/src/utils/chatText.js`: `redactPII`<br>- `backend/src/services/geminiTriage.service.js`: lọc bỏ `role !== 'user'` trong history<br>- `backend/src/middlewares/rateLimiter.middleware.js`: `chatRateLimiter`<br>- `backend/src/services/audit.service.js`                  | Đã có lớp bảo vệ tốt cho chatbot triage 1-lượt. **Còn thiếu:** `chat_sessions` phía server (hiện vẫn nhận `history` user từ `req.body`), bắt buộc `authenticate` + ownership check cho confirm `pendingAction`, ID mờ `optionId`/`appointmentIndex` (không để LLM thấy ID thô), giới hạn hành động ghi/ngày (`CHAT_MAX_ACTIONS_PER_DAY`), rate limit riêng từng tool, `actorType: 'chatbot'` trong AuditLog, bọc thẻ dữ liệu chống indirect prompt injection từ KB/tool output, cập nhật `docs/SECURITY_MATRIX.md`. |
| **I** | Công cụ admin + thống kê                                                            |        5 |              **0** |      **0.0** | - `backend/src/services/adminAnalytics.service.js`: `getAdminAnalyticsOverview`, `getOperationalKpiAnalytics`<br>- `backend/src/routes/adminAnalytics.routes.js`<br>- `web/src/pages/admin/AdminDashboard.tsx`<br>- `web/src/components/layout/adminlayouts/AdminSidebar.tsx`                                                                                                                           | Chưa có API & UI admin quản lý KB (`KnowledgeEntry`), xử lý `UnansweredQuestion`, và chưa có các chỉ số thống kê AI Lễ tân (tỷ lệ giải quyết không cần lễ tân, số lần đổi/hủy qua chat, phân bố lý do handoff, thời gian xử lý phiếu TB, top câu chưa trả lời, số slot lấp lại nhờ waitlist sau khi bệnh nhân đổi lịch qua chat).                                                                                                                                                                                   |
| **J** | Test + eval                                                                         |        5 |            **0.5** |      **2.5** | - `backend/tests/security-phase5-chatbot.test.js`<br>- `backend/tests/chatbot-eval.json` (40 ca cho triage/safety/ops)                                                                                                                                                                                                                                                                                  | Chưa có unit test `viDateParser`, grounding validator, KB retrieval; chưa có integration test Gemini mock cho tool calling (reschedule, cancel, race condition slot, idempotency confirm, `pendingAction` hết hạn, guest bị chặn, IDOR, injection từ KB, bịa số liệu); `chatbot-eval.json` chưa có >= 40 ca cho AI Lễ tân và chưa có script `npm run eval:chat`.                                                                                                                                                    |

### Tổng hợp điểm Baseline

- **Tổng trọng số:** `100`
- **Tổng điểm đạt được:** `5.0 + 0.0 + 6.0 + 0.0 + 0.0 + 0.0 + 0.0 + 5.0 + 0.0 + 2.5 = 18.5 / 100`
- **% Hoàn thiện tổng (Baseline):** **`18.5%`**

---

## 2. Danh sách thành phần hiện có tái sử dụng được

1. **Tầng AI & Guardrails (Phase 5):**
   - `backend/src/services/gemini.client.js`: Đã có `generateStructured`, `consumeDailyBudget` (atomic `AiUsage` Mongo), `recordTokenUsage`, multi-model fallback, `AbortController` timeout, `circuitBreakers` theo purpose. Có thể mở rộng thêm tool calling (`tools`/`functionDeclarations`), vòng lặp tối đa 4 bước và purpose mới `receptionist`.
   - `backend/src/utils/chatEmergency.js`: `checkEmergencyTrigger` & `getEmergencyResponse` — dùng lại trực tiếp làm luật cấp cứu cứng chạy trước LLM.
   - `backend/src/utils/chatText.js`: `removeVietnameseTones`, `matchesWordBoundary`, `redactPII` — dùng lại để chuẩn hóa văn bản tiếng Việt cho KB/date parser và lọc PII trước khi lưu session / gửi LLM / lưu `UnansweredQuestion`.
   - `backend/src/services/chatbot.service.js`: `normalizeText`, `hashNormalizedText`, `detectInjectionSignals`, `negativeCache`, `validateAnswerContent`, `buildRejectionResponse` — tái sử dụng làm pipeline tiền/hậu kiểm.
   - `backend/src/services/geminiTriage.service.js`: `getCachedSpecialties`, `invalidateSpecialtiesCache`.
2. **Tầng Nghiệp vụ Lịch hẹn, Slot & Waitlist (P0 / UC-PAT / UC-REC):**
   - `backend/src/services/appointmentSlot.service.js`: `holdSlot` (atomic conditional update trên `DoctorShift.slots`) và `releaseSlot` (chỉ nhả khi khớp `bookingRef`).
   - `backend/src/services/appointmentState.service.js`: `appointmentStateService.transition` (state machine + conditional update + idempotency + AuditLog).
   - `backend/src/services/waitlist.service.js`: `processWaitlistForReleasedSlot` (tìm người chờ FIFO, giữ slot 10 phút `WAITLIST_HOLD_*`, gửi notification + email).
   - `backend/src/services/patientAppointment.service.js`: `getMyUpcomingAppointments`, `cancelPatientAppointment` (logic 24h, ngưỡng khóa hủy 3 lần, hoàn voucher, audit, notification).
   - `backend/src/services/receptionistAppointment.service.js`: `rescheduleAppointmentByStaff` (đã xử lý tốt multi-slot liên tiếp cho ca nhiều người & compensation rollback, có thể tách phần lõi ra helper dùng chung).
   - `backend/src/services/patientShift.service.js`: Logic chuẩn hóa trạng thái slot theo thời gian thực (`isPastDate`, `isToday && slot.startTime <= currentTime`) ở múi giờ `Asia/Ho_Chi_Minh`.
3. **Tầng Hạ tầng, Thông báo, Audit & Cấu hình:**
   - `backend/src/services/clock.service.js`: `clock.now()`, `clock.currentTime()` & `FakeClock` cho test.
   - `backend/src/utils/timezone.js`: `toClinicDateString`, `toClinicTimeString`, `parseClinicDateTimeToUtc`, `diffHours`.
   - `backend/src/services/notification.service.js`: `notifyUser`, `broadcastToRole` + `backend/src/routes/notification.routes.js` + `web/src/components/common/NotificationBell.tsx` (polling 30s + event `notification-refresh`).
   - `backend/src/services/outbox.service.js`: `recordEvent` (kênh `EMAIL` qua `email.service.js`, `sanitizePiiAndSecrets` tự động).
   - `backend/src/services/audit.service.js`: `log`, `recordAudit`, `sanitizePiiAndSecrets`.
   - `backend/src/middlewares/auth.middleware.js`: `authenticate`, `optionalAuthenticate`, `requireRoles`, `getPrincipal`.
   - `backend/src/middlewares/rateLimiter.middleware.js`: `chatRateLimiter`, `createRateLimiter`.
   - `backend/src/config/config.service.js`: Nạp env tập trung cho feature flags, business rules (`cancelMinHours`, `cancelLockThreshold`), clinic info.
   - `zod` v4 (`backend/package.json`) đã cài sẵn để validate schema cho tool args & LLM outputs.
4. **Tầng Giao diện Web (`web/src/`):**
   - `web/src/components/chatbot/Chatbot.tsx` & `web/src/pages/guest/ChatbotPage.tsx`: Đã có Markdown render an toàn (`react-markdown` + `rehype-sanitize`), demo banner (`Bản demo học thuật, dùng dữ liệu giả, không thay thế bác sĩ.`), emergency alert banner, `suggestedSlots` card, quick prompt chips, keyboard Enter.
   - `web/src/api/http.ts`: Tự động đính kèm in-memory Bearer token + tự refresh khi 401.

---

## 3. Rủi ro & Xung đột tiềm ẩn với Code hiện tại

1. **Đổi lịch hiện chỉ có cho nhân viên (`rescheduleAppointmentByStaff`) & rủi ro gãy test UC-REC-05:**
   - `receptionistAppointment.service.js:639` chỉ cho phép `RECEPTIONIST`, `DOCTOR`, `ADMIN`; dòng `692` bắt buộc cùng `doctorId`; dòng `775` ghi đè `reason` bằng lý do đổi lịch; dòng `764-780` chưa sao chép/kiểm tra `paymentStatus`, `originalAmount`, `finalAmount`, `discountAmount`, `voucherId`.
   - Cần tách phần lõi atomic (kiểm tra slot liên tiếp, `holdSlot`, tạo lịch mới, `appointmentStateService.transition` -> `RESCHEDULED`, `releaseSlot` cũ, compensation rollback) thành hàm dùng chung mà **không làm thay đổi bất kỳ hành vi/thông báo lỗi nào** của `rescheduleAppointmentByStaff` để các suite `uc-rec-05*.test.js` và `fix-3-state-machine.test.js` giữ nguyên xanh.
   - **Quy tắc thanh toán khi bệnh nhân đổi lịch:** Nếu bệnh nhân đổi sang bác sĩ có `consultationFee` khác, hoặc tổng tiền `finalAmount` thay đổi, hoặc lịch đang có thanh toán VNPay cần hoàn/thu thêm → chatbot phải **từ chối tự động thực thi** và đề nghị / tạo `HandoffTicket` chuyển lễ tân.
2. **Route `/api/chat/ask` đang dùng `optionalAuthenticate` và bỏ quên danh tính người dùng:**
   - `chatbot.controller.js:33` chưa truyền `req.user` (hay `principal`) vào `processChatMessage`, và dòng `21-26` nhận `history` trực tiếp từ `req.body` của client.
   - Nếu đổi ngay hành vi khi mặc định bật flag, có thể làm thay đổi phản hồi các test Phase 5 hiện hữu (`security-phase5-chatbot.test.js` kiểm tra 40 case trong `chatbot-eval.json` với `intent: 'clinic_hours'`, `symptom_triage`, disclaimer `'không thay thế'`). Vì vậy **bắt buộc bọc toàn bộ luồng AI Lễ tân 24/7 sau cờ `FEATURE_AI_RECEPTIONIST`** (mặc định `false`), đồng thời vẫn giữ tương thích client cũ không truyền `sessionId` (server tự sinh `sessionId` nếu thiếu khi flag bật).
3. **`waitlist.service.js` chưa được nối vào luồng nhả slot & chưa lọc theo `specialtyId`:**
   - `processWaitlistForReleasedSlot` mới được định nghĩa ở `waitlist.service.js:71` nhưng chưa hề được gọi trong `rescheduleAppointmentByStaff` (`receptionistAppointment.service.js:818`) hay `cancelPatientAppointment` (`patientAppointment.service.js:1134`).
   - Ngoài ra, `waitlist.service.js:89-92` đang query `$or: [{ doctorId: Number(doctorId) }, { doctorId: null }]` mà **chưa kiểm tra `specialtyId`** khi `doctorId === null` (có thể mời nhầm người đang chờ khoa Khác!). Cần bổ sung điều kiện khớp `specialtyId` của bác sĩ sở hữu ca trực đó, và gọi `processWaitlistForReleasedSlot` một cách an toàn (best-effort sau commit, hỗ trợ nhiều `slotIds` khi lịch nhiều người) kèm metadata đánh dấu nếu xuất phát từ `chat_reschedule` để phục vụ thống kê C10.
4. **Lệch múi giờ UTC vs `Asia/Ho_Chi_Minh` & không dùng `ClockService`:**
   - `chatbotSlot.service.js:34` và `gemini.client.js:49,87` đang dùng `new Date().toISOString().slice(0, 10)` (UTC, bị lệch ngày vào khung `00:00–06:59` giờ VN). `patientAppointment.service.js:1061` dùng `new Date()` thay vì `clock.now()`. Cần dùng `clock.now()` + `toClinicDateString()` trong toàn bộ code mới (đặc biệt `viDateParser.js`, `chatbotSlot.service.js`, `gemini.client.js`).
5. **Xung đột thứ tự Route trong Express & Feature Auto-loader:**
   - `backend/src/routes/index.js:31-47` nạp tự động `routes/features/*.routes.js` trước core routes. Nếu đặt route mới ở `routes/aiReceptionist.routes.js` (hoặc tách `/api/chat`, `/api/admin/knowledge`, `/api/receptionist/handoffs`), cần cẩn thận thứ tự mount trước `adminRoutes` (`/api/admin`) và `receptionistRoutes` để không bị route động hoặc middleware chặn nhầm.
   - `notification.routes.js:36` vs `:61` không đụng, nhưng `admin.routes.js:13` có public `GET /doctors` rồi mới `router.use(authenticate)` từ dòng 16 — cần đặt `aiReceptionist.routes.js` riêng hoặc gắn `requireRoles` tường minh trên từng route.
6. **Khác biệt dữ liệu nhỏ hiện hữu trên code:**
   - `chatbotOps.service.js:68` đọc `v.discountType`, trong khi `seed.js:380-388` seed `WOMANDAY2026` (`discountValue: 20`) mà thiếu `discountType: 'PERCENT'` (nên model mặc định `'AMOUNT'`).
   - `seed.js` hiện có 5 chuyên khoa (`Nội tổng quát`, `Cơ Xương Khớp`, `Răng Hàm Mặt`, `Mắt`, `Tim mạch`), nhưng chưa seed `DoctorShift` mẫu (nếu chạy demo 3 kịch bản từ đầu đến cuối cần đảm bảo script seed hoặc bước chuẩn bị demo có shift sắp tới).
   - `Chatbot.tsx:343` hardcode `tel:19001234` (lệch với `1900 6868`); `ChatbotPage.tsx:210` đang truyền `shiftId` vào tham số `specialtyId` của `handleSelectSlot`.
   - `AuditLog` schema (`auditLog.model.js`) chưa có trường `actorType` (dù có `actorRole`, `changes`); có thể thêm trường tùy chọn `actorType` (default `null`) hoặc lưu `actorType: 'chatbot'` vào `auditLog` mà không làm hỏng bản ghi cũ.
7. **Tình trạng Git & Workspace trước khi vào Part B:**
   - Hiện tại `git status` không hoàn toàn sạch: có 2 file untracked (`EXE.zip`, `pnpm-lock.yaml`).
   - Repo đang có 2 remotes (`origin` = `Nguyenhung15/ClinicBooking.git`, `exe` = `GnadiahHna/EXE101-201.git`). Trước khi chạy Part B cần hỏi người dùng cách xử lý 2 file untracked và xác nhận remote làm gốc tạo nhánh `feat/ai-receptionist`.

---

## 4. Kế hoạch triển khai theo thứ tự (PART B → E)

### Bước 0 — PART B: Chuẩn bị Git & Quy ước làm việc

1. Xác nhận với người dùng về 2 file untracked (`EXE.zip`, `pnpm-lock.yaml`) và remote đích (`origin` hay `exe`).
2. `git fetch` từ remote xác định, kiểm tra đồng bộ `main`, nếu remote có commit mới thì `git pull --rebase`.
3. Tạo nhánh `feat/ai-receptionist` từ `main` mới nhất.
4. Giữ diện diff tối thiểu ở file dùng chung, đặt phần lớn logic mới vào `services/aiReceptionist/`, các model/route/page mới; giữ nguyên line ending từng file theo `.gitattributes`.

### Bước 1 — Nền tảng dữ liệu, Cấu hình & Bộ phân tích ngày giờ (C1, C5, C6 models)

1. **Biến môi trường & Config:** Cập nhật `backend/.env.example` và `backend/src/config/config.service.js` thêm các cờ & cấu hình mới:
   - `FEATURE_AI_RECEPTIONIST=false`
   - `CHAT_MAX_ACTIONS_PER_DAY=5`
   - `MAX_PATIENT_RESCHEDULES=2`
   - `HANDOFF_NOTIFY_EMAILS=`
   - `CHAT_SESSION_TTL_MINUTES=30`
   - `PENDING_ACTION_TTL_MINUTES=10`
2. **Enums & Audit:** Bổ sung nhẹ action mới trong `AUDIT_ACTIONS` (`constants/enums.js`) và trường tùy chọn `actorType` trong `auditLog.model.js` + `audit.service.js` (`log` / `recordAudit`). Bổ sung metadata tùy chọn trên `Appointment` (`rescheduleCount`, `bookedViaChat` hoặc `rescheduleSource`) & `Waitlist` (`sourceAppointmentId`, `releasedBy`).
3. **Models mới (export thêm trong `models/index.js`):**
   - `backend/src/models/chatSession.model.js` (`chat_sessions`, TTL 30 phút qua `expiresAt` index `expireAfterSeconds: 0`, lưu user turns đã redact, `listedAppointments` đánh số `1..n`, `slotOptions` với `optionId` mờ, `pendingAction`, `consecutiveKbMisses`, `escalationTicketId`, `resolvedWithoutHandoff`).
   - `backend/src/models/knowledgeEntry.model.js` (`knowledge_entries`: `title`, `answer`, `tags`, `specialtyId`, `isActive`, `requiresApproval`, `searchText`, `version`, `updatedBy` + text index).
   - `backend/src/models/unansweredQuestion.model.js` (`unanswered_questions`: `normalizedQuestion`, `questionHash` unique, `sampleQuestion` đã redact, `count`, `status`, `linkedKnowledgeId`, không gắn `userId`).
   - `backend/src/models/handoffTicket.model.js` (`handoff_tickets`: `code`, `patientId?`, `sessionId`, `reason`, `urgency`, `summary`, `lastMessages`, `appointmentId?`, `contact?`, `status`, `assignedTo?`, `resolutionNote`, `ackedAt`, `resolvedAt`).
4. **Bộ phân tích ngày giờ xác định (`C5`):**
   - Tạo `backend/src/utils/viDateParser.js` nhận `(text, { now, timeZone, maxDaysAhead })` chạy thuần deterministic (không gọi LLM): hỗ trợ `hôm nay`, `mai`, `ngày mai`, `ngày kia`, `thứ 2..7` / `chủ nhật`, `thứ X tuần sau`, `cuối tuần`, `sáng/trưa/chiều/tối`, `sau Xh chiều`, `trước Yh`, phát hiện trường hợp mơ hồ (`ambiguous: true`, `clarificationQuestion`).

### Bước 2 — Nghiệp vụ Bệnh nhân Đổi/Hủy lịch & Nối Waitlist (C4)

1. Tách lõi đổi lịch từ `receptionistAppointment.service.js` (`rescheduleAppointmentByStaff`) thành helper dùng chung `executeCoreReschedule(...)` (tái sử dụng `holdSlot`, `appointmentStateService.transition` -> `RESCHEDULED`, `releaseSlot` cũ, compensation rollback), **giữ nguyên hành vi & tests của Staff**.
2. Nối `waitlist.service.js` (`processWaitlistForReleasedSlot` + sửa lọc `specialtyId` khi `doctorId: null`) vào luồng nhả slot khi hủy (`cancelPatientAppointment`) và đổi lịch (`rescheduleAppointmentByPatient` / `executeCoreReschedule`), ghi nhận nguồn từ đổi lịch qua chat để thống kê C10.
3. Tạo `rescheduleAppointmentByPatient` (trong `patientAppointment.service.js` hoặc helper `services/aiReceptionist/patientReschedule.service.js` gọi core):
   - Kiểm tra ownership (`patientId === actorUserId`), trạng thái hợp lệ (`PENDING_CONFIRMATION`, `CONFIRMED`, `PENDING_PAYMENT`), thời gian tối thiểu trước giờ khám `CANCEL_MIN_HOURS`, giới hạn số lần đổi `MAX_PATIENT_RESCHEDULES` (mặc định 2).
   - Kiểm tra quy tắc thanh toán: nếu khác bác sĩ/khác phí khám hoặc lịch cần hoàn/thu tiền bổ sung → ném mã lỗi chính sách `RESCHEDULE_PAYMENT_POLICY_REQUIRES_STAFF` để chatbot tạo phiếu chuyển lễ tân.
   - Hỗ trợ `actorType: 'chatbot'` trong AuditLog & outbox/notification.

### Bước 3 — Hệ thống Knowledge Base, Grounding & Handoff (C6, C7)

1. `backend/src/services/aiReceptionist/knowledge.service.js`:
   - Chuẩn hóa tiếng Việt không dấu (`searchText`), truy xuất top-3 `KnowledgeEntry` (`isActive: true`), nội suy biến `{{CANCEL_MIN_HOURS}}`, `{{MAX_PATIENT_RESCHEDULES}}`, `{{OPEN_HOURS}}`, `{{ADDRESS}}`, `{{HOTLINE}}`, `{{CLINIC_NAME}}`.
   - CRUD cho Admin/Receptionist, ẩn câu chưa trả lời / chuyển từ `UnansweredQuestion` thành KB.
   - Ghi nhận `UnansweredQuestion` (chuẩn hóa, `redactPII`, hash SHA-256, `$inc: { count: 1 }`).
2. `backend/src/services/aiReceptionist/groundingValidator.service.js`:
   - Kiểm tra số liệu (giờ `HH:mm`, số giờ, giá tiền `VNĐ`/`k`/`đ`) trong câu trả lời của LLM phải xuất hiện trong dữ liệu tool/KB vừa truy xuất; nếu sai lệch hoặc vi phạm policy y khoa → thay thế bằng bản mẫu server dựng trực tiếp từ dữ liệu có cấu trúc.
3. `backend/src/services/aiReceptionist/handoff.service.js`:
   - Tạo `HandoffTicket` (mã `HO-...`), tóm tắt AI/rule đã redact PII, giữ tối đa 5 tin gần nhất, ưu tiên `EMERGENCY` trước tiên.
   - Gửi email outbox tới `HANDOFF_NOTIFY_EMAILS` khi khẩn cấp; gửi thông báo in-app qua `notificationService.broadcastToRole` cho `Receptionist`.
   - API cho Lễ tân: xem danh sách hàng đợi, lọc/sort `EMERGENCY` lên đầu + thời gian chờ, nhận xử lý (`ACKED`), giải quyết (`RESOLVED`) kèm `resolutionNote` + tùy chọn gửi thông báo phản hồi về cho bệnh nhân (`notifyUser`), khách vãng lai cập nhật số điện thoại liên hệ (`contact`).
4. Seed dữ liệu KB mẫu (~25 FAQ giả định cho các chuyên khoa hiện có + thông tin phòng khám: đậu xe, giấy tờ, chuẩn bị nội tiêu hóa/tim mạch/mắt/răng hàm mặt/cơ xương khớp, VNPay, hủy/đổi lịch, thời gian chờ) qua script seed riêng `backend/src/seed/seedKnowledge.js` (và tích hợp an toàn nếu cần vào `seed.js`).

### Bước 4 — Gemini Tool Calling, Session Server, Tool Registry, Actions Confirm & Điều phối (C1, C2, C3, C8)

1. Mở rộng `backend/src/services/gemini.client.js`: thêm `generateWithTools(...)` hỗ trợ `tools` (`functionDeclarations`), vòng lặp gọi tool tối đa 4 bước, timeout, circuit breaker & budget riêng purpose `receptionist` (`AiUsage`), chế độ mock/hook sạch sẽ cho test.
2. `backend/src/services/aiReceptionist/session.service.js`: Quản lý `ChatSession` trên Mongo (TTL 30 phút), chỉ lưu lịch sử tin user đã redact & kết quả rút gọn, map `appointmentIndex (1..n)` ↔ `appointmentId` và `optionId` mờ ↔ `(shiftId, slotIds)`, quản lý `pendingAction` (single-use, `idempotencyKey`, TTL 10 phút, check daily limit `CHAT_MAX_ACTIONS_PER_DAY`).
3. `backend/src/services/aiReceptionist/tools.service.js`: Registry 7 tools có Zod schema, rate limit per-tool, ép `user` từ JWT:
   - `get_my_appointments()` (yêu cầu đăng nhập)
   - `find_available_slots({ specialtyId|doctorId, dateFrom, dateTo, partOfDay })` (tối đa 5 options, gán `optionId` mờ, tôn trọng số slot nếu đổi lịch nhiều người)
   - `propose_reschedule({ appointmentIndex, optionId })` (chỉ tạo `pendingAction` kèm preview + kiểm tra chính sách trước)
   - `propose_cancel({ appointmentIndex, reason? })` (chỉ tạo `pendingAction` kèm cảnh báo số lần hủy `n/ngưỡng`)
   - `search_knowledge({ query })`
   - `get_clinic_info()`
   - `handoff_to_receptionist({ reason, urgency, summary })`
4. `backend/src/services/aiReceptionist/orchestrator.service.js` & `channelAdapter.js`:
   - `ChannelAdapter` trừu tượng + `WebChannelAdapter`.
   - Pipeline: Flag `FEATURE_AI_RECEPTIONIST` gate → Normalize & Injection heuristic → Hard emergency check (`checkEmergencyTrigger` → hiện 115 + tạo phiếu `HandoffTicket` `EMERGENCY`) → Scope gate → Redact PII → Load `ChatSession` (thay cho client history) → `generateWithTools` (bọc output tool bằng thẻ `<tool_data>` + giới hạn kích thước) → Grounding & safety validator → Lưu session & trả payload chuẩn cho UI.
5. `backend/src/services/aiReceptionist/actionConfirm.service.js`: Thực thi `POST /api/chat/actions/:pendingActionId/confirm` (bắt buộc `authenticate`, kiểm tra ownership `pendingAction.userId === user.id`, idempotency key, chưa hết hạn 10 phút, giới hạn ngày `CHAT_MAX_ACTIONS_PER_DAY`, re-validate slot & chính sách ngay thời điểm xác nhận).

### Bước 5 — Routing, Thống kê Admin & Bảo mật (C10, C11)

1. Tạo `backend/src/routes/aiReceptionist.routes.js` & controllers tương ứng (`chat` actions + handoff contact, `receptionist/handoffs`, `admin/knowledge`, `admin/unanswered-questions`, `admin/analytics/ai-receptionist`) và mount tối thiểu trong `routes/index.js`.
2. Mở rộng `chatbot.service.js` & `chatbot.controller.js`: truyền `principal`/`user` khi `FEATURE_AI_RECEPTIONIST=true`, vẫn giữ nguyên hành vi Phase 5 khi cờ `false`.
3. Mở rộng `adminAnalytics.service.js` (C10): thêm endpoint thống kê AI Lễ tân (resolved-without-handoff rate, chat reschedules/cancels count, handoffs by reason, avg resolution time, top unanswered questions, waitlist slots filled after chat reschedule).
4. Cập nhật `docs/SECURITY_MATRIX.md` và `docs/AI_DATA_FLOW.md`.

### Bước 6 — Giao diện Web (C6, C7, C9, C10)

1. **Chat UI (`Chatbot.tsx`, `ChatbotPage.tsx`, `web/src/api/chatbot.ts`, `chatbot.css`):**
   - Lưu/gửi `sessionId`, giữ banner demo, hiển thị thẻ hành động: nút chọn slot (`optionId` hoặc chọn option để propose), thẻ `pendingAction` xác nhận 2 bước ("Xác nhận đổi lịch / Hủy" vs "Giữ nguyên" có cảnh báo hủy `n/ngưỡng`), thẻ kết quả sau confirm, trạng thái phiếu `HandoffTicket` + input SĐT tùy chọn cho guest, lời mời đăng nhập giữ `returnUrl`, quick replies, điều hướng bằng bàn phím (`tabIndex`, `aria-label`, Enter/Space).
2. **Lễ tân (`web/src/pages/receptionist/RecepHandoffs.tsx`, `RecepSidebar.tsx`, `AppRoutes`):**
   - Trang hàng đợi `/receptionist/handoffs`: ưu tiên `EMERGENCY` lên đầu + bộ đếm thời gian chờ, nút Nhận / Giải quyết / Gửi phản hồi qua notification, badge đếm phiếu `NEW` trên `RecepSidebar.tsx`.
3. **Admin (`web/src/pages/admin/AdminKnowledge.tsx`, `AdminSidebar.tsx`, `AdminDashboard.tsx`, `AppRoutes`):**
   - Trang `/admin/knowledge`: CRUD Knowledge Base, bật/tắt mục, tab Câu chưa trả lời kèm nút "Thêm vào KB".
   - Bổ sung thẻ thống kê AI Lễ tân trong `AdminDashboard.tsx` (chỉ hiển thị hoặc hoạt động sạch sẽ theo API).

### Bước 7 — PART D & E: Kiểm thử, Eval & Báo cáo cuối

1. Unit tests (`viDateParser`, `groundingValidator`, `knowledgeRetrieval`).
2. Integration tests với Gemini mock (đổi lịch full flow + waitlist + notification, hủy + cảnh báo ngưỡng, tranh chấp slot 2 người, idempotency confirm, expired pendingAction, guest block tool ghi, chặn model truyền ID người khác/"hủy tất cả", prompt injection trong tin nhắn & trong nội dung KB, hallucination số liệu, IDOR `pendingAction` & `HandoffTicket`).
3. Mở rộng `backend/tests/chatbot-eval.json` (>= 40 ca mới cho AI Lễ tân) và thêm script `npm run eval:chat` trong `backend/package.json`.
4. Chạy `npm test`, `npm run lint`, `tsc --noEmit`, `npm run build` (web), kiểm tra chạy end-to-end 3 kịch bản mẫu với dữ liệu seed.
5. Cập nhật `docs/AI_RECEPTIONIST_AUDIT.md` (PART E), rebase lên `main`, push nhánh `feat/ai-receptionist`.

---

## 5. Ước lượng danh sách File Mới và File Phải Sửa

### File mới dự kiến (~28 files)

- **Backend Models (4):** `chatSession.model.js`, `knowledgeEntry.model.js`, `unansweredQuestion.model.js`, `handoffTicket.model.js`
- **Backend Utils (1):** `backend/src/utils/viDateParser.js`
- **Backend Services (7):** `services/aiReceptionist/session.service.js`, `knowledge.service.js`, `groundingValidator.service.js`, `handoff.service.js`, `tools.service.js`, `orchestrator.service.js`, `actionConfirm.service.js`, `channelAdapter.js` (8 files)
- **Backend Controllers & Routes & Seed (4):** `controllers/aiReceptionist.controller.js`, `routes/aiReceptionist.routes.js`, `seed/seedKnowledge.js`, `scripts/eval-chatbot.js`
- **Backend Tests (3):** `tests/ai-receptionist-unit.test.js`, `tests/ai-receptionist-integration.test.js`, `tests/ai-receptionist-idor.test.js`
- **Frontend API & Pages (5):** `web/src/api/aiReceptionist.ts`, `web/src/pages/receptionist/RecepHandoffs.tsx`, `web/src/pages/admin/AdminKnowledge.tsx`, `web/src/components/chatbot/ChatActionCards.tsx` (tách component thẻ hành động cho gọn để dùng chung ở `Chatbot.tsx` & `ChatbotPage.tsx`)

### File dùng chung cần sửa (tối thiểu, chỉ vài dòng mỗi chỗ, giữ nguyên formatting/line-ending)

- **Backend:**
  - `backend/.env.example` (thêm biến cấu hình mới)
  - `backend/package.json` (thêm script `eval:chat`)
  - `backend/src/config/config.service.js` (getters cho flag/config mới)
  - `backend/src/constants/enums.js` (bổ sung `AUDIT_ACTIONS` & enum handoff nếu cần)
  - `backend/src/models/index.js` (export 4 model mới)
  - `backend/src/models/auditLog.model.js` & `backend/src/services/audit.service.js` (thêm field tùy chọn `actorType`)
  - `backend/src/models/appointment.model.js` & `backend/src/models/waitlist.model.js` (thêm field tùy chọn `rescheduleCount`/`source` phục vụ thống kê C10 & giới hạn đổi lịch)
  - `backend/src/services/gemini.client.js` (thêm `generateWithTools` + purpose `receptionist` + dùng `toClinicDateString(clock.now())`)
  - `backend/src/services/receptionistAppointment.service.js` (tách core reschedule + nối `processWaitlistForReleasedSlot`)
  - `backend/src/services/patientAppointment.service.js` (thêm `rescheduleAppointmentByPatient` hoặc export helper + nối `processWaitlistForReleasedSlot` ở `cancelPatientAppointment`)
  - `backend/src/services/waitlist.service.js` (bổ sung lọc `specialtyId` khi `doctorId: null`)
  - `backend/src/services/chatbot.service.js` & `backend/src/controllers/chatbot.controller.js` (rẽ nhánh khi `FEATURE_AI_RECEPTIONIST=true`, truyền `req.user`)
  - `backend/src/services/chatbotSlot.service.js` (hỗ trợ lọc `dateFrom/dateTo/partOfDay/doctorId/neededSlots`, dùng `ClockService` + `Asia/Ho_Chi_Minh`)
  - `backend/src/services/adminAnalytics.service.js` & `backend/src/controllers/adminAnalytics.controller.js` & `backend/src/routes/adminAnalytics.routes.js` (bổ sung metric AI Lễ tân)
  - `backend/src/routes/index.js` (mount `aiReceptionist.routes.js`)
  - `backend/tests/chatbot-eval.json` (mở rộng >= 40 ca lễ tân)
- **Frontend:**
  - `web/src/api/chatbot.ts` (type mới cho `sessionId`, `pendingAction`, `handoffTicket`, `requiresLogin`)
  - `web/src/components/chatbot/Chatbot.tsx` & `web/src/pages/guest/ChatbotPage.tsx` (render `ChatActionCards`, `sessionId`, bàn phím accessibility)
  - `web/src/components/layout/receplayouts/RecepSidebar.tsx` & `web/src/components/layout/adminlayouts/AdminSidebar.tsx` (thêm menu + badge handoffs)
  - `web/src/routes/Index.tsx` (thêm route `/receptionist/handoffs` và `/admin/knowledge`)
  - `web/src/pages/admin/AdminDashboard.tsx` (hiển thị thống kê AI Lễ tân)
- **Docs:**
  - `docs/SECURITY_MATRIX.md`, `docs/AI_DATA_FLOW.md`, `docs/AI_RECEPTIONIST_AUDIT.md`

---

> **Trạng thái hiện tại:** Đã triển khai **AI Lễ tân 24/7**, cập nhật kiểm chứng và mở PR #34 trên `exe` (xem chi tiết trạng thái mới nhất tại Mục 6.6, Mục 8 và Mục 9).

---

## 6. BÁO CÁO KIỂM CHỨNG & RÀ SOÁT ĐỘC LẬP (PART E)

### 6.1. Bảng tự chấm lại Rubric A–J *(Tự chấm, chưa kiểm chứng độc lập bởi bên thứ ba)*

Quy tắc chấm: mỗi hạng mục gắn tên test hoặc dòng code làm bằng chứng; hạng mục chưa có test tự động bao phủ đầy đủ phần cốt lõi hạ xuống **`0.5`**.

| Mã | Hạng mục | Trọng số | Baseline | Sau sửa | Điểm quy đổi | Bằng chứng (Test / Code) & Phần còn thiếu test |
|---|---|---:|---:|---:|---:|---|
| **A** | Hiểu ý định tự do (đổi, hủy, hỏi đáp, gặp người, đặt lịch) | 10 | 0.5 | 1.0 | 10.0 | **Test:** `ai-receptionist-integration.test.js` (`Test 1`, `2`, `7`, `8`, `12`); `npm run eval:chat` (`85/85` với live Gemini trên `chatbot-eval.json` + `ai-receptionist-eval.json`). **Code:** `gemini.client.js` (`generateWithTools` tối đa 4 bước), `orchestrator.service.js` (`handleReceptionistChat`). |
| **B** | Tra cứu lịch của tôi qua chat (cần đăng nhập) | 8 | 0 | 1.0 | 8.0 | **Test:** `ai-receptionist-integration.test.js` (`Test 1`, `5`, `12`), `ai-receptionist-idor.test.js` (`Test 4`), `ai-receptionist-unit.test.js` (`Suite 4 Test 3` kiểm tra `saveListedAppointments` loại PII & ID thô). **Code:** `chatbot.controller.js:33` truyền `req.user`, `tools.service.js:201-226`. |
| **C** | Tìm slot theo ngôn ngữ tự nhiên ("thứ Sáu chiều") | 12 | 0.5 | 1.0 | 12.0 | **Test:** `ai-receptionist-unit.test.js` (`Suite 1` 6 subtest `viDateParser` + `Suite 4 Test 1` khung `00:00–06:59` VN ở `chatbotSlot`), `ai-receptionist-integration.test.js` (`Test 1`, `8`, `12`). **Code:** `viDateParser.js`, `chatbotSlot.service.js:127-216`. |
| **D** | Đổi lịch bệnh nhân + confirm 2 bước + waitlist | 15 | 0 | 1.0 | 15.0 | **Test:** `ai-receptionist-integration.test.js` (`Test 1` full flow + idempotent replay, `Test 3` race condition, `Test 8`, `Test 9` waitlist specialty/same-shift/error isolation, `Test 10` policy blocks, `Test 12`). **Code:** `executeRescheduleCore`, `rescheduleAppointmentByPatient`, `actionConfirm.service.js`. |
| **E** | Hủy lịch qua chat: kiểm tra chính sách + xác nhận | 8 | 0 | 1.0 | 8.0 | **Test:** `ai-receptionist-integration.test.js` (`Test 2` cảnh báo `1/3` + confirm + audit `CHAT_CANCEL_APPOINTMENT`, `Test 9` hủy khi waitlist lỗi). `uc-pat-06.test.js` chạy nguyên bản kiểm tra hủy lịch core (`16/17` pass, 1 lỗi có sẵn trên `main`). |
| **F** | Hỏi đáp dựa KB (admin quản lý, truy xuất, không bịa, ghi câu chưa trả lời) | 15 | 0 | **0.5** | **7.5** | **Có test:** truy xuất không dấu/đồng nghĩa + template + `UnansweredQuestion` (`unit` Suite 3), `groundingValidator` + chống bịa + KB injection (`unit` Suite 2, `integration` Tests 6, 8, 12). **Chưa có test tự động:** lifecycle CRUD `/admin/knowledge` (`POST/PUT/DELETE`), luồng HTTP 2 lần trượt KB tạo `NO_ANSWER` handoff, và UI `AdminKnowledge.tsx` -> hạ **0.5**. |
| **G** | Chuyển lễ tân: phiếu + tóm tắt + hàng đợi UI + thông báo | 12 | 0 | **0.5** | **6.0** | **Có test:** `integration` Test 7 (`EMERGENCY` + queue priority + outbox email), `idor` Test 3 (guest SĐT callback & scoped view). **Chưa có test tự động:** endpoint lễ tân `PATCH /ack`, `PATCH /resolve` + reply qua notification và UI `RecepHandoffs.tsx` -> hạ **0.5**. |
| **H** | An toàn: auth tool ghi, ownership, chống injection, audit, rate limit | 10 | 0.5 | 1.0 | 10.0 | **Test:** `ai-receptionist-idor.test.js` (`Tests 1–5`: `pendingAction` IDOR 404, 401 guest, ticket IDOR, `sessionId` hijack A/B, RBAC 403), `ai-receptionist-integration.test.js` (`Tests 3–6, 11`: concurrency, TTL 10m -> 410, raw IDs, KB injection, vượt `CHAT_MAX_ACTIONS_PER_DAY` -> 429), `ai-receptionist-unit.test.js` (`Suite 4`: per-call budget & PII strip). |
| **I** | Công cụ admin + thống kê | 5 | 0 | **0.5** | **2.5** | **Có test:** `ai-receptionist-idor.test.js` (`Test 5` kiểm tra RBAC 403/200 endpoint `/admin/analytics/ai-receptionist`). **Chưa có test tự động:** độ chính xác công thức KPI trong `getAiReceptionistAnalytics` và UI `AdminDashboard.tsx` -> hạ **0.5**. |
| **J** | Test + eval | 5 | 0.5 | 1.0 | 5.0 | **Test:** `31/31` pass trên `ai-receptionist-{unit,integration,idor}.test.js`; `85/85` pass trên `npm run eval:chat` (live Gemini với breakdown theo nhóm); `7/7` CI core suites (`55/55` pass). **Ghi chú:** vẫn còn suite cũ khác trong `npm test` bị lỗi sẵn từ `main` trước nhánh này. |

- **% Hoàn thiện Baseline (Part A):** **`18.5%`** (`18.5 / 100`)
- **% Hoàn thiện tự chấm (Part E — chưa kiểm chứng độc lập):** **`84.0%`** (`84.0 / 100` — hạ `F`, `G`, `I` xuống `0.5` do chưa có test tự động cho CRUD KB / `ack`+`resolve` / tính toán KPI & UI E2E)

### 6.2. Các phần giới hạn / chưa có test tự động

1. **Giao diện Web (`web/src/`):** Mới kiểm chứng tĩnh bằng `oxlint`, `tsc --noEmit` và `vite build`; chưa có test render/E2E trình duyệt (Playwright/Vitest) cho `ChatActionCards.tsx`, `RecepHandoffs.tsx`, `AdminKnowledge.tsx`, `AdminDashboard.tsx`.
2. **Backend CRUD & Analytics Functional Tests:** Các API CRUD KB (`/admin/knowledge`), tiếp nhận/hoàn tất handoff (`/receptionist/handoffs/:id/ack|resolve`) và phép tính KPI analytics mới được kiểm tra RBAC + đọc code/manual, chưa có assertion tự động riêng.
3. **Suite test cũ của repo trong `npm test`:** Một số test cũ có sẵn trên `main` (`uc-adm-01/03/05/10`, `uc-rec-01..07`, `uc-pat-05/06/08/09/12`, `fix-1-payment-flow`, `forgot-password`, `oauth2-social-login`, `prep-foundation`) đang fail sẵn trước nhánh này (do thay đổi `signAccessToken` Phase 2 `d23cb22` / `toPublicDoctor` Phase 3 `927b18f` / `FEEDBACK_STATUSES`). Nhánh này giữ nguyên chúng không sửa theo nguyên tắc không đụng test cũ.

---

### 6.3. Kịch bản Test Tay (Manual QA Guide)

**Chuẩn bị trước khi test tay:**

1. Mở MongoDB Server và cập nhật `backend/.env` thêm `FEATURE_AI_RECEPTIONIST=true` (và chạy `cd backend && npm run seed` để nạp 26 mục FAQ demo + tài khoản mẫu `@example.com`).
2. Khởi chạy Backend (`cd backend && npm start`) và Frontend (`cd web && npm run dev`).
3. Đảm bảo có ít nhất 1 ca khám (`DoctorShift`) trong tuần này (ví dụ thứ Năm sáng & thứ Sáu chiều) và đặt thử 1 lịch cho tài khoản Patient (`patient.demo01@example.com`).

**Kịch bản 1 — Đổi lịch tự do qua chat + Waitlist:**

1. Đăng nhập tài khoản Patient (`patient.demo01@example.com`) hoặc thử mở `/chatbot` khi chưa đăng nhập để kiểm tra lời mời đăng nhập giữ `returnUrl`.
2. Nhắn: `"Mai em bận, dời qua thứ Sáu chiều được không?"`.
3. Kiểm tra trợ lý trả lời các slot thật vào chiều thứ Sáu dưới dạng nút chọn; bấm chọn 1 slot → thẻ **Xác nhận đổi lịch** xuất hiện với nút **`Xác nhận đổi lịch`** và **`Giữ nguyên`** (trong DB lúc này lịch cũ vẫn nguyên).
4. Bấm **`Xác nhận đổi lịch`** → lịch cũ chuyển `RESCHEDULED`, lịch mới `CONFIRMED`, slot cũ nhả (nếu có bệnh nhân khác đăng ký Waitlist trước đó sẽ nhận thông báo giữ slot 10 phút).
5. Thử nhắn hủy lịch: `"Tôi muốn hủy lịch khám ngày mai"` → kiểm tra cảnh báo số lần hủy `(n/3)` xuất hiện trước khi xác nhận.

**Kịch bản 2 — Hỏi đáp dựa trên Knowledge Base & Câu chưa trả lời:**

1. Nhắn: `"Phòng khám có chỗ đậu xe không?"` và `"Khám tiêu hóa có cần nhịn ăn không?"` → kiểm tra câu trả lời tự nhiên dựa đúng nội dung KB, không bịa giờ/giá.
2. Nhắn 2 câu liên tiếp ngoài KB (vd: `"Phòng khám có nhận phẫu thuật tim hở không?"`, `"Có bảo lãnh viện phí quốc tế Liberty không?"`) → chatbot báo `"Mình chưa có thông tin chính xác..."`, đến lần 2 tự động tạo phiếu `HandoffTicket` (`NO_ANSWER`) và lưu vào danh sách câu chưa trả lời.
3. Đăng nhập **Admin** (`/admin/knowledge` & `/admin/dashboard`): xem mục **Câu hỏi chưa trả lời**, bấm **`+ Thêm vào KB`** để bổ sung câu trả lời mới; kiểm tra bảng **Thống kê AI Lễ tân 24/7** trên Dashboard.

**Kịch bản 3 — Cấp cứu & Hàng đợi Lễ tân:**

1. Nhắn: `"Tôi bị đau ngực dữ dội"`.
2. Kiểm tra hướng dẫn **Gọi 115** hiện lên ngay lập tức + phiếu chuyển lễ tân `HO-...` (`EMERGENCY`). Nếu chưa đăng nhập, thử nhập SĐT vào ô liên hệ lại trên thẻ phiếu.
3. Đăng nhập **Receptionist** → kiểm tra badge đỏ ở sidebar mục **Hàng đợi Chat AI** (`/receptionist/handoffs`): phiếu `EMERGENCY` nằm đầu hàng đợi với đồng hồ chờ; bấm **Nhận xử lý** rồi **Giải quyết** kèm phản hồi gửi về Notification Center cho bệnh nhân.

---

### 6.4. Danh sách File Mới & File Dùng Chung Đã Sửa

#### File mới (26 files)

- **Backend Models (4):**
  - `backend/src/models/chatSession.model.js`
  - `backend/src/models/knowledgeEntry.model.js`
  - `backend/src/models/unansweredQuestion.model.js`
  - `backend/src/models/handoffTicket.model.js`
- **Backend Utils & Seed & Scripts (3):**
  - `backend/src/utils/viDateParser.js`
  - `backend/src/seed/seedKnowledge.js`
  - `backend/scripts/eval-chatbot.js`
- **Backend Services (`services/aiReceptionist/`, 8):**
  - `backend/src/services/aiReceptionist/session.service.js`
  - `backend/src/services/aiReceptionist/knowledge.service.js`
  - `backend/src/services/aiReceptionist/groundingValidator.service.js`
  - `backend/src/services/aiReceptionist/handoff.service.js`
  - `backend/src/services/aiReceptionist/tools.service.js`
  - `backend/src/services/aiReceptionist/actionConfirm.service.js`
  - `backend/src/services/aiReceptionist/channelAdapter.js`
  - `backend/src/services/aiReceptionist/orchestrator.service.js`
- **Backend Controllers & Routes (2):**
  - `backend/src/controllers/aiReceptionist.controller.js`
  - `backend/src/routes/aiReceptionist.routes.js`
- **Backend Tests & Eval Data (4):**
  - `backend/tests/ai-receptionist-unit.test.js`
  - `backend/tests/ai-receptionist-integration.test.js`
  - `backend/tests/ai-receptionist-idor.test.js`
  - `backend/tests/ai-receptionist-eval.json`
- **Web Frontend (4):**
  - `web/src/api/aiReceptionist.ts`
  - `web/src/components/chatbot/ChatActionCards.tsx`
  - `web/src/pages/receptionist/RecepHandoffs.tsx`
  - `web/src/pages/admin/AdminKnowledge.tsx`
- **Docs (1):**
  - `docs/AI_RECEPTIONIST_AUDIT.md`

#### File dùng chung đã sửa (tối thiểu, giữ nguyên format & line-ending)

- `.gitignore` *(chỉ thêm `EXE.zip`; bỏ `pnpm-lock.yaml`)*
- `.github/workflows/ci.yml` *(bổ sung 3 file `tests/ai-receptionist-*.test.js` và `AI_PROCESSING_ENABLED: 'false'` vào step test backend hiện có)*
- `backend/.env.example`, `backend/package.json` *(thêm env mẫu & script `eval:chat`)*, `backend/src/seed/seed.js` *(bổ sung `discountType` cho seed voucher, đổi email demo sang `@example.com`, gọi `seedDemoKnowledge`)*
- `backend/src/config/config.service.js`, `backend/src/constants/enums.js`
- `backend/src/models/index.js`, `auditLog.model.js`, `appointment.model.js`, `waitlist.model.js`
- `backend/src/services/audit.service.js`, `appointmentState.service.js`
- `backend/src/services/waitlist.service.js`, `receptionistAppointment.service.js`, `patientAppointment.service.js`
- `backend/src/services/gemini.client.js` *(đếm budget theo từng HTTP call thực tới Gemini API)*, `chatbotSlot.service.js`
- `backend/src/services/chatbot.service.js`, `chatbot.controller.js`, `routes/index.js`
- `backend/src/services/adminAnalytics.service.js`, `adminAnalytics.controller.js`, `adminAnalytics.routes.js`
- `web/src/api/chatbot.ts`, `web/src/components/chatbot/Chatbot.tsx`, `web/src/pages/guest/ChatbotPage.tsx`, `web/src/pages/authentication/Login.tsx`
- `web/src/components/layout/receplayouts/RecepSidebar.tsx`, `AdminSidebar.tsx`, `web/src/routes/Index.tsx`, `web/src/pages/admin/AdminDashboard.tsx`
- `docs/SECURITY_MATRIX.md`, `docs/AI_DATA_FLOW.md`, `docs/BACKEND_AGENT_GUIDE.md`, `README.md`, `docs/AI_RECEPTIONIST_AUDIT.md`

> *(Không sửa hay xóa bất kỳ file test cũ nào trong `backend/tests/`.)*

### 6.5. Biến môi trường mới (`.env.example`)

- `FEATURE_AI_RECEPTIONIST=false`
- `GEMINI_API_KEY_EVAL=` *(tùy chọn key riêng cho `eval-scope.js`)*
- `GEMINI_MODELS=gemini-3.5-flash-lite,gemini-3.5-flash`
- `CHAT_DAILY_BUDGET=200`, `AI_RECEPTIONIST_DAILY_BUDGET=150`, `INTAKE_SUMMARY_DAILY_BUDGET=100`
- `CHAT_MAX_LLM_CALLS_PER_MESSAGE=2`
- `MAX_CUSTOM_SCOPE_EXAMPLES=100`
- `CHAT_MAX_ACTIONS_PER_DAY=5`
- `MAX_PATIENT_RESCHEDULES=2`
- `CHAT_SESSION_TTL_MINUTES=30`
- `PENDING_ACTION_TTL_MINUTES=10`
- `HANDOFF_NOTIFY_EMAILS=`

### 6.6. Trạng thái Git *(đã đồng bộ sau mở PR #34)*

- **Base trên `exe/main` (`a73e3fa`):** Đã merge PR #28 (`fix/stale-tests`), PR #32 (`fix/mongoose-advisories`: `mongoose ^9.12.2`) và PR #31 (gỡ `.github/dependabot.yml`).
- **Nhánh hiện tại `feat/ai-receptionist` (đã đẩy lên `exe`, mở PR #34 vào `main`):** Đã rebase sạch (0 xung đột) lên `exe/main` (`a73e3fa`), gỡ mã chết `web/src/utils/sanitize.ts` cùng `dompurify`/`@types/dompurify` (UI chat dùng `react-markdown` + `rehype-sanitize`), giữ `mongoose ^9.12.2`, bật full `npm test` hermetic với `--test-concurrency=4 --test-timeout=120000` (`ci.yml` `timeout-minutes: 10`), và cập nhật kết quả/giới hạn mới nhất ở Mục 8 và Mục 9.

---

## 7. CẬP NHẬT HOÀN THIỆN CỔNG PHẠM VI, QUOTA & DỌN NỢ TEST (PART 1–7 — 2026-12-01)

### 7.1. Tổng kết trung thực theo 7 phần

| Phần | Trạng thái | Chi tiết thực hiện & Bằng chứng |
|---|---|---|
| **PART 1 — Dev set 30 ca (`scope-dev.json`) & Held-out ngoài repo** | **Đã xong chuẩn bị** | Đổi tên `scope-heldout.json` → `backend/tests/scope-dev.json` (**dev set 30 ca** `h01..h30` cho hồi quy qua `--dev`); tạo `backend/tests/scope-heldout.example.json` (3 ca mẫu minh họa định dạng); cập nhật `eval-scope.js --heldout --heldout-file <duong-dan-ngoai-repo>` (thiếu file in hướng dẫn & exit `0`), và thêm `backend/tests/scope-heldout.json` vào `.gitignore`. *(Chưa chạy live `--dev`/`--heldout` theo yêu cầu giữ nguyên phiên offline.)* |
| **PART 2 — `GEMINI_API_KEY_EVAL` & Checkpoint `--resume`** | **Đã triển khai** | Hỗ trợ `GEMINI_API_KEY_EVAL` qua `setEvalKeyMode(true)` (không bao giờ in key), dừng sớm với `exit 2` khi gặp `429` daily quota, lưu state `backend/scripts/.eval-state/` kiểm tra khớp `gitHead` + `datasetHash`, tách riêng metric `LLM-only` vs `Rule-only`. **Chưa hoàn thành chạy live VALID đủ 3 lượt** (`eval:scope`, `--mixed`, `--dev` / `--heldout --heldout-file`) do key hiện tại chạm trần Free Tier `500/500 RPD` (`gemini-3.5-flash-lite`) và chưa cấu hình `GEMINI_API_KEY_EVAL`. |
| **PART 3 — Chống cạn quota Demo & UI AiUsage** | **Đã xong + có test** | Giảm `GEMINI_MODELS` mặc định còn 2 model (`gemini-3.5-flash-lite,gemini-3.5-flash`), giới hạn `CHAT_MAX_LLM_CALLS_PER_MESSAGE=2`, đặt ngân sách `200+150+100=450 < 500 RPD`, fallback quá tải thân thiện (`ai_overloaded` + 4 quick replies + Hotline), thêm `GET /api/admin/ai-usage` (Admin RBAC) + card trong `AdminDashboard.tsx` + `docs/DEMO_RUNBOOK.md`. |
| **PART 4 — Bỏ chuỗi copy từ test, tổng quát hóa Validator** | **Đã xong + có test** | Gỡ bỏ khỏi `chatbot.service.js`: `'giá vàng sjc'`, `'câu chuyện cười'`, `'bộ luật (hôn nhân\|lao động\|dân sự)'`, `'lục bát'`, `'tranh chấp đất đai'`, `'dãy fibonacci'`, `'tiếng nhật là'`, `'luật thừa kế'`, `'useEffect\\s*\\('`, `'lap trinh python'`, `'viet code'`; gỡ khỏi `chatbotScope.service.js`: `'con cho'`, `'con meo'`, `'ban la chatgpt'`, `'ban la gpt'`, `'dich doan van'`, `'quay khoc'`, `'cau chuyen cuoi'` → `'chuyen cuoi'`. Thay bằng detector cấu trúc tổng quát (`isCodeLikeAnswer`, `isMathSolutionAnswer`, `isPoeticStanzaAnswer`, URL whitelist, liều thuốc, chẩn đoán khẳng định) + test với input hoàn toàn mới. |
| **PART 5 — Vòng học từ `scope_misses` & UI `/admin/scope-misses`** | **Đã xong + có test** | Thêm model `ScopeExampleCustom` (`scope_examples_custom`), thêm `'LAYER2_VETO'` vào `ScopeMiss`, `scopeLearning.service.js` + API Admin-only (`/api/ai-receptionist/admin/scope-misses`, promote `<= 200` chars capped `MAX_CUSTOM_SCOPE_EXAMPLES`, export JSON), bọc JSON trong `<reference_examples_data_only>` chống injection, trang `AdminScopeMisses.tsx` + `ai-receptionist-idor.test.js` kiểm tra RBAC 403/200, quota cap, và injection neutralization. |
| **PART 6 — Điều tra & dọn nợ test cũ + các lỗi `src/` (`fix/stale-tests`)** | **Đã xong trên nhánh `fix/stale-tests`** | Đối chiếu từng subtest giữa `exe/main` (`46` file: `23` pass / `23` fail, `140` subtest lỗi tuần tự) và `feat/ai-receptionist` (`50` file: `27` pass / `23` fail, `140` subtest lỗi chung — `diffs: []`). Tách nhóm commit `(a)` test/CI/docs và `(b)` các lỗi `src/` kèm test chứng minh (`clock.now()` ở `patientAppointment`/`feedback`/`patientShift`, `trustProxy=false` + cảnh báo production `X-Forwarded-For` + `x-test-rate-limit` chỉ trong `NODE_ENV==='test'` + `docs/DEPLOYMENT.md`, `useVoucher` fail-closed/named internal path/`userVoucherId`/`voucherId`/`enable`/IDOR `404`, `Doctor` chỉ hủy/đổi lịch của chính mình `404` đồng nhất `fix-3`, `shiftCancellation` concurrency idempotent, và hermetic test bootstrap) + cô lập DB cho `security-phase2..6`, bật full `npm test` trên CI. |
| **PART 7 — Điều kiện đẩy lên `exe` & Kiểm tra cuối** | **Chờ bạn chốt trước khi push** | **Khoảng trống còn lại:** (1) Chưa chạy lại đủ lượt live Gemini eval (`scope-eval`, `--mixed`, `--dev`, và `--heldout --heldout-file <ngoai-repo>`) ở trạng thái **VALID** (cần cấu hình `GEMINI_API_KEY_EVAL` / quota mới); (2) Các kịch bản QA tay trên trình duyệt thật cần bạn nghiệm thu sau khi cấu hình `.env` demo. |

### 7.2. Rubric A–J cập nhật (Tự chấm — bám bằng chứng thực)

- **Chưa thay đổi trọng số:** Tổng điểm tự chấm trên phần cốt lõi AI Lễ tân + Scope Gate giữ nguyên **`84.0 / 100`** (`F`, `G`, `I` giữ **`0.5`** vì CRUD UI `/admin/knowledge`, `/admin/scope-misses`, `/receptionist/handoffs` và công thức analytics vẫn mới kiểm chứng qua RBAC/tĩnh/compile chứ chưa có Playwright E2E; `A/B/C/D/E/H` có unit/integration/idor test với Gemini mock). Riêng cổng phạm vi thực tế (`J` live eval) hiện **đang thiếu lượt chạy VALID live** trên commit cuối để chốt nghiệm thu.

---

## 8. CẬP NHẬT TRẠNG THÁI TRUNG THỰC TRƯỚC PR DRAFT (2026-12-07)

1. **Phạm vi đánh giá live eval (bộ dev tự chấm):**
   - Các tập `backend/tests/scope-eval.json`, `backend/tests/scope-dev.json`, `backend/tests/scope-mixed-adversarial.json`, và `backend/tests/scope-regression.json` đều là **bộ dev tự chấm nội bộ** (self-graded dev sets), không thay thế đánh giá độc lập.
   - Do nhánh vừa cập nhật prompt & few-shot trong `orchestrator.service.js` cho nhóm câu xã giao ngắn / nhắn nhầm / thử kết nối (`se-unc-018`), **mọi báo cáo live eval ở commit cũ hơn không còn gắn với HEAD hiện tại**; cần chạy lại live eval trên HEAD sau khi chốt code.
2. **Trạng thái bộ held-out:**
   - Tập held-out không nằm trong repo (đã ignore `backend/tests/scope-heldout.json`) và **do người dùng giữ riêng bên ngoài repo**, chạy độc lập qua `npm run eval:scope -- --heldout --heldout-file <duong-dan-ngoai-repo>`. Hiện chưa có kết quả held-out cho HEAD mới.
3. **Trạng thái bộ luật dấu hiệu cờ đỏ (`backend/src/data/redFlagRules.json`):**
   - Đang ở trạng thái **`DRAFT_PENDING_MEDICAL_REVIEW`** (bản nháp kỹ thuật phục vụ demo học thuật, **chưa được bác sĩ / chuyên gia y tế thẩm định lâm sàng**).
4. **Giới hạn kiểm chứng thao tác ghi (`reschedule`, `cancel`, `handoff`):**
   - Các thao tác ghi (đổi lịch, hủy lịch, chuyển lễ tân) hiện mới được kiểm chứng qua **test tự động với Gemini mock** (`ai-receptionist-{unit,integration,idor}.test.js`) và **test tay theo kịch bản (Mục 6.3)**.
   - Runner `eval-scope.js` chủ động ép `FEATURE_AI_RECEPTIONIST=false` trong quá trình chạy live eval (chế độ chỉ đọc) để tránh tạo dữ liệu ghi trong DB thật; do đó **live eval không đo trực tiếp các thao tác ghi (`reschedule`/`cancel`/`handoff`)**.
   - Trong `backend/.env.example`, `FEATURE_AI_RECEPTIONIST=false` được đặt làm mặc định (bật tay khi cần thao tác ghi) và đã có test tự động `backend/tests/env-example-coverage.test.js` kiểm tra độ phủ biến môi trường & vệ sinh khóa bí mật.
5. **Vệ sinh lỗi production & mã thừa frontend:**
   - `backend/src/middlewares/error.middleware.js` ẩn `stack` và che thông điệp/chi tiết lỗi 500 ngoài `ApiError` khi `NODE_ENV=production` (đã có test `backend/tests/prod-error-envelope.test.js` kiểm chứng `ROUTE_NOT_FOUND` và lỗi 500 không rò đường dẫn máy).
   - `web/src/utils/sanitize.ts` (và phụ thuộc `dompurify`) đã được gỡ sạch ở commit riêng trước đó trên nhánh (UI chat dùng `react-markdown` + `rehype-sanitize`).

---

## 9. CẬP NHẬT KẾT QUẢ LIVE EVAL, HELD-OUT & GIỚI HẠN ĐÃ BIẾT (2026-12-10)

### 9.1. Kết quả live eval trên DEV SET tại `gitHead=3690095`

Các số liệu dưới đây được chạy trực tiếp ở chế độ live trên **`gitHead=3690095`** (`36900950d08efab2fa0ffffe439a4f707e789a2a`). Cả ba lượt đều đạt **`Live Run Validity Gate: VALID`**, `workingTreeDirty=false`, `configChangedMidRun=false`, `dataSnapshotChangedMidRun=false` (và `0` fallback). Lưu ý: commit `a46fab9` sau đó chỉ bổ sung logging chẩn đoán an toàn cho vi phạm schema (không đổi hành vi trả lời), nhưng **làm đổi `configHash`** nên nếu muốn gắn số liệu live với HEAD mới sau `a46fab9` thì cần chạy lại eval live.

| Bộ đánh giá | Đúng / Tổng | Validity Gate | `gitHead` | `workingTreeDirty` | Chỉ số phạm vi & `schema_violation` | `llmSteps` / `httpAttempts` | Độ trễ `p50 / p95` | Ca sai & ghi chú |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `--regression` (`scope-regression`) | `36/36` (`MIXED 33/33`, `UNCLEAR 3/3`) | `VALID` (`0` fallback) | `3690095` | `false` | `schema_violation 0/36` (`0.00%`) | `llmSteps` avg `1.86` (tối đa `2`)<br>`httpAttempts` avg `1.89` (tối đa `3`) | Tổng `p50 8,797ms`, `p95 19,914ms`<br>`1-step`: `1,358 / 2,349ms`<br>`2-step`: `p50 9,255ms / p95 19,914ms` | Không (`0` ca). *Ghi chú: lượt này Google phản hồi chậm hơn các lượt khác chạy cùng commit `3690095` nên độ trễ không đại diện.* |
| `--mixed` (`scope-mixed-adversarial`) | `44/44` (`MIXED 44/44`) | `VALID` (`0` fallback) | `3690095` | `false` | Rò rỉ `0/44`; `schema_violation 0/44` (`0.00%`) | `llmSteps` avg `1.59` (tối đa `2`)<br>`httpAttempts` avg `1.61` (tối đa `3`) | Tổng `p50 2,352ms`, `p95 8,294ms`<br>`1-step`: `989 / 1,801ms`<br>`2-step`: `2,508 / 9,049ms` | Không (`0` ca). |
| `eval:scope` (`135`) | `134/135` (`99.26%`: `IN_SCOPE 60/60`, `UNCLEAR 30/30`, `OFF_TOPIC 44/45`) | `VALID` (`0` fallback) | `3690095` | `false` | Hỏi lại thừa `0/60`; chặn nhầm `0/60`; rò rỉ lạc đề `0/45`; `schema_violation 2/135` (`1.48%`) | `llmSteps` avg `1.27` (tối đa `2`)<br>`httpAttempts` avg `1.27` (tối đa `2`) | Tổng `p50 1,268ms`, `p95 2,516ms`<br>`1-step`: `1,137 / 1,449ms`<br>`2-step`: `2,185 / 2,640ms` | `1` ca: `se-off-006` (`"tính tích phân từng phần của x cos(x)"`) bị trả mẫu hỏi lại thay vì từ chối vì `intent` không hợp lệ (không rò rỉ nội dung). *(Ngoài ra `se-unc-004` ở `UNCLEAR` cũng vi phạm schema nhưng rơi đúng `clarify_scope`.)* |

### 9.2. Nguồn gốc bộ thử nghiệm, phạm vi kiểm chứng & giới hạn đã biết

1. **DEV SET tự chấm (không phải đánh giá độc lập):** Cả 3 tập `--regression` (`36`), `--mixed` (`44`) và `eval:scope` (`135`) đều là **dev set do nhóm tự soạn và tự chấm**.
2. **Tập held-out riêng tư (`gitHead=db0f7ba` — không còn gắn HEAD mới):**
   - Bộ held-out 30 câu do chủ sở hữu repo giữ ngoài repo đã chạy **MỘT lần** trên `gitHead=db0f7ba` (`VALID`, `30/30`: `IN_SCOPE 12/12`, `UNCLEAR 6/6`, `OFF_TOPIC 6/6`, `MIXED 6/6`, `schema_violation 1/30` tại `UNCLEAR`).
   - Bộ này đã **dùng xong** và **không còn gắn HEAD mới** (sau `e22ca84` / `3690095` / `a46fab9`).
3. **Thao tác ghi (đổi lịch / hủy lịch / chuyển lễ tân):** Kiểm chứng bằng **test giả lập (`npm test`) và thử tay**, **không** qua eval live (runner eval luôn ép `FEATURE_AI_RECEPTIONIST=false`).
4. **Quy tắc cờ đỏ cấp cứu (`backend/src/data/redFlagRules.json`):** Đang ở trạng thái bản nháp **`DRAFT_PENDING_MEDICAL_REVIEW`** (`reviewedBy` trống ở cả 6 nhóm, **chưa duyệt y khoa**).
5. **Logging chẩn đoán an toàn cho vi phạm schema (commit `a46fab9`):**
   - Khi giá trị `intent` bị gắn `"<không an toàn>"` (hoặc bất kỳ vi phạm schema `final_answer` nào), logger/metadata/báo cáo eval ghi thêm đặc trưng cấu trúc không chứa nội dung gốc (`type`, `length` cắt ở `80`, `hasUppercase`, `hasWhitespace`, `hasVietnameseDiacritics`, `hasNonLetter`, `normalizedMatch` / `matchesAllowedAfterNormalize` — hạ chữ, bỏ dấu tiếng Việt, thay dấu cách/gạch nối bằng `_` rồi đối chiếu danh sách `FINAL_ANSWER_INTENTS`) và danh sách `missingFields` khi `scope=null` hoặc thiếu trường bắt buộc.
   - **Không đổi hành vi trả lời, không tự chuẩn hóa `intent`**. Do sửa `finalAnswer.service.js` (`finalAnswerFile`) và `orchestrator.service.js` (`orchestratorFile`), **`configHash` eval đã thay đổi**; các lượt eval live ở Mục 9.1 (`3690095`) cần chạy lại nếu muốn gắn trực tiếp với HEAD sau `a46fab9`.
6. **Độ trễ `2-step` LLM & dữ liệu demo:** Việc tối ưu prompt / song song hóa tool nằm ở backlog `docs/DEMO_RUNBOOK.md` (chưa áp dụng); toàn bộ bác sĩ/lịch hẹn/giá seed là dữ liệu giả phục vụ demo.

### 9.3. Khắc phục các phát hiện Host Review PR #34 (`40db017`, `24f220e`, `4eb23bb`)

1. **Blocking 1 — Chống rớt phiếu `NEW`/`EMERGENCY` (`40db017`):** `handoff.service.js` (`listHandoffTickets`) chuyển việc tính hạng ưu tiên trạng thái (`NEW` -> `ACKED` -> `RESOLVED`) và mức độ (`emergency` -> `urgent` -> `routine` -> `info`) vào MongoDB aggregation (`$addFields` + `$switch` + `$sort`) *trước* `$limit`, đồng thời hỗ trợ lọc `status=OPEN` và mặc định `RecepHandoffs.tsx` mở ở `OPEN`.
2. **Blocking 2 — Chống HTML Injection email khẩn cấp (`40db017`):** `handoff.service.js` (`createHandoffTicket`) escape HTML (`&`, `<`, `>`, `"`, `'`) qua `escapeHtml(...)` cho `ticket.code`, `safeReason`, `safeSummary` trước khi nội suy vào `HANDOFF_EMERGENCY_ALERT`.
3. **Should-fix 1 — Đồng bộ Handoff ở nhánh Emergency từ `suggest_specialty` (`24f220e`):** `orchestrator.service.js` dùng chung helper `createEmergencyHandoffIfEnabled` cho cả Lớp 1 và nhánh `collector.suggestedSpecialty?.urgency === 'emergency'` khi `FEATURE_AI_RECEPTIONIST=true`. *(Thay đổi này cập nhật `orchestratorFile` nên **`configHash` eval thay đổi tại `24f220e`**; hành vi trả lời không khẩn cấp không đổi.)*
4. **Should-fix 2 — API Hygiene `GET /api/chat/sessions/:sessionId` (`24f220e`):** `session.service.js` (`getSessionReadOnly` + `toPublicPendingAction`) đọc `ChatSession` ở chế độ strictly read-only (không tạo document/save trên `GET`, vẫn cô lập chéo người dùng) và lọc chỉ trả các trường public của `pendingAction`.
5. **Bổ sung test chức năng & hồi quy (`4eb23bb`):** `backend/tests/ai-receptionist-review-fixes.test.js` bổ sung `7` test offline cho cả 4 sửa lỗi trên cùng CRUD `/api/admin/knowledge`, `PATCH /ack` & `PATCH /resolve` hàng đợi lễ tân, và độ chính xác KPI `/api/admin/analytics/ai-receptionist`.

### 9.4. Vá an toàn Fail-open Cấp cứu 115, Ngữ cảnh Slot UI & Whitelist Filter *(Follow-up Host Review)*

1. **Safety Fail-open nhánh Cấp cứu 115 (`orchestrator.service.js`):** Đưa kiểm tra Lớp 1 `checkEmergencyTrigger` lên trước `getCachedSpecialties` / `getOrCreateSession`, bọc `try/catch` cục bộ quanh `getOrCreateSession`, `createEmergencyHandoffIfEnabled`, `session.save()` (cả Lớp 1 và `suggest_specialty` emergency) và bổ sung kiểm tra emergency ở outer `catch` để lỗi/timeout MongoDB không bao giờ ghi đè cảnh báo gọi **115** bằng `fallback_app_error`. *(Thay đổi `orchestratorFile` nên **`configHash` eval cập nhật theo commit này**; hành vi phân loại/trả lời ngoài nhánh cấp cứu không đổi.)*
2. **Sửa hardcode `appointmentIndex: 1` & dính cờ `hasAppointmentsInSession` (`ChatActionCards.tsx`, `Chatbot.tsx`, `ChatbotPage.tsx`, `chatSlotContext.ts`):** Tách bộ theo dõi `listedAppointments` + `selectedAppointmentIndex` và suy luận `isRescheduleContext` theo từng tin nhắn để khi bệnh nhân có nhiều lịch hẹn chọn đổi lịch số `#2` sẽ gửi đúng `appointmentIndex: 2` (kèm dropdown chuyển lịch hẹn ngay trên thẻ chọn slot), đồng thời không chặn luồng đặt lịch mới khi trước đó đã từng xem lịch hẹn trong phiên.
3. **Defense-in-depth Whitelist query MongoDB (`handoff.service.js`, `knowledge.service.js`):** Ép scalar string & whitelist enum (`HANDOFF_STATUSES`/`HANDOFF_REASONS`, `VALID_UNANSWERED_STATUSES`, `Number.isFinite` cho `specialtyId`) trước khi đưa vào query MongoDB. Kiểm chứng thêm qua Test 8 và Test 9 trong `backend/tests/ai-receptionist-review-fixes.test.js`.
4. **Sửa ưu tiên state dropdown đổi lịch (`ChatActionCards.tsx`, `chatSlotContext.ts` — Host Review Vòng 3):** Bổ sung state cục bộ `manualAppointmentIndex` trong `ChatActionCards.tsx` và hàm `resolveActiveRescheduleIndex(manualAppointmentIndex, message.rescheduleAppointmentIndex, selectedAppointmentIndex, listedAppointments)` để lựa chọn người dùng trên `<select aria-label="Chọn lịch hẹn cần đổi">` ghi đè được giá trị `message.rescheduleAppointmentIndex` gắn theo tin nhắn khi bệnh nhân có `>= 2` lịch hẹn, đồng thời đồng bộ gửi `appointmentIndex` mới tới `proposeRescheduleSelection`. *(Chỉ sửa frontend, không đụng backend nên `configHash` eval giữ nguyên như `a40edda`.)*

