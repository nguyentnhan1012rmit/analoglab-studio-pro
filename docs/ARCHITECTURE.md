# ARCHITECTURE.md — 16-Bit Linear Color Pipeline & Modular Studio Design

## 1. Bất Biến Màu Sắc (Non-Negotiable `AGENTS.md` Laws)

1. **Tuyệt đối không xử lý màu phim trên gamma-encoded sRGB.** Toàn bộ pipeline chạy trên `RGBA16F` Linear RGB hoặc không gian cảm nhận đồng nhất **OKLab**:
   ```text
   sRGB / RAW / Linear 16-bit Input
     -> Pass 1 (FS_PRE_PASS): Decode Linear RGB, Horizon Straighten, DSLR Negative Invert,
        Highlight Reconstruct, LMS Bradford WB CAT, Exposure EV, Fuji DR200/400,
        Zone Highlights/Shadows/Whites/Blacks, 4 Real-Time Local GPU Masks
     -> Pass 2 (FS_HAL_EXTRACT + Separable Blur Pyramid): 5-Level Optical Pyramid
        (1/2 .. 1/32 res) for Inverse-Power Red Halation, Bloom, Pro-Mist, DIR Clarity
     -> Pass 3 (FS_GRADE_PASS): Resolution-Independent Gate MTF -> Pre-Flash / Portrait Fill /
        Xenon Flash / Wratten Optical Filter (Linear) -> 5-Mip Scatter Add ->
        16-bit Film 3D LUT (RGBA16F sampler3D Kuhn 6-Simplex Tetrahedral Interpolation) ->
        Post-Film OKLab Reference Optimal Transport 3D LUT (Lum/Chroma + Skin Guard) ->
        Lab Scanner / Print Paper D-min & Push/Pull S-Curve -> DIR Clarity ->
        Color Chrome FX / HK Brilliance / Subtractive Density -> 8-Band OKLCh Mixer ->
        3-Way Log Wheels -> Spline Tone Curve -> Master Look Intensity Blend (0..150%) ->
        OKLab Constant-Hue Gamut Compression (sRGB or Display-P3 Primaries) ->
        Gate-Normalized Grain (Cellular / Silver Halide) & Vignette -> sRGB / P3 Transfer Encode
     -> Pass 4 (FS_PRESENT_PASS): Viewport Fit / Loupe / Split / 3-Pane / False Color / Zebra
   ```
2. **Display-P3 Color Management:** Khi `colorSpace === 'display-p3'`, shader nén OKLab vào tam giác màu Display-P3 rồi nhân ma trận D65 `Linear sRGB -> Linear Display-P3` trước khi encode transfer curve, bảo toàn chính xác dải màu sRGB mà không bị oversaturate 25%.
3. **Zero-Identity Guarantee:** Hàm `checkIsPureIdentity(state)` đảm bảo khi ở trạng thái mặc định hoặc `masterIntensity === 0`, kết quả đầu ra khớp bit-for-bit (`ΔE00 = 0.0`) với ảnh gốc.

---

## 2. Cấu Trúc Thư Mục & Trách Nhiệm Module

```text
├── index.html                  # Studio shell + Dual UI Mode layout (Simple & Pro Studio)
├── vite.config.js              # Lean dist/ builder, production CSP injection & SW precache
├── _headers                    # Cloudflare Pages security headers & immutable LUT caching
├── sw.js / manifest.webmanifest# Offline-ready PWA service worker & app manifest
├── manifest.json               # Telemetry & OKLab signatures for 51 calibrated 16-bit stocks
├── luts/                       # master_atlas_33_16bit.png (RGBA16F source) & 8-bit fallback
├── docs/                       # Implementation Plan, Architecture, Security, Deployment
├── src/
│   ├── main.js                 # App orchestrator, SourceVault roll management, UX bindings
│   ├── color-science/          # Pure JS color math, OKLab MK+SWD, Fuji X-T6, Lab physics, Gate mm
│   ├── engine/                 # WebGL2 tiled/interactive renderer, auxiliary cube FBO, GPU scopes
│   ├── io/                     # EXIF/RAF, TIFF 16-bit (LZW/Deflate/Predictor=2), JPEG ICC, XMP RGBTable, Exporter
│   ├── state/                  # Reactive StudioStore (per-frame Undo/Redo, Simple/Pro sync, IndexedDB)
│   ├── ui/                     # Simple Mode Panel, Stock Browser, Ref Panel, Scopes/Wheels/Curves, Safe DOM, Export Modal
│   └── qa/                     # 10+ live WebGL2 colorimetric verification gates (?qa=1)
└── tests/                      # Automated node:test unit suites + headless DeltaE00 gate
```

---

## 3. SourceVault Memory Model & Tiled 8K Mastering

- **SourceVault LRU-2:** Mỗi frame trong filmstrip lưu tham chiếu `File` gốc; chỉ giữ `Float32Array` 16-bit/RAW trên RAM tối đa cho 2 frame gần nhất. Khi người dùng chuyển ảnh hoặc xuất Batch `.ZIP`, frame cũ tự giải phóng `floatRgba` và nạp lại theo yêu cầu nếu cần.
- **8K Seamless Tiled Export:** Ảnh lớn hơn `2560px` được chia thành tile `2048x2048` với `128px` optical halo overlap (`u_uvRegion`) để Halation, Bloom, Pro-Mist, DIR Clarity, Vignette và Film Grain khớp liền mạch 100% không có đường nối tile.
- **16-Bit WYSIWYG Borders & Crop:** Export PNG-16 và TIFF-16 thực hiện Aspect Gate Crop, Date Stamp và Film Rebate Border trực tiếp trên `Float32Array`, giữ nguyên toàn vẹn độ sâu 16-bit cho mọi pixel ảnh.

---

## 4. Dual UI Architecture (`Simple` ↔ `Pro Studio`)

- `StudioStore.state.uiMode` (`'simple' | 'pro'`, lưu ở `localStorage['analoglab_ui_mode']`) điều khiển attribute `data-ui-mode` trên `document.body`.
- **Simple Mode** hiển thị bảng điều khiển trực quan (`src/ui/simpleModePanel.js`) + Live Film Ribbon + nút `Save Photo` nhanh; tất cả thay đổi đều gọi trực tiếp `store.patch(...)`, đảm bảo đồng bộ hai chiều 100% khi chuyển sang **Pro Studio Mode**.
