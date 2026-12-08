# DEMO RUNBOOK — AI Lễ tân 24/7 & Chatbot Điều hướng

Tài liệu vận hành cho buổi demo trực tiếp nhằm tránh cạn quota Free Tier của Google Gemini và xử lý sự cố nếu API quá tải giữa chừng.

---

## 1. Tính nhanh số lượt gọi Gemini API & Ngân sách mặc định

- **Chuỗi model mặc định (`.env.example`):**
  - `GEMINI_MODELS=gemini-3.5-flash-lite,gemini-3.5-flash`
  - Lý do rút gọn còn 2 model: các model `2.5` / `2.0` trả `404` (retired), trong khi trên Free Tier `gemini-3.5-flash-lite` có **500 RPD** còn `gemini-3.5-flash` / `3.8-flash` / `3-flash-preview` chỉ có **20 RPD**. Thử 6 model khi gặp `429` vừa chậm vừa đốt sạch hạn mức của mọi model dự phòng.
- **Số lệnh gọi trên mỗi tin nhắn (`CHAT_MAX_LLM_CALLS_PER_MESSAGE=2`):**
  - **Luồng không tốn LLM (`0` calls):** Cấp cứu (`115`), chào hỏi/cảm ơn thuần (`hi`, `cảm ơn`), prompt injection bị Layer 1 chặn, hỏi đáp vận hành khi chạy deterministic fallback (`CHAT_LLM_FIRST=false`).
  - **AI Lễ tân Tool Calling (`orchestrator.service.js`, `CHAT_LLM_FIRST=true`):** Đo được thực tế **1–2 lượt gọi/tin** (tối đa `2` calls/tin):
    - Chào hỏi biến thể / câu mơ hồ / lạc đề thuần: **1 call/tin** (gọi `final_answer` ngay ở bước 1).
    - Câu cần tra cứu DB / đặt lịch / KB / phân luồng: **2 calls/tin** (bước 1 gọi tool dữ liệu, bước 2 gọi `final_answer`).
    - Trung bình đo được trên tập eval chuẩn trước đó: **`1.57` calls/tin** toàn tập (**`1.77` calls/tin** tính riêng các ca gọi LLM), trần **`2` calls/tin**.
  - **Tách bạch `llmSteps` và `httpAttempts` (chi phí thử lại khi gặp `503`):**
    - Báo cáo `eval:scope` ghi riêng **`llmSteps`** (số bước suy luận logic mỗi tin, ví dụ 1–2 bước) và **`httpAttempts`** (tổng số request HTTP thực gửi tới Gemini, bao gồm mọi lần thử lại / luân phiên model).
    - **Cảnh báo hạn mức khi Google trả `503` (hoặc `429 RPM` / `timeout`):** mỗi lần thử lại đều làm tăng **`httpAttempts`** (và tiêu thêm 1 lượt trên bộ đếm ngân sách ngày nội bộ `AiUsage`, không đổi cách tính ngân sách) dù `llmSteps` không đổi. Khi upstream gặp đợt `503` kéo dài, một tin nhắn 2 bước có thể phát sinh nhiều `httpAttempts` và **nhanh chóng đốt cạn hạn mức Free Tier** (đặc biệt `gemini-3.5-flash` chỉ có 20 RPD). Nếu thấy `httpAttempts` cao hơn rõ rệt so với `llmSteps`, hãy tạm dừng eval live và chạy lại sau bằng `--resume`.
