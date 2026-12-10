#!/usr/bin/env python3
"""
AnalogLab Open-Source Film 3D LUT Compiler & 16-Bit Colorimetric Verifier (v3.0)
Compiles 50 authentic 33x33x33 3D LUTs from genuine open-source spectral models:
  - spektrafilm by Andrea Volpato (CC BY-SA 4.0)
  - Spectral Film LUT by Jan Lohse (MIT)
  - RawTherapee Film Simulation Collection (CC BY-SA 4.0)
  - flim Filmic Transform white/black normalization methodology (MIT)

Outputs:
  1. luts/master_atlas_33_16bit.png : True 16-Bit Big-Endian Lossless RGB PNG Atlas (zero 8-bit quantization!)
  2. luts/master_atlas_33.png       : 8-Bit Lossless Fallback Atlas
  3. luts/<slug>.png                : Individual 8-Bit Lossless LUT strips
  4. manifest.json                  : Complete v3.0 catalog with 3-Zone OKLab Signatures & 16-bit smooth-ramp QA
"""
import concurrent.futures
import json
import math
import os
import struct
import urllib.request
import zlib

ROOT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CACHE_DIR = os.path.join(ROOT_DIR, "tools", "upstream_cache")
LUTS_DIR = os.path.join(ROOT_DIR, "luts")
os.makedirs(CACHE_DIR, exist_ok=True)
os.makedirs(LUTS_DIR, exist_ok=True)

HF_BASE = "https://huggingface.co/Norton0924/OpenSourceLuts/resolve/main/"

