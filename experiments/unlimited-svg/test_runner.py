#!/usr/bin/env python3
"""Regression: model process success must not hide malformed or incomplete SVG."""
import json,os,subprocess,sys,tempfile,time,unittest
from pathlib import Path
HERE=Path(__file__).resolve().parent
class Tests(unittest.TestCase):
 def setUp(self):
  self.tmp=tempfile.TemporaryDirectory();self.root=Path(self.tmp.name);self.fake=self.root/'llama-mtmd-cli'
 def tearDown(self):self.tmp.cleanup()
 def run_fake(self,text,with_template=True,stderr=''):
  self.fake.write_text('#!/usr/bin/env python3\nimport sys\nprint('+repr(text)+')\nprint('+repr(stderr)+',file=sys.stderr)\n');self.fake.chmod(0o755)
  args=[sys.executable,str(HERE/'run-local.py'),str(self.root/'result'),str(self.fake)]
  if with_template:args+=['--chat-template','deepseek-ocr']
  return subprocess.run(args,capture_output=True,text=True)
 def test_invalid_svg_exits_nonzero_despite_child_success(self):
  proc=self.run_fake('<svg width="0 1024"><path d="M0 0"/></svg>');self.assertNotEqual(proc.returncode,0)
  report=json.loads((self.root/'result/resources.json').read_text());self.assertEqual(report['exit_code'],0);self.assertEqual(report['svg_audit']['reason'],'invalid_root_dimension')
 def test_incomplete_svg_exits_nonzero(self):
  proc=self.run_fake('<svg><path d="M0 0"/>');self.assertNotEqual(proc.returncode,0)
  self.assertEqual(json.loads((self.root/'result/resources.json').read_text())['svg_audit']['reason'],'incomplete_svg')
 def test_complete_svg_exits_zero(self):
  proc=self.run_fake('<svg width="10" height="10"><path d="M0 0L1 1"/></svg>');self.assertEqual(proc.returncode,0,proc.stderr)
 def test_token_limit_is_recorded_for_incomplete_svg(self):
  proc=self.run_fake('<svg><path d="M0 0"/>',stderr='generation stopped: token_limit, sampled tokens: 512, token limit: 512')
  self.assertEqual(proc.returncode,1)
  report=json.loads((self.root/'result/resources.json').read_text())
  self.assertEqual(report['generation'],{'stop_reason':'token_limit','sampled_tokens':512,'token_limit':512})
 def test_backend_cpu_fallback_is_not_reported_as_success(self):
  proc=self.run_fake('<svg width="10" height="10"><path d="M0 0L1 1"/></svg>',stderr='warmup: flash attention is not supported by the current backend; falling back to CPU')
  self.assertNotEqual(proc.returncode,0);report=json.loads((self.root/'result/resources.json').read_text());self.assertTrue(report['svg_audit']['valid']);self.assertTrue(report['unexpected_cpu_fallback'])
 def test_backend_cpu_fallback_stops_running_child(self):
  self.fake.write_text('#!/usr/bin/env python3\nimport sys,time\nprint("falling back to CPU",file=sys.stderr,flush=True)\ntime.sleep(15)\n');self.fake.chmod(0o755)
  start=time.monotonic();proc=subprocess.run([sys.executable,str(HERE/'run-local.py'),str(self.root/'result'),str(self.fake),'--chat-template','deepseek-ocr'],capture_output=True,text=True,timeout=5)
  self.assertNotEqual(proc.returncode,0);self.assertLess(time.monotonic()-start,5)
  self.assertTrue(json.loads((self.root/'result/resources.json').read_text())['unexpected_cpu_fallback'])
 def test_missing_template_rejected_before_spawn(self):
  proc=self.run_fake('<svg></svg>',False);self.assertNotEqual(proc.returncode,0);self.assertFalse((self.root/'result').exists())
if __name__=='__main__':unittest.main()
