#!/usr/bin/env python3
"""Benchmark the public demo with caller-supplied, non-sensitive images only."""
import argparse,json,time,urllib.request
from pathlib import Path
from gradio_client import Client
p=argparse.ArgumentParser();p.add_argument('input',type=Path);p.add_argument('output',type=Path);p.add_argument('--space',default='baidu/Unlimited-SVG');p.add_argument('--tokens',type=int,default=4096);a=p.parse_args()
if a.output.exists():raise FileExistsError(a.output)
a.output.mkdir();start=time.perf_counter();url='https://'+a.space.replace('/','-').lower()+'.hf.space/upload'
req=urllib.request.Request(url,data=a.input.read_bytes(),headers={'Content-Type':'application/octet-stream'},method='POST')
with urllib.request.urlopen(req,timeout=60) as r:response=json.load(r)
upload_seconds=time.perf_counter()-start;client=Client(a.space,verbose=False);start_generate=time.perf_counter();job=client.submit(response['path'],0.0,a.tokens,'',None,api_name='/generate');chunks=[];messages=[]
try:
 for line in job:
  try:packet=json.loads(line)
  except (ValueError,TypeError):packet={'unexpected':str(line)}
  if 'add' in packet:chunks.append(packet['add'])
  else:messages.append(packet);print(json.dumps(packet),flush=True)
except Exception as exc:messages.append({'exception':type(exc).__name__,'message':str(exc)});print(json.dumps(messages[-1]),flush=True)
raw=''.join(chunks);(a.output/'model-output.txt').write_text(raw);report={'source':'remote public Gradio Space, not local','space':a.space,'input':str(a.input),'upload_seconds':upload_seconds,'generation_wall_seconds':time.perf_counter()-start_generate,'characters':len(raw),'messages':messages,'max_tokens_requested':a.tokens,'temperature':0.0,'note':'Wall time includes remote queue, image preparation, generation and network; GPU memory is not observable.'};(a.output/'report.json').write_text(json.dumps(report,indent=2)+'\n');print(json.dumps(report),flush=True)