# 50 Calibrated Open-Source Film Stocks across Kodak, Fujifilm, Cinema ECN-2, Slide E-6/K-14, Instant/Exp, and B&W
STOCK_SPECS = [
    # --- KODAK C-41 (11) ---
    {
        "slug": "kodak_portra_400", "name": "Kodak Portra 400", "brand": "Kodak", "cat": "kodak",
        "process": "C-41", "iso": 400, "wb": 5500, "portrait_skin_guard": True, "skin_coherence": 0.45,
        "upstream": [("olut_P09_sk", "luts/pro/olut_P09_sk.lut16", 0.72), ("olut_P09_sl", "luts/pro/olut_P09_sl.lut16", 0.28)],
        "source": "spektrafilm + JanLohse/spectral_film_lut (Kodak E-4050 + Endura)", "license": "CC BY-SA 4.0 / MIT",
        "grain": {"amount": 20, "size": 26, "roughness": 34, "type": "T-Grain"},
        "halation": {"enabled": True, "threshold": 0.76, "amplitude": 10, "radius": 1.0, "hue": 22},
        "chroma_trim": 0.90, "white_target": 245.0, "black_target": 12.0, "grey_lock": True,
        "desc": "Planar T-Grain portrait negative: neutral 18% grey, restrained peach-cream skin, long 14-stop shoulder roll-off."
    },
    {
        "slug": "kodak_portra_160", "name": "Kodak Portra 160", "brand": "Kodak", "cat": "kodak",
        "process": "C-41", "iso": 160, "wb": 5500, "portrait_skin_guard": True, "skin_coherence": 0.55,
        "upstream": [("olut_P06_sk", "luts/pro/olut_P06_sk.lut16", 0.75), ("olut_P06_sl", "luts/pro/olut_P06_sl.lut16", 0.25)],
        "source": "spektrafilm + JanLohse/spectral_film_lut (Kodak E-4051 + Endura)", "license": "CC BY-SA 4.0 / MIT",
        "grain": {"amount": 13, "size": 18, "roughness": 28, "type": "Micro T-Grain"},
        "halation": {"enabled": True, "threshold": 0.80, "amplitude": 7, "radius": 0.85, "hue": 24},
        "chroma_trim": 0.89, "white_target": 246.0, "black_target": 13.0, "grey_lock": True,
        "desc": "Ultra-fine studio & bridal portrait emulsion with gentle contrast and luminous pastel skin gradation."
    },
    {
        "slug": "kodak_portra_800", "name": "Kodak Portra 800", "brand": "Kodak", "cat": "kodak",
        "process": "C-41", "iso": 800, "wb": 5500, "portrait_skin_guard": True, "skin_coherence": 0.45,
        "upstream": [("olut_P13_sk", "luts/pro/olut_P13_sk.lut16", 0.70), ("olut_P13_sl", "luts/pro/olut_P13_sl.lut16", 0.30)],
        "source": "spektrafilm + JanLohse/spectral_film_lut (Kodak E-4040 + Endura)", "license": "CC BY-SA 4.0 / MIT",
        "grain": {"amount": 28, "size": 33, "roughness": 40, "type": "High-Speed T-Grain"},
        "halation": {"enabled": True, "threshold": 0.72, "amplitude": 14, "radius": 1.15, "hue": 21},
        "chroma_trim": 0.96, "white_target": 245.0, "black_target": 12.0, "grey_lock": True,
        "desc": "High-speed low-light portrait negative with rich chromatic density and luminous shadow retention."
    },
    {
        "slug": "kodak_portra_400nc", "name": "Kodak Portra 400NC", "brand": "Kodak", "cat": "kodak",
        "process": "C-41", "iso": 400, "wb": 5500, "portrait_skin_guard": True, "skin_coherence": 0.55,
        "upstream": [("olut_P10_rt", "luts/pro/olut_P10_rt.lut16", 0.45), ("olut_P09_sk", "luts/pro/olut_P09_sk.lut16", 0.55)],
        "source": "RawTherapee + spektrafilm (Kodak Portra 400 Natural Color)", "license": "CC BY-SA 4.0",
        "grain": {"amount": 19, "size": 25, "roughness": 32, "type": "Classic T-Grain"},
        "halation": {"enabled": True, "threshold": 0.78, "amplitude": 9, "radius": 0.95, "hue": 23},
        "chroma_trim": 0.86, "white_target": 245.0, "black_target": 13.0, "grey_lock": True, "mid_gamma_norm": True,
        "desc": "Archival Natural Color wedding portrait negative prized for understated editorial saturation and soft contrast."
    },
    {
        "slug": "kodak_portra_400vc", "name": "Kodak Portra 400VC", "brand": "Kodak", "cat": "kodak",
        "process": "C-41", "iso": 400, "wb": 5500, "portrait_skin_guard": True, "skin_coherence": 0.55,
        "upstream": [("olut_P12_rt", "luts/pro/olut_P12_rt.lut16", 0.45), ("olut_P09_sk", "luts/pro/olut_P09_sk.lut16", 0.55)],
        "source": "RawTherapee + spektrafilm (Kodak Portra 400 Vivid Color)", "license": "CC BY-SA 4.0",
        "grain": {"amount": 21, "size": 27, "roughness": 35, "type": "Vivid T-Grain"},
        "halation": {"enabled": True, "threshold": 0.75, "amplitude": 11, "radius": 1.0, "hue": 21},
        "chroma_trim": 1.02, "white_target": 245.0, "black_target": 11.0, "grey_lock": True, "mid_gamma_norm": True,
        "desc": "Archival Vivid Color fashion negative delivering punchier primary chroma while keeping portrait skin controlled."
    },
    {
        "slug": "kodak_gold_200", "name": "Kodak Gold 200", "brand": "Kodak", "cat": "kodak",
        "process": "C-41", "iso": 200, "wb": 5500, "skin_coherence": 0.40,
        "upstream": [("olut_D17_sk", "luts/daily/olut_D17_sk.lut16", 0.70), ("olut_D17_sl", "luts/daily/olut_D17_sl.lut16", 0.30)],
        "source": "spektrafilm + JanLohse/spectral_film_lut (Kodak E-7022 + Endura)", "license": "CC BY-SA 4.0 / MIT",
        "grain": {"amount": 24, "size": 30, "roughness": 38, "type": "Consumer Cubic-T"},
        "halation": {"enabled": True, "threshold": 0.74, "amplitude": 12, "radius": 1.05, "hue": 25},
        "chroma_trim": 0.98, "white_target": 245.0, "black_target": 11.0, "grey_lock": True, "warm_hi": 0.008,
        "desc": "Classic consumer daylight C-41 negative with golden-honey highlight warmth and grounded shadow contrast."
    },
    {
        "slug": "kodak_ultramax_400", "name": "Kodak UltraMax 400", "brand": "Kodak", "cat": "kodak",
        "process": "C-41", "iso": 400, "wb": 5500, "skin_coherence": 0.45,
        "upstream": [("olut_D18_sk", "luts/daily/olut_D18_sk.lut16", 0.70), ("olut_D18_sl", "luts/daily/olut_D18_sl.lut16", 0.30)],
        "source": "spektrafilm + JanLohse/spectral_film_lut (Kodak UltraMax + Endura)", "license": "CC BY-SA 4.0 / MIT",
        "grain": {"amount": 27, "size": 33, "roughness": 42, "type": "Consumer 400"},
        "halation": {"enabled": True, "threshold": 0.73, "amplitude": 13, "radius": 1.05, "hue": 22},
        "chroma_trim": 1.00, "white_target": 245.0, "black_target": 11.0, "grey_lock": True,
        "desc": "Vibrant street & travel 400-speed negative with punchy primary reds, sunny yellows, and cobalt skies."
    },
    {
        "slug": "kodak_ektar_100", "name": "Kodak Ektar 100", "brand": "Kodak", "cat": "kodak",
        "process": "C-41", "iso": 100, "wb": 5500, "skin_coherence": 0.45,
        "upstream": [("olut_P05_sk", "luts/pro/olut_P05_sk.lut16", 0.72), ("olut_P05_sl", "luts/pro/olut_P05_sl.lut16", 0.28)],
        "source": "spektrafilm + JanLohse/spectral_film_lut (Kodak E-4046 + Endura)", "license": "CC BY-SA 4.0 / MIT",
        "grain": {"amount": 11, "size": 15, "roughness": 26, "type": "Micro-Fine T-Grain"},
        "halation": {"enabled": True, "threshold": 0.78, "amplitude": 8, "radius": 0.85, "hue": 19},
        "chroma_trim": 1.04, "white_target": 246.0, "black_target": 10.0, "grey_lock": True,
        "desc": "Ultra-fine grain, high-saturation DIR coupler negative with deep cerulean skies and crisp contrast."
    },
    {
        "slug": "kodak_vericolor_iii", "name": "Kodak Vericolor III 160", "brand": "Kodak", "cat": "kodak",
        "process": "C-41", "iso": 160, "wb": 5500, "portrait_skin_guard": True, "skin_coherence": 0.50, "hi_soft_knee": True,
        "upstream": [("olut_P14_sl", "luts/pro/olut_P14_sl.lut16", 1.0)],
        "source": "JanLohse/spectral_film_lut (Kodak Vericolor III VPS + Endura)", "license": "MIT",
        "grain": {"amount": 16, "size": 21, "roughness": 30, "type": "Classic Portrait"},
        "halation": {"enabled": True, "threshold": 0.78, "amplitude": 9, "radius": 0.90, "hue": 23},
        "chroma_trim": 0.92, "white_target": 244.0, "black_target": 13.0, "grey_lock": True,
        "desc": "Predecessor to Portra: classic 1980s-90s wedding studio negative with velvety midtones and subtle nostalgic warmth."
    },
    {
        "slug": "santacolor_100", "name": "SantaColor 100 (Aerocolor IV)", "brand": "Kodak Aerial", "cat": "kodak",
        "process": "C-41 Unmasked", "iso": 100, "wb": 5500, "skin_coherence": 0.70, "hi_soft_knee": True,
        "upstream": [("olut_X03_sl", "luts/experimental/olut_X03_sl.lut16", 1.0)],
        "source": "JanLohse/spectral_film_lut (Kodak Aerocolor IV 2460)", "license": "MIT",
        "grain": {"amount": 13, "size": 16, "roughness": 28, "type": "Aerial Estar"},
        "halation": {"enabled": True, "threshold": 0.66, "amplitude": 26, "radius": 1.25, "hue": 18},
        "chroma_trim": 1.02, "white_target": 245.0, "black_target": 11.0, "grey_lock": True,
        "desc": "Clear polyester aerial-reconnaissance unmasked negative with vivid vermilion reds and high acutance."
    },
    {
        "slug": "agfa_vista_200", "name": "AgfaPhoto Vista 200", "brand": "Agfa", "cat": "kodak",
        "process": "C-41", "iso": 200, "wb": 5500, "skin_coherence": 0.50, "hi_soft_knee": True,
        "upstream": [("olut_D02_sl", "luts/daily/olut_D02_sl.lut16", 1.0)],
        "source": "JanLohse/spectral_film_lut (Agfa Vista + Endura)", "license": "MIT",
        "grain": {"amount": 23, "size": 28, "roughness": 36, "type": "European C-41"},
        "halation": {"enabled": True, "threshold": 0.74, "amplitude": 10, "radius": 0.95, "hue": 19},
        "chroma_trim": 1.00, "white_target": 244.0, "black_target": 11.0, "grey_lock": True,
        "desc": "Punchy European daylight negative with bold vermilion reds and crisp warm-emerald greens."
    },
    # --- FUJIFILM ANALOG C-41 (7) ---
    {
        "slug": "fuji_pro_400h", "name": "Fujifilm Pro 400H", "brand": "Fujifilm", "cat": "fuji",
        "process": "C-41", "iso": 400, "wb": 5500, "portrait_skin_guard": True, "skin_coherence": 0.50,
        "upstream": [("olut_P03_sk", "luts/pro/olut_P03_sk.lut16", 0.72), ("olut_P03_sl", "luts/pro/olut_P03_sl.lut16", 0.28)],
        "source": "spektrafilm + JanLohse/spectral_film_lut (Fuji AF3-202E + Crystal Archive DPII)", "license": "CC BY-SA 4.0 / MIT",
        "grain": {"amount": 17, "size": 22, "roughness": 30, "type": "4th-Layer Sigma"},
        "halation": {"enabled": True, "threshold": 0.77, "amplitude": 9, "radius": 0.95, "hue": 24},
        "chroma_trim": 0.91, "white_target": 246.0, "black_target": 13.0, "grey_lock": True,
        "desc": "4th Cyan-Layer professional portrait negative: airy pastel mint-cyan highlights and porcelain-peach skin."
    },
    {
        "slug": "fuji_pro_160s", "name": "Fujicolor Pro 160S", "brand": "Fujifilm", "cat": "fuji",
        "process": "C-41", "iso": 160, "wb": 5500, "portrait_skin_guard": True, "skin_coherence": 0.65, "hi_soft_knee": True,
        "upstream": [("olut_P02_sl", "luts/pro/olut_P02_sl.lut16", 1.0)],
        "source": "JanLohse/spectral_film_lut (Fujicolor Pro 160S Portrait)", "license": "MIT",
        "grain": {"amount": 12, "size": 16, "roughness": 26, "type": "Fine 4th-Layer"},
        "halation": {"enabled": True, "threshold": 0.80, "amplitude": 7, "radius": 0.85, "hue": 23},
        "chroma_trim": 0.89, "white_target": 245.0, "black_target": 13.0, "grey_lock": True,
        "desc": "Soft-gradation studio & bridal 4th-cyan-layer negative engineered for silky skin tones and neutral greys."
    },
    {
        "slug": "fuji_pro_160c", "name": "Fujicolor Pro 160C", "brand": "Fujifilm", "cat": "fuji",
        "process": "C-41", "iso": 160, "wb": 5500, "skin_coherence": 0.82, "hi_soft_knee": True,
        "upstream": [("olut_P01_sl", "luts/pro/olut_P01_sl.lut16", 1.0)],
        "source": "JanLohse/spectral_film_lut (Fujicolor Pro 160C Commercial)", "license": "MIT",
        "grain": {"amount": 13, "size": 17, "roughness": 27, "type": "High-Contrast 4th-Layer"},
        "halation": {"enabled": True, "threshold": 0.78, "amplitude": 8, "radius": 0.85, "hue": 22},
        "chroma_trim": 0.99, "white_target": 245.0, "black_target": 11.0, "grey_lock": True,
        "desc": "Commercial landscape & architecture C-41 negative with crisper micro-contrast and richer cool viridian greens."
    },
    {
        "slug": "fuji_superia_400", "name": "Fujifilm Superia X-TRA 400", "brand": "Fujifilm", "cat": "fuji",
        "process": "C-41", "iso": 400, "wb": 5500, "skin_coherence": 0.72, "hi_soft_knee": True,
        "upstream": [("olut_D12_sk", "luts/daily/olut_D12_sk.lut16", 0.70), ("olut_D12_sl", "luts/daily/olut_D12_sl.lut16", 0.30)],
        "source": "spektrafilm + JanLohse/spectral_film_lut (Fuji AF3-147E + Crystal Archive)", "license": "CC BY-SA 4.0 / MIT",
        "grain": {"amount": 25, "size": 30, "roughness": 38, "type": "4th-Layer Consumer"},
        "halation": {"enabled": True, "threshold": 0.74, "amplitude": 11, "radius": 1.0, "hue": 20},
        "chroma_trim": 0.95, "white_target": 244.0, "black_target": 12.0, "grey_lock": True,
        "desc": "4th Cyan-Sensitive layer (532nm) street negative with cool viridian foliage and subtle plum shadow depth."
    },
    {
        "slug": "fuji_c200", "name": "Fujicolor C200", "brand": "Fujifilm", "cat": "fuji",
        "process": "C-41", "iso": 200, "wb": 5500, "skin_coherence": 0.60, "hi_soft_knee": True,
        "upstream": [("olut_D10_sk", "luts/daily/olut_D10_sk.lut16", 0.72), ("olut_D10_sl", "luts/daily/olut_D10_sl.lut16", 0.28)],
        "source": "spektrafilm + JanLohse/spectral_film_lut (Fuji AF3-144E + Crystal Archive)", "license": "CC BY-SA 4.0 / MIT",
        "grain": {"amount": 21, "size": 26, "roughness": 35, "type": "Fine Sigma"},
        "halation": {"enabled": True, "threshold": 0.76, "amplitude": 10, "radius": 0.95, "hue": 22},
        "chroma_trim": 0.95, "white_target": 244.0, "black_target": 12.0, "grey_lock": True,
        "desc": "Clean cool-neutral daylight negative with crisp pine-emerald greens and natural crimson separation."
    },
    {
        "slug": "fuji_reala_100", "name": "Fujicolor Superia Reala 100", "brand": "Fujifilm", "cat": "fuji",
        "process": "C-41", "iso": 100, "wb": 5500, "portrait_skin_guard": True, "skin_coherence": 0.80, "hi_soft_knee": True,
        "upstream": [("olut_D11_sl", "luts/daily/olut_D11_sl.lut16", 1.0)],
        "source": "JanLohse/spectral_film_lut (Fujicolor Superia Reala 100)", "license": "MIT",
        "grain": {"amount": 12, "size": 16, "roughness": 26, "type": "4th-Layer Reala"},
        "halation": {"enabled": True, "threshold": 0.78, "amplitude": 8, "radius": 0.85, "hue": 22},
        "chroma_trim": 0.95, "white_target": 244.0, "black_target": 12.0, "grey_lock": True,
        "desc": "Iconic 4th-cyan-layer daylight negative (inspiration for Fuji Reala Ace) with faithful skin and emerald greens."
    },
    {
        "slug": "fuji_natura_1600", "name": "Fujicolor Natura 1600", "brand": "Fujifilm", "cat": "fuji",
        "process": "C-41", "iso": 1600, "wb": 5500, "skin_coherence": 0.88, "hi_soft_knee": True,
        "upstream": [("olut_D04_sl", "luts/daily/olut_D04_sl.lut16", 1.0)],
        "source": "JanLohse/spectral_film_lut (Fuji Natura 1600 + Crystal Archive)", "license": "MIT",
        "grain": {"amount": 34, "size": 38, "roughness": 44, "type": "Nano-Structured Sigma"},
        "halation": {"enabled": True, "threshold": 0.70, "amplitude": 14, "radius": 1.15, "hue": 23},
        "chroma_trim": 0.93, "white_target": 243.0, "black_target": 15.0, "grey_lock": True,
        "desc": "High-speed ambient-light emulsion with lifted shadow latitude and gentle mixed-light rendering."
    },
    # --- CINE ECN-2 & CINESTILL (9) ---
    {
        "slug": "kodak_vision3_250d", "name": "Kodak Vision3 250D 5207", "brand": "Kodak Cine", "cat": "cine",
        "process": "ECN-2", "iso": 250, "wb": 5500, "skin_coherence": 0.45,
        "upstream": [("olut_C12_sk", "luts/cine/olut_C12_sk.lut16", 0.72), ("olut_C12_sl", "luts/cine/olut_C12_sl.lut16", 0.28)],
        "source": "spektrafilm + JanLohse/spectral_film_lut (Kodak TI2645 + 2383 Print)", "license": "CC BY-SA 4.0 / MIT",
        "grain": {"amount": 18, "size": 24, "roughness": 32, "type": "Vision3 Sub-Micron"},
        "halation": {"enabled": False, "threshold": 0.80, "amplitude": 6, "radius": 0.85, "hue": 26},
        "chroma_trim": 0.96, "white_target": 245.0, "black_target": 11.0, "grey_lock": True,
        "desc": "Daylight ECN-2 motion picture negative printed on Kodak 2383: wide highlight latitude and natural skin."
    },
    {
        "slug": "kodak_vision3_500t", "name": "Kodak Vision3 500T 5219", "brand": "Kodak Cine", "cat": "cine",
        "process": "ECN-2", "iso": 500, "wb": 3200, "skin_coherence": 0.45,
        "upstream": [("olut_C13_sk", "luts/cine/olut_C13_sk.lut16", 0.72), ("olut_C13_sl", "luts/cine/olut_C13_sl.lut16", 0.28)],
        "source": "spektrafilm + JanLohse/spectral_film_lut (Kodak TI2647 + 2383 Print)", "license": "CC BY-SA 4.0 / MIT",
        "grain": {"amount": 25, "size": 30, "roughness": 36, "type": "Vision3 500T"},
        "halation": {"enabled": False, "threshold": 0.76, "amplitude": 8, "radius": 0.95, "hue": 22},
        "chroma_trim": 0.98, "white_target": 245.0, "black_target": 11.0, "grey_lock": True, "cool_toe": 0.008,
        "desc": "Tungsten 3200K ECN-2 cinema negative on 2383 print stock with signature teal-slate shadow separation."
    },
    {
        "slug": "kodak_vision3_50d", "name": "Kodak Vision3 50D 5203", "brand": "Kodak Cine", "cat": "cine",
        "process": "ECN-2", "iso": 50, "wb": 5500, "skin_coherence": 0.62,
        "upstream": [("olut_C14_sk", "luts/cine/olut_C14_sk.lut16", 0.75), ("olut_C14_sl", "luts/cine/olut_C14_sl.lut16", 0.25)],
        "source": "spektrafilm + JanLohse/spectral_film_lut (Kodak TI2657 + 2383 Print)", "license": "CC BY-SA 4.0 / MIT",
        "grain": {"amount": 10, "size": 15, "roughness": 26, "type": "Vision3 50D Micro"},
        "halation": {"enabled": False, "threshold": 0.82, "amplitude": 5, "radius": 0.80, "hue": 26},
        "chroma_trim": 0.98, "white_target": 246.0, "black_target": 10.0, "grey_lock": True,
        "desc": "Ultra-fine daylight cinema negative with pure color separation and silky highlight roll-off."
    },
    {
        "slug": "kodak_vision3_200t", "name": "Kodak Vision3 200T 5213", "brand": "Kodak Cine", "cat": "cine",
        "process": "ECN-2", "iso": 200, "wb": 3200, "skin_coherence": 0.45,
        "upstream": [("olut_C11_sk", "luts/cine/olut_C11_sk.lut16", 0.75), ("olut_C11_sl", "luts/cine/olut_C11_sl.lut16", 0.25)],
        "source": "spektrafilm + JanLohse/spectral_film_lut (Kodak TI2646 + 2383 Print)", "license": "CC BY-SA 4.0 / MIT",
        "grain": {"amount": 16, "size": 21, "roughness": 30, "type": "Vision3 200T"},
        "halation": {"enabled": False, "threshold": 0.78, "amplitude": 6, "radius": 0.85, "hue": 24},
        "chroma_trim": 0.96, "white_target": 245.0, "black_target": 11.0, "grey_lock": True, "cool_toe": 0.005,
        "desc": "Fine-grain studio tungsten motion picture stock with clean slate shadows and smooth skin tones."
    },
    {
        "slug": "kodak_verita_200d", "name": "Kodak Verita 200D 5206", "brand": "Kodak Cine", "cat": "cine",
        "process": "ECN-2", "iso": 200, "wb": 5500, "skin_coherence": 0.55,
        "upstream": [("olut_C09_sk", "luts/cine/olut_C09_sk.lut16", 0.70), ("olut_C09_sl", "luts/cine/olut_C09_sl.lut16", 0.30)],
        "source": "spektrafilm + JanLohse/spectral_film_lut (Kodak 5206 + 2383 Print)", "license": "CC BY-SA 4.0 / MIT",
        "grain": {"amount": 17, "size": 22, "roughness": 30, "type": "Cinema Portrait"},
        "halation": {"enabled": False, "threshold": 0.80, "amplitude": 6, "radius": 0.85, "hue": 24},
        "chroma_trim": 0.94, "white_target": 245.0, "black_target": 12.0, "grey_lock": True,
        "desc": "Low-contrast cinema portrait negative engineered for delicate facial highlight roll-off on 2383 print."
    },
    {
        "slug": "kodak_eastman_5247", "name": "Kodak Eastman Color II 5247", "brand": "Kodak Cine", "cat": "cine",
        "process": "ECN-2 Vintage", "iso": 100, "wb": 3200, "skin_coherence": 0.85, "hi_soft_knee": True,
        "upstream": [("olut_C05_sl", "luts/cine/olut_C05_sl.lut16", 1.0)],
        "source": "JanLohse/spectral_film_lut (1974 Kodak Eastman 5247 Cinema)", "license": "MIT",
        "grain": {"amount": 26, "size": 31, "roughness": 40, "type": "1970s Silver Halide"},
        "halation": {"enabled": True, "threshold": 0.72, "amplitude": 15, "radius": 1.15, "hue": 20},
        "chroma_trim": 0.95, "white_target": 244.0, "black_target": 13.0, "grey_lock": True,
        "desc": "Legendary 1970s New Hollywood cinema stock (Taxi Driver, Apocalypse Now) with warm amber skin and rich shadow depth."
    },
    {
        "slug": "cinestill_800t", "name": "CineStill 800T", "brand": "CineStill", "cat": "cine",
        "process": "C-41 Remjet-Free", "iso": 800, "wb": 3200, "skin_coherence": 0.45,
        "upstream": [("olut_C13_sk", "luts/cine/olut_C13_sk.lut16", 0.65), ("olut_P13_sk", "luts/pro/olut_P13_sk.lut16", 0.35)],
        "source": "Derived from spektrafilm Vision3 5219 C-41 Cross-Process + Tungsten Toe", "license": "CC BY-SA 4.0",
        "grain": {"amount": 28, "size": 34, "roughness": 40, "type": "Remjet-Free 5219"},
        "halation": {"enabled": True, "threshold": 0.56, "amplitude": 56, "radius": 1.65, "hue": 14},
        "chroma_trim": 0.99, "white_target": 246.0, "black_target": 11.0, "grey_lock": True, "cool_toe": 0.015,
        "desc": "Remjet-free Kodak 5219 tungsten emulsion in C-41: electric cyan-blue night shadows and signature red-orange halation."
    },
    {
        "slug": "cinestill_50d", "name": "CineStill 50D", "brand": "CineStill", "cat": "cine",
        "process": "C-41 Remjet-Free", "iso": 50, "wb": 5500, "skin_coherence": 0.55,
        "upstream": [("olut_C14_sk", "luts/cine/olut_C14_sk.lut16", 0.60), ("olut_P06_sk", "luts/pro/olut_P06_sk.lut16", 0.40)],
        "source": "Derived from spektrafilm Vision3 5203 C-41 Cross-Process", "license": "CC BY-SA 4.0",
        "grain": {"amount": 14, "size": 19, "roughness": 28, "type": "Remjet-Free 5203"},
        "halation": {"enabled": True, "threshold": 0.64, "amplitude": 34, "radius": 1.35, "hue": 18},
        "chroma_trim": 0.98, "white_target": 246.0, "black_target": 11.0, "grey_lock": True, "warm_hi": 0.005,
        "desc": "Remjet-free Vision3 50D daylight stock in C-41: warm honey highlights, soft teal shadows, and delicate halation."
    },
    {
        "slug": "fuji_eterna_500t", "name": "Fujifilm Eterna 500T 8573", "brand": "Fujifilm Cine", "cat": "cine",
        "process": "ECN-2", "iso": 500, "wb": 3200, "skin_coherence": 0.65,
        "upstream": [("olut_C01_sl", "luts/cine/olut_C01_sl.lut16", 1.0)],
        "source": "JanLohse/spectral_film_lut (Fuji Eterna 500 + 2383 Print)", "license": "MIT",
        "grain": {"amount": 22, "size": 27, "roughness": 32, "type": "Super Nano-Sigma"},
        "halation": {"enabled": False, "threshold": 0.78, "amplitude": 8, "radius": 0.90, "hue": 22},
        "chroma_trim": 0.88, "white_target": 244.0, "black_target": 14.0, "grey_lock": True, "cool_toe": 0.007,
        "desc": "Understated Japanese motion picture negative with soft contrast and celadon-slate shadow depth."
    },
    # --- SLIDE E-6 / K-14 (8) ---
    {
        "slug": "fuji_velvia_50", "name": "Fujichrome Velvia 50", "brand": "Fujifilm", "cat": "slide",
        "process": "E-6", "iso": 50, "wb": 5500,
        "upstream": [("olut_S08_sl", "luts/slide/olut_S08_sl.lut16", 0.78), ("olut_S08_rt", "luts/slide/olut_S08_rt.lut16", 0.22)],
        "source": "JanLohse/spectral_film_lut + RawTherapee (Fuji AF3-966E E-6 Reversal)", "license": "MIT / CC BY-SA 4.0",
        "grain": {"amount": 10, "size": 14, "roughness": 24, "type": "E-6 Micro-Crystal"},
        "halation": {"enabled": True, "threshold": 0.82, "amplitude": 6, "radius": 0.75, "hue": 18},
        "chroma_trim": 1.12, "white_target": 248.0, "black_target": 7.0, "grey_lock": True,
        "desc": "Legendary landscape E-6 slide film with deep D-max blacks, saturated emerald greens, and golden highlights."
    },
    {
        "slug": "fuji_provia_100f", "name": "Fujichrome Provia 100F", "brand": "Fujifilm", "cat": "slide",
        "process": "E-6", "iso": 100, "wb": 5500,
        "upstream": [("olut_S06_sl", "luts/slide/olut_S06_sl.lut16", 0.80), ("olut_S06_rt", "luts/slide/olut_S06_rt.lut16", 0.20)],
        "source": "JanLohse/spectral_film_lut + RawTherapee (Fuji AF3-036E E-6 Reversal)", "license": "MIT / CC BY-SA 4.0",
        "grain": {"amount": 11, "size": 15, "roughness": 24, "type": "E-6 RDP-III"},
        "halation": {"enabled": True, "threshold": 0.82, "amplitude": 6, "radius": 0.75, "hue": 20},
        "chroma_trim": 1.02, "white_target": 248.0, "black_target": 8.0, "grey_lock": True,
        "desc": "Reference neutral E-6 slide transparency with pure specular whites and faithful cerulean skies."
    },
    {
        "slug": "fuji_astia_100f", "name": "Fujichrome Astia 100F", "brand": "Fujifilm", "cat": "slide",
        "process": "E-6", "iso": 100, "wb": 5500, "portrait_skin_guard": True, "skin_coherence": 0.45,
        "upstream": [("olut_S05_rt", "luts/slide/olut_S05_rt.lut16", 0.55), ("olut_S06_sl", "luts/slide/olut_S06_sl.lut16", 0.45)],
        "source": "RawTherapee + JanLohse/spectral_film_lut (Fuji AF3-037E E-6 Portrait)", "license": "CC BY-SA 4.0 / MIT",
        "grain": {"amount": 10, "size": 14, "roughness": 22, "type": "E-6 RAP-F"},
        "halation": {"enabled": True, "threshold": 0.82, "amplitude": 6, "radius": 0.75, "hue": 22},
        "chroma_trim": 0.96, "white_target": 248.0, "black_target": 10.0, "grey_lock": True, "mid_gamma_norm": True,
        "desc": "Studio portrait reversal transparency with silky coral-peach skin gradation and gentle highlight roll-off."
    },
    {
        "slug": "fuji_fortia_sp", "name": "Fujichrome Fortia SP 50", "brand": "Fujifilm", "cat": "slide",
        "process": "E-6", "iso": 50, "wb": 5500,
        "upstream": [("olut_S08_sl", "luts/slide/olut_S08_sl.lut16", 1.0)],
        "source": "Derived from JanLohse/spectral_film_lut E-6 Slide + Fortia SP Coupler Matrix", "license": "MIT",
        "grain": {"amount": 11, "size": 15, "roughness": 25, "type": "E-6 Fortia Micro"},
        "halation": {"enabled": True, "threshold": 0.80, "amplitude": 7, "radius": 0.80, "hue": 14},
        "chroma_trim": 1.18, "white_target": 248.0, "black_target": 6.0, "grey_lock": True, "fortia_couplers": True,
        "desc": "Limited-edition Japanese E-6 reversal stock (basis of X-T6 Forte Chrome): intense floral Magenta-Red and Deep Cobalt skies."
    },
    {
        "slug": "kodak_e100", "name": "Kodak Ektachrome E100", "brand": "Kodak", "cat": "slide",
        "process": "E-6", "iso": 100, "wb": 5500, "skin_coherence": 0.55,
        "upstream": [("olut_S11_sl", "luts/slide/olut_S11_sl.lut16", 1.0)],
        "source": "JanLohse/spectral_film_lut (Kodak E-4000 Ektachrome 100D)", "license": "MIT",
        "grain": {"amount": 12, "size": 16, "roughness": 25, "type": "E-6 T-Grain"},
        "halation": {"enabled": True, "threshold": 0.82, "amplitude": 6, "radius": 0.75, "hue": 18},
        "chroma_trim": 1.02, "white_target": 248.0, "black_target": 9.0, "grey_lock": True,
        "desc": "Modern E-6 reversal transparency with crisp neutral whites, cool cerulean skies, and clean skin."
    },
    {
        "slug": "kodak_e100vs", "name": "Kodak Ektachrome E100VS", "brand": "Kodak", "cat": "slide",
        "process": "E-6", "iso": 100, "wb": 5500, "skin_coherence": 0.50,
        "upstream": [("olut_S10_rt", "luts/slide/olut_S10_rt.lut16", 0.50), ("olut_S11_sl", "luts/slide/olut_S11_sl.lut16", 0.50)],
        "source": "RawTherapee + JanLohse/spectral_film_lut (Kodak E100 Vivid Saturation)", "license": "CC BY-SA 4.0 / MIT",
        "grain": {"amount": 13, "size": 17, "roughness": 26, "type": "E-6 Vivid T-Grain"},
        "halation": {"enabled": True, "threshold": 0.80, "amplitude": 7, "radius": 0.80, "hue": 18},
        "chroma_trim": 1.12, "white_target": 248.0, "black_target": 8.0, "grey_lock": True, "mid_gamma_norm": True,
        "desc": "High-saturation travel & nature E-6 transparency delivering dramatic warm sunset reds and deep ultramarine skies."
    },
    {
        "slug": "kodachrome_64", "name": "Kodak Kodachrome 64 PKR", "brand": "Kodak", "cat": "slide",
        "process": "K-14", "iso": 64, "wb": 5500, "skin_coherence": 0.65,
        "upstream": [("olut_S16_sl", "luts/slide/olut_S16_sl.lut16", 0.75), ("olut_S16_rt", "luts/slide/olut_S16_rt.lut16", 0.25)],
        "source": "JanLohse/spectral_film_lut + RawTherapee (Kodachrome 64 K-14)", "license": "MIT / CC BY-SA 4.0",
        "grain": {"amount": 15, "size": 19, "roughness": 28, "type": "K-14 Coupler-In-Dev"},
        "halation": {"enabled": True, "threshold": 0.80, "amplitude": 7, "radius": 0.80, "hue": 23},
        "chroma_trim": 1.03, "white_target": 247.0, "black_target": 9.0, "grey_lock": True,
        "desc": "Archival K-14 coupler-in-developer slide stock with luteous golden yellows, crimson reds, and turquoise skies."
    },
    {
        "slug": "kodachrome_25", "name": "Kodak Kodachrome 25 KM", "brand": "Kodak", "cat": "slide",
        "process": "K-14", "iso": 25, "wb": 5500, "skin_coherence": 0.65,
        "upstream": [("olut_S15_rt", "luts/slide/olut_S15_rt.lut16", 0.45), ("olut_S16_sl", "luts/slide/olut_S16_sl.lut16", 0.55)],
        "source": "RawTherapee + JanLohse/spectral_film_lut (Kodak Kodachrome 25 K-14)", "license": "CC BY-SA 4.0 / MIT",
        "grain": {"amount": 9, "size": 12, "roughness": 20, "type": "K-14 Ultra-Micro"},
        "halation": {"enabled": True, "threshold": 0.84, "amplitude": 5, "radius": 0.70, "hue": 23},
        "chroma_trim": 1.01, "white_target": 247.0, "black_target": 8.0, "grey_lock": True, "mid_gamma_norm": True,
        "desc": "Sharpest archival K-14 transparency ever manufactured: oil-paint primary richness and near-grainless clarity."
    },
    # --- INSTANT & EXPERIMENTAL (5) ---
    {
        "slug": "fuji_fp100c", "name": "Fujifilm FP-100C Peel-Apart", "brand": "Fujifilm", "cat": "instant",
        "process": "Peel-Apart Instant", "iso": 100, "wb": 5500, "skin_coherence": 0.82, "hi_soft_knee": True,
        "upstream": [("olut_I02_sl", "luts/instant/olut_I02_sl.lut16", 1.0)],
        "source": "JanLohse/spectral_film_lut (Fujifilm FP-100C Glossy Pack Film)", "license": "MIT",
        "grain": {"amount": 13, "size": 17, "roughness": 26, "type": "Peel-Apart Gloss"},
        "halation": {"enabled": True, "threshold": 0.76, "amplitude": 10, "radius": 0.95, "hue": 23},
        "chroma_trim": 0.98, "white_target": 245.0, "black_target": 12.0, "grey_lock": True,
        "desc": "Beloved studio peel-apart instant pack film with glossy rich blacks, faithful skin tones, and vivid greens."
    },
    {
        "slug": "fuji_instax", "name": "Fujifilm Instax Color", "brand": "Fujifilm", "cat": "instant",
        "process": "Integral Instant", "iso": 800, "wb": 5500, "skin_coherence": 0.78, "hi_soft_knee": True,
        "upstream": [("olut_I01_sl", "luts/instant/olut_I01_sl.lut16", 1.0)],
        "source": "JanLohse/spectral_film_lut (Fuji Instax Color)", "license": "MIT",
        "grain": {"amount": 18, "size": 24, "roughness": 34, "type": "Instant Dye Diffusion"},
        "halation": {"enabled": True, "threshold": 0.72, "amplitude": 14, "radius": 1.15, "hue": 24},
        "chroma_trim": 0.96, "white_target": 243.0, "black_target": 14.0, "grey_lock": True,
        "desc": "Instant integral diffusion film with airy pastel contrast, lifted soft shadows, and crisp flash highlights."
    },
    {
        "slug": "polaroid_680", "name": "Polaroid 680 Integral", "brand": "Polaroid", "cat": "instant",
        "process": "Integral Instant", "iso": 640, "wb": 5500, "skin_coherence": 0.92,
        "upstream": [("olut_I11_rt_warm", "luts/instant/olut_I11_rt_warm.lut16", 0.55), ("olut_I01_sl", "luts/instant/olut_I01_sl.lut16", 0.45)],
        "source": "RawTherapee + JanLohse/spectral_film_lut (Polaroid 680 Integral)", "license": "CC BY-SA 4.0 / MIT",
        "grain": {"amount": 22, "size": 28, "roughness": 40, "type": "Polaroid Diffusion"},
        "halation": {"enabled": True, "threshold": 0.70, "amplitude": 16, "radius": 1.20, "hue": 25},
        "chroma_trim": 0.94, "white_target": 243.0, "black_target": 15.0, "grey_lock": True, "mid_gamma_norm": True, "warm_hi": 0.009,
        "desc": "Warm vintage Polaroid integral chemistry with creamy sepia-ivory highlights and nostalgic muted cyan."
    },
    {
        "slug": "kodak_aerochrome_1443", "name": "Kodak Aerochrome III 1443", "brand": "Kodak IR", "cat": "instant",
        "process": "E-6 False-Color IR", "iso": 400, "wb": 5500, "experimental_false_color": True,
        "upstream": [("olut_X02_sl", "luts/experimental/olut_X02_sl.lut16", 1.0)],
        "source": "JanLohse/spectral_film_lut (Kodak Aerochrome III Infrared 1443)", "license": "MIT",
        "grain": {"amount": 20, "size": 25, "roughness": 34, "type": "Infrared E-6"},
        "halation": {"enabled": True, "threshold": 0.68, "amplitude": 22, "radius": 1.25, "hue": 12},
        "chroma_trim": 1.05, "white_target": 247.0, "black_target": 10.0, "grey_lock": True,
        "desc": "Iconic false-color infrared transparency transforming chlorophyll foliage into surreal crimson-magenta."
    },
    {
        "slug": "lomography_redscale_100", "name": "Lomography Redscale XR 100", "brand": "Lomography", "cat": "instant",
        "process": "C-41 Base-Exposed", "iso": 100, "wb": 5500, "experimental_false_color": True,
        "upstream": [("olut_X06_rt", "luts/experimental/olut_X06_rt.lut16", 1.0)],
        "source": "RawTherapee Film Simulation Collection (Lomography Redscale 100)", "license": "CC BY-SA 4.0",
        "grain": {"amount": 26, "size": 30, "roughness": 40, "type": "Reverse-Wound C-41"},
        "halation": {"enabled": True, "threshold": 0.60, "amplitude": 38, "radius": 1.45, "hue": 16},
        "chroma_trim": 1.00, "white_target": 244.0, "black_target": 10.0, "grey_lock": False, "mid_gamma_norm": True,
        "desc": "Exposed backward through the film base: fiery copper-red shadows, golden-amber midtones, and yellow highlights."
    },
    # --- BLACK & WHITE SILVER HALIDE (10) ---
    {
        "slug": "ilford_hp5_400", "name": "Ilford HP5 Plus 400", "brand": "Ilford", "cat": "bw",
        "process": "B&W Silver", "iso": 400, "wb": 5500,
        "upstream": [("olut_B09_rt", "luts/bw/olut_B09_rt.lut16", 0.55), ("olut_B18_sl", "luts/bw/olut_B18_sl.lut16", 0.45)],
        "source": "RawTherapee + JanLohse/spectral_film_lut (Ilford HP5 Plus 400)", "license": "CC BY-SA 4.0 / MIT",
        "grain": {"amount": 32, "size": 36, "roughness": 44, "type": "Cubic Panchromatic"},
        "halation": {"enabled": True, "threshold": 0.74, "amplitude": 9, "radius": 0.95, "hue": 0},
        "chroma_trim": 0.0, "white_target": 246.0, "black_target": 11.0, "grey_lock": True, "is_bw": True, "mid_gamma_norm": True,
        "desc": "Classic British panchromatic reportage monochrome with creamy midtone separation and wide latitude."
    },
    {
        "slug": "ilford_fp4_125", "name": "Ilford FP4 Plus 125", "brand": "Ilford", "cat": "bw",
        "process": "B&W Silver", "iso": 125, "wb": 5500,
        "upstream": [("olut_B08_rt", "luts/bw/olut_B08_rt.lut16", 1.0)],
        "source": "RawTherapee Film Simulation Collection (Ilford FP4 Plus 125)", "license": "CC BY-SA 4.0",
        "grain": {"amount": 16, "size": 20, "roughness": 30, "type": "Fine Silver Cubic"},
        "halation": {"enabled": True, "threshold": 0.80, "amplitude": 6, "radius": 0.80, "hue": 0},
        "chroma_trim": 0.0, "white_target": 247.0, "black_target": 10.0, "grey_lock": True, "is_bw": True, "mid_gamma_norm": True,
        "desc": "Medium-speed architectural & portrait monochrome prized for razor acutance and smooth tonal transitions."
    },
    {
        "slug": "ilford_panf_50", "name": "Ilford Pan F Plus 50", "brand": "Ilford", "cat": "bw",
        "process": "B&W High-Contrast", "iso": 50, "wb": 5500,
        "upstream": [("olut_B11_rt", "luts/bw/olut_B11_rt.lut16", 1.0)],
        "source": "RawTherapee Film Simulation Collection (Ilford Pan F Plus 50)", "license": "CC BY-SA 4.0",
        "grain": {"amount": 10, "size": 13, "roughness": 24, "type": "Ultra-Fine Silver"},
        "halation": {"enabled": True, "threshold": 0.84, "amplitude": 5, "radius": 0.75, "hue": 0},
        "chroma_trim": 0.0, "white_target": 248.0, "black_target": 8.0, "grey_lock": True, "is_bw": True, "mid_gamma_norm": True,
        "desc": "Slow-speed studio & fine-art silver monochrome with virtually invisible grain and rich gallery D-max."
    },
    {
        "slug": "ilford_delta_400", "name": "Ilford Delta 400", "brand": "Ilford", "cat": "bw",
        "process": "B&W Core-Shell", "iso": 400, "wb": 5500,
        "upstream": [("olut_B07_rt", "luts/bw/olut_B07_rt.lut16", 1.0)],
        "source": "RawTherapee Film Simulation Collection (Ilford Delta 400)", "license": "CC BY-SA 4.0",
        "grain": {"amount": 22, "size": 25, "roughness": 34, "type": "Core-Shell Tabular"},
        "halation": {"enabled": True, "threshold": 0.78, "amplitude": 7, "radius": 0.85, "hue": 0},
        "chroma_trim": 0.0, "white_target": 247.0, "black_target": 9.0, "grey_lock": True, "is_bw": True, "mid_gamma_norm": True,
        "desc": "Modern core-shell tabular crystal monochrome with clean shadow separation and refined tonal scale."
    },
    {
        "slug": "ilford_xp2_400", "name": "Ilford XP2 Super 400", "brand": "Ilford", "cat": "bw",
        "process": "C-41 Chromogenic B&W", "iso": 400, "wb": 5500,
        "upstream": [("olut_B12_rt", "luts/bw/olut_B12_rt.lut16", 1.0)],
        "source": "RawTherapee Film Simulation Collection (Ilford XP2 Super)", "license": "CC BY-SA 4.0",
        "grain": {"amount": 17, "size": 22, "roughness": 28, "type": "Chromogenic Dye Cloud"},
        "halation": {"enabled": True, "threshold": 0.78, "amplitude": 8, "radius": 0.90, "hue": 0},
        "chroma_trim": 0.0, "white_target": 247.0, "black_target": 11.0, "grey_lock": True, "is_bw": True, "mid_gamma_norm": True,
        "desc": "C-41 chromogenic monochrome forming smooth dye clouds instead of metallic silver for creamy highlight latitude."
    },
    {
        "slug": "kodak_trix_400", "name": "Kodak Tri-X 400", "brand": "Kodak B&W", "cat": "bw",
        "process": "B&W Silver", "iso": 400, "wb": 5500,
        "upstream": [("olut_B18_sl", "luts/bw/olut_B18_sl.lut16", 1.0)],
        "source": "JanLohse/spectral_film_lut (Kodak 400TX Tri-X + Polymax Grade 2)", "license": "MIT",
        "grain": {"amount": 38, "size": 40, "roughness": 50, "type": "Classic Silver Grit"},
        "halation": {"enabled": True, "threshold": 0.74, "amplitude": 10, "radius": 0.95, "hue": 0},
        "chroma_trim": 0.0, "white_target": 246.0, "black_target": 8.0, "grey_lock": True, "is_bw": True,
        "desc": "Iconic photojournalism silver-halide stock with gritty grain structure and deep D-max blacks."
    },
    {
        "slug": "kodak_tmax_100", "name": "Kodak T-Max 100", "brand": "Kodak B&W", "cat": "bw",
        "process": "B&W T-Grain", "iso": 100, "wb": 5500,
        "upstream": [("olut_B15_rt", "luts/bw/olut_B15_rt.lut16", 1.0)],
        "source": "RawTherapee Film Simulation Collection (Kodak 100TMX T-Max 100)", "license": "CC BY-SA 4.0",
        "grain": {"amount": 11, "size": 14, "roughness": 24, "type": "Micro Tabular T-Grain"},
        "halation": {"enabled": True, "threshold": 0.82, "amplitude": 5, "radius": 0.75, "hue": 0},
        "chroma_trim": 0.0, "white_target": 247.0, "black_target": 9.0, "grey_lock": True, "is_bw": True, "mid_gamma_norm": True,
        "desc": "Architectural & landscape tabular-grain monochrome with extreme resolving power and linear highlight scale."
    },
    {
        "slug": "kodak_tmax_400", "name": "Kodak T-Max 400", "brand": "Kodak B&W", "cat": "bw",
        "process": "B&W T-Grain", "iso": 400, "wb": 5500,
        "upstream": [("olut_B16_rt", "luts/bw/olut_B16_rt.lut16", 1.0)],
        "source": "RawTherapee Film Simulation Collection (Kodak T-Max 400)", "license": "CC BY-SA 4.0",
        "grain": {"amount": 20, "size": 22, "roughness": 32, "type": "Tabular T-Grain"},
        "halation": {"enabled": True, "threshold": 0.78, "amplitude": 7, "radius": 0.85, "hue": 0},
        "chroma_trim": 0.0, "white_target": 247.0, "black_target": 9.0, "grey_lock": True, "is_bw": True, "mid_gamma_norm": True,
        "desc": "Ultra-sharp tabular-grain monochrome with crisp silver highlights and minimal grain clump."
    },
    {
        "slug": "kodak_tmax_3200", "name": "Kodak T-Max P3200", "brand": "Kodak B&W", "cat": "bw",
        "process": "B&W Night Push", "iso": 3200, "wb": 5500,
        "upstream": [("olut_B17_rt", "luts/bw/olut_B17_rt.lut16", 1.0)],
        "source": "RawTherapee Film Simulation Collection (Kodak T-Max P3200)", "license": "CC BY-SA 4.0",
        "grain": {"amount": 48, "size": 46, "roughness": 58, "type": "High-Speed T-Grain"},
        "halation": {"enabled": True, "threshold": 0.68, "amplitude": 14, "radius": 1.10, "hue": 0},
        "chroma_trim": 0.0, "white_target": 245.0, "black_target": 12.0, "grey_lock": True, "is_bw": True, "mid_gamma_norm": True,
        "desc": "Expressive concert & night-street monochrome with dramatic tabular grain texture and open shadow toe."
    },
    {
        "slug": "kodak_double_x", "name": "Kodak Eastman Double-X 5222", "brand": "Kodak B&W", "cat": "bw",
        "process": "D-96 Cinema B&W", "iso": 250, "wb": 5500,
        "upstream": [("olut_B14_sl", "luts/bw/olut_B14_sl.lut16", 1.0)],
        "source": "JanLohse/spectral_film_lut (Kodak 5222 Double-X + Polymax)", "license": "MIT",
        "grain": {"amount": 35, "size": 38, "roughness": 46, "type": "Cinema Noir Silver"},
        "halation": {"enabled": True, "threshold": 0.70, "amplitude": 13, "radius": 1.05, "hue": 0},
        "chroma_trim": 0.0, "white_target": 247.0, "black_target": 7.0, "grey_lock": True, "is_bw": True,
        "desc": "Cinema noir motion picture monochrome with sculpted silver speculars and obsidian shadows."
    },
    {
        "slug": "fuji_acros_100", "name": "Fujifilm Neopan Acros 100 II", "brand": "Fujifilm B&W", "cat": "bw",
        "process": "B&W Ortho-Pan", "iso": 100, "wb": 5500,
        "upstream": [("olut_B04_rt", "luts/bw/olut_B04_rt.lut16", 0.50), ("olut_B14_sl", "luts/bw/olut_B14_sl.lut16", 0.50)],
        "source": "RawTherapee + JanLohse/spectral_film_lut (Neopan Acros 100)", "license": "CC BY-SA 4.0 / MIT",
        "grain": {"amount": 12, "size": 15, "roughness": 26, "type": "Super Fine-Sigma"},
        "halation": {"enabled": True, "threshold": 0.84, "amplitude": 5, "radius": 0.75, "hue": 0},
        "chroma_trim": 0.0, "white_target": 247.0, "black_target": 9.0, "grey_lock": True, "is_bw": True, "mid_gamma_norm": True,
        "desc": "Ultra-fine ortho-panchromatic silver monochrome rendering deep dramatic skies and silky skin greys."
    },
]

