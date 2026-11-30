# API contract (nguồn sự thật cho wave 2; API agent và UI agent đều bám file này)

Mọi route dưới `/api`, JSON, UTF-8. Lỗi: HTTP 4xx/5xx + `{"error":{"code":"...","message":"tiếng Việt"}}`. Mã: `unauthenticated`(401) `forbidden`(403) `not_found`(404) `validation`(422, kèm `fields`) `conflict`(409) `rate_limited`(429) `must_change_password`(403) `bad_gateway`(502, dịch vụ ngoài/fetcher lỗi).
Auth: cookie `portal_session` (httpOnly, SameSite=Lax). Khi `COOKIE_SECURE=1` hoặc `NODE_ENV=production`: luôn `Secure` và tên là `__Host-portal_session` (không phụ thuộc `X-Forwarded-Proto`); dev http: tên thường, Secure theo scheme. Phiên trượt 14 ngày nhưng có hạn tuyệt đối 60 ngày. Ghi (POST/PUT/PATCH/DELETE) kiểm tra header `Origin` cùng host (CSRF). Mọi route trừ `/api/auth/login` cần đăng nhập; nếu `mustChangePassword` thì chỉ `/api/auth/change-password`, `/api/auth/me`, `/api/auth/logout` được dùng.

## Auth
- `POST /api/auth/login` {username,password} → 200 {user}. Sai → 401 chung chung (không lộ user tồn tại). Rate limit qua `login_attempt` (cột `kind` = `login`|`cp`), đặt chỗ trước khi verify nên song song không vượt ngưỡng: 5 lần sai/15 phút theo (username, ip) và 30 theo ip → 429 `Retry-After`; theo username (mọi ip) là làm chậm dần, không khoá cứng (ADR 0002). IP khách lấy từ `CLIENT_IP_HEADER` (mặc định `X-Client-IP`, do gateway đặt/ghi đè; IPv6 gom theo /64) chỉ khi `TRUST_PROXY=1`, nếu không là `unknown` (khi đó chỉ còn làm chậm theo username). Đăng nhập đúng còn đặt cookie `portal_device` (`__Host-portal_device` ở production) giúp thiết bị quen được miễn làm chậm theo username (ADR 0002). Lượt bị 429 vì máy chủ bận (hàng đợi argon2 đầy) không tính là lần sai.
- `POST /api/auth/logout` → 204. `GET /api/auth/me` → {user:{id,username,displayName,role,mustChangePassword}}.
- `POST /api/auth/change-password` {currentPassword,newPassword(>=10 ký tự)} → 204, xoá mọi session khác của user.

## Topic (cây)
- `GET /api/topics` → {topics:[{id,parentId,name,slug,icon,iconImageUrl,sortOrder,itemCount,children:[...]}]} (`iconImageUrl`: xem mục Ảnh biểu tượng; `null` nếu không có)
- `POST /api/topics` {parentId?,name,icon?} (slug sinh từ name, bỏ dấu, chống trùng) → 201 topic
- `PATCH /api/topics/:id` {name?,icon?,parentId?} (chặn chu trình bằng CTE có giới hạn độ sâu → 409)
- `DELETE /api/topics/:id` → 204; còn item/con → 409 `conflict`
- `POST /api/topics/reorder` {parentId|null, ids:[uuid...]} → 204. `ids` phải là ĐÚNG tập chủ đề con của `parentId` (thiếu/thừa/trùng → 422).

