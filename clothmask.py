#!/usr/bin/env python3
# clothmask.py - human-parsing one-click clothing mask (SCHP-ATR-18, INT8 ONNX)
# input portrait -> ONNX inference (18-class semantics) -> extract clothing pixels by region -> white=clothing mask
# deps: onnxruntime / numpy / PIL (cv2 not required)
import sys
import os
import numpy as np
from PIL import Image, ImageFilter
import onnxruntime as ort

# ---- ATR 18-class standard id2label (SCHP / ATR agreed order) ----
# 0 Background 1 Hat 2 Hair 3 Sunglasses 4 Upper-clothes 5 Skirt 6 Pants
# 7 Dress 8 Belt 9 L-shoe 10 R-shoe 11 Face 12 L-leg 13 R-leg 14 L-arm 15 R-arm 16 Bag 17 Scarf
CLOTH_CLASSES = {
    'upper': [4],        # upper clothes
    'lower': [5, 6],     # skirt + pants
    'dress': [7],        # dress
}
ALL_CLOTH = [4, 5, 6, 7]
# model sits next to this script, under ./models/
MODEL_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)),
                          'models', 'schp-atr-18-int8-static.onnx')


def resolve_ids(regions):
    if regions == 'all' or not regions:
        return set(ALL_CLOTH)
    ids = set()
    for r in regions.split(','):
        r = r.strip().lower()
        if r in CLOTH_CLASSES:
            ids.update(CLOTH_CLASSES[r])
    return ids if ids else set(ALL_CLOTH)


def main():
    if len(sys.argv) < 3:
        print("usage: clothmask.py <input> <output> [regions] [feather] [expand]")
        print("  regions: all | upper | lower | dress | upper,lower | ... (default all)")
        print("  feather: 0-20 (default 4)   expand: 0-40 (default 6)")
        sys.exit(1)

    inp, outp = sys.argv[1], sys.argv[2]
    regions = sys.argv[3] if len(sys.argv) > 3 else 'all'
    feather = int(sys.argv[4]) if len(sys.argv) > 4 else 4
    expand = int(sys.argv[5]) if len(sys.argv) > 5 else 6

    cloth_ids = resolve_ids(regions)

    im = Image.open(inp).convert('RGB')
    W, H = im.size
    img512 = im.resize((512, 512), Image.BILINEAR)
    arr = np.asarray(img512, dtype=np.float32) / 255.0
    mean = np.array([0.485, 0.456, 0.406], dtype=np.float32)
    std = np.array([0.229, 0.224, 0.225], dtype=np.float32)
    arr = (arr - mean) / std
    arr = arr.transpose(2, 0, 1)[None].astype(np.float32)  # NCHW

    if not os.path.exists(MODEL_PATH):
        print("MODEL NOT FOUND:", MODEL_PATH)
        sys.exit(2)

    sess = ort.InferenceSession(MODEL_PATH, providers=['CPUExecutionProvider'])
    iname = sess.get_inputs()[0].name
    logits = sess.run(['logits'], {iname: arr})[0]  # (1,18,512,512)
    seg = logits.argmax(axis=1)[0].astype(np.int32)  # (512,512)

    mask = np.isin(seg, list(cloth_ids)).astype(np.uint8) * 255
    maskim = Image.fromarray(mask, 'L').resize((W, H), Image.NEAREST)

    if expand > 0:
        maskim = maskim.filter(ImageFilter.MaxFilter(size=expand * 2 + 1))
    if feather > 0:
        maskim = maskim.filter(ImageFilter.GaussianBlur(radius=max(1.0, feather / 2.0)))
        maskim = maskim.point(lambda p: 255 if p > 127 else 0)

    maskim.save(outp)
    cov = float(np.asarray(maskim).mean()) / 255.0
    print("clothmask done regions=%s cloth_ids=%s coverage=%.1f%% -> %s"
          % (regions, sorted(cloth_ids), cov * 100, outp))


if __name__ == '__main__':
    main()
