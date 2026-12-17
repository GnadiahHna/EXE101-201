# Thiết kế & Quy trình Check-in QR Theo Từng Người Khám

Tài liệu mô tả cơ chế mã QR check-in riêng cho từng người khám (`patientIndex`), có chữ ký HMAC-SHA256 ngắn hạn, không chứa thông tin cá nhân (zero PII) và không phụ thuộc dịch vụ QR bên ngoài (`api.qrserver.com`).

---

## 1. Cấu trúc Token & Cơ chế Mã hóa

- **Định dạng token:**
  `v1.<base64url(JSON)>.<base64url(HMAC-SHA256)>`
- **Payload JSON (chỉ gồm 3 khóa, không chứa PII):**
  - `a`: chuỗi ObjectId (`_id`) của lịch hẹn (`Appointment`)
  - `p`: chỉ số người khám (`patientIndex`, số nguyên $\ge 0$; lịch một người mặc định `0`)
  - `e`: thời điểm hết hạn (`exp`, epoch seconds)
- **Giới hạn độ dài:** tối đa `512` ký tự (từ chối cả phía backend lẫn ô quét phía frontend nếu vượt ngưỡng).
- **Dẫn xuất khóa ký (HKDF — không thêm biến môi trường mới):**
  - `crypto.hkdfSync('sha256', JWT_SECRET, 'clinic-checkin', 'clinic-checkin-v1', 32)`
  - Khóa ký QR được tách biệt miền mục đích khỏi khóa JWT đăng nhập, không dùng trực tiếp `JWT_SECRET`.
- **Xác thực chữ ký:**
  - Dùng `crypto.timingSafeEqual` trên buffer HMAC-SHA256 32 byte trước khi tin cậy payload.
  - Không ghi token vào `AuditLog`, console log hoặc thông báo lỗi.

---

## 2. Thời hạn (TTL), Cache & Mã lỗi HTTP 410

- **TTL mặc định:** `15 phút` (`CHECKIN_QR_TTL_SECONDS = 900`), luôn bị chặn trần theo giờ kết thúc ca trực trong ngày khám (`exp = min(now + 900, shiftEnd)`). Nếu đã quá `shiftEnd`, API cấp token trả `409 CHECKIN_WINDOW_CLOSED`.
- **Header chống cache:** Endpoint cấp token luôn gắn `Cache-Control: no-store` và `Pragma: no-cache`.
- **Tự động làm mới trên modal bệnh nhân (`CheckinQrModal`):**
  - Vẽ QR cục bộ hoàn toàn bằng SVG (`uqr@0.1.3`), không gửi dữ liệu ra ngoài trình duyệt.
  - Đếm ngược `mm:ss`; khi còn dưới `60 giây` và không có lỗi/trạng thái chặn (`409`), tự gọi API lấy token mới.
  - Xóa sạch token khỏi React state ngay khi đóng modal hoặc nhận mã lỗi (`409`, `ALREADY_CHECKED_IN`, v.v.).
- **Lý do trả `HTTP 410 TOKEN_EXPIRED` thay vì `401`:**
  - `web/src/api/http.ts` tự kích hoạt refresh JWT/đăng xuất khi gặp `HTTP 401`. Trả `410 TOKEN_EXPIRED` khi mã QR hết hạn giúp giao diện lễ tân/bệnh nhân phân biệt rõ lỗi hết hạn QR với lỗi hết phiên đăng nhập.

---

## 3. Ma trận Trạng thái, Thời điểm & Phân quyền

| Thao tác / Endpoint | Vai trò được phép | Trạng thái lịch cho phép | Ràng buộc thời gian (theo `clock` & múi giờ phòng khám) | Hành vi khi sai / vi phạm |
| :--- | :--- | :--- | :--- | :--- |
| **Cấp token QR**<br>`GET /api/appointments/:appointmentId/patients/:patientIndex/checkin-token` | `Patient` (chỉ chủ sở hữu lịch hẹn) | `CONFIRMED`, hoặc `CHECKED_IN` khi `patients[patientIndex].checkedInAt` còn trống | Chỉ mở đúng ngày khám (`appointmentDate === today`), trước `shift.endTime`.<br>- Ngày tương lai: `409 CHECKIN_NOT_YET_OPEN`<br>- Ngày quá khứ / quá ca: `409 CHECKIN_WINDOW_CLOSED` | - Sai chủ sở hữu (IDOR): `404 APPOINTMENT_NOT_FOUND`<br>- Đã check-in: `409 ALREADY_CHECKED_IN`<br>- Trạng thái khác (`PENDING_CONFIRMATION`, `IN_PROGRESS`, `CANCELLED`, `COMPLETED`, `EXPIRED`, `NO_SHOW`, `RESCHEDULED`): `409 INVALID_STATE`<br>- Chỉ số sai/vượt mảng: `400 INVALID_PATIENT_INDEX`<br>- Quá `30 req/phút`: `429` |
| **Quét mã QR**<br>`POST /api/appointments/checkin/scan` | `Receptionist`, `Admin` | `CONFIRMED`, hoặc `CHECKED_IN` | Nếu người khám chưa check-in: phải đúng ngày khám và trong cửa sổ `[slotTime - CHECKIN_EARLY_MINUTES, shift.endTime]`.<br>Nếu người khám đã check-in: trả `200` idempotent (`alreadyCheckedIn: true`). | - Chữ ký/định dạng sai: `400 TOKEN_INVALID`<br>- Token hết hạn: `410 TOKEN_EXPIRED`<br>- Trạng thái bị hủy/đổi/đang khám/xong: `409 INVALID_STATE`<br>- Quá `60 req/phút`: `429` |
| **Check-in thủ công từng người**<br>`PUT /api/appointments/checkin/:id` (kèm `patientIndex`) | `Receptionist`, `Admin` | `CONFIRMED`, `CHECK_IN` (`CHECKED_IN`), `IN_PROGRESS` | Đúng ngày khám, trong cửa sổ `[slotTime - CHECKIN_EARLY_MINUTES, shift.endTime]`. Yêu cầu xác minh (`PHONE_LAST4` khớp SĐT hoặc `ID_CARD` / `OTHER`). | - Chỉ lưu enum `verificationType`, không lưu số CCCD hay SĐT thô.<br>- Cho phép người đi cùng đến muộn check-in khi lịch đã `IN_PROGRESS`. |