## Item
Item DTO: {id,type:"tool|web|doc|note|link",title,description,url,icon,iconImageUrl,status:"active|archived",topicId,tags:[{id,name,slug}],pinned,sortOrder,fileCount,createdAt,updatedAt,lastOpenedAt}
- `GET /api/items?topic=<id>&q=&tag=<slug>&type=&status=active&pinned=1&recent=1&limit=50&cursor=` → {items,nextCursor}. `q` dùng cột `search` + `f_unaccent` (xem ADR 0001); `topic` gồm cả topic con.
- `POST /api/items` {type,title,description?,url?,icon?,topicId?,tags?:[name]} → 201 item
- `GET /api/items/:id`, `PATCH /api/items/:id` (các trường trên + status, pinned), `DELETE /api/items/:id` = lưu trữ (status=archived); `?hard=1` xoá cứng + xoá blob
- `POST /api/items/:id/open` → 204 (ghi lastOpenedAt cho "Gần đây")
- `POST /api/items/reorder` {topicId|null, ids:[...]} → 204. `ids` phải là ĐÚNG tập mục chưa lưu trữ của chủ đề (thiếu/thừa/trùng → 422); UI không được gửi tập con.
- `GET /api/tags` → {tags:[{id,name,slug,count}]}
- `GET /api/search?q=` → {items,topics} (gộp tìm item + note + topic)
Nếu schema thiếu cột `pinned`/`lastOpenedAt`: API agent thêm migration mới `20261127xxxxxx_pinned_recent` (KHÔNG sửa migration init) và báo lại.

## Ảnh biểu tượng (item và topic; ADR 0004)
Item/topic có thể có ảnh riêng làm biểu tượng, thay cho `icon` (tên trong bộ SVG vẽ sẵn). Ảnh nằm trong Postgres cùng hàng (`icon_image`/`icon_mime`/`icon_updated_at`), không dùng `UPLOAD_DIR`. DTO item/topic có `iconImageUrl: string|null`, dạng `/api/items/:id/icon?v=<icon_updated_at ms>` (`?v=` để cache bust); `null` thì UI dùng `icon`.
- `PUT /api/items/:id/icon`, `PUT /api/topics/:id/icon`: thân là ảnh thô (bất kỳ Content-Type) hoặc multipart trường `file`. Tối đa 64 KB (UI thu nhỏ về PNG 128x128 trước khi gửi); loại xác định bằng magic bytes (`file-type`), chỉ `image/png|jpeg|webp|gif`; SVG/HTML/loại khác → 415 `unsupported_media_type`; quá 64 KB → 413 `payload_too_large` (đo khi đọc luồng); rỗng/thiếu `file` → 422; id lạ → 404. Thành công → 200 item/topic DTO mới. Thay ảnh cũ nếu có. Ghi audit `item.icon_set`/`topic.icon_set` {mime,size}.
- `DELETE /api/items/:id/icon`, `DELETE /api/topics/:id/icon` → 204 (xoá ảnh, quay về `icon` tên; idempotent; id lạ → 404). Audit `*.icon_clear`.
- `GET /api/items/:id/icon`, `GET /api/topics/:id/icon` → ảnh với Content-Type thật; header `X-Content-Type-Options: nosniff`, `Cache-Control: private, max-age=86400, immutable`, `ETag` (If-None-Match → 304), `Content-Security-Policy: default-src 'none'; sandbox; frame-ancestors 'self'` (CSP duy nhất, `next.config.ts` không đặt CSP cho đường dẫn này), `Cross-Origin-Resource-Policy: same-origin`. Không có ảnh → 404. Cần đăng nhập.
- Tệp `.ico` (và link) được trình duyệt đổi sang PNG 128x128 trước khi `PUT` nên server vẫn chỉ nhận png/jpeg/webp/gif (ADR 0005).
- **`POST /api/icon-fetch`** {url} (ADR 0005): lấy icon từ link ảnh trực tiếp hoặc trang web (`<link rel=icon|shortcut icon|apple-touch-icon>`, rồi `/favicon.ico`). Cần đăng nhập, kiểm `Origin`; tối đa 20 lần/phút/người dùng (429 `rate_limited` + `Retry-After`). `url`: http/https, <= 2048 ký tự, không userinfo (sai -> 422). Thành công -> 200 ẢNH THÔ (png/jpeg/webp/gif/`image/x-icon` theo magic bytes, <= 1 MB), header `X-Content-Type-Options: nosniff`, CSP `default-src 'none'; sandbox`, `Cache-Control: no-store`, `X-Icon-Source` (URL nguồn, percent-encode). Không lưu gì: client `prepareIcon` rồi `PUT .../icon` khi bấm Lưu. Lỗi: 422 (`invalid_url`, địa chỉ nội bộ/LAN bị chặn có chủ ý, không phải ảnh, không tìm thấy icon, ảnh > 1 MB), 502 `bad_gateway` (không kết nối được, hết 8 giây, trang trả lỗi, chuyển hướng quá nhiều, fetcher không chạy/token sai). Portal không ra Internet: việc tải do service `fetcher` (`POST /fetch`, header `x-fetcher-token`, chỉ trong mạng `fetchlink`).
- PUT/DELETE kiểm `Origin` + đăng nhập như mọi route ghi. `PATCH /api/topics/:id` với `icon: ""` đặt `icon = null`.
- Danh sách/tìm kiếm không đọc cột ảnh (PrismaClient bỏ `iconImage` mặc định; truy vấn thô chỉ lấy `icon_updated_at`).