assert len(STOCK_SPECS) >= 50, f"Expected >= 50 stocks, got {len(STOCK_SPECS)}"


def srgb_to_lin(u):
    if u <= 0.0:
        return 0.0
    return u / 12.92 if u <= 0.04045 else ((u + 0.055) / 1.055) ** 2.4


def lin_to_srgb(x):
    if x <= 0.0:
        return 0.0
    if x >= 1.0:
        return 1.0
    return 12.92 * x if x <= 0.0031308 else 1.055 * (x ** (1.0 / 2.4)) - 0.055


def cbrt(x):
    return (x ** (1.0 / 3.0)) if x >= 0 else -((-x) ** (1.0 / 3.0))


def smoothstep(e0, e1, x):
    t = min(1.0, max(0.0, (x - e0) / max(1e-6, e1 - e0)))
    return t * t * (3.0 - 2.0 * t)


def lin_to_oklab(r, g, b):
    r, g, b = max(0.0, r), max(0.0, g), max(0.0, b)
    l = cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
    m = cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
    s = cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
    return (
        0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
        1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
        0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s,
    )


def oklab_to_lin_raw(L, a, b):
    l_ = L + 0.3963377774 * a + 0.2158037573 * b
    m_ = L - 0.1055613458 * a - 0.0638541728 * b
    s_ = L - 0.0894841775 * a - 1.2914855480 * b
    l, m, s = l_ * l_ * l_, m_ * m_ * m_, s_ * s_ * s_
    return (
        +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
        -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
        -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s,
    )


