# Classic 7 YOLO / ONNX Model Pipeline

This folder provides an optional offline Python pipeline for fine-tuning a lightweight **YOLO11n / YOLOv8n** playing-card detector for **Classic 7-Seat** tables and exporting it to `data/scanner/classic/onnx/model.onnx` + `meta.json` for browser-side inference via `onnxruntime-web` (WebGPU → WASM SIMD fallback).

## Option A — Drop In an Existing Third-Party `.onnx` Model (No Python Needed)
1. Open **Trainer Studio → Classic 7-Seat Model → Tab 1 (Capture & Calibrate)**.
2. In **Third-Party Vision Model (YOLO / ONNX)**, click **Upload .onnx Model** and select any Ultralytics YOLOv8/YOLO11/YOLOv5 playing-card `.onnx` export.
3. Optionally upload a `meta.json` if the model uses a custom class ordering or mode (`corner-52`, `box-52`, `box-hybrid`, `obb-hybrid`). Standard 52-card Roboflow alphabetical ordering (`10C..QS`) works automatically without a custom `meta.json`.
4. Choose **ONNX YOLO (52-Class / Corner Detector)** or **ONNX Hybrid (YOLO Boxes + Built-in Classifier)** and click **Save Repo Default**.

## Option B — Fine-Tune a Play Lounge / Evolution YOLO11n Model Locally
All Python tooling runs strictly inside a local virtual environment inside this workspace:

```bash
python3 -m venv tools/yolo_classic/.venv
source tools/yolo_classic/.venv/bin/activate
pip install -r tools/yolo_classic/requirements.txt
```

### 1. Collect Real Frames (Optional but Highly Recommended)
In **Trainer Studio → Tab 2 (Freeze-Frame & Label)**, freeze 30–80 live frames with piled cards, fix any missed boxes/labels, and click **Save Frame for YOLO**. Frames are written to `data/scanner/classic/yolo_frames/`.

### 2. Generate the Synthetic + Real Dataset
Uses your existing labeled card patches in `data/scanner/classic/patches/` plus any Tab 2 `yolo_frames/`:

```bash
# Recommended for Play Lounge 4-corner cards (tight visible-strip boxes containing BOTH rank + suit!)
python tools/yolo_classic/gen_synthetic.py --mode box-52 --train-count 2400 --val-count 300

# Alternative: 1-class universal card-box detector (pairs with in-browser Trainer Studio classifier)
python tools/yolo_classic/gen_synthetic.py --mode box-hybrid --train-count 2000 --val-count 250
```

### 3. Fine-Tune & Export to Browser ONNX
```bash
# Standard 640x640 export (or pass --rect-w 640 --rect-h 320 for 2x faster playerArc inference!)
python tools/yolo_classic/train_export.py --weights yolo11n.pt --epochs 60 --imgsz 640 --rect-w 640 --rect-h 320
```

This automatically writes:
- `data/scanner/classic/onnx/model.onnx`
- `data/scanner/classic/onnx/meta.json`

Then switch **Backend** in Trainer Studio Tab 1 to **ONNX YOLO** (or **ONNX Hybrid**) and use **Tab 4 → Compare Built-in vs ONNX** on a saved 8s Burst Clip to benchmark accuracy, duplicates, and ms/frame!