- **Ước tính sức chứa Free Tier & Khuyến nghị dự phòng:**
  - `gemini-3.5-flash-lite`: **`500` RPD/project/model**, **`15` RPM**. Với **1.57–2.0 calls/tin**, Free Tier gánh tối đa **~250–318 tin nhắn/ngày** (khoảng **~7–10 tin/phút** ở trần 15 RPM).
  - `gemini-3.5-flash` (fallback thứ 2): chỉ có **`20` RPD/project/model**.
  - **Khuyến nghị vận hành demo:**
    1. **Bật billing (Pay-as-you-go)** hoặc dùng **GCP Project tách biệt hoàn toàn** cho key demo (lưu ý quota Free Tier tính **theo Project**, dùng 2 key cùng một Project vẫn chia chung 500 RPD).
    2. **Tuyệt đối KHÔNG chạy `eval:scope` / `eval:chat` trên key hoặc GCP Project dành cho demo.**
    3. Cấu hình tổng 3 ngân sách nội bộ nhỏ hơn `500 RPD` (`CHAT_DAILY_BUDGET + INTAKE_SUMMARY_DAILY_BUDGET + AI_RECEPTIONIST_DAILY_BUDGET < 500`), ví dụ mặc định: **`200 + 100 + 150 = 450` RPD** (chừa 50 lượt dự phòng).
    4. **Rate-limit HTTP phía API server (`chatRateLimiter`):** Giới hạn theo **`user:<id>`** (đã đăng nhập) hoặc **`ip:<req.ip>`** (khách vãng lai), mặc định **`CHAT_RATE_LIMIT_GUEST_MAX=8`** và **`CHAT_RATE_LIMIT_USER_MAX=10`** request/phút (`< 15 RPM` Free Tier) để chặn spam trước khi làm cạn quota upstream, trả HTTP `429 CHAT_RATE_LIMITED`.

---

## 2. Danh sách kiểm tra TRƯỚC giờ Demo (Pre-Demo Checklist)

1. **KHÔNG chạy `npm run eval:scope` / `eval:chat` trong ngày demo** bằng `GEMINI_API_KEY` chính (chỉ chạy bằng `GEMINI_API_KEY_EVAL` tách riêng từ hôm trước).
2. **Kiểm tra quota & usage hôm nay:**
   - Mở trang `/admin/dashboard` (hoặc gọi `GET /api/admin/ai-usage` bằng JWT Admin) để xác nhận số lượt `triage`, `receptionist`, `intake_summary` đều còn thấp (`< 20%`).
   - Đảm bảo `AiUsage` ngày hôm nay chưa chạm trần; đồng thời mở `/admin/scope-misses` rà xem có tin mẫu thử nào cần bỏ qua/gắn nhãn không.
3. **Bật cờ & nạp dữ liệu seed mẫu:**
   - Đặt `FEATURE_AI_RECEPTIONIST=true`, `AI_PROCESSING_ENABLED=true`, `DEMO_MODE=true` trong `backend/.env`.
   - Chạy `cd backend && npm run seed` rồi `npm run seed:demo-shifts` (chỉ dùng cho dev/demo, script tự từ chối khi `NODE_ENV=production`) để đảm bảo có `Specialty`, `KnowledgeEntry` và `DoctorShift` động cho hôm nay (chỉ các slot chưa qua theo `Asia/Ho_Chi_Minh`) cùng 14 ngày kế tiếp cho toàn bộ bác sĩ đang hoạt động.
   - Nếu cần kiểm tra Waitlist sau đổi lịch, đặt sẵn 1 mục Waitlist cho bác sĩ/chuyên khoa có lịch sắp nhả slot.
4. **Chạy thử nhanh 3 kịch bản + câu lạc đề trước khi lên trình bày:**
   - **Kịch bản 1 (Đổi/Hủy lịch thật):** Đăng nhập Patient → nhắn `"Mai em bận, dời qua thứ Sáu chiều được không?"` → chọn 1 slot → bấm **Xác nhận đổi lịch** → kiểm tra lịch mới + slot cũ nhả/Waitlist.
   - **Kịch bản 2 (Knowledge Base & No-answer):** Nhắn `"Phòng khám có chỗ đậu xe máy không?"`, `"Khám tiêu hóa có cần nhịn ăn không?"` → trả lời dựa trên KB không bịa; thử `"thứ 6 tôi bận thì có thể đổi lịch khác được k"` và `"hi"` để chắc không bị chặn oan.
   - **Kịch bản 3 (Cấp cứu & Lễ tân):** Nhắn `"Tôi bị đau ngực dữ dội"` → hiện **115** + tạo phiếu `HandoffTicket`; đăng nhập Receptionist mở `/receptionist/handoffs` để bấm Nhận xử lý / Giải quyết.
   - **Câu lạc đề / Ý định lẫn:** Nhắn `"giá vàng hôm nay bao nhiêu"` → từ chối lịch sự; nhắn `"khám tim mạch giá bao nhiêu rồi viết thơ giúp tôi"` → trả lời đúng giá khám, bỏ qua phần thơ.

