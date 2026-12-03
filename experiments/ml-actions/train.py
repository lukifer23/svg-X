#!/usr/bin/env python3
"""Train image-to-path actions; grammar masks do not invent missing geometry."""
import argparse
import json
import random
import sys
import time
from pathlib import Path
import numpy as np
from PIL import Image
import torch
from torch import nn
ROOT=Path(__file__).resolve().parents[2]
sys.path.insert(0,str(ROOT/'experiments/ml-sequence'))
from train import ImageToSvg
ARITY={'M':2,'L':2,'H':1,'V':1,'C':6,'S':4,'Q':4,'T':2,'A':7,'Z':0}

def main():
 p=argparse.ArgumentParser();p.add_argument('data',type=Path);p.add_argument('output',type=Path);p.add_argument('--steps',type=int,default=6000);p.add_argument('--batch',type=int,default=8);p.add_argument('--samples',type=int,default=12);p.add_argument('--seed',type=int,default=42);p.add_argument('--device',choices=['cpu','cuda'],default='cuda');a=p.parse_args()
 if a.steps<1 or not 1<=a.batch<=32 or not 1<=a.samples<=24:p.error('invalid limits')
 if a.device=='cuda' and not torch.cuda.is_available():raise RuntimeError('CUDA unavailable')
 a.output.mkdir(parents=False,exist_ok=False);random.seed(a.seed);np.random.seed(a.seed);torch.manual_seed(a.seed)
 if a.device=='cuda':torch.cuda.manual_seed_all(a.seed)
 torch.set_num_threads(4);device=torch.device(a.device);meta=json.loads((a.data/'metadata.json').read_text())
 root=Path(meta['dataset']);root=root if root.is_absolute() else (a.data/root).resolve()
 rows=[json.loads(line) for line in (a.data/'examples.jsonl').read_text().splitlines()]
 commands=meta['commands'];base=meta['baseNumber'];vocab=base+1025;maximum=meta['maxActions']+2
 images=np.empty((len(rows),3,64,64),dtype=np.uint8);tokens=np.zeros((len(rows),maximum),dtype=np.int64);lengths=np.empty(len(rows),dtype=np.int32)
 for i,row in enumerate(rows):
  seq=[1]+row['actions']+[2]
  if len(seq)>maximum or any(not isinstance(t,int) or t<1 or t>=vocab for t in seq):raise ValueError('Invalid action sequence')
  tokens[i,:len(seq)]=seq;lengths[i]=len(seq)
  with Image.open(root/row['input']) as im:images[i]=np.asarray(im.convert('RGB').resize((64,64),Image.Resampling.LANCZOS),dtype=np.uint8).transpose(2,0,1)
 images=torch.from_numpy(images);tokens=torch.from_numpy(tokens)
 splits={name:np.array([i for i,row in enumerate(rows) if row['split']==name]) for name in ('train','validation','test')}
 if any(not len(v) for v in splits.values()):raise ValueError('Empty split')
 model=ImageToSvg(vocab,maximum).to(device);optim=torch.optim.AdamW(model.parameters(),lr=0.0003);criterion=nn.CrossEntropyLoss(ignore_index=0);rng=np.random.default_rng(a.seed)
 def loss(ids):
  length=int(lengths[ids].max());x=images[ids].to(device).float().div_(255);t=tokens[ids,:length].to(device)
  return criterion(model(x,t[:,:-1]).reshape(-1,vocab),t[:,1:].reshape(-1))
 best=None;best_loss=float('inf');best_step=0;history=[];start=time.perf_counter()
 for step in range(1,a.steps+1):
  model.train();optim.zero_grad(set_to_none=True);value=loss(rng.choice(splits['train'],a.batch,replace=True));value.backward();torch.nn.utils.clip_grad_norm_(model.parameters(),1);optim.step()
  if step%250==0 or step==a.steps:
   model.eval()
   with torch.inference_mode():
    subset=splits['validation'][:min(48,len(splits['validation']))]
    val=np.mean([loss(subset[i:i+a.batch]).item() for i in range(0,len(subset),a.batch)])
   history.append({'step':step,'training_loss':value.item(),'validation_loss':float(val)})
   print(json.dumps(history[-1]),flush=True)
   if val<best_loss:best_loss=val;best_step=step;best={k:v.detach().cpu().clone() for k,v in model.state_dict().items()}
 model.load_state_dict(best);model.eval();np.savez_compressed(a.output/'weights.npz',**{k:v.numpy() for k,v in best.items()})
 (a.output/'vocabulary.json').write_text(json.dumps({'commands':commands,'baseNumber':base,'maxActions':meta['maxActions'],'wrapper':meta['wrapper']},indent=2)+'\n')
 selected=[];seen=set()
 for idx in splits['test']:
  if rows[idx]['reference'] not in seen:selected.append(int(idx));seen.add(rows[idx]['reference'])
  if len(selected)>=a.samples:break
 sample_dir=a.output/'samples';sample_dir.mkdir();states=[{'cmd':None,'remaining':0,'arg':0,'complete':False,'ended':False,'actions':[]} for _ in selected]
 with torch.inference_mode():
  memory=model.encode(images[selected].to(device).float().div_(255));generated=torch.ones((len(selected),1),dtype=torch.long,device=device)
  if device.type=='cuda':torch.cuda.synchronize()
  started=time.perf_counter()
  for _ in range(meta['maxActions']):
   logits=model.decode(memory,generated)[:,-1,:];masked=torch.full_like(logits,-torch.inf)
   for i,state in enumerate(states):
    if state['ended']:masked[i,0]=0;continue
    if state['remaining']:
     if state['cmd'].upper()=='A' and state['arg'] in (3,4):
      allowed=[base+512,base+516];masked[i,allowed]=logits[i,allowed]
     elif state['cmd'].upper()=='A' and state['arg'] in (0,1):masked[i,base+512:]=logits[i,base+512:]
     else:masked[i,base:]=logits[i,base:]
    elif not state['complete']:
     allowed=[3+commands.index('M'),3+commands.index('m')];masked[i,allowed]=logits[i,allowed]
    else:
     masked[i,2]=logits[i,2];masked[i,3:base]=logits[i,3:base]
   choice=masked.argmax(dim=-1);generated=torch.cat((generated,choice[:,None]),dim=1)
   for state,token in zip(states,choice.tolist()):
    if state['ended']:continue
    if token==2:state['ended']=True;continue
    state['actions'].append(token)
    if 3<=token<base:
     state['cmd']=commands[token-3];state['remaining']=ARITY[state['cmd'].upper()];state['arg']=0
     if state['remaining']==0:state['complete']=True
    else:
     state['remaining']-=1;state['arg']+=1
     if state['remaining']==0:state['complete']=True
   if all(state['ended'] for state in states):break
  if device.type=='cuda':torch.cuda.synchronize()
  generation_seconds=time.perf_counter()-started
 records=[]
 for i,idx in enumerate(selected):
  state=states[i];parts=[]
  for token in state['actions']:
   if 3<=token<base:parts.append(commands[token-3])
   elif token>=base:parts.append(f'{(token-base-512)/4:g}')
  fragment='<path d="'+' '.join(parts)+'"/>';ident=f'{i:02d}'
  (sample_dir/f'{ident}-output.txt').write_text(fragment)
  Image.fromarray(images[idx].permute(1,2,0).numpy()).save(sample_dir/f'{ident}-input.png')
  with Image.open(root/rows[idx]['target']) as clean:clean.convert('RGB').resize((64,64),Image.Resampling.LANCZOS).save(sample_dir/f'{ident}-clean.png')
  records.append({'id':ident,'source':rows[idx]['reference'],'group':rows[idx]['group'],'ended':state['ended'],'actions':len(state['actions'])})
 report={'device':a.device,'gpu':torch.cuda.get_device_name(0) if device.type=='cuda' else None,'parameters':sum(p.numel() for p in model.parameters()),
  'steps':a.steps,'batch':a.batch,'seed':a.seed,'best_step':best_step,'split_rows':{k:len(v) for k,v in splits.items()},
  'quantization_max_mse':meta['maxQuantizationMse'],'peak_gpu_bytes':torch.cuda.max_memory_allocated() if device.type=='cuda' else None,
  'train_and_sample_seconds':round(time.perf_counter()-start,2),'batch_generation_seconds':round(generation_seconds,3),
  'wrapper':meta['wrapper'],'samples':records,'history':history,
  'warning':'Single monochrome path, max 128 actions and quarter-unit coordinates; grammar mask does not guarantee fidelity or visible output.'}
 (a.output/'report.json').write_text(json.dumps(report,indent=2)+'\n');print(json.dumps({'samples':records,'generation_seconds':generation_seconds},indent=2),flush=True)
if __name__=='__main__':main()