def gamut_compress_oklab(L, a, b):
    if L <= 0.0001:
        return (0.0, 0.0, 0.0)
    if L >= 0.9999:
        return (1.0, 1.0, 1.0)
    C = math.hypot(a, b)
    if C < 1e-6:
        r, g, bl = oklab_to_lin_raw(L, 0.0, 0.0)
        return (min(1.0, max(0.0, r)), min(1.0, max(0.0, g)), min(1.0, max(0.0, bl)))
    ua, ub = a / C, b / C
    lo, hi = 0.0, max(C * 1.15, 0.36)
    for _ in range(10):
        mid = 0.5 * (lo + hi)
        tr, tg, tb = oklab_to_lin_raw(L, mid * ua, mid * ub)
        if -1e-6 <= tr <= 1.000001 and -1e-6 <= tg <= 1.000001 and -1e-6 <= tb <= 1.000001:
            lo = mid
        else:
            hi = mid
    cmax = max(1e-5, lo)
    knee = 0.88 * cmax
    cout = knee + max(1e-5, cmax - knee) * (1.0 - math.exp(-(C - knee) / max(1e-5, cmax - knee))) if C > knee else C
    r, g, bl = oklab_to_lin_raw(L, cout * ua, cout * ub)
    return (min(1.0, max(0.0, r)), min(1.0, max(0.0, g)), min(1.0, max(0.0, bl)))


