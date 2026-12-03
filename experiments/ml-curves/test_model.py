#!/usr/bin/env python3
import json,sys,unittest,xml.etree.ElementTree as ET
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parent))
from model import render_tokens

class CurvesTests(unittest.TestCase):
 def setUp(self):
  self.meta=json.loads(Path('artifacts/curves-twemoji-final/metadata.json').read_text())
 def test_multiple_colors_and_cubic_segments(self):
  m=self.meta;cb=m['commandBase'];nb=m['numberBase'];c=m['commands'];color=m['colorBase'];number=lambda v:nb+512+v*4
  state={'ended':True,'tokens':[m['pathToken'],color+15,color,color,cb+c.index('M'),number(1),number(2),cb+c.index('C'),*[number(n) for n in [2,3,4,5,6,7]],cb+c.index('Z'),m['pathToken'],color,color,color+15,cb+c.index('M'),number(0),number(0),cb+c.index('L'),number(1),number(1)]}
  output=render_tokens(state,m);self.assertEqual(output.count('<path '),2);self.assertIn('fill="#ff0000"',output);self.assertIn('fill="#0000ff"',output);self.assertIn('C 2 3 4 5 6 7',output)
 def test_unfinished_is_not_published(self):
  self.assertIsNone(render_tokens({'ended':False,'tokens':[]},self.meta))
 def test_all_reference_labels_decode_to_recorded_path_counts(self):
  for line in Path("artifacts/curves-twemoji-final/examples.jsonl").read_text().splitlines():
   row=json.loads(line);svg=render_tokens({"ended":True,"tokens":row["actions"]},self.meta)
   self.assertEqual(len(list(ET.fromstring(svg))),row["pathCount"])
 def test_no_group_across_splits(self):
  seen={}
  for line in Path('artifacts/curves-twemoji-final/examples.jsonl').read_text().splitlines():
   row=json.loads(line);self.assertEqual(row['group'],row['name'].removesuffix('.svg').split('-')[0]);self.assertEqual(seen.setdefault(row['group'],row['split']),row['split'])
if __name__=='__main__':unittest.main()
