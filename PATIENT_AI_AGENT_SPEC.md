# THIẾT KẾ FLOW & HƯỚNG DẪN BUILD AI AGENT ROLE BỆNH NHÂN (V3)

**Stack:** Node.js (`>=20`, CommonJS) | Express 5 | MongoDB 7 (Replica Set `rs0`) | Mongoose 9 | Zod | LangGraph + OpenAI GPT-6 Luna

---

## 1. Kiến trúc Điều hướng Mới (AI-First UI)

| Vị trí Navbar | Thành phần | Chức năng & Nội dung chi tiết |
| :--- | :--- | :--- |
| **Trái** | Logo phòng khám | Click quay về Trang chủ. |
| **Giữa (Tab 1)** | Trang chủ & Giới thiệu | Gộp Landing Page, giới thiệu phòng khám, cơ sở vật chất, đánh giá nổi bật + nút CTA lớn dẫn thẳng sang Tab Trợ lý AI. |
| **Giữa (Tab 2)** | Trợ lý AI *(Trung tâm)* | Khung chat toàn màn hình giống ChatGPT/Gemini. Gộp toàn bộ: Bác sĩ, Chuyên khoa, Đặt lịch, Hồ sơ bệnh nhân, Lịch hẹn, Sự kiện, Voucher, Lịch sử khám & Xuất PDF. |
| **Phải (User Menu)** | Tên người dùng | Dropdown 3 mục: (1) Cài đặt tài khoản & Đổi mật khẩu, (2) Đánh giá & Góp ý (Feedback), (3) Đăng xuất. |

> **Lưu ý giao diện:** Bỏ nút chat nổi góc dưới phải để tránh trùng lặp. Khi vào Tab Trợ lý AI, hiển thị lời chào cá nhân hóa + các nút gợi ý nhanh (*Xem bác sĩ, Xem chuyên khoa, Đặt lịch nhanh, Lịch hẹn & Hồ sơ, Sự kiện & Voucher, Giới thiệu/Đánh giá*). Kết quả hiển thị dạng **Text + Card trực quan (Generative UI)**.

---

## 2. Chiến lược Chọn Model OpenAI (GPT-6 Luna & Tùy chọn Nâng cao)

Sử dụng thế hệ GPT-6 mới với **Responses API** để tối ưu tốc độ gọi Tool, ngữ cảnh dài (1,05 triệu token) và kiểm soát mức độ suy luận (`reasoning effort`) trong ngân sách API trả phí từ $5:

| Model / API ID | Giá Input / Output (1M token) | Vai trò khuyến nghị trong Agent phòng khám |
| :--- | :--- | :--- |
| **GPT-6 Luna** (`gpt-6-luna`) | $0.10 / $0.50 *(cached $0.01)* | **Model chính (mặc định).** Nhanh, siêu tiết kiệm cho gói $5, gọi Tool & phân loại ý định tốt. Bật `reasoning: { effort: 'low' }` khi đặt lịch nhiều điều kiện. |
| **GPT-6.1 Terra** (`gpt-6.1-terra`) | $1.00 / $5.00 *(cached $0.05)* | **Tùy chọn kết hợp (Model Routing):** dùng riêng cho nhánh phân tích triệu chứng phức tạp, tư vấn chuyên khoa sâu hoặc đặt lịch nhiều bước cần tiếng Việt mượt. |
| **GPT-6.2 Sol** (`gpt-6.2-sol`) | $2.00 / $10.00 *(cached $0.10)* | Chỉ dùng khi cần Agent suy luận cực phức tạp; tiêu thụ ngân sách $5 nhanh hơn Luna. |

> **Lưu ý quan trọng khi gọi API GPT-6:** Model ID chính xác là `gpt-6-luna` (không có bản `gpt-6.1-luna` hay `gpt-6.2-luna`). Bắt buộc cài `@langchain/openai` bản mới nhất và bật `useResponsesApi: true` để sử dụng Tool Calling kèm `reasoning effort` mà không bị lỗi 400.

---

