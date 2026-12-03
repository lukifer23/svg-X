#!/usr/bin/env python3
"""Measure direct model and native tracer using the same held-out input files."""
import argparse
import json
import os
import statistics
import subprocess
import sys
import tempfile
import time
from pathlib import Path
import numpy as np
from PIL import Image
import torch
from direct import DirectSVG, SIDE, svg

ROOT=Path(__file__).resolve().parents[2]
BINARY=ROOT/'experiments/native-prototype/build/svgx-native-prototype'
SCRIPT=ROOT/'experiments/ml-direct/direct.py'

def median(values): return round(statistics.median(values),2)
def main():
    p=argparse.ArgumentParser();p.add_argument('run',type=Path);p.add_argument('--device',choices=['cpu','cuda'],default='cuda');a=p.parse_args()
    if a.device=='cuda' and not torch.cuda.is_available(): raise RuntimeError('CUDA unavailable')
    torch.set_num_threads(4); device=torch.device(a.device)
    start=time.perf_counter(); model=DirectSVG().to(device)
    with np.load(a.run/'weights.npz',allow_pickle=False) as weights:
        if set(weights.files)!=set(model.state_dict()): raise ValueError('Checkpoint mismatch')
        model.load_state_dict({key:torch.from_numpy(weights[key].copy()) for key in weights.files})
    model.eval()
    if device.type=='cuda': torch.cuda.synchronize()
    load_ms=(time.perf_counter()-start)*1000
    inputs=[a.run/'samples'/f'{i:02d}-input.png' for i in range(24)]
    env=os.environ.copy();env['OMP_NUM_THREADS']='4';env['MKL_NUM_THREADS']='4'
    with tempfile.TemporaryDirectory(prefix='svgx-direct-timing-') as scratch:
        scratch=Path(scratch)
        def warm(image, dest):
            start=time.perf_counter()
            with Image.open(image) as im: array=np.asarray(im.convert('RGB').resize((SIDE,SIDE),Image.Resampling.LANCZOS)).copy()
            x=torch.from_numpy(array).permute(2,0,1).float().div_(255).unsqueeze(0).to(device)
            with torch.inference_mode(): result=model(x).cpu().squeeze(0).sigmoid().numpy()
            dest.write_text(svg(result))
            if device.type=='cuda': torch.cuda.synchronize()
            return (time.perf_counter()-start)*1000
        for _ in range(3): warm(inputs[0],scratch/'warm.svg')
        model_ms=[warm(image,scratch/'model.svg') for image in inputs]
        native_ms=[];native_internal=[]
        for image in inputs:
            start=time.perf_counter()
            proc=subprocess.run([str(BINARY),'--convert',str(image),'color',str(scratch/'native.svg')],cwd=ROOT,check=True,capture_output=True,text=True,env=env)
            native_ms.append((time.perf_counter()-start)*1000);native_internal.append(json.loads(proc.stdout)['elapsed_ms'])
        cold=[]
        for index,image in enumerate(inputs[:3]):
            start=time.perf_counter()
            subprocess.run([sys.executable,str(SCRIPT),'infer',str(a.run/'weights.npz'),str(image),str(scratch/f'cold-{index}.svg'),'--device',a.device],cwd=ROOT,check=True,capture_output=True,text=True,env=env)
            cold.append((time.perf_counter()-start)*1000)
    report={'device':a.device,'count':len(inputs),'cold_count':len(cold),'threads':4,'model_load_ms':round(load_ms,2),
      'model_warm_median_ms':median(model_ms),'model_warm_samples_ms':model_ms,
      'model_fresh_process_median_ms':median(cold),'model_fresh_process_samples_ms':cold,
      'native_fresh_process_median_ms':median(native_ms),'native_internal_median_ms':median(native_internal),'native_samples_ms':native_ms,
      'peak_gpu_bytes':torch.cuda.max_memory_allocated() if device.type=='cuda' else None,
      'note':'Same 24 64x64 synthetic inputs. Warm model excludes Python/model startup; cold model includes them. Both write SVG. Model supports only four shapes; native converter is more general.'}
    filename=a.run/f'timing-{a.device}.json';filename.write_text(json.dumps(report,indent=2)+'\n')
    print(json.dumps(report,indent=2))
if __name__=='__main__':main()
