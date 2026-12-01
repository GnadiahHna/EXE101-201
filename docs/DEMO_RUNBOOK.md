# DEMO RUNBOOK — AI Lễ tân 24/7 & Chatbot Điều hướng

Tài liệu vận hành cho buổi demo trực tiếp nhằm tránh cạn quota Free Tier của Google Gemini và xử lý sự cố nếu API quá tải giữa chừng.

---

## 1. Tính nhanh số lượt gọi Gemini API & Ngân sách mặc định

- **Chuỗi model mặc định (`.env.example`):**
  - `GEMINI_MODELS=gemini-3.5-flash-lite,gemini-3.5-flash`
  - Lý do rút gọn còn 2 model: các model `2.5` / `2.0` trả `404` (retired), trong khi trên Free Tier `gemini-3.5-flash-lite` có **500 RPD** còn `gemini-3.5-flash` / `3.8-flash` / `3-flash-preview` chỉ có **20 RPD**. Thử 6 model khi gặp `429` vừa chậm vừa đốt sạch hạn mức của mọi model dự phòng.
- **Số lệnh gọi trên mỗi tin nhắn (`CHAT_MAX_LLM_CALLS_PER_MESSAGE=2`):**
  - **Luồng không tốn LLM (`0` calls):** Cấp cứu (`115`), chào hỏi/cảm ơn (`hi`, `cảm ơn`), câu mơ hồ ngắn (`ok`, `...`), kiểm tra/hướng dẫn đổi/hủy lịch khi chưa đăng nhập hoặc khi `FEATURE_AI_RECEPTIONIST=false`, hỏi đáp vận hành lấy từ MongoDB (giá khám, giờ mở cửa, địa chỉ/đỗ xe, voucher, danh sách chuyên khoa).
  - **Chatbot phân luồng (`chatbot.service.js`):** Tối đa **1 call/tin** (khi cần Layer 2), hoặc tối đa **2 calls** nếu model 1 fail sang model 2.
  - **AI Lễ tân Tool Calling (`orchestrator.service.js`):** Tối đa **`CHAT_MAX_LLM_CALLS_PER_MESSAGE = 2` calls/tin** (ví dụ: bước 1 chọn tool + bước 2 tổng hợp phản hồi).
- **Tổng ngân sách an toàn cho ngày demo:**
  - `CHAT_DAILY_BUDGET=200` + `AI_RECEPTIONIST_DAILY_BUDGET=150` + `INTAKE_SUMMARY_DAILY_BUDGET=100` = **450 lượt/ngày** (`< 500 RPD` Free Tier của `gemini-3.5-flash-lite`, chừa biên 50 lượt tránh 429).
  - Runner eval bắt buộc dùng **`GEMINI_API_KEY_EVAL`** (project riêng), không bao giờ dùng chung key demo vào ngày thuyết trình.

---

## 2. Danh sách kiểm tra TRƯỚC giờ Demo (Pre-Demo Checklist)

1. **KHÔNG chạy `npm run eval:scope` / `eval:chat` trong ngày demo** bằng `GEMINI_API_KEY` chính (chỉ chạy bằng `GEMINI_API_KEY_EVAL` tách riêng từ hôm trước).
2. **Kiểm tra quota & usage hôm nay:**
   - Mở trang `/admin/dashboard` (hoặc gọi `GET /api/admin/ai-usage` bằng JWT Admin) để xác nhận số lượt `triage`, `receptionist`, `intake_summary` đều còn thấp (`< 20%`).
   - Đảm bảo `AiUsage` ngày hôm nay chưa chạm trần; đồng thời mở `/admin/scope-misses` rà xem có tin mẫu thử nào cần bỏ qua/gắn nhãn không.
3. **Bật cờ & nạp dữ liệu seed mẫu:**
   - Đặt `FEATURE_AI_RECEPTIONIST=true`, `AI_PROCESSING_ENABLED=true`, `DEMO_MODE=true` trong `backend/.env`.
   - Chạy `cd backend && npm run seed` để đảm bảo có `Specialty`, `DoctorShift` tuần hiện tại/thứ Sáu chiều, 26+ mục `KnowledgeEntry` và tài khoản mẫu (`patient.demo01@example.com`, `admin`, `receptionist`).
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

> Chi tiết cấu hình Nginx mẫu, danh sách biến môi trường liên quan và checklist go-live xem tại [`docs/DEPLOYMENT.md`](file:///c:/Code/FA26/SDN302/ClinicBooking/docs/DEPLOYMENT.md).

