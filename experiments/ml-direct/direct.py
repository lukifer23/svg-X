#!/usr/bin/env python3
"""Direct, bounded raster-to-SVG experiment; no tracer is used by the model."""
import argparse
import json
import math
import random
import time
from pathlib import Path
import numpy as np
from PIL import Image, ImageDraw
import torch
from torch import nn

SIDE = 64
SLOTS = 4

def raster(shapes):
    scale = 4
    image = Image.new('RGB', (SIDE*scale, SIDE*scale), 'white')
    draw = ImageDraw.Draw(image)
    for present, kind, x, y, rx, ry, r, g, b in shapes:
        if present < .5: continue
        box = tuple(round(v * SIDE * scale) for v in (x-rx, y-ry, x+rx, y+ry))
        fill = tuple(int(round(max(0,min(1,c))*255)) for c in (r,g,b))
        (draw.ellipse if kind >= .5 else draw.rectangle)(box, fill=fill)
    return image.resize((SIDE,SIDE), Image.Resampling.LANCZOS)

def svg(shapes):
    elements = []
    for present, kind, x, y, rx, ry, r, g, b in shapes:
        if present < .5: continue
        x,y,rx,ry = (float(v)*SIDE for v in (x,y,rx,ry))
        color = '#%02x%02x%02x' % tuple(int(round(max(0,min(1,c))*255)) for c in (r,g,b))
        if kind >= .5:
            elements.append(f'<ellipse cx="{x:.3f}" cy="{y:.3f}" rx="{rx:.3f}" ry="{ry:.3f}" fill="{color}"/>')
        else:
            elements.append(f'<rect x="{x-rx:.3f}" y="{y-ry:.3f}" width="{2*rx:.3f}" height="{2*ry:.3f}" fill="{color}"/>')
    return '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64"><rect width="64" height="64" fill="#fff"/>' + ''.join(elements) + '</svg>'

def generate(out, count, seed):
    if count < 1000 or count > 50000: raise ValueError('count must be 1000–50000')
    out.mkdir(parents=False, exist_ok=False)
    rng = np.random.default_rng(seed)
    images = np.empty((count,SIDE,SIDE,3), dtype=np.uint8)
    labels = np.zeros((count,SLOTS,9), dtype=np.float32)
    for i in range(count):
        while True:
            present = rng.random(SLOTS) < .70
            if present.any(): break
        for slot in range(SLOTS):
            cx = (.25 if slot % 2 == 0 else .75) + rng.uniform(-.075,.075)
            cy = (.25 if slot < 2 else .75) + rng.uniform(-.075,.075)
            rx, ry = rng.uniform(.055,.155,2)
            color = rng.uniform(.03,.85,3)
            labels[i,slot] = [present[slot],rng.integers(0,2),cx,cy,rx,ry,*color]
        images[i] = np.asarray(raster(labels[i]))
    # Split by source image before any augmentation; no source is reused.
    indices = rng.permutation(count)
    a, b = int(count*.8), int(count*.9)
    np.savez_compressed(out/'data.npz', images=images, labels=labels, train=indices[:a], validation=indices[a:b], test=indices[b:])
    (out/'manifest.json').write_text(json.dumps({'seed':seed,'count':count,'shape_vocabulary':['rectangle','ellipse'],'slots':4,
        'resolution':[SIDE,SIDE],'splits':{'train':a,'validation':b-a,'test':count-b},
        'limitations':'Original synthetic non-overlapping flat colored shapes on white; not general image vectorization.'},indent=2)+'\n')
    print(f'Generated {count} independently sampled raster/vector examples', flush=True)

class DirectSVG(nn.Module):
    def __init__(self):
        super().__init__()
        self.encoder = nn.Sequential(nn.Conv2d(3,32,5,stride=2,padding=2), nn.ReLU(),
            nn.Conv2d(32,64,3,stride=2,padding=1), nn.ReLU(),
            nn.Conv2d(64,96,3,stride=2,padding=1), nn.ReLU(),
            nn.Conv2d(96,128,3,stride=2,padding=1), nn.ReLU(), nn.Flatten(),
            nn.Linear(128*4*4,256), nn.ReLU(), nn.Linear(256,SLOTS*9))
    def forward(self, x): return self.encoder(x).view(-1,SLOTS,9)

