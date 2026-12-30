# UC-PAT-07 — Đã ngừng khám qua video

Nano Clinic chỉ tiếp nhận lịch khám tại phòng khám. Bệnh nhân vẫn có thể đặt hẹn trên web hoặc qua Trợ lý AI.

- Lịch mới có loại `OFFLINE`, mã bắt đầu bằng `OFF` và trạng thái `PENDING_CONFIRMATION`.
- API từ chối yêu cầu khám từ xa với mã `409 IN_PERSON_ONLY` trước khi giữ chỗ. Thẻ AI cũ không thể xác nhận thành lịch trực tiếp.
- Trang phòng gọi và các API cấp quyền tham gia phòng đã được gỡ. Hệ thống không tạo phòng, đường dẫn hay mã tham gia mới.
- Giữ dữ liệu `ONLINE` cũ để tra cứu. Lễ tân cần rà soát lịch còn hiệu lực, liên hệ bệnh nhân để hủy hoặc đặt lịch mới theo thỏa thuận. Không tự chuyển lịch.
- Nếu VNPay báo thanh toán thành công cho lịch cũ, nhân viên cần kiểm tra `refundRequired` và `needsReconcile` để xử lý thủ công. Hệ thống không tự hoàn tiền.