*(Endpoint cũ `PUT /api/appointments/checkin/:id` không truyền `patientIndex` vẫn giữ nguyên tương thích ngược cho caller cũ và bộ test `uc-rec-04`.)*

*(Mã QR check-in tại quầy **chỉ áp dụng cho lịch `OFFLINE`**; lịch khám trực tuyến `type === 'ONLINE'` ẩn nút QR trên giao diện và bị API cấp/quét token chặn với `409 ONLINE_APPOINTMENT_NO_QR`. Check-in thủ công phía lễ tân tạm thời vẫn giữ mở cho lịch `ONLINE` cho đến khi luồng tự động check-in khi vào phòng khám trực tuyến ở Issue #66 hoàn tất, nhằm không chặn bác sĩ bắt đầu khám và tránh `noShow.job.js` đánh dấu nhầm.)*

---

## 4. Luồng hoạt động & Xử lý Đồng thời (Concurrency)

1. **Bệnh nhân xem mã:** Trang `PatientAppointments` hiển thị danh sách từng người khám (kể cả lịch một người với `patientIndex = 0`). Ngày tương lai chỉ hiện dòng *"Mã QR mở vào ngày khám DD/MM/YYYY"*; đúng ngày khám mở nút `Mã QR`.
2. **Lễ tân quét USB HID (`RecepCheckinScanner`):** Máy đọc mã vạch USB giả lập bàn phím gõ chuỗi token + `Enter`. Giao diện cắt khoảng trắng, bỏ qua Enter rỗng, chặn chuỗi > 512 ký tự, gọi `POST /api/appointments/checkin/scan`, xóa ô nhập và giữ focus liên tục để quét người tiếp theo ngay lập tức. Kết quả hiển thị tên người khám, khung giờ slot, bác sĩ, chuyên khoa và tiến độ `k/n người đã check-in`.
3. **Cập nhật nguyên tử (atomic) & AuditLog đơn nhất:**
   - Backend cập nhật `patients.<idx>.checkedInAt` với điều kiện `{ [checkedInAtField]: { $not: { $type: 'date' } } }` (tránh lỗi dot-notation với `null` trong MongoDB) để bảo đảm dù hai máy quét cùng lúc vào cùng một người khám thì cũng chỉ **một** request thắng và ghi **đúng 1** bản ghi `AuditLog`.
   - Khi hai người khám khác nhau cùng lịch quét đồng thời lúc lịch đang `CONFIRMED`, cả hai đều check-in thành công, chỉ một chuyển đổi `CONFIRMED -> CHECKED_IN` (`appointmentStateService.transition` dùng `skipAudit: true` để mỗi người tạo đúng 1 `AuditLog`, không thừa bản ghi chuyển trạng thái).
   - Với lịch cũ có `patients: []`, chỉ cho phép `patientIndex = 0`, tự khởi tạo một lần từ hồ sơ `User` một cách an toàn đồng thời.

---

## 5. Quyết định Bỏ QR Chung Nhóm & Phương án Ngoại lệ

- **Tại sao bỏ QR cấp lịch hẹn & tab "Tất cả":**
  - Người nhà trong cùng lịch hẹn có thể đến phòng khám ở thời điểm khác nhau (thậm chí khác khung giờ slot). QR chung làm phát sinh bước chọn thủ công tại quầy, giảm tính tách bạch danh tính và dễ gây check-in nhầm cả nhóm.
  - Dữ liệu QR cũ mã hóa tên/ngày/giờ dưới dạng cleartext qua URL bên thứ ba (`api.qrserver.com`), làm rò rỉ thông tin cá nhân qua nhật ký truy cập bên ngoài.
- **Người đến muộn khi lịch đã sang `IN_PROGRESS`:**
  - Nếu một thành viên đã vào khám (`IN_PROGRESS`) và người cùng lịch đến muộn, mã QR bị khóa theo ma trận trạng thái để tránh quét nhầm vào hàng đợi mới; lễ tân dùng **Check-in thủ công** theo `patientIndex` ngay trong chi tiết lịch hẹn để ghi nhận giờ có mặt mà giữ nguyên trạng thái `IN_PROGRESS` của ca khám.
- **Mất mạng / Không mang điện thoại / Hỏng màn hình:**
  - Lễ tân chuyển sang **Check-in thủ công từng người** trong modal chi tiết lịch (`RecepAppointment`), chọn hình thức xác minh (`4 số cuối SĐT`, `CCCD / Giấy tờ`, hoặc `Xác nhận trực tiếp`).