def train(data_dir, out, steps, batch, device_name, seed):
    if steps < 1 or batch < 1 or batch > 128: raise ValueError('invalid training limits')
    if device_name == 'cuda' and not torch.cuda.is_available(): raise RuntimeError('CUDA not available')
    out.mkdir(parents=False, exist_ok=False)
    random.seed(seed); np.random.seed(seed); torch.manual_seed(seed)
    if device_name == 'cuda': torch.cuda.manual_seed_all(seed)
    device = torch.device(device_name)
    with np.load(data_dir/'data.npz',allow_pickle=False) as dataset:
        images = torch.from_numpy(dataset['images']).permute(0,3,1,2).float().div_(255)
        labels = torch.from_numpy(dataset['labels'])
        train_ids = dataset['train']; val_ids = dataset['validation']; test_ids = dataset['test']
    model = DirectSVG().to(device); optimizer = torch.optim.Adam(model.parameters(),lr=.001)
    bce = nn.BCEWithLogitsLoss(reduction='none')
    def loss_and_metrics(ids, training=False):
        x = images[ids].to(device); truth = labels[ids].to(device); pred = model(x)
        mask = truth[:,:,0]
        present = bce(pred[:,:,0], mask).mean()
        kind = (bce(pred[:,:,1], truth[:,:,1]) * mask).sum() / mask.sum().clamp_min(1)
        values = pred[:,:,2:].sigmoid()
        box = ((values[:,:,:4]-truth[:,:,2:6]).abs() * mask.unsqueeze(-1)).sum() / (mask.sum().clamp_min(1)*4)
        colors = ((values[:,:,4:]-truth[:,:,6:]).abs() * mask.unsqueeze(-1)).sum() / (mask.sum().clamp_min(1)*3)
        return present + kind + 8*box + 4*colors
    rng = np.random.default_rng(seed)
    best_loss = float('inf'); best = None; best_step = 0; history = []; start = time.perf_counter()
    for step in range(1,steps+1):
        model.train(); optimizer.zero_grad(set_to_none=True)
        loss = loss_and_metrics(rng.choice(train_ids, size=batch, replace=True), True); loss.backward(); optimizer.step()
        if step % 100 == 0 or step == steps:
            model.eval()
            with torch.inference_mode(): validation = np.mean([loss_and_metrics(val_ids[i:i+128]).item() for i in range(0,len(val_ids),128)])
            record = {'step':step,'training_loss':loss.item(),'validation_loss':float(validation)}
            history.append(record); print(json.dumps(record),flush=True)
            if validation < best_loss:
                best_loss = validation; best_step = step
                best = {k:v.detach().cpu().clone() for k,v in model.state_dict().items()}
    model.load_state_dict(best); model.eval()
    samples = out/'samples'; samples.mkdir()
    mse = 0.; presence_correct = 0; shape_correct = 0; present_count = 0
    with torch.inference_mode():
        for n,idx in enumerate(test_ids):
            raw = model(images[idx:idx+1].to(device)).cpu().squeeze(0)
            decoded = torch.cat((raw[:,:2].sigmoid(),raw[:,2:].sigmoid()),dim=1).numpy()
            gt = labels[idx].numpy(); predicted = np.asarray(raster(decoded), dtype=np.float32)/255
            target = images[idx].permute(1,2,0).numpy(); mse += float(np.square(predicted-target).mean())
            presence_correct += int(((decoded[:,0]>=.5)==(gt[:,0]>=.5)).sum())
            mask = gt[:,0]>=.5; shape_correct += int(((decoded[:,1]>=.5)==(gt[:,1]>=.5))[mask].sum()); present_count += int(mask.sum())
            if n < 24:
                ident=f'{n:02d}'
                Image.fromarray((target*255).round().astype('uint8')).save(samples/f'{ident}-input.png')
                raster(decoded).save(samples/f'{ident}-model.png')
                (samples/f'{ident}-model.svg').write_text(svg(decoded))
                (samples/f'{ident}-target.svg').write_text(svg(gt))
    mse /= len(test_ids)
    np.savez_compressed(out/'weights.npz', **{k:v.numpy() for k,v in best.items()})
    report = {'device':device_name,'gpu':torch.cuda.get_device_name(0) if device.type=='cuda' else None,
        'parameters':sum(p.numel() for p in model.parameters()),'steps':steps,'batch':batch,'seed':seed,
        'best_step':best_step,'total_seconds':round(time.perf_counter()-start,2),
        'peak_gpu_bytes':torch.cuda.max_memory_allocated() if device.type=='cuda' else None,
        'test_count':len(test_ids),'test_mse':mse,'test_psnr_db':-10*math.log10(max(mse,1e-12)),
        'presence_accuracy':presence_correct/(len(test_ids)*SLOTS),'shape_accuracy_given_present':shape_correct/present_count,'history':history,
        'limitations':'Direct SVG prediction for up to four non-overlapping rectangles and ellipses on white; no freeform paths, text or general photographs.'}
    (out/'report.json').write_text(json.dumps(report,indent=2)+'\n'); print(json.dumps(report,indent=2),flush=True)

