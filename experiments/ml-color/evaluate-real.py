#!/usr/bin/env python3
"""Assess a pilot on independently sourced artwork and photos with synthetic degradation."""
import argparse
import io
import json
from pathlib import Path
import numpy as np
from PIL import Image, ImageFilter
import torch
from train import Restorer

ROOT = Path(__file__).resolve().parents[2]
CASES = ['color-bicycle.png', 'realistic-still-life.png', 'usda-fresh-produce.jpg', 'usfws-rufous-hummingbird.jpg', 'velocipede-patent-scan.png']

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('weights', type=Path); parser.add_argument('output', type=Path)
    parser.add_argument('--device', choices=['cpu','cuda'], default='cuda'); args = parser.parse_args()
    if args.device == 'cuda' and not torch.cuda.is_available(): raise RuntimeError('CUDA requested but not available')
    args.output.mkdir(parents=False, exist_ok=False)
    samples = args.output / 'samples'; samples.mkdir()
    device = torch.device(args.device); model = Restorer().to(device)
    with np.load(args.weights, allow_pickle=False) as weights:
        current = model.state_dict()
        if set(weights.files) != set(current): raise ValueError('Checkpoint does not match model')
        model.load_state_dict({key: torch.from_numpy(weights[key].copy()) for key in weights.files})
    model.eval(); reports = []
    for i, name in enumerate(CASES):
        source = ROOT / 'tests/fixtures/review' / name
        with Image.open(source) as im:
            rgba = im.convert('RGBA'); background = Image.new('RGBA', rgba.size, 'white')
            background.alpha_composite(rgba)
            image = background.convert('RGB'); image.thumbnail((384, 384), Image.Resampling.LANCZOS)
        clean = np.asarray(image, dtype=np.uint8)
        rng = np.random.default_rng(1701 + i)
        x = np.linspace(0, 1, clean.shape[1], dtype=np.float32)[None,:,None]
        paper = 1 - 0.22 * x
        faded = (255 - (255 - clean.astype(np.float32)) * 0.70) * paper
        noisy = np.clip(faded + rng.normal(0, 4, faded.shape), 0, 255).astype('uint8')
        buffer = io.BytesIO(); Image.fromarray(noisy).save(buffer, format='JPEG', quality=82)
        buffer.seek(0); noisy = np.asarray(Image.open(buffer).convert('RGB')).copy()
        blurred = np.asarray(Image.fromarray(noisy).filter(ImageFilter.GaussianBlur(0.7))).copy()
        tensor = torch.from_numpy(noisy).permute(2,0,1).float().div_(255).unsqueeze(0).to(device)
        with torch.inference_mode(): restored = model(tensor).cpu().squeeze(0).permute(1,2,0).numpy()
        restored = (restored.clip(0,1)*255).round().astype('uint8')
        item = {'source':str(source.relative_to(ROOT)), 'width':clean.shape[1], 'height':clean.shape[0], 'corruption':'fade 0.70, horizontal shadow 0.22, Gaussian sigma 4, JPEG quality 82'}
        for label, value in [('raw',noisy),('blur',blurred),('model',restored)]:
            mse = float(np.square((value.astype(np.float32)-clean.astype(np.float32))/255).mean())
            item[label+'_mse'] = mse; item[label+'_psnr_db'] = float(-10*np.log10(max(mse, 1e-12)))
        ident = f'{i:02d}'
        for label,value in [('input',noisy),('clean',clean),('denoised',restored)]: Image.fromarray(value).save(samples / f'{ident}-{label}.png')
        (samples / f'{ident}-source.json').write_text(json.dumps({'group':name, **item}, indent=2)+'\n')
        reports.append(item); print(json.dumps(item), flush=True)
    (args.output/'report.json').write_text(json.dumps({'note':'Independent real image sources; degradation is synthetic and no real clean ground truth was inferred.', 'cases':reports},indent=2)+'\n')
if __name__ == '__main__': main()
