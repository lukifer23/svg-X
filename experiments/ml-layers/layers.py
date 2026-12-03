#!/usr/bin/env python3
"""Experimental image-to-layered SVG. Training data is synthetic, not general images."""
import argparse, json, time, math, random
from pathlib import Path
import numpy as np
from PIL import Image, ImageDraw
import torch
from torch import nn

SIDE=64
SLOTS=5
VERTICES=4
PARAMS=1+VERTICES*2+3

def svg(labels):
    paths=[]
    for row in labels:
        if row[0]<.5: continue
        points=np.clip(row[1:9],0,1).reshape(VERTICES,2)*SIDE
        color=np.clip(np.rint(row[9:12]*255),0,255).astype(int)
        d='M '+' L '.join(f'{x:.3f} {y:.3f}' for x,y in points)+' Z'
        paths.append('<path d="'+d+'" fill="#%02x%02x%02x"/>' % tuple(color))
    return '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64"><rect width="64" height="64" fill="white"/>'+''.join(paths)+'</svg>'

def raster(labels):
    image=Image.new('RGB',(SIDE*4,SIDE*4),'white'); draw=ImageDraw.Draw(image)
    for row in labels:
        if row[0]<.5: continue
        points=[tuple(map(float,p)) for p in (np.clip(row[1:9],0,1).reshape(VERTICES,2)*SIDE*4)]
        color=tuple(np.clip(np.rint(row[9:12]*255),0,255).astype(int))
        draw.polygon(points,fill=color)
    return image.resize((SIDE,SIDE),Image.Resampling.LANCZOS)

def create(out,count,seed):
    if count<1000 or count>100000: raise ValueError('count must be 1000–100000')
    out.mkdir(parents=False,exist_ok=False); rng=np.random.default_rng(seed)
    images=np.empty((count,SIDE,SIDE,3),np.uint8); labels=np.zeros((count,SLOTS,PARAMS),np.float32)
    for i in range(count):
        # Canonical order: a fixed sequence of potentially overlapping layers.
        n=int(rng.integers(2,SLOTS+1))
        for j in range(n):
            center=rng.uniform(.18,.82,2); radii=rng.uniform(.08,.30,2)
            angles=np.arange(4)*math.pi/2+rng.uniform(-.35,.35)+rng.uniform(-.12,.12,4)
            points=np.stack((center[0]+radii[0]*np.cos(angles),center[1]+radii[1]*np.sin(angles)),axis=1).clip(.01,.99)
            labels[i,j]=[1,*points.flatten(),*rng.uniform(.04,.96,3)]
        images[i]=np.asarray(raster(labels[i]))
        if (i+1)%5000==0: print(f'generated {i+1}',flush=True)
    indices=rng.permutation(count); a=int(count*.8); b=int(count*.9)
    np.savez_compressed(out/'data.npz',images=images,labels=labels,train=indices[:a],validation=indices[a:b],test=indices[b:])
    (out/'manifest.json').write_text(json.dumps({'seed':seed,'count':count,'license':'CC0-1.0; generated original geometry','splits':{'train':a,'validation':b-a,'test':count-b},'description':'Independent synthetic overlapping opaque four-vertex colored paths on white; 2–5 ordered paths; no photos, strokes, curves or transparency.'},indent=2)+'\n')

class Model(nn.Module):
    def __init__(self):
        super().__init__();self.net=nn.Sequential(nn.Conv2d(3,32,5,2,2),nn.ReLU(),nn.Conv2d(32,64,3,2,1),nn.ReLU(),nn.Conv2d(64,96,3,2,1),nn.ReLU(),nn.Conv2d(96,128,3,2,1),nn.ReLU(),nn.Flatten(),nn.Linear(2048,512),nn.ReLU(),nn.Linear(512,SLOTS*PARAMS))
    def forward(self,x):return self.net(x).reshape(-1,SLOTS,PARAMS)

def load_image(file):
    with Image.open(file) as im:
        if im.width*im.height>100_000_000: raise ValueError('image too large')
        im=im.convert('RGBA'); background=Image.new('RGBA',im.size,'white'); background.alpha_composite(im)
        return np.asarray(background.convert('RGB').resize((SIDE,SIDE),Image.Resampling.LANCZOS)).copy()

def model_load(file,device):
    model=Model().to(device)
    with np.load(file,allow_pickle=False) as weights:
        if set(weights.files)!=set(model.state_dict()):raise ValueError('wrong checkpoint')
        model.load_state_dict({k:torch.from_numpy(weights[k].copy()) for k in weights.files})
    return model.eval()

def infer(model,image,device):
    data=torch.from_numpy(image.copy()).permute(2,0,1).float().div_(255).unsqueeze(0).to(device)
    with torch.inference_mode():return model(data).sigmoid().cpu().numpy()[0]

