#!/usr/bin/env python3
"""Rank observed direct-model errors; metrics are descriptive, not automated labels."""
import argparse
import json
from pathlib import Path
import xml.etree.ElementTree as ET
import numpy as np
from PIL import Image

p=argparse.ArgumentParser();p.add_argument('directory',type=Path);p.add_argument('--kind',choices=['synthetic','external'],required=True);args=p.parse_args()
if args.kind=='synthetic':
    report=json.loads((args.directory/'tracer-comparison.json').read_text()); inputs=args.directory/'samples'; count=24
else:
    report=json.loads((args.directory/'report.json').read_text()); inputs=args.directory; count=report['count']
records=report['records']; cases=[]
for index in range(count):
    ident=f'{index:02d}'
    model=next(item for item in records if item['id']==ident and item['kind']=='model')
    native=next(item for item in records if item['id']==ident and item['kind']=='native')
    with Image.open(inputs/f'{ident}-input.png') as image:
        rgb=np.asarray(image.convert('RGB'),dtype=np.int16)
    horizontal=np.max(np.abs(rgb[:,1:]-rgb[:,:-1]),axis=2)>20
    vertical=np.max(np.abs(rgb[1:]-rgb[:-1]),axis=2)>20
    edge_density=float((horizontal.sum()+vertical.sum())/(horizontal.size+vertical.size))
    colors=len(np.unique((rgb//32).reshape(-1,3),axis=0))
    root=ET.parse(inputs/f'{ident}-model.svg').getroot()
    children=list(root); shapes=sum(node.tag.rsplit('}',1)[-1] in ('rect','ellipse') for node in children)-1
    cases.append({'id':ident,'source':model.get('source'),'model_mse':model['mse'],'native_mse':native['mse'],
        'mse_gap':model['mse']-native['mse'],'model_shape_count':shapes,'coarse_color_bins':int(colors),'edge_density':edge_density})
cases.sort(key=lambda row:row['mse_gap'],reverse=True)
result={'kind':args.kind,'count':len(cases),'cases':cases,
        'interpretation':'Ranks are based on raster MSE at 64x64. Color bins and edge density describe inputs, not causes; shape vocabulary and the four-slot cap are known model limitations. Related source families must stay in one split.'}
(args.directory/'diagnostics.json').write_text(json.dumps(result,indent=2)+'\n')
print(json.dumps({'kind':args.kind,'worst_cases':cases[:3]},indent=2))
