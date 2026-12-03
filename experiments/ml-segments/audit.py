#!/usr/bin/env python3
"""Detect near-identical cross-split RGB thumbnails. Not a semantic deduplication guarantee."""
import argparse,json
from pathlib import Path
import numpy as np
from PIL import Image
import torch
p=argparse.ArgumentParser();p.add_argument('dataset',type=Path);p.add_argument('report',type=Path);p.add_argument('--device',choices=['cpu','cuda'],default='cuda');p.add_argument('--threshold',type=float,default=.001);a=p.parse_args();torch.set_num_threads(4)
rows=[json.loads(x) for x in (a.dataset/'examples.jsonl').read_text().splitlines()];images=[]
for r in rows:
 with Image.open(a.dataset/r['input']) as im:images.append(np.asarray(im.convert('RGB').resize((16,16),Image.Resampling.BOX),np.float32).reshape(-1)/255)
x=torch.from_numpy(np.stack(images)).to(a.device);norm=(x*x).sum(1);split=np.array([r['split'] for r in rows]);matches=[];ids=set();n=len(rows)
with torch.inference_mode():
 for start in range(0,n,256):
  end=min(start+256,n);distance=(norm[start:end,None]+norm[None,:]-2*x[start:end]@x.T).clamp_min_(0)/x.shape[1];ii,jj=torch.where(distance<a.threshold)
  for i,j in zip(ii.tolist(),jj.tolist()):
   i+=start
   if i>=j or split[i]==split[j]:continue
   matches.append({'a':rows[i]['id'],'b':rows[j]['id'],'mse':float(distance[i-start,j])});ids.update([rows[i]['id'],rows[j]['id']])
report={'images':n,'threshold_mse':a.threshold,'resolution':16,'cross_split_matches':len(matches),'excluded_ids':sorted(ids),'examples':matches[:25],'warning':'Approximate color thumbnail check; may miss semantically or visually similar items.'}
with a.report.open('x') as f:json.dump(report,f,indent=2);f.write('\n')
print(json.dumps({'images':n,'matches':len(matches),'excluded_images':len(ids)}))
