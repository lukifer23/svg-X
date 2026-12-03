#!/usr/bin/env python3
"""Train and evaluate a small RGB restoration model on source-separated SVG pairs."""
import argparse
import copy
import json
import math
import random
import time
from pathlib import Path

import numpy as np
from PIL import Image, ImageFilter
import torch
from torch import nn
from torch.utils.data import DataLoader, Dataset

class Pairs(Dataset):
    def __init__(self, root, rows, crop=None):
        self.root, self.rows, self.crop = root, rows, crop
    def __len__(self): return len(self.rows)
    def __getitem__(self, index):
        row = self.rows[index]
        def load(key):
            with Image.open(self.root / row[key]) as image:
                return np.asarray(image.convert('RGB'), dtype=np.uint8).copy()
        noisy, clean = load('input'), load('target')
        if noisy.shape != clean.shape: raise ValueError('Unaligned pair')
        if self.crop:
            h, w = noisy.shape[:2]
            if h < self.crop or w < self.crop: raise ValueError('Image smaller than crop')
            y = random.randrange(h - self.crop + 1); x = random.randrange(w - self.crop + 1)
            noisy = noisy[y:y+self.crop, x:x+self.crop]; clean = clean[y:y+self.crop, x:x+self.crop]
            if random.random() < 0.5:
                noisy = noisy[:, ::-1]; clean = clean[:, ::-1]
        def tensor(array): return torch.from_numpy(array.copy()).permute(2, 0, 1).float().div_(255)
        return tensor(noisy), tensor(clean)

class Restorer(nn.Module):
    def __init__(self):
        super().__init__()
        layers = [nn.Conv2d(3, 32, 3, padding=1), nn.ReLU(inplace=True)]
        for _ in range(4): layers += [nn.Conv2d(32, 32, 3, padding=1), nn.ReLU(inplace=True)]
        layers += [nn.Conv2d(32, 3, 3, padding=1)]
        self.net = nn.Sequential(*layers)
    def forward(self, image): return (image + self.net(image)).clamp(0, 1)

