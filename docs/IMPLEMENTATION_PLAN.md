# IMPLEMENTATION_PLAN.md — AnalogLab Studio Pro 4.0 (v46 Modular Sync)

> Kế hoạch kỹ thuật đồng bộ toàn bộ nâng cấp từ `AnalogLab_v46_Master.html` vào kiến trúc ES-Module Vite hiện đại, bổ sung Dual UI Mode (**Simple** & **Pro Studio**), sửa triệt để 7 lỗi màu/hiệu năng/I-O, và chuẩn hóa bảo mật + triển khai production.

---

## 1. Mục Tiêu Nâng Cấp (Scope)

1. **Không quay lại file HTML đơn khối 31,000 dòng:** Giữ nguyên kiến trúc ES-Module (`src/color-science/`, `src/engine/`, `src/io/`, `src/state/`, `src/ui/`) giúp dễ bảo trì, test độc lập bằng `node:test`, và tối ưu tree-shaking qua Vite.
2. **Đồng bộ tinh hoa v46 Master vào kiến trúc chuẩn Linear RGB:**
   - **Darkroom Chemistry & Portrait Finish:** Wratten B&W Optical Filters (`#8 Yellow`, `#16 Orange`, `#25 Red`, `#58 Green`, `#47 Blue`), B&W Developers (`D-76`, `HC-110`, `Rodinal`), Enlarger Pre-Flash, Slide HK Brilliance, 3D Xenon Point-and-Shoot Flash, Portrait Fill Light, Skin Protect & Polish, Stochastic Silver Halide vs Cellular Dye-Cloud Grain.
   - **Master Look Intensity (`0–150%`)**: Pha trộn hoặc khuếch đại toàn bộ màu phim/Ref Match mượt mà theo không gian OKLab so với ảnh gốc Linear.
   - **Ergonomics v46:** Chấm trạng thái module (`.mod-dot`), Eye Bypass & Reset từng module, Vernier slider (`Shift`-drag `0.1x` fine-step), click-to-type nhập số chính xác trên `.ctrl-val`, Live Film Ribbon (render batch rảnh không nghẽn UI), Copy/Paste Grade (`Cmd/Ctrl+Shift+C / V`), Export Studio Modal (`Cmd/Ctrl+E`), Backdrop Cycler (`[B]`), 1:1 Loupe (`[Z]`).
   - **Pro I/O & Interop:** Adobe Lightroom `crs:RGBTable` 32³ Creative Profile `.XMP` (MD5 + Adobe B85 + Zlib), Import `.JSON` recipe an toàn, WYSIWYG Aspect Gate Crop & 16-bit Film Rebate Border compositor, 16-bit Deflate+Predictor=2 TIFF, TPDF dithering + bảo toàn EXIF/ICC cho JPEG, `.RAF` EXIF parsing, SourceVault LRU-2 chống OOM khi load nhiều ảnh 16-bit TIFF/RAW.
3. **Dual UI Mode (`Simple` ↔ `Pro Studio`):**
   - **Simple Mode:** Dành cho người không chuyên — ẩn scopes kỹ thuật, wheels 2D, spline curve, Y/M/C/D, mixer 8 dải; thay bằng **Popular Film Looks** trực quan, **Live Film Ribbon**, **One-Slider Reference Match**, 10 thanh trượt thân thiện (Brightness, Contrast, Warmth, Skin Polish, Portrait Fill, Flash, Grain, Halation...), chọn Frame Border nhanh và nút **Save Photo** 1-click.
   - **Pro Studio Mode:** Giữ trọn 3 cột Darkroom công nghiệp với đầy đủ scopes GPU, H&D curve, Lab Scanner, Push/Pull, 4 Local GPU Masks, Curves 16-bit, OKLCh 8-Band, và bộ Export Master đầy đủ.
   - Cả hai chế độ dùng chung 1 `StudioStore` và WebGL2 GPU engine — chuyển đổi `Shift+Tab` không bao giờ mất chỉnh sửa.

---

## 2. Danh Sách 7 Lỗi Đã Sửa Trong Đợt Nâng Cấp

| # | Lỗi / Vấn Đề Gốc | Vị Trí | Giải Pháp Kỹ Thuật |
| :-: | :--- | :--- | :--- |
| 1 | **Display-P3 sai gamut (~25% oversaturate)** | `webglEngine.js`, `gradePass.glsl.js`, `presentPass.glsl.js` | Thêm `u_outputGamut` + ma trận `M_LIN_SRGB_TO_LIN_P3` D65 và nén gamut OKLab theo primaries Display-P3. |
| 2 | **Export thiếu Aspect Gate Crop & Film Border** | `exporter.js`, `exportController.js` | Xây dựng `applyExportCropAndBorderFloat` & `applyExportCropAndBorderUint8` áp dụng crop tỷ lệ, Quartz Date Stamp và viền phim 16-bit/8-bit đồng bộ 100% với viewport. |
| 3 | **Graduated ND Mask sai vector hướng** | `prePass.glsl.js:57` | Sửa `vec2 dir = g.zw;` thành `vec2 dir = g.zw - g.xy;`. |
| 4 | **GPU VRAM FBO Thrashing (hủy/tạo 12 FBO mỗi frame)** | `webglEngine.js` | Dùng riêng `this.auxPreFbo` cho `isCubeBake` (H&D scope, Live Film Ribbon, `.CUBE` bake), không chạm `this.fbos` full-res. |
| 5 | **Clobber Undo/Redo giữa các frame & thiếu Import JSON** | `store.js`, `main.js`, `presetIo.js` | Cô lập `history` & `historyIndex` theo từng frame trong roll; thêm nút xóa frame; thêm Import `.JSON` an toàn và lưu custom `.CUBE` vào IndexedDB. |
| 6 | **Lệch tọa độ Eyedropper/Mask & thiếu EXIF `.RAF` / TIFF Orientation** | `eyedropper.js`, `metadataExif.js`, `tiff16Codec.js` | Đồng bộ `clientXYToImageUv`/`imageUvToOverlayXY` với `compare3` (2 vs 3 cột), `borderStyle`, `gateAspect`; đọc EXIF `.RAF` offset `0x54`; xoay chuẩn Orientation `1..8` cho TIFF 16-bit. |
| 7 | **Lỗ hổng XSS `innerHTML`, thiếu bounds parser & CSP** | Toàn bộ `src/ui/`, `_headers`, `vite.config.js` | Loại bỏ `innerHTML` chưa escape, thêm `sanitizeRecipeState`, giới hạn kích thước file/TIFF/CUBE, inject strict CSP production qua Vite build & `_headers`. |

---

## 3. Lộ Trình Tương Lai (Deferred Roadmap — Sau Khi Ổn Định v4.0)

Các tính năng nặng sẽ triển khai sau khi bản v4.0 ổn định hoàn toàn về UI, bảo mật và deploy:
- Batch export queue chạy nền Web Worker với OffscreenCanvas (nếu trình duyệt hỗ trợ).
- Lens chromatic aberration & radial distortion profile theo EXIF ống kính.
- Custom HaldCLUT & Film Grain scanner calibration importer.