## File
- `POST /api/items/:id/files` multipart (`file`, tối đa 50 MB, nhiều file) → 201 {files:[{id,originalName,mime,size,sha256}]}. Lưu ở `UPLOAD_DIR/<yyyy>/<mm>/<uuid>` (storage_key không chứa tên gốc), kiểm tra mime theo magic bytes, khử tên, chặn path traversal, dedupe theo sha256 trong cùng item (unique `(item_id, sha256)`; đua nhau vẫn trả bản cũ `duplicate:true`). Cả lô được kiểm tra (rỗng/size/mime) trước khi ghi tệp đầu tiên; tối đa 3 request upload xử lý đồng thời, hàng đợi đầy → 429.
- `GET /api/files/:id` stream (Range support); PDF/ảnh/text `inline`, còn lại `attachment`; header `X-Content-Type-Options: nosniff`, `Content-Security-Policy` do route đặt (một header duy nhất): `sandbox; frame-ancestors 'self'` (PDF: `default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'self'`), kể cả `?download=1`.
- `GET /api/files/:id/view` → docx: {kind:"html",html} (mammoth, lọc sạch bằng allowlist trong worker, bỏ script/style/on*; HTML tối đa 2 MB → 413); xlsx: {kind:"sheets",sheets:[{name,rows:string[][],truncated}]} (SheetJS, giới hạn 2000 dòng/500 cột, tổng 2 MB ký tự, 1.000.000 ô, 50 sheet; vượt thì cắt và `truncated: true`); khác → 415. Tệp tối đa 10 MB, giải nén thật tối đa 50 MB (không tin kích thước khai báo) → 413; parse chạy trong worker_threads có giới hạn heap và timeout 10 giây (quá hạn/hỏng → 422).
- `DELETE /api/files/:id` → 204 (xoá blob nếu không còn hàng nào tham chiếu).

## Note (item.type = note)
- `GET /api/items/:id/note` → {markdown,version,updatedAt}
- `PUT /api/items/:id/note` {markdown,baseVersion} → {version}; `markdown` chứa NUL (`\u0000`) → 422; chỉ giữ 200 phiên bản mới nhất (ADR 0003); baseVersion lệch → 409 (tránh ghi đè), tăng current_version trong transaction và ghi `note_version`.
- `GET /api/items/:id/note/versions` → {versions:[{version,createdAt,author,size}]}; `GET .../versions/:v`; `POST .../versions/:v/restore` (tạo phiên bản mới từ bản cũ)
- `GET /api/items/:id/note/export?format=md` → file .md. Ảnh dán: `POST /api/items/:id/files` rồi chèn `![](/api/files/<id>)`.
- Render markdown ở client phải lọc HTML (không cho `<script>`/`on*`/`javascript:`).

## Quy tắc chung
- Validate đầu vào bằng zod; URL bằng `new URL()` + chỉ http(s) hoặc "/x".
- Ghi `audit_log` cho tạo/sửa/xoá/upload/đăng nhập.
- `GET /api/health` (không cần đăng nhập) → {ok:true}.
- Job dọn session/login_attempt cũ (hàm gọi lúc khởi động + mỗi 6 giờ).