## 3. Luồng Đặt lịch Tự động & Xuất PDF Bảo mật

### 3.1. Luồng Đặt lịch Tự động (LangGraph + Human-in-the-Loop)

```text
[Bệnh nhân nhập triệu chứng + ngày/buổi mong muốn]
                        │
                        ▼
(1) Node: Agent (gpt-6-luna | reasoning: low, hoặc route sang gpt-6.1-terra nếu triệu chứng phức tạp)
    - Phân tích triệu chứng -> Gợi ý chuyên khoa phù hợp
    - Gọi song song Tool đọc: get_patient_profiles() & get_available_slots()
    - Nếu chưa có hồ sơ -> Hỏi nhanh Họ tên, SĐT, Năm sinh, Giới tính
                        │
                        ▼
(2) Node: Confirm (LangGraph interrupt())
    - Trả Card tóm tắt (Khoa, Bác sĩ, Giờ khám, Hồ sơ, Voucher)
    - Tạm dừng Graph, chờ bệnh nhân bấm [Xác nhận đặt lịch] hoặc nhắn đồng ý
                        │
                        ▼
(3) Node: ToolNode (Thực thi ghi MongoDB + Transaction Replica Set rs0)
    - Tạo hồ sơ (nếu mới) -> Đặt lịch (tái sử dụng appointment.service.js)
    - Tự động kích hoạt Outbox Worker (email/nhắc lịch) & VNPay (nếu cần thanh toán)
```

### 3.2. Luồng Xuất Báo cáo PDF Bảo mật (Zero-AI Data)

1. **Bước 1 - AI chỉ nhận diện ý định:** Bệnh nhân yêu cầu xuất lịch sử khám → `gpt-6-luna` chỉ gọi tool `export_medical_pdf(profileId, fromDate, toDate)`.
2. **Bước 2 - Backend xử lý khép kín:** Tool lấy `userId` trực tiếp từ JWT (`configurable`), query MongoDB (Mongoose), render PDF bằng `pdfkit` (nhẹ, không cần chạy Chromium trong Docker) và tạo **One-time Signed Token** hết hạn sau 5 phút.
3. **Bước 3 - Không gửi bệnh án qua OpenAI:** Tool chỉ trả về cho AI: `{ status: 'SUCCESS', visitCount: 4, downloadToken: 'rpt_xxx' }`. Tuyệt đối không chứa chẩn đoán, kết quả xét nghiệm hay đơn thuốc.
4. **Bước 4 - Tải trực tiếp:** Frontend đọc `downloadToken` để hiện nút **'Tải xuống Báo cáo PDF'** gọi thẳng về `GET /api/ai-agent/reports/:token` (có kiểm tra JWT).

---

## 4. Bộ Tools LangGraph Kết nối Mongoose / MongoDB

| Nhóm | Danh sách Tools | Quy tắc bảo mật & Thực thi |
| :--- | :--- | :--- |
| **A. Đọc công khai** | `get_specialties`, `get_doctors`, `get_clinic_info`, `get_events_vouchers` | Chạy tự do bằng `gpt-6-luna`, gọi thẳng Service/Mongoose hiện có. Dùng `.select()` + `.lean()` để lọc trường thừa và tiết kiệm token. |
| **B. Đọc cá nhân** | `get_available_slots`, `get_patient_profiles`, `get_my_appointments` | Bắt buộc lọc theo `userId` lấy từ `config.configurable.userId` (từ JWT middleware), không lấy từ prompt. |
| **C. Ghi dữ liệu** | `create_patient_profile`, `create_appointment`, `cancel_appointment` | Bắt buộc qua Node Confirm (`interrupt()`). Dùng MongoDB Transaction (tận dụng Replica Set `rs0` sẵn có) để tránh đặt trùng slot. |
| **D. Xuất PDF** | `export_medical_pdf` | **Zero-AI Data:** chỉ trả về `downloadToken` + số lần khám, không trả nội dung bệnh án cho OpenAI. |

---

## 5. 7 Bước Build AI Agent Chi tiết (Theo Backend hiện tại)

