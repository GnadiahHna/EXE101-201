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

---

## 5. Cấu hình MongoDB Production (`rs0`, xác thực, mạng nội bộ & connection pooling)

1. **Replica Set (`rs0`)**: Khuyến nghị vận hành MongoDB theo mô hình replica set (hoặc Atlas M10+) để hỗ trợ giao dịch nhiều tài liệu (`ENABLE_MONGO_TRANSACTIONS=true`), tự động failover và phục hồi point-in-time.
   - Ví dụ URI: `mongodb://<app-user>:<password>@mongo1:27017,mongo2:27017,mongo3:27017/clinic_booking?replicaSet=rs0&authSource=clinic_booking&tls=true`
2. **Xác thực & quyền tối thiểu**:
   - Bật `--auth` (SCRAM-SHA-256) và `keyFile` nội bộ giữa các node replica set.
   - Tạo user riêng cho ứng dụng chỉ có quyền `readWrite` trên database `clinic_booking` (không dùng tài khoản `root`/admin cho backend).
3. **Cô lập mạng**:
   - Tuyệt đối không mở cổng `27017` ra internet công khai (trong `docker-compose.prod.yml` đã gỡ ánh xạ port ra host).
   - Đặt MongoDB trong VPC/private subnet hoặc Docker internal network; chỉ cho phép backend truy cập.
4. **Connection pooling**:
   - Thiết lập `maxPoolSize`/`minPoolSize` và timeout hợp lý trên URI/driver (trên dev `backend/src/config/db.js` dùng `serverSelectionTimeoutMS=10000`, `socketTimeoutMS=20000`; trên production cấu hình theo tải thực tế qua driver defaults hoặc query params URI).
5. **Đồng bộ chỉ mục trên DB hiện có**:
   - Mongoose không tự xóa các index cũ trên collection đang tồn tại. Khi nâng cấp môi trường staging/production đã có dữ liệu, cần chạy `syncIndexes()` (hoặc drop thủ công `doctorId_1_appointmentDate_1` và `legacyId_1` trên collection `appointments`) đúng một lần trong maintenance window.

---

## 6. Kết thúc TLS/HTTPS & Security Headers

- Chấm dứt TLS 1.2/1.3 tại reverse proxy (Nginx + Let's Encrypt/Certbot) hoặc Cloud Load Balancer (ACM/Managed Certificate); chuyển hướng toàn bộ HTTP (80) sang HTTPS (443).
- Truyền header `X-Forwarded-Proto https` để cookie `Secure` và rate limiter hoạt động chính xác kèm `TRUST_PROXY=1`.
- Bật header HSTS (`Strict-Transport-Security: max-age=31536000; includeSubDomains`) tại proxy và gia hạn chứng chỉ tự động (ví dụ timer `certbot renew`).
- Ví dụ Nginx:

```nginx
server {
    listen 80;
    server_name clinic.example.com;
    return 301 https://$host$request_uri;
}

server {
    listen 443 ssl http2;
    server_name clinic.example.com;

    ssl_certificate     /etc/letsencrypt/live/clinic.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/clinic.example.com/privkey.pem;
    ssl_protocols       TLSv1.2 TLSv1.3;
    add_header Strict-Transport-Security "max-age=31536000; includeSubDomains" always;

    location /api/ {
        proxy_pass http://127.0.0.1:3000;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

---

## 7. Sao lưu & Khôi phục dữ liệu (Backup & Restore)

1. **Sao lưu định kỳ hàng ngày** (kèm oplog nếu chạy replica set để nhất quán):
   ```bash
   mongodump --uri="$MONGO_URI" --oplog --gzip --archive="/backups/clinic-$(date -u +%Y%m%dT%H%M%SZ).archive.gz"
   ```
2. **Bảo vệ dữ liệu y tế (PHI/PII)**:
   - Mã hóa bản backup trước khi đẩy lên lưu trữ ngoài máy chủ (S3/GCS/MinIO với SSE-KMS hoặc `age`/`gpg`), tách khóa giải mã khỏi máy chủ DB.
   - Thiết lập chính sách lưu giữ (ví dụ: hàng ngày giữ 14 ngày, hàng tuần giữ 8 tuần, hàng tháng giữ 12 tháng) và bật Object Lock / versioning chống ghi đè.
3. **Diễn tập khôi phục (Restore Drill)**:
   - Tối thiểu mỗi quý khôi phục thử vào môi trường staging cô lập và kiểm tra tính toàn vẹn collection chính (`users`, `appointments`, `prescriptions`, `auditlogs`):
   ```bash
   mongorestore --uri="$STAGING_MONGO_URI" --gzip --archive="/backups/<file>.archive.gz" --drop
   ```
   - Ghi nhận thời gian khôi phục thực tế (RTO) và độ trễ bản sao lưu (RPO) sau mỗi lần diễn tập.