def make_png_chunk(tag, data):
    crc = zlib.crc32(tag + data) & 0xFFFFFFFF
    return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", crc)


def write_rgb8_png(filepath, width, height, rgb_bytes):
    raw_rows = bytearray()
    row_stride = width * 3
    for y in range(height):
        raw_rows.append(1)  # PNG Sub filter (bpp = 3)
        off = y * row_stride
        row = rgb_bytes[off:off + row_stride]
        for i in range(row_stride):
            prev = row[i - 3] if i >= 3 else 0
            raw_rows.append((row[i] - prev) & 0xFF)

    ihdr = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    idat = zlib.compress(bytes(raw_rows), 9)
    png = b"\x89PNG\r\n\x1a\n" + make_png_chunk(b"IHDR", ihdr) + make_png_chunk(b"IDAT", idat) + make_png_chunk(b"IEND", b"")
    with open(filepath, "wb") as f:
        f.write(png)
    return len(png)


def write_rgb16be_png(filepath, width, height, rgb16be_bytes):
    """Writes a True 16-Bit Big-Endian Truecolor RGB PNG (bitDepth=16, colorType=2, Sub filter bpp=6)."""
    raw_rows = bytearray()
    row_stride = width * 6
    for y in range(height):
        raw_rows.append(1)  # PNG Sub filter (bpp = 6 bytes)
        off = y * row_stride
        row = rgb16be_bytes[off:off + row_stride]
        for i in range(row_stride):
            prev = row[i - 6] if i >= 6 else 0
            raw_rows.append((row[i] - prev) & 0xFF)

    ihdr = struct.pack(">IIBBBBB", width, height, 16, 2, 0, 0, 0)
    idat = zlib.compress(bytes(raw_rows), 9)
    png = b"\x89PNG\r\n\x1a\n" + make_png_chunk(b"IHDR", ihdr) + make_png_chunk(b"IDAT", idat) + make_png_chunk(b"IEND", b"")
    with open(filepath, "wb") as f:
        f.write(png)
    return len(png)