Thiết kế theo đúng kiến trúc **Modular Monolith** hiện có (`routes -> middlewares -> controllers -> services -> models`) để thay thế hoặc nâng cấp module `gemini.client.js` cũ.

### Bước 1: Cài đặt thư viện & Cấu hình môi trường
* **Cài đặt packages trong `backend/`:**
  ```bash
  npm install @langchain/core @langchain/openai@latest @langchain/langgraph @langchain/langgraph-checkpoint-mongodb pdfkit
  ```
* **Tận dụng gói có sẵn:** Dự án đã cài sẵn `zod`, `mongoose`, `jsonwebtoken`, `pino`, `express-rate-limit` → dùng lại trực tiếp, không cài trùng.
* **Cập nhật `.env` & `config.service.js`:** Thêm `OPENAI_API_KEY` (gói trả phí từ $5), `OPENAI_MODEL=gpt-6-luna`, `OPENAI_REASONING_EFFORT=low`, `OPENAI_COMPLEX_MODEL=gpt-6.1-terra` (tùy chọn), `PDF_TOKEN_SECRET`.

> **Lưu ý quan trọng về CommonJS (Node.js >= 20):** Các gói `@langchain/*` mới chủ yếu xuất bản dạng ESM. Trong dự án CommonJS, hãy tổ chức thư mục AI agent bằng file đuôi `.mjs` (VD: `services/ai/clinic.graph.mjs`) và nạp vào controller CommonJS qua dynamic import:
> ```javascript
> const { runClinicAgent } = await import('../services/ai/clinic.graph.mjs');
> ```

### Bước 2: Tổ chức cấu trúc thư mục trong Modular Monolith

```text
backend/src/
├── routes/
│   └── aiAgent.routes.js           # POST /api/ai-agent/chat, /resume, GET /threads, /reports/:token
├── controllers/
│   └── aiAgent.controller.js       # Nhận request, lấy req.user.id từ JWT, gọi service & trả SSE/JSON
└── services/
    └── ai/
        ├── prompts.mjs             # System Prompt + khởi tạo ChatOpenAI (gpt-6-luna, useResponsesApi: true)
        ├── tools/
        │   ├── public.tools.mjs    # Nhóm A: gọi lại doctor.service, specialty.service, voucher.service
        │   ├── patient.tools.mjs   # Nhóm B & C: gọi lại profile.service, appointment.service (có JWT userId)
        │   └── report.tools.mjs    # Nhóm D: sinh PDF bằng pdfkit & lưu token tạm (TTL 5 phút)
        ├── checkpointer.mjs        # Khởi tạo MongoDBSaver dùng chung MongoClient của Mongoose
        └── clinic.graph.mjs        # Định nghĩa StateGraph (Agent -> Confirm -> ToolNode) & compile()
```

### Bước 3: Viết System Prompt & Khởi tạo Model GPT-6 Luna (`prompts.mjs`)
* **Định nghĩa vai trò:** Trợ lý ảo phòng khám tiếng Việt, thân thiện, trả lời ngắn gọn, chỉ tư vấn gợi ý chuyên khoa (kèm lưu ý không thay thế chẩn đoán bác sĩ).
* **Quy tắc bắt buộc:** Không bịa thông tin bác sĩ/lịch trống (phải gọi Tool); trước khi gọi `create_appointment` hoặc `cancel_appointment` phải tóm tắt rõ Khoa, Bác sĩ, Giờ khám, Hồ sơ và chờ người dùng xác nhận.

```javascript
import { ChatOpenAI } from '@langchain/openai';

export const clinicModel = new ChatOpenAI({
  model: process.env.OPENAI_MODEL || 'gpt-6-luna',
  useResponsesApi: true,
  reasoning: { effort: process.env.OPENAI_REASONING_EFFORT || 'low' }, // none | low | medium | high
}).bindTools(allTools);
```

