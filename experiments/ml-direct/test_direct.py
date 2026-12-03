import hashlib
import tempfile
import unittest
from pathlib import Path
import xml.etree.ElementTree as ET
import numpy as np
from PIL import Image
from direct import DirectSVG, generate, infer, svg

class DirectModelTests(unittest.TestCase):
    def test_source_splits_and_svg_outputs(self):
        with tempfile.TemporaryDirectory() as temp:
            root=Path(temp); data=root/'data'; generate(data, 1000, 314)
            with np.load(data/'data.npz', allow_pickle=False) as d:
                splits=[set(d[name].tolist()) for name in ('train','validation','test')]
                self.assertEqual(sum(map(len,splits)),1000)
                self.assertFalse(splits[0]&splits[1] or splits[0]&splits[2] or splits[1]&splits[2])
                fingerprints=[{hashlib.sha256(d['images'][i].tobytes()).digest() for i in subset} for subset in splits]
                self.assertFalse(fingerprints[0]&fingerprints[1] or fingerprints[0]&fingerprints[2] or fingerprints[1]&fingerprints[2])
                root_xml=ET.fromstring(svg(d['labels'][0]))
                self.assertEqual(root_xml.tag,'{http://www.w3.org/2000/svg}svg')
                Image.fromarray(d['images'][0]).save(root/'image.png')
            model=DirectSVG()
            np.savez_compressed(root/'weights.npz', **{k:v.detach().numpy() for k,v in model.state_dict().items()})
            output=root/'output.svg'; infer(root/'weights.npz',root/'image.png',output,'cpu')
            self.assertEqual(ET.fromstring(output.read_text()).tag,'{http://www.w3.org/2000/svg}svg')
            with self.assertRaises(FileExistsError): infer(root/'weights.npz',root/'image.png',output,'cpu')
if __name__=='__main__': unittest.main()
