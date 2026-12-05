# BookWeb AI — Hệ thống Giới thiệu, Quản lý & Gợi ý Sách Thông minh

> Hệ thống quản trị và khám phá sách tích hợp Trí tuệ Nhân tạo (AI): tìm kiếm lai ngữ nghĩa (Hybrid Search), trợ lý đọc sách AI (Chatbot RAG), gợi ý cá nhân hóa và nhập/xuất dữ liệu đa định dạng (bao gồm gói ZIP kèm ảnh bìa).

---

## 1. Giới thiệu & Tính năng nổi bật

### Phân hệ Người dùng (Storefront)
* **Khám phá sách**: Lưới sách trực quan, phân trang, lọc theo 10 danh mục thể loại (*Công nghệ, Khoa học, Kinh tế, Kỹ năng sống, Lịch sử, Ngoại ngữ, Tâm lý, Thiếu nhi, Truyện tranh, Văn học*), sắp xếp theo mới nhất, tên sách và năm xuất bản.
* **Tìm kiếm thông minh (Hybrid Search AI)**: Kết hợp tìm kiếm từ khóa (`SearchService`), BM25F (mở rộng cụm từ/đồng nghĩa tiếng Việt) và tìm kiếm vector ngữ nghĩa (Embedding) qua thuật toán **Reciprocal Rank Fusion (RRF)**.
* **Trợ lý đọc sách AI (Chatbot RAG — `Alt+B`)**: Tư vấn, tìm kiếm và gợi ý sách theo ngữ cảnh hội thoại dựa trên kho sách thực tế của BookWeb, gắn link trực tiếp tới trang chi tiết sách và chống gợi ý lặp lại qua nhiều lượt hỏi.
* **Gợi ý cá nhân hóa**: Khối *"Dành cho bạn"* trên trang chủ và khối *"Sách tương tự"* trên trang chi tiết sách.
* **Khối "Mua ở đâu"**: Cung cấp liên kết giới thiệu tới các nhà sách uy tín bên ngoài (`rel="noopener noreferrer nofollow"`).
* **Tìm kiếm bằng giọng nói (Voice Search)**: Tích hợp Web Speech API trực tiếp trên trình duyệt.
* **Xác thực & Phân quyền (RBAC)**: Đăng ký tài khoản (kèm thể loại yêu thích), đăng nhập, quản lý hồ sơ, danh sách yêu thích, đánh giá sách, bảo vệ bằng Session Cookie và CSRF token.
* **Góp ý & Liên hệ**: Form gửi phản hồi kèm honeypot chống bot và rate limiting.

### Phân hệ Quản trị (Admin Dashboard & Quản lý Sách)
* **CRUD Sách toàn diện**: Thêm mới, chỉnh sửa, xóa bản ghi, xem chi tiết và tải ảnh bìa.
* **Thao tác hàng loạt**: Chọn nhiều qua checkbox, xóa hàng loạt (`bulk-delete`), sao chép 1 hoặc nhiều cuốn sách (`copy`/`bulk-copy`).
* **Nhập / Xuất dữ liệu đa định dạng**: Hỗ trợ 4 định dạng **Excel (XLSX), JSON, XML và gói ZIP kèm ảnh bìa**, kiểm tra hợp lệ từng dòng và xuất báo cáo lỗi chi tiết.
* **Trợ lý AI biên tập**: Gợi ý thể loại và từ khóa (`tags`) tự động dựa trên tên sách và mô tả.
* **Quản trị người dùng & phản hồi liên hệ**: Quản lý tài khoản và xử lý góp ý từ người dùng tại `/admin/*`.

---

## 2. Yêu cầu hệ thống

* **Node.js**: Phiên bản 24.x trở lên
* **Cơ sở dữ liệu**: MySQL 8.4 LTS
* **Docker & Docker Compose**: Nếu triển khai bằng container
* **Dịch vụ AI (Tùy chọn)**:
  * **Google Gemini API Key** (`AI_PROVIDER=gemini`) — cấu hình qua `AI_API_KEY`
  * **Ollama Local** (`AI_PROVIDER=ollama`) — chạy model cục bộ qua `OLLAMA_HOST` (mặc định `http://127.0.0.1:11434`)
  * Hoặc tắt AI (`AI_PROVIDER=none`) để dùng thuần tìm kiếm từ khóa/BM25F.

