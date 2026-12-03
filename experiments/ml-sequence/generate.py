#!/usr/bin/env python3
"""Generate untrusted SVG text from a raster using a saved sequence checkpoint."""
import argparse
import json
import time
from pathlib import Path
import numpy as np
from PIL import Image
import torch
from train import ImageToSvg

p=argparse.ArgumentParser();p.add_argument('weights',type=Path);p.add_argument('vocabulary',type=Path);p.add_argument('image',type=Path);p.add_argument('text_output',type=Path)
p.add_argument('--device',choices=['cpu','cuda'],default='cpu');a=p.parse_args()
if a.device=='cuda' and not torch.cuda.is_available():raise RuntimeError('CUDA not available')
torch.set_num_threads(4);meta=json.loads(a.vocabulary.read_text());chars=meta['characters'];maximum=meta['maxChars']+2
if not isinstance(chars,list) or len(chars)>512 or not 66<=maximum<=1026:raise ValueError('Invalid vocabulary')
model=ImageToSvg(len(chars)+3,maximum).to(a.device)
with np.load(a.weights,allow_pickle=False) as weights:
 if set(weights.files)!=set(model.state_dict()):raise ValueError('Checkpoint mismatch')
 model.load_state_dict({key:torch.from_numpy(weights[key].copy()) for key in weights.files})
with Image.open(a.image) as image:
 if image.width*image.height>100_000_000:raise ValueError('Image exceeds pixel limit')
 rgba=image.convert('RGBA');background=Image.new('RGBA',rgba.size,'white');background.alpha_composite(rgba)
 data=np.asarray(background.convert('RGB').resize((64,64),Image.Resampling.LANCZOS)).copy()
x=torch.from_numpy(data).permute(2,0,1).float().div_(255).unsqueeze(0).to(a.device);model.eval()
start=time.perf_counter();ended=False
with torch.inference_mode():
 memory=model.encode(x);tokens=torch.ones((1,1),dtype=torch.long,device=a.device)
 for _ in range(meta['maxChars']+1):
  next_token=model.decode(memory,tokens)[:,-1,:].argmax(dim=-1);tokens=torch.cat((tokens,next_token[:,None]),dim=1)
  if next_token.item()==2:ended=True;break
 if a.device=='cuda':torch.cuda.synchronize()
text=''.join(chars[t-3] for t in tokens[0,1:].tolist() if 3<=t<len(chars)+3)
with a.text_output.open('x',encoding='utf8') as file:file.write(text)
print(json.dumps({'ended':ended,'characters':len(text),'generation_ms':round((time.perf_counter()-start)*1000,2)}))