def evaluate(model, dataset, device, limit):
    model.eval(); counts = {'raw_mse': 0.0, 'blur_mse': 0.0, 'model_mse': 0.0}; times = []
    count = min(limit, len(dataset))
    if not count: raise ValueError('Split is empty')
    with torch.inference_mode():
        for idx in range(count):
            image, target = dataset[idx]
            blurred = Image.fromarray((image.permute(1, 2, 0).numpy() * 255).round().astype('uint8')).filter(ImageFilter.GaussianBlur(0.7))
            blurred = torch.from_numpy(np.asarray(blurred).copy()).permute(2, 0, 1).float().div_(255)
            source = image.unsqueeze(0).to(device)
            if device.type == 'cuda': torch.cuda.synchronize()
            start = time.perf_counter(); predicted = model(source)
            if device.type == 'cuda': torch.cuda.synchronize()
            times.append((time.perf_counter() - start) * 1000)
            predicted = predicted.cpu().squeeze(0)
            for name, value in [('raw_mse', image), ('blur_mse', blurred), ('model_mse', predicted)]:
                counts[name] += (value - target).square().mean().item()
    stats = {key: val / count for key, val in counts.items()}
    return {'count': count, **stats, 'raw_psnr_db': -10 * math.log10(max(stats['raw_mse'], 1e-12)),
            'blur_psnr_db': -10 * math.log10(max(stats['blur_mse'], 1e-12)),
            'model_psnr_db': -10 * math.log10(max(stats['model_mse'], 1e-12)),
            'median_inference_ms': float(np.median(times))}

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('dataset', type=Path); ap.add_argument('output', type=Path)
    ap.add_argument('--steps', type=int, default=600); ap.add_argument('--batch', type=int, default=16)
    ap.add_argument('--device', choices=['cpu','cuda'], default='cuda'); ap.add_argument('--seed', type=int, default=42)
    args = ap.parse_args()
    if args.steps < 1 or args.batch < 1 or args.batch > 32: ap.error('invalid steps or batch')
    if args.device == 'cuda' and not torch.cuda.is_available(): raise RuntimeError('CUDA requested but not available')
    args.output.mkdir(parents=False, exist_ok=False)
    random.seed(args.seed); np.random.seed(args.seed); torch.manual_seed(args.seed)
    if args.device == 'cuda': torch.cuda.manual_seed_all(args.seed)
    device = torch.device(args.device)
    rows = [json.loads(line) for line in (args.dataset / 'manifest.jsonl').read_text().splitlines()]
    splits = {name: [r for r in rows if r['split'] == name] for name in ('train', 'validation', 'test')}
    if any(not rows for rows in splits.values()): raise ValueError('Every source split must contain examples')
    random.Random(args.seed).shuffle(splits['train'])
    # Evaluate distinct sources, not three augmentations of the same target.
    def unique(rows):
        seen = set(); result = []
        for row in rows:
            if row['target'] not in seen: result.append(row); seen.add(row['target'])
        return result
    validation = Pairs(args.dataset, unique(splits['validation']))
    test = Pairs(args.dataset, unique(splits['test']))
    train = Pairs(args.dataset, splits['train'], crop=96)
    loader = DataLoader(train, batch_size=args.batch, shuffle=True, num_workers=0, drop_last=True)
    model = Restorer().to(device); optimizer = torch.optim.Adam(model.parameters(), lr=0.001)
    best, best_step, best_loss = None, 0, float('inf')
    iterator = iter(loader); start = time.perf_counter()
    history = []
    for step in range(1, args.steps + 1):
        try: noisy, clean = next(iterator)
        except StopIteration: iterator = iter(loader); noisy, clean = next(iterator)
        noisy, clean = noisy.to(device), clean.to(device)
        model.train(); optimizer.zero_grad(set_to_none=True)
        predicted = model(noisy)
        loss = (predicted - clean).abs().mean()
        loss.backward(); optimizer.step()
        if step % 100 == 0 or step == args.steps:
            val = evaluate(model, validation, device, 48)
            history.append({'step':step, 'loss':loss.item(), 'validation':val})
            print(json.dumps(history[-1]), flush=True)
            if val['model_mse'] < best_loss:
                best_loss, best_step, best = val['model_mse'], step, copy.deepcopy(model.state_dict())
    model.load_state_dict(best)
    result = evaluate(model, test, device, 120)
    checkpoint = {name: value.detach().cpu().numpy() for name, value in model.state_dict().items()}
    np.savez_compressed(args.output / 'weights.npz', **checkpoint)
    sample_dir = args.output / 'samples'; sample_dir.mkdir()
    model.eval()
    with torch.inference_mode():
        for idx, row in enumerate(test.rows[:12]):
            noisy, target = test[idx]
            restored = model(noisy.unsqueeze(0).to(device)).cpu().squeeze(0).clamp(0,1)
            def save(tensor, file):
                array = (tensor.permute(1,2,0).numpy() * 255).round().astype('uint8')
                Image.fromarray(array, 'RGB').save(file)
            save(noisy, sample_dir / f'{idx:02d}-input.png')
            save(target, sample_dir / f'{idx:02d}-clean.png')
            save(restored, sample_dir / f'{idx:02d}-denoised.png')
            (sample_dir / f'{idx:02d}-source.json').write_text(json.dumps(row, indent=2) + '\n')
    report = {'seed':args.seed, 'device':str(device), 'gpu':torch.cuda.get_device_name(0) if device.type == 'cuda' else None,
              'steps':args.steps, 'batch':args.batch, 'parameters':sum(p.numel() for p in model.parameters()),
              'split_rows':{k:len(v) for k,v in splits.items()}, 'validation_unique':len(validation), 'test_unique':len(test),
              'best_step':best_step, 'training_seconds':round(time.perf_counter()-start, 2),
              'peak_gpu_bytes':torch.cuda.max_memory_allocated() if device.type == 'cuda' else None,
              'history':history, 'test':result}
    (args.output / 'report.json').write_text(json.dumps(report, indent=2) + '\n')
    print(json.dumps({'test':result, 'best_step':best_step}, indent=2), flush=True)
if __name__ == '__main__': main()