---

## 3. Cài đặt & Khởi chạy

### Cách 1: Chạy toàn bộ bằng Docker (Khuyến nghị)

```bash
# 1. Clone repository
git clone https://github.com/TrungHieu163/Recommend-Book-Website.git
cd BookWeb

# 2. Tạo file cấu hình môi trường từ mẫu
cp .env.example .env

# 3. Khởi tạo và khởi chạy container
docker compose up --build
```

Ứng dụng sẽ tự động chạy migration, nạp dữ liệu mẫu và khởi động tại: **[http://localhost:3000](http://localhost:3000)**.

---

### Cách 2: Chạy trong môi trường phát triển (Local Development)

#### Bước 1: Khởi động cơ sở dữ liệu MySQL bằng Docker
```powershell
docker compose up -d db
```

#### Bước 2: Cài đặt thư viện dependencies
```powershell
npm install
```

#### Bước 3: Cấu hình file `.env`
Tạo file `.env` từ `.env.example` và điền thông tin phù hợp:
```env
PORT=3000
NODE_ENV=development

# Database (MySQL)
DB_HOST=127.0.0.1
DB_PORT=3307
DB_NAME=book_ai_store
DB_USER=book_app
DB_PASSWORD=booksecret

# Search
SEARCH_PROVIDER=db

# AI (gemini | ollama | none)
AI_PROVIDER=gemini
AI_FALLBACK_PROVIDER=
AI_API_KEY=your_api_key_here
AI_MODEL=
AI_EMBED_MODEL=
AI_EMBED_DIMENSIONS=768
OLLAMA_HOST=http://127.0.0.1:11434
AI_TIMEOUT_MS=20000

# Upload & Import
UPLOAD_DIR=public/uploads/books
MAX_IMAGE_MB=2
MAX_IMPORT_ZIP_MB=50

# Auth
SESSION_SECRET=super_secret_session_key_12345
ADMIN_EMAIL=admin@example.com
ADMIN_PASSWORD=Admin@123456
AUTO_SEED=false
```

#### Bước 4: Chạy Migration, Seed dữ liệu & Tạo Embedding AI
```powershell
# Chạy migration tạo bảng
npm run db:migrate

# Nạp dữ liệu sách mẫu và tài khoản admin
npm run seed

# (Tùy chọn) Tạo vector embedding phục vụ tìm kiếm ngữ nghĩa & gợi ý sách tương tự
npm run embed
```

#### Bước 5: Chạy ứng dụng
```powershell
# Chế độ phát triển (tự động reload khi code thay đổi)
npm run dev

# Hoặc chế độ sản xuất thông thường
npm start
```

---

## 4. Nhập / Xuất dữ liệu Sách bằng file ZIP (`books.zip`)

Hệ thống hỗ trợ nhập hàng loạt sách kèm ảnh bìa bằng gói `.zip` (có sẵn file mẫu **`books.zip`** ở thư mục gốc của dự án để bạn import trực tiếp).

### Cách thực hiện
1. Đăng nhập bằng tài khoản **Quản trị viên (Admin)** và vào trang quản lý sách (`/books`).
2. Chọn chức năng **Nhập dữ liệu (Import)** → chọn file `books.zip` (hoặc file `.xlsx`, `.json`, `.xml`) rồi tải lên qua endpoint `POST /api/books/import`.
3. Bạn cũng có thể tải gói mẫu trực tiếp từ giao diện hoặc qua `GET /api/books/import/template?format=zip`, và xuất toàn bộ kho sách kèm ảnh qua `GET /api/books/export?format=zip`.

### Cấu trúc chuẩn của gói ZIP
```text
books.zip
├── books.json          # Hoặc books.xlsx / books.xml ở thư mục gốc
└── images/             # Thư mục chứa ảnh bìa tham chiếu trong file dữ liệu
    ├── cover-01.jpg
    └── cover-02.png
```

### Quy tắc & Giới hạn an toàn khi Import ZIP
* File dữ liệu (`books.json`, `books.xlsx` hoặc `books.xml`) phải đặt ở **thư mục gốc** của file ZIP.
* Ảnh bìa đặt trong thư mục `images/` và được kiểm tra **Magic Bytes** thực tế trước khi lưu vào `public/uploads/books/`.
* Kích thước file ZIP tối đa: **`MAX_IMPORT_ZIP_MB`** (mặc định `50MB`).
* Kích thước mỗi ảnh tối đa: **`MAX_IMAGE_MB`** (mặc định `2MB`).
* Giới hạn tối đa **`1000` tệp** và tổng dung lượng giải nén **`200MB`** để chống tấn công Zip Slip và Zip Bomb.
* Sau khi import dữ liệu mới, chạy `npm run embed` (nếu dùng AI Embedding) để cập nhật vector tìm kiếm cho các cuốn sách vừa thêm.

---

## 5. Tài khoản đăng nhập mẫu

| Vai trò | Email | Mật khẩu mặc định | Ghi chú |
|---|---|---|---|
| **Quản trị viên (Admin)** | `admin@example.com` (hoặc theo `ADMIN_EMAIL` trong `.env`) | `Admin@123456` (hoặc theo `ADMIN_PASSWORD`) | Toàn quyền truy cập `/admin/*` và `/books` |
| **Người dùng (User)** | Tự đăng ký tại `/register` | Tùy chọn $\ge 6$ ký tự | Khám phá, lưu yêu thích, đánh giá và liên hệ |

---

## 6. Sao lưu & Khôi phục Cơ sở dữ liệu (MySQL Dump)

### 1. Sao lưu (Backup)
```bash
docker compose exec db sh -c 'exec mysqldump -uroot -p"$MYSQL_ROOT_PASSWORD" --default-character-set=utf8mb4 "$MYSQL_DATABASE"' > backup.sql
```

### 2. Khôi phục (Restore)
```bash
docker compose exec -T db sh -c 'exec mysql -uroot -p"$MYSQL_ROOT_PASSWORD" --default-character-set=utf8mb4 "$MYSQL_DATABASE"' < backup.sql
```

> **Lưu ý về hình ảnh**: Các ảnh bìa tải lên được lưu trong thư mục `public/uploads/books/` (hoặc volume `uploads_data` trong Docker). Khi sao lưu hệ thống, hãy sao lưu kèm thư mục này.

---

## 7. Kiểm thử & Đảm bảo chất lượng (Test & Lint)

```powershell
# Chạy toàn bộ bộ kiểm thử tự động (Jest)
npm test

# Kiểm tra cú pháp và quy chuẩn mã nguồn (ESLint Flat Config)
npm run lint
```

---

## 8. Rà soát & Đảm bảo Bảo mật

* **Chống SQL Injection**: 100% truy vấn cơ sở dữ liệu qua Sequelize ORM sử dụng Prepared Statements và tham số hóa; hàm `escapeLike` áp dụng cho các truy vấn `LIKE`.
* **Chống XSS (Cross-Site Scripting)**: Toàn bộ dữ liệu hiển thị trên giao diện EJS và client JavaScript đều được mã hóa thẻ HTML (`escapeHtml`).
* **Bảo vệ CSRF**: Middleware CSRF token bảo vệ toàn bộ các thao tác thay đổi dữ liệu (POST, PUT, DELETE).
* **An toàn Upload & Nén tệp**:
  * Kiểm tra định dạng ảnh qua **Magic Bytes** thực tế (thay vì chỉ tin vào đuôi mở rộng).
  * Chống tấn công giải nén **Zip Slip** (kiểm tra đường dẫn hợp lệ) và **Zip Bomb** (giới hạn số tệp và tổng dung lượng giải nén).
* **Bảo vệ chuyển hướng (Open Redirect)**: Tham số chuyển trang sau đăng nhập (`next`) chỉ chấp nhận đường dẫn nội bộ bắt đầu bằng dấu `/`.
* **Xử lý sự cố AI an toàn (Graceful Fallback)**: Khi dịch vụ AI gặp sự cố hoặc hết hạn ngạch, hệ thống tự động fallback về tìm kiếm từ khóa/BM25F và hiển thị thông báo thân thiện tới người dùng mà không làm crash ứng dụng.
