#!/usr/bin/env python3
import json,sys,unittest,xml.etree.ElementTree as ET
from pathlib import Path
import torch
sys.path.insert(0,str(Path(__file__).resolve().parent))
from model import Model,decode,svg
class FakeModel:
 def encode(self,x):return x
 def decode(self,memory,kinds,values):
  order=[3,4,7,3,4,5,2];next_kind=order[min(kinds.shape[1]-1,len(order)-1)];logits=torch.full((len(kinds),kinds.shape[1],9),-100.);logits[:,-1,next_kind]=100.;return logits,torch.zeros((len(kinds),kinds.shape[1],6))
class Tests(unittest.TestCase):
 def test_decoder_yields_two_paths_and_curve(self):
  states,_=decode(FakeModel(),torch.zeros((1,3,64,64)),16,'cpu');self.assertTrue(states[0]['ended']);root=ET.fromstring(svg(states[0]));self.assertEqual(len(root),2);self.assertIn('C ',root[0].attrib['d'])
 def test_unfinished_does_not_publish(self):self.assertIsNone(svg({'ended':False,'segments':[]}))
 def test_network_shapes_and_gradient(self):
  torch.set_num_threads(2);model=Model(12);k,v=model(torch.zeros((2,3,64,64)),torch.ones((2,5),dtype=torch.long),torch.zeros((2,5,6)));self.assertEqual(tuple(k.shape),(2,5,9));self.assertEqual(tuple(v.shape),(2,5,6));(k.mean()+v.mean()).backward();self.assertIsNotNone(model.out_num.weight.grad)
 def test_source_family_never_crosses_splits(self):
  dataset=Path('artifacts/segments-final/examples.jsonl')
  if not dataset.exists():self.skipTest('final dataset not present')
  seen={}
  for line in dataset.read_text().splitlines():
   row=json.loads(line);self.assertEqual(seen.setdefault(row['group'],row['split']),row['split'])
if __name__=='__main__':unittest.main()