def download_upstream_file(item):
    key, rel_path = item
    cache_path = os.path.join(CACHE_DIR, f"{key}.lut16")
    if os.path.exists(cache_path) and os.path.getsize(cache_path) == 215630:
        return key, cache_path
    url = HF_BASE + rel_path
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(req, timeout=25) as resp:
        data = resp.read()
    assert len(data) == 215630, f"Unexpected size for {key}: {len(data)}"
    with open(cache_path, "wb") as f:
        f.write(data)
    return key, cache_path


def load_lut16_linear(cache_path):
    raw = open(cache_path, "rb").read()
    vals = struct.unpack("<" + "H" * (33 * 33 * 33 * 3), raw[8:])
    inv = 1.0 / 65535.0
    return [srgb_to_lin(v * inv) for v in vals]


def sample_tetrahedral_u16(u16_vals, r01, g01, b01):
    """Exact Kuhn 6-simplex tetrahedral interpolation on 16-bit [0..1] float/u16 strip."""
    N = 33
    x = max(0.0, min(1.0, r01)) * (N - 1)
    y = max(0.0, min(1.0, g01)) * (N - 1)
    z = max(0.0, min(1.0, b01)) * (N - 1)
    x0, y0, z0 = min(N - 1, int(x)), min(N - 1, int(y)), min(N - 1, int(z))
    x1, y1, z1 = min(N - 1, x0 + 1), min(N - 1, y0 + 1), min(N - 1, z0 + 1)
    fx, fy, fz = x - x0, y - y0, z - z0

    def idx(ix, iy, iz):
        return (iy * (N * N) + (iz * N + ix)) * 3

    c000, c111 = idx(x0, y0, z0), idx(x1, y1, z1)
    if fx >= fy:
        if fy >= fz:
            ca, cb, w0, wa, wb, w1 = idx(x1, y0, z0), idx(x1, y1, z0), 1 - fx, fx - fy, fy - fz, fz
        elif fx >= fz:
            ca, cb, w0, wa, wb, w1 = idx(x1, y0, z0), idx(x1, y0, z1), 1 - fx, fx - fz, fz - fy, fy
        else:
            ca, cb, w0, wa, wb, w1 = idx(x0, y0, z1), idx(x1, y0, z1), 1 - fz, fz - fx, fx - fy, fy
    else:
        if fx >= fz:
            ca, cb, w0, wa, wb, w1 = idx(x0, y1, z0), idx(x1, y1, z0), 1 - fy, fy - fx, fx - fz, fz
        elif fy >= fz:
            ca, cb, w0, wa, wb, w1 = idx(x0, y1, z0), idx(x0, y1, z1), 1 - fy, fy - fz, fz - fx, fx
        else:
            ca, cb, w0, wa, wb, w1 = idx(x0, y0, z1), idx(x0, y1, z1), 1 - fz, fz - fy, fy - fx, fx
    inv = 1.0 / 65535.0
    return [
        (w0 * u16_vals[c000 + c] + wa * u16_vals[ca + c] + wb * u16_vals[cb + c] + w1 * u16_vals[c111 + c]) * inv
        for c in range(3)
    ]


