#!/usr/bin/env python3
"""The browser must stop before its GPU child is signalled."""
import importlib.util
from pathlib import Path
import subprocess
import unittest
from unittest.mock import Mock,patch
spec=importlib.util.spec_from_file_location('svgx_benchmark',Path(__file__).with_name('benchmark-linux.py'))
module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
class ShutdownTests(unittest.TestCase):
 def test_parent_exits_before_process_group_signal(self):
  events=[];proc=Mock(pid=1234);proc.poll.return_value=None
  proc.terminate.side_effect=lambda:events.append('parent-terminate')
  proc.wait.side_effect=lambda **_:events.append('parent-wait')
  with patch.object(module.os,'killpg',side_effect=lambda *_:events.append('group-terminate')):module.stop_trial_process(proc)
  self.assertEqual(events,['parent-terminate','parent-wait','group-terminate'])
 def test_timeout_kills_parent_before_group(self):
  events=[];proc=Mock(pid=1234);proc.poll.return_value=None
  proc.terminate.side_effect=lambda:events.append('parent-terminate')
  proc.wait.side_effect=[subprocess.TimeoutExpired('test',5),None]
  proc.kill.side_effect=lambda:events.append('parent-kill')
  with patch.object(module.os,'killpg',side_effect=lambda *_:events.append('group-terminate')):module.stop_trial_process(proc)
  self.assertEqual(events,['parent-terminate','parent-kill','group-terminate']);self.assertEqual(proc.wait.call_count,2)
if __name__=='__main__':unittest.main()