def infer(weights_path, input_path, output_path, device_name):
    if device_name == 'cuda' and not torch.cuda.is_available(): raise RuntimeError('CUDA not available')
    device = torch.device(device_name); model = DirectSVG().to(device)
    with np.load(weights_path, allow_pickle=False) as weights:
        if set(weights.files) != set(model.state_dict()): raise ValueError('Checkpoint does not match model')
        model.load_state_dict({key:torch.from_numpy(weights[key].copy()) for key in weights.files})
    with Image.open(input_path) as image:
        if image.width * image.height > 100_000_000: raise ValueError('Image exceeds pixel limit')
        background = Image.new('RGBA', image.size, 'white')
        background.alpha_composite(image.convert('RGBA'))
        data = np.asarray(background.convert('RGB').resize((SIDE,SIDE),Image.Resampling.LANCZOS)).copy()
    tensor = torch.from_numpy(data).permute(2,0,1).float().div_(255).unsqueeze(0).to(device)
    model.eval()
    with torch.inference_mode(): decoded = model(tensor).cpu().squeeze(0).sigmoid().numpy()
    with output_path.open('x', encoding='utf8') as file: file.write(svg(decoded))
    print(json.dumps({'svg':str(output_path),'input_size':list(data.shape[:2]),'shape_count':int((decoded[:,0]>=.5).sum())}))

def main():
    p = argparse.ArgumentParser(); sub = p.add_subparsers(dest='cmd',required=True)
    g = sub.add_parser('generate'); g.add_argument('output',type=Path); g.add_argument('--count',type=int,default=8000); g.add_argument('--seed',type=int,default=314)
    t = sub.add_parser('train'); t.add_argument('dataset',type=Path); t.add_argument('output',type=Path); t.add_argument('--steps',type=int,default=1500); t.add_argument('--batch',type=int,default=64); t.add_argument('--device',choices=['cpu','cuda'],default='cuda'); t.add_argument('--seed',type=int,default=2718)
    f = sub.add_parser('infer'); f.add_argument('weights',type=Path); f.add_argument('input',type=Path); f.add_argument('output',type=Path); f.add_argument('--device',choices=['cpu','cuda'],default='cpu')
    a=p.parse_args()
    if a.cmd=='generate': generate(a.output,a.count,a.seed)
    elif a.cmd=='train': train(a.dataset,a.output,a.steps,a.batch,a.device,a.seed)
    else: infer(a.weights,a.input,a.output,a.device)
if __name__ == '__main__': main()
