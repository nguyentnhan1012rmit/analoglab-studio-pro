# DEPLOYMENT.md — Production Hosting Recommendation & Deploy Guide

## 1. Đề Xuất Nền Tảng Deploy Tốt Nhất

AnalogLab Studio Pro là ứng dụng **Static SPA + WebGL2 + 16-bit LUT Atlas (`~7.8 MB` file tĩnh `luts/master_atlas_33_16bit.png`)**, không cần backend hay database server.

### Lựa chọn #1 (Khuyên Dùng): **Cloudflare Pages**
- **Lý do phù hợp nhất:**
  1. **Băng thông tĩnh không giới hạn (Unlimited Bandwidth)** trên gói Free — cực kỳ quan trọng vì mỗi lần người dùng mới tải atlas 16-bit là `~7.8 MB` (các nền tảng giới hạn 100 GB/tháng sẽ nhanh chạm trần nếu có lượng truy cập lớn).
  2. **Hỗ trợ sẵn `_headers` và `wrangler.toml`** đã được cấu hình sẵn trong repo này: toàn bộ `/luts/*` và `/assets/*` được edge cache `immutable` 1 năm trên >300 PoP toàn cầu, đồng thời ép đầy đủ security headers (`CSP`, `X-Frame-Options`, `nosniff`, `COOP`).
  3. **Hỗ trợ file lớn đến 25 MB/file** (atlas 7.8 MB nằm hoàn toàn trong ngưỡng).

### Lựa chọn #2 (Thay thế): **Vercel**
- Tốc độ build nhanh, GitHub CI tự động, hỗ trợ tốt Vite. Lưu ý gói Hobby giới hạn băng thông 100 GB/tháng và không dùng trực tiếp file `_headers` (nếu chuyển sang Vercel cần ánh xạ `_headers` sang `vercel.json`).

### Lựa chọn #3: **Netlify**
- Hỗ trợ file `_headers` giống Cloudflare Pages, nhưng gói Starter giới hạn 100 GB băng thông/tháng.

---

## 2. Hướng Dẫn Deploy Lên Cloudflare Pages

### Cách A: Tự Động Qua GitHub (Khuyên Dùng)
1. Push mã nguồn mới nhất lên GitHub (`git push origin main`).
2. Vào **Cloudflare Dashboard -> Workers & Pages -> Create -> Pages -> Connect to Git**.
3. Chọn repository `analoglab-studio-pro` và thiết lập:
   - **Production branch:** `main`
   - **Build command:** `npm run build`
   - **Build output directory:** `dist`
   - **Node version (Environment variable):** `NODE_VERSION = 20`
4. Nhấn **Save and Deploy**. Mọi lần `git push origin main` sau đó sẽ tự động build và cập nhật bản mới kèm zero-downtime.

### Cách B: Deploy Trực Tiếp Từ Máy Cá Nhân (Wrangler CLI)
```bash
# 1. Build bản production tối ưu (đã loại bỏ LUT strip thừa & nhúng CSP + SW precache)
npm test && npm run qa:color && npm run build

# 2. Đăng nhập Cloudflare lần đầu (nếu chưa đăng nhập)
npx wrangler login

# 3. Deploy thư mục dist/ lên Cloudflare Pages
npx wrangler pages deploy dist --project-name analoglab-studio-pro
```

---

## 3. Kiểm Tra Sau Khi Deploy (Post-Deploy Checklist)

1. Truy cập URL production + `?qa=1` (ví dụ `https://analoglab-studio-pro.pages.dev/?qa=1`) -> xác nhận toàn bộ cổng WebGL2 GPU QA đều **PASS**.
2. Mở DevTools -> **Network**:
   - Kiểm tra response headers của trang chủ có đủ `Content-Security-Policy`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`.
   - Kiểm tra `luts/master_atlas_33_16bit.png` có `Cache-Control: public, max-age=31536000, immutable`.
3. Mở DevTools -> **Console** -> xác nhận 0 lỗi CSP, 0 lỗi Service Worker (`sw.js`).
4. Mở tab **Application -> Service Workers**, bật **Offline**, F5 lại trang -> ứng dụng vẫn khởi chạy và chỉnh sửa ảnh bình thường khi mất mạng.