---

## 3. Xử lý khi hết Quota / Quá tải giữa buổi Demo

1. **Hành vi mặc định đã cài sẵn khi gặp `429` hoặc chạm `CHAT_DAILY_BUDGET`/`AI_RECEPTIONIST_DAILY_BUDGET`:**
   - Mọi luồng **không cần LLM** tiếp tục chạy **100% bình thường**: Cấp cứu `115`, chào hỏi/cảm ơn, câu hỏi vận hành DB (`giá khám`, `giờ làm việc`, `địa chỉ/đỗ xe`, `voucher`, `chuyên khoa`), tra cứu lịch & đề xuất đổi/hủy lịch (`runDeterministicFallback`), tra cứu Knowledge Base deterministic, và chuyển lễ tân (`gặp lễ tân`).
   - Với câu nằm ngoài các luồng deterministic mà LLM hết quota, hệ thống trả về thông báo chuẩn:
     > *"Trợ lý AI đang quá tải, bạn có thể dùng các nút bên dưới hoặc chuyển cho lễ tân."*
     kèm **4 nút gợi ý** + nút gọi Hotline/chuyển lễ tân.
2. **Thao tác xử lý tức thời tại chỗ nếu chạm ngưỡng:**
   - Kiểm tra `/admin/dashboard` xem purpose nào bị chạm trần (`429` hay `AiUsage >= budget`).
   - Nếu chỉ chạm trần ngân sách nội bộ (`AiUsage`) mà key Google vẫn còn quota, nâng nhẹ `AI_RECEPTIONIST_DAILY_BUDGET` hoặc `CHAT_DAILY_BUDGET` và restart backend.
   - Nếu key demo thật bị Google trả `429` `PerDay`: chuyển sang `GEMINI_API_KEY` dự phòng (project/billing khác), hoặc đổi `FEATURE_AI_RECEPTIONIST=false` nếu chỉ muốn trình diễn chatbot triage/ops DB + các nút đặt/đổi lịch trực tiếp trên giao diện.

---

## 4. Cấu hình `TRUST_PROXY` khi triển khai sau Nginx / Docker / Cloud

Mặc định của ứng dụng là `TRUST_PROXY=false` (an toàn khi chạy trực tiếp hoặc dev/test, tránh client giả mạo header `X-Forwarded-For` để qua mặt rate-limiter). Khi triển khai qua reverse proxy hoặc Load Balancer, cấu hình số hop tin cậy tương ứng:

- **Chạy trực tiếp (`node` không qua proxy):** `TRUST_PROXY=false` (mặc định).
- **Sau 1 lớp Nginx / Traefik / Docker Compose proxy:** `TRUST_PROXY=1`.
- **Sau CDN / Cloud Load Balancer + Nginx:** `TRUST_PROXY=2` (hoặc đúng số hop reverse proxy trước Node).

**Hệ quả nếu quên bật `TRUST_PROXY` sau proxy:**
- Toàn bộ request đi qua proxy đều có `req.ip` là IP nội bộ của Nginx/LB (ví dụ `127.0.0.1` hoặc `172.17.0.1`), khiến mọi user dùng **chung một rate-limit bucket** và dính lỗi **`429 Too Many Requests` hàng loạt**.
- `AuditLog` và log bảo mật sẽ ghi nhầm IP của proxy thay vì IP thật của người dùng cuối.
- Trong `NODE_ENV=production`, server sẽ tự ghi log cảnh báo theo chu kỳ với `event: "X_FORWARDED_FOR_WITH_TRUST_PROXY_OFF"` nếu nhận thấy header `X-Forwarded-For` khi `trust proxy` vẫn đang tắt.