def main():
    needed = {}
    for st in STOCK_SPECS:
        for k, rel, _ in st["upstream"]:
            needed[k] = rel

    print(f"Downloading/verifying {len(needed)} upstream open-source .lut16 files...")
    lut_cache = {}
    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as ex:
        for key, path in ex.map(download_upstream_file, needed.items()):
            lut_cache[key] = load_lut16_linear(path)
    print(f"Loaded {len(lut_cache)} upstream spectral LUTs into Linear RGB.")

    N = 33
    strip_w = N * N  # 1089
    strip_h = N      # 33
    master_rows_8 = bytearray()
    master_rows_16be = bytearray()
    manifest_stocks = []
    inv_nm1 = 1.0 / (N - 1)

    for idx_stock, st in enumerate(STOCK_SPECS):
        blended = [0.0] * (N * N * N * 3)
        for key, _, w in st["upstream"]:
            src = lut_cache[key]
            for i in range(len(blended)):
                blended[i] += src[i] * w

        def raw_node(ix, iy, iz):
            o = ((iz * N + iy) * N + ix) * 3
            return blended[o], blended[o + 1], blended[o + 2]

        b_r, b_g, b_b = raw_node(0, 0, 0)
        m15 = raw_node(15, 15, 15)
        m16 = raw_node(16, 16, 16)
        t_mid = 0.35
        mid_r = m15[0] * (1 - t_mid) + m16[0] * t_mid
        mid_g = m15[1] * (1 - t_mid) + m16[1] * t_mid
        mid_b = m15[2] * (1 - t_mid) + m16[2] * t_mid
        mid_y = 0.2126 * mid_r + 0.7152 * mid_g + 0.0722 * mid_b

        w_r, w_g, w_b = raw_node(32, 32, 32)
        w_y = max(1e-4, 0.2126 * w_r + 0.7152 * w_g + 0.0722 * w_b)

        target_w_lin = srgb_to_lin(st["white_target"] / 255.0)
        target_b_lin = srgb_to_lin(st["black_target"] / 255.0)
        raw_b_y = 0.2126 * b_r + 0.7152 * b_g + 0.0722 * b_b

        if st.get("grey_lock", True):
            grey_gain = (mid_y / max(1e-4, mid_r), mid_y / max(1e-4, mid_g), mid_y / max(1e-4, mid_b))
        else:
            grey_gain = (1.0, 1.0, 1.0)

        gamma_mid = 1.0
        if st.get("mid_gamma_norm"):
            post_mid_y = max(target_b_lin + 0.01, mid_y)
            norm_mid = max(0.02, min(0.95, (post_mid_y - target_b_lin) / max(1e-4, target_w_lin - target_b_lin)))
            target_norm_mid = (0.184 - target_b_lin) / (target_w_lin - target_b_lin)
            gamma_mid = math.log(target_norm_mid) / math.log(norm_mid)

        white_scale_r = target_w_lin / max(1e-4, w_r * grey_gain[0])
        white_scale_g = target_w_lin / max(1e-4, w_g * grey_gain[1])
        white_scale_b = target_w_lin / max(1e-4, w_b * grey_gain[2])

        strip_bytes_8 = bytearray(strip_w * strip_h * 3)
        strip_u16 = [0] * (strip_w * strip_h * 3)
        strip_bytes_16be = bytearray(strip_w * strip_h * 6)

        is_bw = st.get("is_bw", False)
        chroma_trim = st.get("chroma_trim", 1.0)
        cool_toe = st.get("cool_toe", 0.0)
        warm_hi = st.get("warm_hi", 0.0)
        fortia = st.get("fortia_couplers", False)
        portrait_guard = st.get("portrait_skin_guard", False)
        skin_coherence = st.get("skin_coherence", 0.0)
        hi_soft_knee = st.get("hi_soft_knee", False)

        # Accumulate 3-Zone OKLab signature for Auto-Stock Recommender (Phase 3)
        sig_zones = {"shad": [0.0, 0.0, 0.0, 0], "mid": [0.0, 0.0, 0.0, 0], "hi": [0.0, 0.0, 0.0, 0]}

        for bz in range(N):
            b_in_lin = srgb_to_lin(bz * inv_nm1)
            for gy in range(N):
                g_in_lin = srgb_to_lin(gy * inv_nm1)
                for rx in range(N):
                    r_in_lin = srgb_to_lin(rx * inv_nm1)
                    o = ((bz * N + gy) * N + rx) * 3
                    rl = blended[o] * grey_gain[0]
                    gl = blended[o + 1] * grey_gain[1]
                    bl = blended[o + 2] * grey_gain[2]

                    yl = 0.2126 * rl + 0.7152 * gl + 0.0722 * bl
                    # Adaptive upper-shoulder soft knee prevents hot hiGrey179 (>195) on high-gain daily LUTs
                    hi_exp = 2.15 if hi_soft_knee else 1.75
                    hi_start = 0.30 if hi_soft_knee else 0.24
                    s_hi = smoothstep(hi_start, max(hi_start + 0.12, w_y), yl) ** hi_exp
                    rl *= (1.0 + (white_scale_r - 1.0) * s_hi)
                    gl *= (1.0 + (white_scale_g - 1.0) * s_hi)
                    bl *= (1.0 + (white_scale_b - 1.0) * s_hi)

                    # Gentle upper-midtone compression if hi_soft_knee is active
                    if hi_soft_knee:
                        yl2 = 0.2126 * rl + 0.7152 * gl + 0.0722 * bl
                        if yl2 > 0.22:
                            t_k = smoothstep(0.22, target_w_lin, yl2)
                            comp = 1.0 - 0.11 * math.sin(t_k * math.pi)
                            rl *= comp
                            gl *= comp
                            bl *= comp

                    t_lo = 1.0 - min(1.0, max(0.0, yl / 0.08))
                    b_shift = (target_b_lin - raw_b_y) * (t_lo * t_lo)
                    rl = max(0.0, rl + b_shift)
                    gl = max(0.0, gl + b_shift)
                    bl = max(0.0, bl + b_shift)

                    if gamma_mid != 1.0:
                        span_bw = max(1e-4, target_w_lin - target_b_lin)
                        rl = (max(0.0, min(1.0, (rl - target_b_lin) / span_bw)) ** gamma_mid) * span_bw + target_b_lin
                        gl = (max(0.0, min(1.0, (gl - target_b_lin) / span_bw)) ** gamma_mid) * span_bw + target_b_lin
                        bl = (max(0.0, min(1.0, (bl - target_b_lin) / span_bw)) ** gamma_mid) * span_bw + target_b_lin

                    if is_bw:
                        yw = min(1.0, max(0.0, 0.2126 * rl + 0.7152 * gl + 0.0722 * bl))
                        rl = gl = bl = yw
                        L_sig, a_sig, b_sig = lin_to_oklab(yw, yw, yw)
                    else:
                        L, oa, ob = lin_to_oklab(rl, gl, bl)
                        C = math.hypot(oa, ob)
                        if rx == gy == bz and st.get("grey_lock", True):
                            oa, ob = 0.0, 0.0
                        else:
                            oa *= chroma_trim
                            ob *= chroma_trim

                            if portrait_guard or skin_coherence > 0.0:
                                L_in, a_in, b_in = lin_to_oklab(r_in_lin, g_in_lin, b_in_lin)
                                c_in = math.hypot(a_in, b_in)
                                if c_in > 0.014 and 0.18 < L_in < 0.92:
                                    h_in_rad = math.atan2(b_in, a_in)
                                    h_in_deg = (math.degrees(h_in_rad) + 360.0) % 360.0
                                    dh_skin = abs(((h_in_deg - 46.0 + 180.0) % 360.0) - 180.0)
                                    if dh_skin < 34.0:
                                        w_sk = (math.cos((dh_skin / 34.0) * math.pi * 0.5) ** 2)
                                        w_sk *= smoothstep(0.014, 0.030, c_in) * (1.0 - smoothstep(0.120, 0.175, c_in))
                                        w_sk *= smoothstep(0.18, 0.32, L_in) * (1.0 - smoothstep(0.82, 0.94, L_in))
                                        if w_sk > 1e-4:
                                            c_cur = math.hypot(oa, ob)
                                            h_cur = math.atan2(ob, oa)
                                            if portrait_guard:
                                                target_c = min(c_cur, c_in * 0.99)
                                                c_cur = c_cur * (1.0 - 0.86 * w_sk) + target_c * (0.86 * w_sk)
                                            coh = max(0.45 if portrait_guard else 0.0, skin_coherence)
                                            if coh > 0.0:
                                                dh_err = h_cur - h_in_rad
                                                while dh_err > math.pi:
                                                    dh_err -= 2.0 * math.pi
                                                while dh_err < -math.pi:
                                                    dh_err += 2.0 * math.pi
                                                h_cur -= dh_err * coh * w_sk
                                            oa, ob = c_cur * math.cos(h_cur), c_cur * math.sin(h_cur)

                            if cool_toe != 0.0:
                                w_sh = max(0.0, 1.0 - L / 0.50) * (1.0 - max(0.0, 1.0 - L / 0.08))
                                oa -= cool_toe * 0.45 * w_sh
                                ob -= cool_toe * w_sh
                            if warm_hi != 0.0:
                                w_hi = max(0.0, (L - 0.50) / 0.45) * (1.0 - max(0.0, (L - 0.90) / 0.10))
                                oa += warm_hi * 0.25 * w_hi
                                ob += warm_hi * w_hi
                            if fortia and C > 0.025:
                                h_deg = (math.degrees(math.atan2(ob, oa)) + 360.0) % 360.0
                                h_rad = math.atan2(ob, oa)
                                d_red = min(abs(h_deg - 18.0), abs(h_deg - 348.0), abs(h_deg + 12.0))
                                w_fl = (math.cos(min(1.0, d_red / 32.0) * math.pi * 0.5) ** 2) * smoothstep(0.05, 0.12, C)
                                d_sky = abs(((h_deg - 248.0 + 180.0) % 360.0) - 180.0)
                                w_sk = (math.cos(min(1.0, d_sky / 48.0) * math.pi * 0.5) ** 2) * smoothstep(0.03, 0.11, C)
                                c_new = math.hypot(oa, ob) * (1.0 + 0.12 * w_fl + 0.15 * w_sk)
                                h_new = h_rad - 0.11 * w_fl + 0.085 * w_sk
                                L = max(0.0, L - 0.035 * w_sk - 0.022 * w_fl)
                                oa, ob = c_new * math.cos(h_new), c_new * math.sin(h_new)

                        rl, gl, bl = gamut_compress_oklab(L, oa, ob)
                        L_sig, a_sig, b_sig = L, oa, ob

                    # Subsample every 2nd node for 3-zone OKLab signature
                    if (rx & 1) == 0 and (gy & 1) == 0 and (bz & 1) == 0:
                        zk = "shad" if L_sig < 0.38 else ("mid" if L_sig < 0.72 else "hi")
                        sig_zones[zk][0] += L_sig
                        sig_zones[zk][1] += a_sig
                        sig_zones[zk][2] += b_sig
                        sig_zones[zk][3] += 1

                    sr = lin_to_srgb(rl)
                    sg = lin_to_srgb(gl)
                    sb = lin_to_srgb(bl)

                    px_idx = (gy * strip_w + (bz * N + rx)) * 3
                    strip_bytes_8[px_idx] = int(round(sr * 255.0))
                    strip_bytes_8[px_idx + 1] = int(round(sg * 255.0))
                    strip_bytes_8[px_idx + 2] = int(round(sb * 255.0))

                    r16 = int(round(sr * 65535.0))
                    g16 = int(round(sg * 65535.0))
                    b16 = int(round(sb * 65535.0))
                    strip_u16[px_idx] = r16
                    strip_u16[px_idx + 1] = g16
                    strip_u16[px_idx + 2] = b16

                    px16_off = px_idx * 2
                    strip_bytes_16be[px16_off] = (r16 >> 8) & 0xFF
                    strip_bytes_16be[px16_off + 1] = r16 & 0xFF
                    strip_bytes_16be[px16_off + 2] = (g16 >> 8) & 0xFF
                    strip_bytes_16be[px16_off + 3] = g16 & 0xFF
                    strip_bytes_16be[px16_off + 4] = (b16 >> 8) & 0xFF
                    strip_bytes_16be[px16_off + 5] = b16 & 0xFF

        png_path = os.path.join(LUTS_DIR, f"{st['slug']}.png")
        png_bytes = write_rgb8_png(png_path, strip_w, strip_h, strip_bytes_8)
        master_rows_8.extend(strip_bytes_8)
        master_rows_16be.extend(strip_bytes_16be)

        # Quantitative Colorimetric Audit on True 16-Bit Lattice
        def s16_255(r8, g8, b8):
            rgb01 = sample_tetrahedral_u16(strip_u16, r8 / 255.0, g8 / 255.0, b8 / 255.0)
            return [round(c * 255.0, 2) for c in rgb01]

        g119 = s16_255(119, 119, 119)
        g179 = s16_255(179, 179, 179)
        sk_sh = s16_255(168, 116, 95)
        sk_hi = s16_255(194, 150, 130)
        yel = s16_255(231, 199, 31)

        # 64-step monotonicity + 1024-step 16-bit smoothness check (second difference)
        prev_l = -1.0
        monotonic_ok = True
        slopes = []
        for s_i in range(65):
            v = s_i / 64.0
            out_g = sample_tetrahedral_u16(strip_u16, v, v, v)
            cur_l = (0.2126 * out_g[0] + 0.7152 * out_g[1] + 0.0722 * out_g[2]) * 255.0
            if prev_l >= 0:
                if cur_l < prev_l - 0.15:
                    monotonic_ok = False
                slopes.append(cur_l - prev_l)
            prev_l = cur_l
        mid_slope_ratio = round(max(slopes[30], 0.1) / max(slopes[28], 0.1), 2)

        # Verify 16-bit sub-8-bit ramp continuity (2048 fine steps in shadow/midtone [0.02..0.50])
        ramp_vals = []
        for k in range(513):
            u = 0.02 + (k / 512.0) * 0.48
            out_u = sample_tetrahedral_u16(strip_u16, u, u, u)
            ramp_vals.append(0.2126 * out_u[0] + 0.7152 * out_u[1] + 0.0722 * out_u[2])
        max_second_diff = 0.0
        for k in range(1, len(ramp_vals) - 1):
            d2 = abs(ramp_vals[k + 1] - 2.0 * ramp_vals[k] + ramp_vals[k - 1])
            if d2 > max_second_diff:
                max_second_diff = d2

        _, a_sh, b_sh = lin_to_oklab(srgb_to_lin(sk_sh[0] / 255), srgb_to_lin(sk_sh[1] / 255), srgb_to_lin(sk_sh[2] / 255))
        _, a_hi, b_hi = lin_to_oklab(srgb_to_lin(sk_hi[0] / 255), srgb_to_lin(sk_hi[1] / 255), srgb_to_lin(sk_hi[2] / 255))
        _, a_in_sh, b_in_sh = lin_to_oklab(srgb_to_lin(168 / 255), srgb_to_lin(116 / 255), srgb_to_lin(95 / 255))
        chroma_ratio_sh = math.hypot(a_sh, b_sh) / max(1e-5, math.hypot(a_in_sh, b_in_sh)) if not is_bw else 0.0
        hue_drift = abs(math.degrees(math.atan2(b_hi, a_hi) - math.atan2(b_sh, a_sh))) if not is_bw else 0.0
        if hue_drift > 180:
            hue_drift = 360 - hue_drift

        oklab_sig = {}
        for zk in ("shad", "mid", "hi"):
            cnt = max(1, sig_zones[zk][3])
            oklab_sig[zk] = [round(sig_zones[zk][0] / cnt, 4), round(sig_zones[zk][1] / cnt, 4), round(sig_zones[zk][2] / cnt, 4)]

        print(
            f"[{idx_stock:2d}] {st['slug']:23s} | g119={g119[0]:5.1f} | g179={g179[0]:5.1f} | "
            f"skC={chroma_ratio_sh:.2f}x | drift={hue_drift:4.1f}deg | d2_16b={max_second_diff:.5f}"
        )

        manifest_stocks.append({
            "index": idx_stock,
            "slug": st["slug"],
            "name": st["name"],
            "brand": st["brand"],
            "category": st["cat"],
            "process": st["process"],
            "iso": st["iso"],
            "nativeWBKelvin": st["wb"],
            "experimentalFalseColor": bool(st.get("experimental_false_color", False)),
            "lutPath": f"luts/{st['slug']}.png",
            "lutSize": 33,
            "pngBytes": png_bytes,
            "grain": st["grain"],
            "halation": st["halation"],
            "oklabSignature": oklab_sig,
            "source": st["source"],
            "license": st["license"],
            "description": st["desc"],
            "telemetry": {
                "midGrey119": g119,
                "hiGrey179": g179,
                "skinShadow": sk_sh,
                "skinLit": sk_hi,
                "yellowPatch": yel,
                "skinChromaRatio": round(chroma_ratio_sh, 3),
                "skinHueGradientDriftDeg": round(hue_drift, 2),
                "midGreySlopeRatio": mid_slope_ratio,
                "max16BitSecondDiff": round(max_second_diff, 6),
                "monotonic": monotonic_ok
            }
        })

    atlas8_path = os.path.join(LUTS_DIR, "master_atlas_33.png")
    atlas8_size = write_rgb8_png(atlas8_path, strip_w, strip_h * len(STOCK_SPECS), master_rows_8)

    atlas16_path = os.path.join(LUTS_DIR, "master_atlas_33_16bit.png")
    atlas16_size = write_rgb16be_png(atlas16_path, strip_w, strip_h * len(STOCK_SPECS), master_rows_16be)

    print(f"\nWrote 8-bit  master_atlas_33.png      : {strip_w}x{strip_h * len(STOCK_SPECS)} ({atlas8_size / 1024:.1f} KB)")
    print(f"Wrote 16-bit master_atlas_33_16bit.png: {strip_w}x{strip_h * len(STOCK_SPECS)} ({atlas16_size / 1024:.1f} KB)")

    manifest = {
        "schemaVersion": "3.0.0",
        "engine": "AnalogLab Studio Pro 3.0 — 16-Bit Linear Photochemical & X-Processor 6 Engine",
        "lutFormat": {
            "dimension": 33,
            "stripWidth": 1089,
            "stripHeight": 33,
            "stockCount": len(manifest_stocks),
            "masterAtlas16Bit": "luts/master_atlas_33_16bit.png",
            "masterAtlas16BitBytes": atlas16_size,
            "masterAtlas": "luts/master_atlas_33.png",
            "masterAtlasBytes": atlas8_size,
            "bitDepth": 16,
            "interpolation": "WebGL2 RGBA16F Custom Tetrahedral (Kuhn 6-Simplex)",
            "domain": "sRGB [0,1]^3 -> Linear RGB Optical Pipeline"
        },
        "attributions": [
            "spektrafilm by Andrea Volpato (https://github.com/andreavolpato/spektrafilm) — CC BY-SA 4.0",
            "Spectral Film LUT by Jan Lohse (https://github.com/JanLohse/spectral_film_lut) — MIT License",
            "RawTherapee Film Simulation Collection by Pat David et al. — CC BY-SA 4.0",
            "flim Filmic Transform white/black normalization methodology (https://github.com/bean-mhm/flim) — MIT License",
            "Compiled open-source LUT archive via Norton0924/OpenSourceLuts"
        ],
        "stocks": manifest_stocks
    }
    manifest_path = os.path.join(ROOT_DIR, "manifest.json")
    with open(manifest_path, "w", encoding="utf-8") as f:
        json.dump(manifest, f, indent=2)
    print(f"Wrote manifest.json ({len(manifest_stocks)} 16-bit calibrated open-source LUT stocks).")


if __name__ == "__main__":
    main()
