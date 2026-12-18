# SECURITY_AND_MAINTENANCE.md — Web Security, Hardening & Engineering Playbook

## 1. Mô Hình Bảo Mật Client-Side (Zero-Backend Architecture)

AnalogLab Studio Pro chạy **100% cục bộ trên trình duyệt người dùng** — ảnh gốc, tham chiếu, và preset không bao giờ rời thiết bị hay gửi lên máy chủ.

### 1.1 Các Biện Pháp Phòng Thủ Đã Áp Dụng
1. **DOM XSS Prevention (`src/ui/domSafe.js`):**
   - Toàn bộ dữ liệu từ file người dùng (tên file ảnh, tên `.CUBE`, `.XMP`, EXIF camera/lens, tên preset `.JSON`, kết quả Command Palette) đều đi qua `escapeHtml()` hoặc gán qua `.textContent`.
   - Không dùng `eval`, `new Function`, hoặc `window.prompt()` chặn luồng.
2. **Prototype Pollution & Schema Sanitization (`src/io/presetIo.js`):**
   - `parseStudioJsonRecipe()` / `sanitizeRecipeState()` loại bỏ tuyệt đối `__proto__`, `constructor`, `prototype`, lọc theo whitelist các key hợp lệ của `createDefaultState()`, ép kiểu và kẹp giá trị số vào khoảng an toàn `[min, max]`, giới hạn độ dài chuỗi (`<= 120` ký tự) và tối đa 4 masks.
3. **Binary Decoder Bounds Checks (`src/io/tiff16Codec.js`, `imageLoader.js`, `metadataExif.js`):**
   - Giới hạn kích thước file tải lên (`<= 250 MB`), kích thước ảnh tối đa (`<= 16,384 px` mỗi chiều, `<= 120 MP` một buffer), kiểm tra offset IFD / strip / tile LZW & Deflate trước khi cấp phát bộ nhớ, chặn hoàn toàn tấn công tràn bộ nhớ từ file TIFF/RAF/DNG hỏng.
   - `.CUBE` parser giới hạn dung lượng text `<= 25 MB` và `LUT_3D_SIZE` trong `[2, 65]`.
4. **Content Security Policy & Security Headers (`_headers` + Vite Production Build):**
   - `Content-Security-Policy`: chỉ cho phép tải script/resource từ `'self'` (`blob:` cho Web Worker/download, `data:` cho ảnh thu nhỏ/SW); `object-src 'none'`; `base-uri 'self'`; `frame-ancestors 'none'`; `form-action 'none'`.
   - `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=()`, `Cross-Origin-Opener-Policy: same-origin`.

---

## 2. Quy Trình Bảo Trì & Kiểm Thử Bắt Buộc

Trước khi commit hoặc deploy bất kỳ thay đổi nào, chạy đầy đủ 4 cổng kiểm định:

```bash
# 1. Unit tests + Color math + I/O codecs + Pure Studio English / Zero Emoji check
npm test

# 2. Headless DeltaE00 colorimetric validation (51 stocks + Skin Guard + Optimal Transport)
npm run qa:color

# 3. Production Vite build (creates lean dist/ + injects CSP & SW precache assets)
npm run build
```

Sau khi chạy `npm run build`, khởi chạy preview server tại `http://127.0.0.1:8765/index.html?qa=1` để xác thực toàn bộ cổng GPU WebGL2 thật trên trình duyệt.

### Lưu Ý Khi Chỉnh Sửa UI / Code
- **Pure Studio English & Zero Emoji Policy:** Các file trong `index.html` và `src/**` không được chứa dấu tiếng Việt hoặc Unicode emoji (`U+1F300..1FAFF`, `U+2600..27BF`). Sử dụng icon `<svg>` trong `src/ui/domSafe.js`. Quy tắc này được kiểm tự động bởi `tests/io_and_luts.test.js`.
- **Tái biên dịch 16-bit LUT Atlas:** Nếu chỉnh sửa danh sách film trong `tools/compile_and_verify_luts.py`, chạy `npm run luts:compile` rồi chạy lại `npm run qa:color`.
