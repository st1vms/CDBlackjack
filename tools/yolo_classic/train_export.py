#!/usr/bin/env python3
"""
train_export.py — Fine-tune a lightweight YOLO11n / YOLOv8n model on the Classic 7 dataset
and export model.onnx + meta.json directly into data/scanner/classic/onnx/ so the browser
scanner & Trainer Studio pick it up immediately via onnxruntime-web.

Usage (inside workspace virtual environment):
  python tools/yolo_classic/gen_synthetic.py --mode box-52
  python tools/yolo_classic/train_export.py --weights yolo11n.pt --epochs 60 --imgsz 640 --rect-w 640 --rect-h 320
"""

import argparse
import datetime
import json
import shutil
from pathlib import Path

from ultralytics import YOLO


def main():
    parser = argparse.ArgumentParser(description="Fine-tune YOLO for Classic 7 and export browser-ready ONNX")
    parser.add_argument("--data", default="tools/yolo_classic/dataset_out/data.yaml", help="Path to data.yaml")
    parser.add_argument("--weights", default="yolo11n.pt", help="Base Ultralytics or 3rd-party playing-card .pt checkpoint")
    parser.add_argument("--epochs", type=int, default=60)
    parser.add_argument("--batch", type=int, default=16)
    parser.add_argument("--imgsz", type=int, default=640, help="Square input size (or use --rect-w / --rect-h)")
    parser.add_argument("--rect-w", type=int, default=0, help="Optional rectangular export width (e.g. 640)")
    parser.add_argument("--rect-h", type=int, default=0, help="Optional rectangular export height (e.g. 320)")
    parser.add_argument("--device", default="", help="CUDA device (e.g. '0') or 'cpu' (auto if empty)")
    parser.add_argument("--half", action="store_true", help="Export FP16 weights (WebGPU recommended; off for max WASM compat)")
    parser.add_argument("--out-dir", default="data/scanner/classic/onnx", help="Destination directory for model.onnx + meta.json")
    parser.add_argument("--run-dir", default="tools/yolo_classic/runs", help="Ultralytics training run directory")
    args = parser.parse_args()

    data_yaml = Path(args.data).resolve()
    if not data_yaml.is_file():
        raise FileNotFoundError(f"Missing {data_yaml}. Run gen_synthetic.py first.")

    ds_meta_path = data_yaml.parent / "dataset_meta.json"
    ds_meta = json.loads(ds_meta_path.read_text(encoding="utf-8")) if ds_meta_path.is_file() else {}
    mode = ds_meta.get("mode", "box-52")
    classes = ds_meta.get("classes", [])

    model = YOLO(args.weights)
    train_kwargs = dict(
        data=str(data_yaml),
        epochs=args.epochs,
        imgsz=args.imgsz,
        batch=args.batch,
        project=str(Path(args.run_dir).resolve()),
        name=f"classic_{mode}",
        exist_ok=True,
        # Playing cards are orientation-sensitive (6 vs 9, rank top-left) — disable left-right / up-down mirror flips!
        fliplr=0.0,
        flipud=0.0,
        hsv_h=0.015,
        hsv_s=0.35,
        hsv_v=0.35,
        degrees=10.0,
        translate=0.10,
        scale=0.35,
        mosaic=0.45,
        close_mosaic=10,
    )
    if args.device:
        train_kwargs["device"] = args.device

    print(f"Starting YOLO fine-tune ({args.weights}, mode={mode}, epochs={args.epochs})...")
    results = model.train(**train_kwargs)

    best_pt = Path(model.trainer.best)
    print(f"Training complete. Best weights: {best_pt}")

    best_model = YOLO(str(best_pt))
    val_res = best_model.val(data=str(data_yaml), imgsz=args.imgsz)
    map50 = float(getattr(val_res.box, "map50", 0.0)) if getattr(val_res, "box", None) else 0.0
    map5095 = float(getattr(val_res.box, "map", 0.0)) if getattr(val_res, "box", None) else 0.0
    print(f"Validation mAP@50 = {map50:.4f}, mAP@50-95 = {map5095:.4f}")

    export_imgsz = [args.rect_h, args.rect_w] if (args.rect_w >= 64 and args.rect_h >= 64) else args.imgsz
    in_w = args.rect_w if (args.rect_w >= 64 and args.rect_h >= 64) else args.imgsz
    in_h = args.rect_h if (args.rect_w >= 64 and args.rect_h >= 64) else args.imgsz

    exported_path = Path(
        best_model.export(
            format="onnx",
            imgsz=export_imgsz,
            opset=17,
            simplify=True,
            dynamic=False,
            half=bool(args.half),
        )
    )

    out_dir = Path(args.out_dir).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)
    target_onnx = out_dir / "model.onnx"
    shutil.copy2(exported_path, target_onnx)

    if not classes and hasattr(best_model, "names"):
        names = best_model.names
        classes = [names[i] for i in sorted(names.keys())] if isinstance(names, dict) else list(names)

    meta = {
        "version": 1,
        "mode": mode,
        "layout": "yolov8",
        "isObb": False,
        "inputW": int(in_w),
        "inputH": int(in_h),
        "confThresh": 0.35,
        "iouThresh": 0.45,
        "classes": classes,
        "baseWeights": args.weights,
        "trainedAt": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        "metrics": {
            "mAP50": round(map50, 4),
            "mAP50_95": round(map5095, 4),
        },
    }
    (out_dir / "meta.json").write_text(json.dumps(meta, indent=2) + "\n", encoding="utf-8")
    print(f"Installed ONNX model -> {target_onnx} ({target_onnx.stat().st_size / (1024 * 1024):.2f} MB)")
    print(f"Installed metadata   -> {out_dir / 'meta.json'}")
    print("Reload Trainer Studio / Live Scanner and select the ONNX backend in Tab 1!")


if __name__ == "__main__":
    main()
