#!/usr/bin/env python3
"""Match the quant publisher's 2048-square, gray-pad image preparation."""
import argparse
from pathlib import Path
from PIL import Image,ImageOps
p=argparse.ArgumentParser();p.add_argument('input',type=Path);p.add_argument('output',type=Path);a=p.parse_args()
if a.output.exists():raise FileExistsError(a.output)
with Image.open(a.input) as img:
 if img.width*img.height>100_000_000:raise ValueError('Image exceeds pixel limit')
 rgba=ImageOps.exif_transpose(img).convert('RGBA');white=Image.new('RGB',rgba.size,'white');white.paste(rgba,mask=rgba.getchannel('A'));ImageOps.pad(white,(2048,2048),method=Image.Resampling.BICUBIC,color=(127,127,127)).save(a.output)