def train(data,out,steps,batch,device,seed):
    if device=='cuda' and not torch.cuda.is_available():raise RuntimeError('CUDA unavailable')
    out.mkdir(parents=False,exist_ok=False);torch.set_num_threads(4);torch.manual_seed(seed);random.seed(seed);rng=np.random.default_rng(seed)
    with np.load(data/'data.npz',allow_pickle=False) as d:
        images=torch.from_numpy(d['images']).permute(0,3,1,2);labels=torch.from_numpy(d['labels']);train_ids=d['train'];val_ids=d['validation'];test_ids=d['test']
    model=Model().to(device);opt=torch.optim.AdamW(model.parameters(),lr=.0005);bce=nn.BCEWithLogitsLoss();best=float('inf');state=None;history=[];start=time.perf_counter()
    def loss(ids):
        x=images[ids].to(device).float().div_(255);y=labels[ids].to(device);pred=model(x);mask=y[:,:,0:1]
        presence=bce(pred[:,:,0],y[:,:,0]); values=pred[:,:,1:].sigmoid(); denom=mask.sum().clamp_min(1)
        geometry=((values[:,:,:8]-y[:,:,1:9]).abs()*mask).sum()/(denom*8)
        colors=((values[:,:,8:]-y[:,:,9:]).abs()*mask).sum()/(denom*3)
        return presence+8*geometry+4*colors
    for step in range(1,steps+1):
        model.train();opt.zero_grad(set_to_none=True);v=loss(rng.choice(train_ids,batch));v.backward();opt.step()
        if step%250==0 or step==steps:
            model.eval()
            with torch.inference_mode():val=float(np.mean([loss(ids).item() for ids in np.array_split(val_ids,min(16,len(val_ids)))]))
            history.append({'step':step,'training_loss':v.item(),'validation_loss':val});print(json.dumps(history[-1]),flush=True)
            if val<best:best=val;best_step=step;state={k:v.detach().cpu().clone() for k,v in model.state_dict().items()}
    model.load_state_dict(state);model.eval();np.savez_compressed(out/'weights.npz',**{k:v.numpy() for k,v in state.items()});samples=out/'samples';samples.mkdir();mses=[]
    for n,idx in enumerate(test_ids):
        array=images[idx].permute(1,2,0).numpy(); pred=infer(model,array,device);target=array.astype(np.float32)/255
        mses.append(float(np.square(np.asarray(raster(pred),dtype=np.float32)/255-target).mean()))
        if n<24:
            name=f'{n:02}';Image.fromarray(array).save(samples/f'{name}-input.png');raster(pred).save(samples/f'{name}-model.png')
            (samples/f'{name}-model.svg').write_text(svg(pred));(samples/f'{name}-target.svg').write_text(svg(labels[idx].numpy()))
    report={'device':device,'gpu':torch.cuda.get_device_name(0) if device=='cuda' else None,'parameters':sum(p.numel() for p in model.parameters()),'steps':steps,'best_step':best_step,'batch':batch,'seed':seed,'train_and_evaluation_seconds':time.perf_counter()-start,'peak_gpu_bytes':torch.cuda.max_memory_allocated() if device=='cuda' else None,'test_count':len(test_ids),'test_mse_pillow_renderer':float(np.mean(mses)),'history':history,'limitations':'At most five opaque quadrilateral paths on white, fixed 64px, synthetic data only. Not general vectorization.'}
    (out/'report.json').write_text(json.dumps(report,indent=2)+'\n');print(json.dumps({k:v for k,v in report.items() if k!='history'}),flush=True)

def main():
    p=argparse.ArgumentParser();sub=p.add_subparsers(dest='cmd',required=True)
    g=sub.add_parser('generate');g.add_argument('out',type=Path);g.add_argument('--count',type=int,default=20000);g.add_argument('--seed',type=int,default=8241)
    t=sub.add_parser('train');t.add_argument('data',type=Path);t.add_argument('out',type=Path);t.add_argument('--steps',type=int,default=3000);t.add_argument('--batch',type=int,default=64);t.add_argument('--device',default='cuda',choices=['cuda','cpu']);t.add_argument('--seed',type=int,default=42)
    f=sub.add_parser('infer');f.add_argument('weights',type=Path);f.add_argument('input',type=Path);f.add_argument('output',type=Path);f.add_argument('--device',choices=['cpu','cuda'],default='cpu')
    a=p.parse_args()
    if a.cmd=='generate':create(a.out,a.count,a.seed)
    elif a.cmd=='train':train(a.data,a.out,a.steps,a.batch,a.device,a.seed)
    else:
        torch.set_num_threads(4);model=model_load(a.weights,a.device);out=svg(infer(model,load_image(a.input),a.device))
        with a.output.open('x') as file:file.write(out)
if __name__=='__main__':main()
