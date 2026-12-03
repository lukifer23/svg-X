#!/usr/bin/env python3
"""Constrained autoregressive generation of colored SVG paths; outputs remain untrusted."""
import argparse,json,sys,time,random
from pathlib import Path
import numpy as np
from PIL import Image
import torch
from torch import nn
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'ml-sequence'))
from train import ImageToSvg
ARITY={'M':2,'L':2,'H':1,'V':1,'C':6,'S':4,'Q':4,'T':2,'A':7,'Z':0}

def make_model(meta,device):return ImageToSvg(meta['numberBase']+1025,meta['maxActions']+2).to(device)
def decode(model,images,meta,device):
    commands=meta['commands'];cb=meta['commandBase'];nb=meta['numberBase'];path=meta['pathToken'];col=meta['colorBase']
    states=[{'phase':'path','remaining':0,'cmd':None,'arg':0,'ended':False,'tokens':[]} for _ in range(len(images))]
    with torch.inference_mode():
        memory=model.encode(images.to(device));generated=torch.ones((len(states),1),dtype=torch.long,device=device)
        if device=='cuda':torch.cuda.synchronize()
        start=time.perf_counter()
        for _ in range(meta['maxActions']+1):
            logits=model.decode(memory,generated)[:,-1,:];masked=torch.full_like(logits,-torch.inf)
            for i,s in enumerate(states):
                phase=s['phase']
                if s['ended']:masked[i,0]=0
                elif phase=='path':masked[i,path]=logits[i,path]
                elif phase=='color':masked[i,col:col+16]=logits[i,col:col+16]
                elif phase=='move':
                    ids=[cb+commands.index('M'),cb+commands.index('m')];masked[i,ids]=logits[i,ids]
                elif phase=='number':
                    if s['cmd'].upper()=='A' and s['arg'] in (3,4):
                        ids=[nb+512,nb+516];masked[i,ids]=logits[i,ids]
                    elif s['cmd'].upper()=='A' and s['arg'] in (0,1):masked[i,nb+512:]=logits[i,nb+512:]
                    else:masked[i,nb:]=logits[i,nb:]
                else:
                    masked[i,2]=logits[i,2];masked[i,path]=logits[i,path];masked[i,cb:nb]=logits[i,cb:nb]
            choice=masked.argmax(dim=-1);generated=torch.cat((generated,choice[:,None]),dim=1)
            for s,t in zip(states,choice.tolist()):
                if s['ended']:continue
                if t==2:s['ended']=True;continue
                s['tokens'].append(t)
                if t==path:s['phase']='color';s['color_left']=3
                elif col<=t<col+16:
                    s['color_left']-=1
                    if not s['color_left']:s['phase']='move'
                elif cb<=t<nb:
                    s['cmd']=commands[t-cb];s['remaining']=ARITY[s['cmd'].upper()];s['arg']=0;s['phase']='number' if s['remaining'] else 'command'
                else:
                    s['remaining']-=1;s['arg']+=1
                    if not s['remaining']:s['phase']='command'
            if all(s['ended'] for s in states):break
        if device=='cuda':torch.cuda.synchronize()
        elapsed=time.perf_counter()-start
    return states,elapsed

def render_tokens(state,meta):
    if not state['ended']:return None
    tokens=state['tokens'];cb=meta['commandBase'];nb=meta['numberBase'];col=meta['colorBase'];commands=meta['commands'];out=[];i=0
    while i<len(tokens):
        if tokens[i]!=meta['pathToken']:raise ValueError('Expected path token')
        rgb=tokens[i+1:i+4];i+=4
        if len(rgb)!=3 or any(not col<=x<col+16 for x in rgb):raise ValueError('Invalid color')
        parts=[]
        while i<len(tokens) and tokens[i]!=meta['pathToken']:
            t=tokens[i];i+=1
            if cb<=t<nb:parts.append(commands[t-cb])
            elif nb<=t<nb+1025:parts.append(f'{(t-nb-512)/4:g}')
            else:raise ValueError('Invalid geometry token')
        if not parts:raise ValueError('Empty path')
        color=''.join(f'{(x-col)*17:02x}' for x in rgb);out.append(f'<path fill="#{color}" d="'+ ' '.join(parts)+'"/>')
    return meta['wrapper']['start']+''.join(out)+meta['wrapper']['end']

def load(meta,weights,device):
    model=make_model(meta,device)
    with np.load(weights,allow_pickle=False) as data:
        if set(data.files)!=set(model.state_dict()):raise ValueError('Wrong checkpoint')
        model.load_state_dict({k:torch.from_numpy(data[k].copy()) for k in data.files})
    return model.eval()

