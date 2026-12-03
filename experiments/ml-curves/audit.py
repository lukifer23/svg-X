#!/usr/bin/env python3
"""Report color-thumbnail cross-split near matches; heuristic, not proof of independence."""
import json,sys
from pathlib import Path
import numpy as np
from PIL import Image
root=Path(sys.argv[1]);rows=[json.loads(x) for x in (root/'examples.jsonl').read_text().splitlines()]
images=[]
for r in rows:
 with Image.open(root/r['input']) as im:images.append(np.asarray(im.convert('RGB').resize((16,16),Image.Resampling.BOX),dtype=np.float32).flatten()/255)
a=np.stack(images);cross=[]
for i in range(len(rows)):
 diff=a[i+1:]-a[i];dist=np.mean(diff*diff,axis=1)
 for j in np.nonzero(dist<.001)[0]:
  k=int(j+i+1)
  if rows[i]['split']!=rows[k]['split']:cross.append({'first':rows[i]['name'],'second':rows[k]['name'],'mse':float(dist[j])})
print(json.dumps({'images':len(rows),'threshold_mse':.001,'resolution':16,'cross_split_matches':len(cross),'examples':cross[:25]},indent=2))
