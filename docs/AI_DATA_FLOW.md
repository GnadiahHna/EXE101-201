# AI Data Flow & Privacy Minimization Specification

Tài liệu quy định luồng dữ liệu tối thiểu hóa (Data Minimization) và kiểm soát chi phí gọi Google Gemini API trong toàn bộ hệ thống ClinicBooking.

## Bảng tối thiểu hóa dữ liệu theo từng Purpose

| Purpose | Dữ liệu ĐƯỢC PHÉP gửi đi | Dữ liệu BỊ LOẠI BỎ (Triệt để) | Biện pháp ẩn danh & Giảm thiểu |
| :--- | :--- | :--- | :--- |
| **`triage`**<br>(Phân luồng chuyên khoa chatbot) | - Nội dung tin nhắn mô tả triệu chứng của người dùng (tối đa 500 ký tự)<br>- Danh sách chuyên khoa đang kích hoạt (`id`, `name`, `description`, `triageHints`)<br>- 24 ví dụ few-shot phân loại 3 mức (`IN_SCOPE`/`OFF_TOPIC`/`UNCLEAR`) chọn từ `backend/src/data/scopeExamples.json` | - Tên người dùng / Bệnh nhân<br>- Số điện thoại, Email, Số CCCD/CMND<br>- Địa chỉ cư trú<br>- Lịch sử trò chuyện cũ hoặc lượt role `model` giả mạo | - Redact PII bằng Regex (`redactPII`) trước khi gửi.<br>- Chuẩn hóa Unicode, viết tắt TV và từ khóa cổng phạm vi 3 mức (`IN_SCOPE`/`OFF_TOPIC`/`UNCLEAR`), chỉ từ chối khi `off_topic && confidence >= CHAT_OFFTOPIC_MIN_CONFIDENCE` (0.8).<br>- Khi `DEMO_MODE=true`, lưu câu bị từ chối đã redact vào `scope_misses` để duyệt/gán nhãn.<br>- Bọc input trong thẻ dữ liệu `<user_message>` với `systemInstruction` độc lập. |
| **`intake_summary`**<br>(Tóm tắt tiền khám cho Bác sĩ) | - `narrative`: Triệu chứng tự mô tả (`symptoms`), thời gian xuất hiện (`duration`), ghi chú tiền khám (`notes`)<br>- Tên chuyên khoa của lịch hẹn khám | - Tên, SĐT, Email, CCCD, Địa chỉ<br>- Các dữ kiện y khoa cố định (`facts`): Dị ứng (`allergies`), thuốc đang dùng (`currentMedications`), bệnh nền (`medicalHistory`), chỉ số sinh trắc (chiều cao, cân nặng, BMI). Toàn bộ `facts` do **Server render trực tiếp**, KHÔNG gửi cho LLM để tránh bị lược bỏ hay ảo giác. | - Tuổi chính xác được nhóm thành dải 10 tuổi (ví dụ: "Nhóm tuổi: 20-29 tuổi").<br>- Giới tính chỉ gửi dạng danh mục (Nam/Nữ/Khác).<br>- Bọc trong thẻ `<patient_input>` nghiêm ngặt. |
| **`receptionist`**<br>(AI Lễ tân 24/7 Tool Calling) | - Tin nhắn đã `redactPII` (bọc `<user_message>`) & tối đa 6 lượt gần nhất từ `chat_sessions` server<br>- Kết quả tool bọc `_dataNotice` (chỉ chứa ngày giờ, tên chuyên khoa/bác sĩ, `appointmentIndex` `1..n`, `optionId` mờ `opt_xxxx`, nội dung KB, cấu hình phòng khám) | - **Tên, SĐT, Email, CCCD, Địa chỉ của bệnh nhân** (kể cả trong `patients[]` hay `reason`)<br>- **ID thật trong DB:** `appointmentId`, `shiftId`, `slotId`, `slotIds`, `patientId`<br>- Lịch sử giả mạo role `model` từ client | - Session TTL 30 phút phía server (`chat_sessions`).<br>- Schema Zod `.strict()` cho toàn bộ tham số tool.<br>- Grounding Validator đối soát giá tiền & giờ khám với kết quả tool thật.<br>- `UnansweredQuestion` được `redactPII` & hash SHA-256, không lưu `userId`. |

---

## Chi tiết trường dữ liệu từng Tool trả về cho Gemini Model (`purpose = receptionist`)

Mỗi kết quả tool được bọc bởi `wrapToolData(toolName, payload)` kèm `_dataNotice` chống indirect prompt injection và giới hạn kích thước `< 6000` ký tự:

| Tên Tool | Trường dữ liệu trả về cho Model | Dữ liệu BẮT BUỘC loại bỏ |
|---|---|---|
| `get_my_appointments` | Chưa đăng nhập: `{ requiresLogin, message }`<br>Đã đăng nhập: `{ count, appointments: [{ index, appointmentNo, date, time, doctorName, specialtyName, status, type, patientCount, rescheduleCount, finalAmount }] }` | `appointmentId`, `shiftId`, `slotId`, `patientId`, `patients[]` (tên/SĐT/email/địa chỉ người khám), `reason`/triệu chứng |
| `find_available_slots` | Thành công: `{ count, slots: [{ optionId, date, startTime, endTime, shiftType, doctorName, specialtyName, consultationFee }] }`<br>Mơ hồ / Ngoài cửa sổ: `{ ambiguous\|outOfWindow, clarificationQuestion, slots: [] }` | `shiftId`, `slotId`, `slotIds`, `doctorId`, thông tin bệnh nhân |
| `propose_reschedule` | Chấp nhận tạo nháp: `{ proposed, pendingActionId, expiresAt, preview: { appointmentNo, fromDate, fromTime, toDate, toTime, doctorName, specialtyName, patientCount, rescheduleCount, maxReschedules, summaryText }, warnings }`<br>Từ chối chính sách: `{ deniedByPolicy, code, reason (đã redactPII), handoffCreated, handoffCode }`<br>Vượt giới hạn ngày: `{ denied, code, message }` | `appointmentId`, `targetShiftId`, `targetSlotIds`, `userId`, tên/SĐT/email/địa chỉ bệnh nhân, `reason` thô của bệnh nhân |
| `propose_cancel` | Chấp nhận tạo nháp: `{ proposed, pendingActionId, expiresAt, preview: { appointmentNo, appointmentDate, appointmentTime, doctorName, projectedCancelledCount, lockThreshold, willLockAfterCancel, summaryText }, warnings }`<br>Từ chối chính sách / Vượt giới hạn: giống `propose_reschedule` | `appointmentId`, `userId`, tên/SĐT/email/địa chỉ bệnh nhân, `reason` thô |
| `search_knowledge` | Có kết quả: `{ found: true, entries: [{ title, answer, specialtyId }] }`<br>Không có: `{ found: false, consecutiveMisses, autoHandoffCode, instruction }` | Bất kỳ thông tin định danh user hay session |
| `get_clinic_info` | `{ clinicName, clinicAddress, clinicHotline, clinicOpenHours, cancelMinHours, maxPatientReschedules, feeRange: { minFee, maxFee, currency }\|null, specialties: [{ id, name }], doctors: [{ id, name, specialtyId, consultationFee }] }` *(chỉ là thông tin công khai của phòng khám/bác sĩ)* | Mọi dữ liệu cá nhân/liên hệ của bệnh nhân (`clinicAddress`/`clinicHotline` là của phòng khám) |
| `handoff_to_receptionist` | `{ created, code, status, reason }` | `patientId`, `sessionId`, `contact.phone`, `contact.name`, `lastMessages`, `summary` |

---

## Kiểm soát chi phí gọi Gemini API

- **Giới hạn bước mỗi tin nhắn:** `generateWithTools` giới hạn `effectiveMaxSteps = Math.min(maxSteps, 4)` → tối đa **4 bước gọi mô hình** cho 1 tin nhắn người dùng (chưa kể trường hợp model trả `404`/`429`/`5xx` failover sang model dự phòng trong `GEMINI_MODELS`).
- **Cách đếm ngân sách (`AI_RECEPTIONIST_DAILY_BUDGET`):** `consumeDailyBudget(purpose, maxDailyBudget)` chạy **trước từng HTTP `fetch` tới Gemini API** (mỗi bước/mỗi request thực tới Gemini cộng `+1` vào document `AiUsage` theo key `receptionist:YYYY-MM-DD` múi giờ `Asia/Ho_Chi_Minh`), KHÔNG đếm gộp theo tin nhắn. Nếu cạn budget giữa chừng, hệ thống dừng gọi Gemini và trả dữ liệu đã thu thập qua template an toàn của server.

---

## Nguyên tắc An toàn & Không lưu trữ
1. **Không log nội dung**: Mọi logger (Pino) chỉ ghi nhận metadata: `purpose`, `model`, `latencyMs`, `usageTokens`, `resultStatus`, `sessionIdHash`. Tuyệt đối không log nội dung chat hoặc văn bản tiền khám.
2. **Schema Validation**: 100% phản hồi có cấu trúc phải qua xác thực `zodSchema`, đồng thời mọi câu trả lời của AI Lễ tân phải qua `validateGroundedResponse` (kiểm tra giờ khám, giá khám trùng khớp dữ liệu tool thật; chặn liều thuốc).
