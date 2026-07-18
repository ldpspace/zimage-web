#!/usr/bin/env python3
# maskfeather.py - expand + feather an inpaint mask to reduce seams / pasted look
# convention (same as maskgen.py): white(255)=area to repaint, black(0)=keep
# usage: python maskfeather.py <input_mask.png> <output_mask.png> [feather(0-20)] [expand(0-30)]
import sys, os
import numpy as np
from PIL import Image, ImageFilter

def main():
    if len(sys.argv) < 3:
        print("usage: maskfeather.py <input> <output> [feather] [expand] [invert]")
        sys.exit(1)
    inp, outp = sys.argv[1], sys.argv[2]
    feather = int(sys.argv[3]) if len(sys.argv) > 3 else 0
    expand = int(sys.argv[4]) if len(sys.argv) > 4 else 0
    invert = int(sys.argv[5]) if len(sys.argv) > 5 else 0

    im = Image.open(inp).convert("L")
    arr = np.asarray(im, dtype=np.float32)

    # 1) binarize: white(>=128)=repaint area
    bin_mask = (arr >= 128).astype(np.float32) * 255.0
    # 1b) invert: swap repaint/keep (handy when mask was painted backwards)
    if invert:
        bin_mask = 255.0 - bin_mask
    im2 = Image.fromarray(bin_mask.astype(np.uint8), "L")

    # 2) expand: MaxFilter(2*expand+1) morphological dilation -> paint a few px past seams
    if expand > 0:
        size = 2 * expand + 1
        im2 = im2.filter(ImageFilter.MaxFilter(size))

    # 3) feather: gaussian blur softens edges (sd-cli treats grayscale as blend weight)
    if feather > 0:
        im2 = im2.filter(ImageFilter.GaussianBlur(feather))

    # output RGB (sd-cli media_io needs white=repaint)
    im2.convert("RGB").save(outp)
    print("FEATHER_OK size=%s expand=%d feather=%d" % (im2.size, expand, feather))

if __name__ == "__main__":
    main()
