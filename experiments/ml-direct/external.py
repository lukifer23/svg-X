#!/usr/bin/env python3
"""Produce direct-model SVGs for independent raster images."""
import argparse
import json
from pathlib import Path
import numpy as np
from PIL import Image
import torch
from direct import DirectSVG, SIDE, svg
ROOT=Path(__file__).resolve().parents[2]
CASES=['color-bicycle.png','realistic-still-life.png','usda-fresh-produce.jpg','usfws-rufous-hummingbird.jpg','velocipede-patent-scan.png']
p=argparse.ArgumentParser(); p.add_argument('weights',type=Path); p.add_argument('output',type=Path); p.add_argument('--device',choices=['cpu','cuda'],default='cuda'); a=p.parse_args()
if a.device=='cuda' and not torch.cuda.is_available(): raise RuntimeError('CUDA not available')
a.output.mkdir(parents=False,exist_ok=False); model=DirectSVG().to(a.device)
with np.load(a.weights,allow_pickle=False) as weights:
    if set(weights.files)!=set(model.state_dict()): raise ValueError('Checkpoint mismatch')
    model.load_state_dict({key:torch.from_numpy(weights[key].copy()) for key in weights.files})
model.eval(); records=[]
for index,name in enumerate(CASES):
    source=ROOT/'tests/fixtures/review'/name
    with Image.open(source) as image:
        rgba=image.convert('RGBA'); background=Image.new('RGBA',rgba.size,'white')
        background.alpha_composite(rgba)
        clean=background.convert('RGB').resize((SIDE,SIDE),Image.Resampling.LANCZOS)
    ident=f'{index:02d}'; clean.save(a.output/f'{ident}-input.png')
    x=torch.from_numpy(np.asarray(clean).copy()).permute(2,0,1).float().div_(255).unsqueeze(0).to(a.device)
    with torch.inference_mode(): predicted=model(x).cpu().squeeze(0).sigmoid().numpy()
    (a.output/f'{ident}-model.svg').write_text(svg(predicted))
    records.append({'id':ident,'source':str(source.relative_to(ROOT)), 'model_input':'64x64 resized RGB', 'predicted_shapes':int((predicted[:,0]>=.5).sum())})
(a.output/'sources.json').write_text(json.dumps(records,indent=2)+'\n')
print(json.dumps(records,indent=2))