def train(a):
    if a.device=='cuda' and not torch.cuda.is_available():raise RuntimeError('CUDA unavailable')
    a.out.mkdir(parents=False,exist_ok=False);torch.set_num_threads(4);torch.manual_seed(a.seed);random.seed(a.seed);rng=np.random.default_rng(a.seed)
    meta=json.loads((a.data/'metadata.json').read_text());rows=[json.loads(x) for x in (a.data/'examples.jsonl').read_text().splitlines()];maxlen=meta['maxActions']+2;vocab=meta['numberBase']+1025
    images=np.empty((len(rows),3,64,64),np.uint8);tokens=np.zeros((len(rows),maxlen),np.int64);lengths=np.empty(len(rows),np.int32)
    for i,row in enumerate(rows):
        seq=[1]+row['actions']+[2]
        if len(seq)>maxlen or min(seq)<1 or max(seq)>=vocab:raise ValueError('Bad labels')
        tokens[i,:len(seq)]=seq;lengths[i]=len(seq)
        with Image.open(a.data/row['input']) as im:images[i]=np.asarray(im.convert('RGB')).transpose(2,0,1)
    images=torch.from_numpy(images);tokens=torch.from_numpy(tokens);splits={s:np.array([i for i,r in enumerate(rows) if r['split']==s]) for s in ('train','validation','test')}
    model=make_model(meta,a.device);opt=torch.optim.AdamW(model.parameters(),lr=.0003);criterion=nn.CrossEntropyLoss(ignore_index=0);best=float('inf');history=[];start=time.perf_counter()
    def loss(ids):
        n=int(lengths[ids].max());x=images[ids].to(a.device).float().div_(255);t=tokens[ids,:n].to(a.device)
        return criterion(model(x,t[:,:-1]).reshape(-1,vocab),t[:,1:].reshape(-1))
    for step in range(1,a.steps+1):
        model.train();opt.zero_grad(set_to_none=True);v=loss(rng.choice(splits['train'],a.batch));v.backward();torch.nn.utils.clip_grad_norm_(model.parameters(),1);opt.step()
        if step%250==0 or step==a.steps:
            model.eval();valset=splits['validation'][:min(48,len(splits['validation']))]
            with torch.inference_mode():val=float(np.mean([loss(valset[i:i+a.batch]).item() for i in range(0,len(valset),a.batch)]))
            history.append({'step':step,'training_loss':v.item(),'validation_loss':val});print(json.dumps(history[-1]),flush=True)
            if val<best:best=val;beststep=step;weights={k:v.detach().cpu().clone() for k,v in model.state_dict().items()}
    model.load_state_dict(weights);model.eval();np.savez_compressed(a.out/'weights.npz',**{k:v.numpy() for k,v in weights.items()});(a.out/'metadata.json').write_text(json.dumps(meta,indent=2)+'\n')
    ids=[];groups=set()
    for index in splits['test']:
        group=rows[index]['group']
        if group not in groups:ids.append(int(index));groups.add(group)
        if len(ids)==a.samples:break
    states,seconds=decode(model,images[ids].float().div_(255),meta,a.device);folder=a.out/'samples';folder.mkdir();records=[]
    for n,(i,s) in enumerate(zip(ids,states)):
        ident=f'{n:02}';Image.fromarray(images[i].permute(1,2,0).numpy()).save(folder/f'{ident}-input.png');svg=render_tokens(s,meta)
        if svg is not None:(folder/f'{ident}-model.svg').write_text(svg)
        records.append({'id':ident,'name':rows[i]['name'],'group':rows[i]['group'],'ended':s['ended'],'actions':len(s['tokens'])})
    report={'device':a.device,'gpu':torch.cuda.get_device_name(0) if a.device=='cuda' else None,'parameters':sum(p.numel() for p in model.parameters()),'steps':a.steps,'best_step':beststep,'batch':a.batch,'seed':a.seed,'training_and_sample_seconds':time.perf_counter()-start,'generation_batch_seconds':seconds,'peak_gpu_bytes':torch.cuda.max_memory_allocated() if a.device=='cuda' else None,'samples':records,'history':history}
    (a.out/'report.json').write_text(json.dumps(report,indent=2)+'\n');print(json.dumps({'best_step':beststep,'generation_batch_seconds':seconds,'samples':records}),flush=True)

def main():
    p=argparse.ArgumentParser();s=p.add_subparsers(dest='cmd',required=True);t=s.add_parser('train');t.add_argument('data',type=Path);t.add_argument('out',type=Path);t.add_argument('--steps',type=int,default=5000);t.add_argument('--batch',type=int,default=4);t.add_argument('--samples',type=int,default=20);t.add_argument('--seed',type=int,default=42);t.add_argument('--device',choices=['cuda','cpu'],default='cuda')
    f=s.add_parser('infer');f.add_argument('run',type=Path);f.add_argument('input',type=Path);f.add_argument('output',type=Path);f.add_argument('--device',choices=['cuda','cpu'],default='cpu');a=p.parse_args()
    if a.cmd=='train':
        if a.steps<1 or not 1<=a.batch<=16 or not 1<=a.samples<=40:p.error('invalid limits')
        train(a)
    else:
        torch.set_num_threads(4);meta=json.loads((a.run/'metadata.json').read_text());model=load(meta,a.run/'weights.npz',a.device)
        with Image.open(a.input) as im:
            if im.width*im.height>100_000_000:raise ValueError('Image too large')
            im=im.convert('RGBA');bg=Image.new('RGBA',im.size,'white');bg.alpha_composite(im);arr=np.asarray(bg.convert('RGB').resize((64,64),Image.Resampling.LANCZOS)).copy()
        x=torch.from_numpy(arr).permute(2,0,1).float().div_(255).unsqueeze(0);states,seconds=decode(model,x,meta,a.device);svg=render_tokens(states[0],meta)
        if svg is not None:
            with a.output.open('x') as file:file.write(svg)
        print(json.dumps({'ended':states[0]['ended'],'actions':len(states[0]['tokens']),'generation_ms':seconds*1000}))
if __name__=='__main__':main()
