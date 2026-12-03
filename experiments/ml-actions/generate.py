#!/usr/bin/env python3
"""Generate a bounded, structured monochrome path from one raster image."""
import argparse
import json
import sys
import time
from pathlib import Path
import numpy as np
from PIL import Image
import torch
ROOT=Path(__file__).resolve().parents[2]
sys.path.insert(0,str(ROOT/'experiments/ml-sequence'))
from train import ImageToSvg
ARITY={'M':2,'L':2,'H':1,'V':1,'C':6,'S':4,'Q':4,'T':2,'A':7,'Z':0}
p=argparse.ArgumentParser();p.add_argument('weights',type=Path);p.add_argument('vocabulary',type=Path);p.add_argument('image',type=Path);p.add_argument('text_output',type=Path);p.add_argument('--device',choices=['cpu','cuda'],default='cpu');a=p.parse_args()
if a.device=='cuda' and not torch.cuda.is_available():raise RuntimeError('CUDA unavailable')
torch.set_num_threads(4);meta=json.loads(a.vocabulary.read_text());commands=meta['commands'];base=meta['baseNumber'];maximum=meta['maxActions']+2
if commands!=list('MmLlHhVvCcSsQqTtAaZz') or base!=3+len(commands) or not 3<=meta['maxActions']<=1024:raise ValueError('Invalid action vocabulary')
model=ImageToSvg(base+1025,maximum).to(a.device)
with np.load(a.weights,allow_pickle=False) as weights:
 if set(weights.files)!=set(model.state_dict()):raise ValueError('Checkpoint mismatch')
 model.load_state_dict({key:torch.from_numpy(weights[key].copy()) for key in weights.files})
with Image.open(a.image) as image:
 if image.width*image.height>100_000_000:raise ValueError('Image exceeds pixel limit')
 rgba=image.convert('RGBA');background=Image.new('RGBA',rgba.size,'white');background.alpha_composite(rgba)
 data=np.asarray(background.convert('RGB').resize((64,64),Image.Resampling.LANCZOS)).copy()
x=torch.from_numpy(data).permute(2,0,1).float().div_(255).unsqueeze(0).to(a.device);model.eval()
state={'cmd':None,'remaining':0,'arg':0,'complete':False,'ended':False,'actions':[]};started=time.perf_counter()
with torch.inference_mode():
 memory=model.encode(x);generated=torch.ones((1,1),dtype=torch.long,device=a.device)
 for _ in range(meta['maxActions']):
  logits=model.decode(memory,generated)[:,-1,:];masked=torch.full_like(logits,-torch.inf)
  if state['remaining']:
   if state['cmd'].upper()=='A' and state['arg'] in (3,4):
    allowed=[base+512,base+516];masked[0,allowed]=logits[0,allowed]
   elif state['cmd'].upper()=='A' and state['arg'] in (0,1):masked[0,base+512:]=logits[0,base+512:]
   else:masked[0,base:]=logits[0,base:]
  elif not state['complete']:
   allowed=[3+commands.index('M'),3+commands.index('m')];masked[0,allowed]=logits[0,allowed]
  else:masked[0,2]=logits[0,2];masked[0,3:base]=logits[0,3:base]
  choice=masked.argmax(dim=-1);token=choice.item();generated=torch.cat((generated,choice[:,None]),dim=1)
  if token==2:state['ended']=True;break
  state['actions'].append(token)
  if 3<=token<base:
   state['cmd']=commands[token-3];state['remaining']=ARITY[state['cmd'].upper()];state['arg']=0
   if state['remaining']==0:state['complete']=True
  else:
   state['remaining']-=1;state['arg']+=1
   if state['remaining']==0:state['complete']=True
 if a.device=='cuda':torch.cuda.synchronize()
parts=[]
for token in state['actions']:
 if 3<=token<base:parts.append(commands[token-3])
 elif token>=base:parts.append(f'{(token-base-512)/4:g}')
fragment='<path d="'+' '.join(parts)+'"/>'
with a.text_output.open('x',encoding='utf8') as file:file.write(fragment)
print(json.dumps({'ended':state['ended'],'characters':len(fragment),'actions':len(state['actions']),'generation_ms':round((time.perf_counter()-started)*1000,2)}))