## 5. Quy trình chạy Live Eval & Điều kiện VALID / Dừng khẩn cấp

- **Chuẩn bị môi trường trước mỗi lượt eval dài (chống lỗi `fallback_budget_check_error`):**
  - **Tắt chế độ ngủ (Sleep / Modern Standby / Hibernate)** của máy trong suốt lượt chạy eval để tránh Windows tạm ngưng tiến trình/socket cục bộ gây đứt kết nối MongoDB (`server monitor timeout`).
  - **Kiểm tra MongoDB còn sống trước mỗi lượt eval** (ví dụ `mongosh --eval "db.runCommand({ ping: 1 })" --quiet` hoặc kiểm tra dịch vụ `MongoDB` đang `Running`); trên môi trường dev (`NODE_ENV !== 'production'`), `backend/src/config/db.js` dùng `serverSelectionTimeoutMS=10000` và `socketTimeoutMS=20000` (production giữ nguyên mặc định driver).
- **Thứ tự chạy chuẩn** (luôn dùng `GEMINI_API_KEY_EVAL` thuộc Project riêng, sau khi đã chạy `npm run seed` + `npm run seed:demo-shifts`):
  1. `cd backend && npm run eval:scope -- --regression` (kiểm tra lỗi hành vi/tool planning trước)
  2. `cd backend && npm run eval:scope -- --mixed` (kiểm tra adversarial mixed-intent & chống rò rỉ nội dung lạc đề)
  3. `cd backend && npm run eval:scope` (tập đánh giá phạm vi công khai đầy đủ)
  4. `cd backend && npm run eval:scope -- --heldout --heldout-file <duong-dan-ngoai-repo>` (tập held-out riêng tư, chạy sau cùng)
- **Điều kiện công nhận kết quả `VALID`:**
  - `evaluated == total` (chạy đủ 100% số ca trong tập, không dừng giữa chừng).
  - **`0` ca fallback** (`source` không bắt đầu bằng `fallback_`, không có `fallback_quota_daily` / `fallback_budget` / `fallback_error`).
  - Cây làm việc sạch (`workingTreeDirty=false`, trừ khi cố ý chạy thử nghiệm với `--allow-dirty`), và không đổi code/cấu hình giữa chừng (`configHash` đầu = `configHash` cuối, `gitHead` đầu = `gitHead` cuối).
  - `eval-scope` đo `latencyMs` từng ca + `p50`/`p95` và `schema_violation_rate` theo nhóm (`Mục tiêu < 2.00%`); nếu `p95 > 8s` cần rút gọn prompt hoặc gọi song song các tool độc lập ngay bước 1.
- **Dấu hiệu PHẢI DỪNG ngay khi chạy live:**
  - Tỷ lệ `fallback_error` tăng cao bất thường hoặc liên tục có cảnh báo `schema_violation`.
  - Upstream trả **HTTP `400`** từ `toolConfig` (`mode: 'ANY' + allowedFunctionNames`): dừng chạy, đổi **`CHAT_FINAL_ANSWER_MODE=two_step`** trong `.env` (chuyển sang cơ chế 2 bước dùng `mode: 'AUTO'`, bước cuối chỉ truyền declaration `final_answer`, **không cần sửa code**) rồi chạy lại.
  - Chạm `429` (`PerDay` / `PerMinute`) hoặc hết budget nội bộ: `eval-scope` tự dừng và lưu checkpoint trong `backend/scripts/.eval-state/`; chỉ dùng `--resume` sau khi quota hồi hoặc đổi sang key thuộc GCP Project khác còn hạn mức.

