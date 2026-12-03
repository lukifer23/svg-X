#!/usr/bin/env python3
"""Check dataset separation, generated path structure, and safe checkpoints."""
import sys,unittest,xml.etree.ElementTree as ET
from pathlib import Path
import numpy as np
import torch
sys.path.insert(0,str(Path(__file__).resolve().parent))
from layers import Model,svg,raster,model_load,SLOTS,PARAMS

class Tests(unittest.TestCase):
 def test_svg_multiple_ordered_paths(self):
  labels=np.zeros((SLOTS,PARAMS),np.float32)
  for n in range(3):
   labels[n]=[1,.1,.1,.9,.1,.9,.9,.1,.9,*([1,0,0] if n==0 else [0,0,1])]
  root=ET.fromstring(svg(labels)); paths=list(root)[1:]
  self.assertEqual(len(paths),3);self.assertEqual(paths[0].attrib['fill'],'#ff0000');self.assertEqual(paths[1].attrib['fill'],'#0000ff')
  self.assertEqual(raster(labels).getpixel((32,32)),(0,0,255))
 def test_dataset_separation_and_dimensions(self):
  dataset=Path('artifacts/layers-data/data.npz')
  if not dataset.exists():self.skipTest('generated data not present')
  with np.load(dataset,allow_pickle=False) as d:
   self.assertEqual(d['images'].shape,(20000,64,64,3));self.assertEqual(d['labels'].shape,(20000,SLOTS,PARAMS))
   groups=[set(d[k].tolist()) for k in ('train','validation','test')]
   self.assertEqual(len(set.union(*groups)),20000)
   self.assertTrue(all(not groups[i]&groups[j] for i in range(3) for j in range(i+1,3)))
   self.assertTrue(((d['labels'][:,:,0].sum(axis=1)>=2)&(d['labels'][:,:,0].sum(axis=1)<=5)).all())
 def test_checkpoint(self):
  checkpoint=Path('artifacts/layers-run/weights.npz')
  if not checkpoint.exists():self.skipTest('trained checkpoint not present')
  model=model_load(checkpoint,'cpu');self.assertEqual(tuple(model(torch.zeros(1,3,64,64)).shape),(1,SLOTS,PARAMS))
if __name__=='__main__':unittest.main()