### Bước 4: Bọc các Service hiện có thành LangChain Tools
* **Validate Input bằng Zod:** Dùng hàm `tool(async (input, config) => { ... }, { name, description, schema: z.object(...) })`.
* **Lấy `userId` an toàn:** Đọc `const userId = config.configurable?.userId;` tuyệt đối không nhận `userId` từ input của LLM.
* **Tái sử dụng nghiệp vụ cũ:** Bên trong Tool gọi thẳng các hàm trong `services/` hiện có (giữ nguyên logic Mongoose, Transaction trên Replica Set `rs0`, Outbox Worker gửi email/nhắc lịch và tạo link VNPay nếu lịch cần cọc).
* **Tách dữ liệu cho UI:** Mỗi Tool trả về JSON gồm `summaryForLLM` (chuỗi ngắn) và `uiPayload` (mảng Card bác sĩ, Card xác nhận, nút tải PDF).

### Bước 5: Dựng LangGraph StateGraph & MongoDBSaver (`clinic.graph.mjs`)
* **State:** Dùng `MessagesAnnotation` (quản lý mảng messages tự động).
* **3 Node chính:**
  1. `agentNode`: Gọi `gpt-6-luna` (hoặc route sang `gpt-6.1-terra` cho nhánh tư vấn phức tạp).
  2. `confirmNode`: Kích hoạt `interrupt(summaryPayload)` khi Tool thuộc Nhóm C.
  3. `toolNode`: Thực thi các Tool gọi MongoDB.
* **Rẽ nhánh (Conditional Edges):** Từ `agentNode`: nếu không gọi Tool → `END`; nếu gọi Tool Nhóm A/B/D → `toolNode`; nếu gọi Tool Nhóm C → `confirmNode` → (khi user đồng ý) → `toolNode` → quay lại `agentNode`.
* **Checkpointer:** Dùng `MongoDBSaver` kết nối trực tiếp `MongoClient` từ `mongoose.connection.getClient()` để lưu lịch sử chat theo `thread_id`.

### Bước 6: Tạo REST/SSE API trong Express 5 (`routes` & `controllers`)

| Endpoint | Middleware | Chức năng |
| :--- | :--- | :--- |
| `POST /api/ai-agent/chat` | `authJWT` + `rateLimit` | Nhận `{ threadId, message }`, truyền `userId` từ `req.user.id` vào `configurable`, trả về response (`text` + `uiPayload` + `interruptState`). |
| `POST /api/ai-agent/resume` | `authJWT` + `rateLimit` | Nhận `{ threadId, approved: true/false }` khi bệnh nhân bấm nút Xác nhận/Hủy trên Card đặt lịch → chạy `new Command({ resume })` để tiếp tục Graph. |
| `GET /api/ai-agent/threads` | `authJWT` | Lấy danh sách lịch sử hội thoại của bệnh nhân để hiển thị Sidebar giống ChatGPT. |
| `GET /api/ai-agent/reports/:token` | `authJWT` | Kiểm tra token + đúng `userId` → stream file PDF trực tiếp về trình duyệt (`Content-Type: application/pdf`). |

> **Lưu ý bảo mật Express 5:** Cấu hình thêm `express-rate-limit` riêng cho `/api/ai-agent/*` (VD: 20 req/phút/user) để tránh spam làm tốn tiền OpenAI API. Ghi log lượng token tiêu thụ (kể cả cached input token) và lỗi gọi Tool bằng `pino`.

### Bước 7: Kiểm thử (`node --test`) & Kết nối MCP khi lập trình
* **Unit & Integration Test:** Dùng Node.js built-in test runner (`node --test`) viết test cho từng Tool (đảm bảo user A không đọc được hồ sơ/PDF của user B, kiểm tra đặt trùng slot, kiểm tra bước `interrupt`).
* **Dùng MCP hỗ trợ code với Claude / Codex:** Cài **MongoDB MCP Server** (`@mongodb-js/mongodb-mcp-server`, chế độ `readOnly`) trỏ vào MongoDB Docker local và **Context7 MCP** để Claude/Codex đọc thẳng cấu trúc Collection thật và tài liệu LangGraph mới nhất.