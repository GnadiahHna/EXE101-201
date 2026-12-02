# Hướng dẫn Triển khai Production (Deployment & Reverse Proxy)

Tài liệu này hướng dẫn cấu hình bảo mật và vận hành khi đưa backend ClinicBooking (`backend/`) lên môi trường production, đặc biệt là thiết lập biến môi trường **`TRUST_PROXY`** cho Express & Rate Limiter.

---

## 1. Cấu hình `TRUST_PROXY` theo mô hình hạ tầng

Mặc định của hệ thống là **`TRUST_PROXY=false`** (tắt tin cậy header chuyển tiếp `X-Forwarded-For` / `X-Forwarded-Proto`) để ngăn chặn client giả mạo header `X-Forwarded-For` nhằm né rate limit khi ứng dụng chạy trực tiếp hoặc không có proxy đáng tin cậy phía trước.

| Mô hình triển khai | Giá trị `TRUST_PROXY` khuyến nghị | Giải thích |
|---|---|---|
| Chạy trực tiếp (không có proxy phía trước) | `false` *(mặc định)* | Lấy IP trực tiếp từ socket TCP, chặn giả mạo `X-Forwarded-For`. |
| Sau **Nginx / Caddy** cài cùng máy chủ (1 tầng proxy) | `1` *(hoặc `loopback`)* | Tin cậy đúng 1 hop proxy (`127.0.0.1`), `req.ip` giải mã ra IP thật của người dùng. |
| Sau **Docker Compose + Nginx / Traefik** (1 tầng proxy container) | `1` *(hoặc CIDR mạng Docker nội bộ, vd `uniquelocal`)* | Container Node nhận kết nối từ container proxy trên bridge network; đếm đúng `1` hop an toàn hơn `true`. |
| Sau **Cloud Load Balancer / PaaS** (AWS ALB, GCP LB, Render, Railway, Fly.io) | `1` | Load balancer thương mại đứng trước 1 tầng proxy; đặt `TRUST_PROXY=1`. |
| **CDN (Cloudflare) -> Cloud LB / Nginx -> Node** (2 tầng proxy) | `2` | Chỉ đặt bằng **đúng số tầng proxy tin cậy**, và cấu hình firewall/VPC chỉ cho phép proxy/LB gọi cổng Node. |

> **Cảnh báo:** Tránh đặt `TRUST_PROXY=true` trên server nhận traffic công khai trực tiếp vì Express sẽ tin cậy mọi hop trong `X-Forwarded-For`, cho phép kẻ tấn công giả IP bất kỳ để vượt qua rate limit.

---

## 2. Hệ quả nghiêm trọng nếu quên đặt `TRUST_PROXY` sau Proxy / Nginx / Docker / Cloud

Nếu backend chạy sau Nginx, Docker proxy hoặc Cloud Load Balancer mà vẫn để `TRUST_PROXY=false`:

1. **Mọi người dùng dùng chung MỘT khóa giới hạn (Rate Limit):**
   - `express-rate-limit` và `createRateLimiter` đều dùng `req.ip` làm khóa chính.
   - Khi `TRUST_PROXY=false`, Express trả về IP của reverse proxy (ví dụ `127.0.0.1` hoặc IP Docker gateway `172.18.0.1`) cho **tất cả** request từ internet.
   - Hệ quả: chỉ cần tổng lưu lượng đạt ngưỡng (ví dụ 10 lần đăng nhập sai hoặc 15 tin chat/phút từ các bệnh nhân khác nhau) là **toàn bộ người dùng phòng khám đều bị chặn hàng loạt `HTTP 429`**.
2. **Sai IP trong AuditLog & VNPay:**
   - Nhật ký kiểm toán (`AuditLog`) và log truy vết sẽ ghi IP của proxy nội bộ thay vì IP trình duyệt của người dùng cuối.
3. **Cảnh báo tự động từ Server Production:**
   - Khi `NODE_ENV=production`, `TRUST_PROXY=false` mà request đi kèm header `X-Forwarded-For`, ứng dụng sẽ ghi log cảnh báo mức `WARN` (`event: "X_FORWARDED_FOR_WITH_TRUST_PROXY_OFF"`), đồng thời `express-rate-limit` báo lỗi cấu hình `ERR_ERL_UNEXPECTED_X_FORWARDED_FOR` để đội vận hành nhận biết ngay lập tức.

---

## 3. Ví dụ cấu hình Nginx tối thiểu trước Backend

```nginx
location / {
    proxy_pass http://127.0.0.1:3000;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
}
```

Khi dùng cấu hình Nginx 1 tầng như trên, đặt trong `backend/.env`:

```env
NODE_ENV=production
TRUST_PROXY=1
```

---

## 4. Danh sách kiểm tra tối thiểu trước khi Go-Live Production

- `validateConfig` sẽ **từ chối khởi động (`exit 1`)** nếu thiếu hoặc cấu hình yếu các biến:
  - `JWT_SECRET` (>= 32 ký tự, không chứa chuỗi mặc định dev)
  - `JOIN_TOKEN_SECRET` (>= 32 ký tự, khác `JWT_SECRET`)
  - `VNP_TMN_CODE`, `VNP_HASH_SECRET`, `VNP_RETURN_URL` (`https://`), `VNP_IPN_URL` (`https://`)
  - `ADMIN_BOOTSTRAP_REQUIRE_SECRET=true` + `ADMIN_BOOTSTRAP_SECRET`
  - `CORS_ORIGINS` (khai báo rõ domain frontend, tuyệt đối không chứa `*`)
  - `SMTP_HOST`, `SMTP_USER`, `SMTP_PASS`
- Kiểm tra `TRUST_PROXY` khớp chính xác số tầng proxy (`1` sau Nginx/Docker/ALB, `false` nếu không có proxy).
