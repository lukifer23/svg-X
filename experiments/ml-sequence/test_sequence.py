import unittest
import torch
from train import ImageToSvg

class SequenceTests(unittest.TestCase):
    def test_decoder_is_causal_and_emits_finite_logits(self):
        torch.set_num_threads(2);torch.manual_seed(7)
        model=ImageToSvg(20,32).eval(); image=torch.rand(1,3,64,64)
        a=torch.tensor([[1,4,5,6,7]]);b=torch.tensor([[1,4,5,6,9]])
        with torch.inference_mode(): left=model(image,a);right=model(image,b)
        self.assertEqual(tuple(left.shape),(1,5,20))
        self.assertTrue(torch.isfinite(left).all().item())
        self.assertTrue(torch.allclose(left[:,:4],right[:,:4],atol=1e-5))
if __name__=='__main__':unittest.main()