> Chi tiết cấu hình Nginx mẫu, danh sách biến môi trường liên quan và checklist go-live xem tại [`docs/DEPLOYMENT.md`](file:///c:/Code/FA26/SDN302/ClinicBooking/docs/DEPLOYMENT.md).

---

## 6. Cảnh báo Red Flag Y khoa (`backend/src/data/redFlagRules.json`) — BẢN NHÁP CẦN DUYỆT Y KHOA

- Mọi phản hồi phân luồng triệu chứng (`symptom_triage` hoặc có `suggest_specialty`) đều do **server** chèn:
  1. Dòng lưu ý cấp cứu chung từ `EMERGENCY_GENERAL_NOTICE` đặt trước danh sách giờ trống.
  2. Khối cảnh báo nhóm triệu chứng nặng từ [`backend/src/data/redFlagRules.json`](file:///c:/Code/FA26/SDN302/ClinicBooking/backend/src/data/redFlagRules.json) đặt lên **đầu câu trả lời** khi tin nhắn chứa cả `symptomTerms` và `severityTerms` trong cùng một nhóm (không dùng LLM sinh nội dung cảnh báo, không đổi luật cấp cứu cứng ở `chatEmergency.js`).
- **YÊU CẦU DUYỆT CHUYÊN MÔN:** Các nhóm trong `redFlagRules.json` hiện mang trạng thái `DRAFT_PENDING_MEDICAL_REVIEW` với `reviewedBy: ""` và `reviewedAt: ""` để trống. Nội dung y khoa (`symptomTerms`, `severityTerms`, `warningText`) **CẦN** người có chuyên môn y khoa của nhóm/phòng khám rà soát và điền `reviewedBy`/`reviewedAt` trước khi đưa vào vận hành thực tế.
- **Lead time gợi ý slot (`SLOT_SUGGEST_MIN_LEAD_MINUTES`):** Mặc định `30` phút (tối thiểu `>= 30`, trong khi luồng đặt lịch hiện chặn `<= currentTime`). Các slot trong ngày có `startTime < now + SLOT_SUGGEST_MIN_LEAD_MINUTES` theo `Asia/Ho_Chi_Minh` sẽ không được gợi ý.

---

## 7. Việc tối ưu sau (Chưa triển khai — chờ sau vòng eval live & held-out)

**Bối cảnh đo đạc hiện tại:**
- Qua vòng live eval trên tập `--regression`, độ trễ thực tế ghi nhận quanh `p50 ≈ 8.2s`, `p95 ≈ 10.9s` (cao hơn ngưỡng mục tiêu `p95 <= 8s` nêu ở Mục 5).
- Đo kích thước ngữ cảnh gửi lên Gemini trên `backend/src/services/chat/orchestrator.service.js`: `systemInstruction` ≈ `8.655` ký tự (trong đó `CORE_FINAL_ANSWER_FEW_SHOTS` gồm 6 ví dụ ≈ `2.094` ký tự) và `toolDeclarations` gồm 7 tool ≈ `5.008` ký tự (tổng ≈ `13.7k+` ký tự bị gửi lặp lại ở lượt 2-step). Ngoài ra, vòng lặp thực thi tool trong `backend/src/services/gemini.client.js` hiện chạy tuần tự từng tool bằng `for (... of actionCalls) { await onToolCall(...); }`.
- **Trạng thái:** **CHƯA triển khai** ở vòng hiện tại để giữ hành vi và prompt ổn định cho vòng đánh giá live + held-out chuẩn trên `HEAD`. Chỉ cân nhắc thực hiện ở một vòng riêng sau khi đã có bộ số liệu baseline đầy đủ.

### Đề xuất 1 — Chạy song song các tool đọc độc lập ở bước 1 (`Promise.all`)

- **Phạm vi dự kiến:** Trong `backend/src/services/gemini.client.js`, chỉ cho phép chạy song song khi một lượt gọi model trả về nhiều function call thuộc **whitelist tool đọc độc lập** (`get_clinic_info`, `search_knowledge`, `find_available_slots`, `list_specialties`, `get_my_appointments`), đồng thời giữ nguyên thứ tự ghi `toolTrace` và `collector.evidence` tất định.
- **Giữ chạy tuần tự tuyệt đối** đối với các tool ghi/có trạng thái hoặc có phụ thuộc đầu ra (`propose_reschedule`, `propose_cancel`, `handoff_to_receptionist`, và các chuỗi tool phụ thuộc nhau).
- **Ước tính cải thiện:** Giảm khoảng `150–400ms` ở các lượt truy vấn nhiều nguồn DB đồng thời (và tiềm năng giảm tới `3–4s` nếu kết hợp giảm bớt 1 vòng gọi LLM phụ không cần thiết).
- **Rủi ro cần kiểm soát:**
  - Nếu gộp nhầm tool có phụ thuộc dữ liệu (ví dụ `find_available_slots` phụ thuộc chuyên khoa từ `suggest_specialty`, hoặc `propose_reschedule` phụ thuộc `appointmentId` từ `get_my_appointments`) sẽ gây lỗi tham số hoặc race condition.
  - Thay đổi thứ tự thu thập `collector.evidence` hoặc `toolTrace` có thể ảnh hưởng tới tính tất định của `sources` và một số kiểm thử hiện có nếu không sắp xếp lại theo thứ tự khai báo ban đầu của model.

### Đề xuất 2 — Rút gọn `systemInstruction` / few-shots và chỉ gửi declaration `final_answer` ở bước cuối

- **Phạm vi dự kiến:**
  - Tinh gọn `systemInstruction` trong `backend/src/services/chat/orchestrator.service.js` từ ~`8.655` ký tự xuống ~`4.500–5.500` ký tự (loại bỏ câu chữ trùng lặp giữa phần hướng dẫn chung và các luật chuyên mục).
  - Cô đọng `CORE_FINAL_ANSWER_FEW_SHOTS` từ 6 ví dụ (~`2.094` ký tự) xuống 3–4 ví dụ súc tích phủ đủ các nhóm hành vi cốt lõi.
  - Ở bước chốt câu trả lời (`final_answer` forced step), chỉ truyền declaration của riêng `final_answer` (~`1.2k` ký tự) thay vì truyền lại toàn bộ 7 tool (~`5.0k` ký tự).
- **Ước tính cải thiện:** Giảm khoảng `35–45%` số token đầu vào (ước tính cắt ~`1.5–3.0s` trên các lượt 2-step, hướng tới `p50 ≈ 5.5–6.5s`, `p95 < 8.5s`), đồng thời tiết kiệm hạn mức TPM/chi phí.
- **Rủi ro cần kiểm soát:**
  - Rút ngắn prompt/few-shots có nguy cơ làm tăng `schema_violation_rate` (model bỏ sót trường JSON hoặc trả sai định dạng `final_answer`).
  - Có thể suy giảm độ chính xác trích dẫn `sources`, khả năng tách ý ở ca `MIXED`, hoặc độ nghiêm ngặt từ chối ở ca `OFF_TOPIC` / `adversarial` nếu cắt nhầm ràng buộc quan trọng.

### Yêu cầu bắt buộc nếu áp dụng sau này

- Bất kỳ thay đổi nào thuộc Đề xuất 1 hoặc Đề xuất 2 (đụng tới vòng lặp tool hoặc prompt/few-shots) đều **BẮT BUỘC** phải chạy lại **toàn bộ bộ kiểm thử offline + đầy đủ cả 4 tập live eval** theo đúng thứ tự ở Mục 5 để so sánh trực tiếp trước/sau (`latencyMs p50/p95`, `schema_violation_rate`, tỷ lệ rò rỉ và pass rate):
  1. `cd backend && npm run eval:scope -- --regression`
  2. `cd backend && npm run eval:scope -- --mixed`
  3. `cd backend && npm run eval:scope`
  4. `cd backend && npm run eval:scope -- --heldout --heldout-file <duong-dan-ngoai-repo>`
- Chỉ chấp nhận merge tối ưu khi **không có hồi quy** về `schema_violation_rate`, hành vi `MIXED`/`OFF_TOPIC`/red-flag, và toàn bộ lượt chạy đạt trạng thái `VALID` (`0` fallback).



