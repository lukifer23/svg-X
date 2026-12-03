#!/usr/bin/env python3
import unittest
from audit_output import audit
class Tests(unittest.TestCase):
 def test_valid(self):self.assertTrue(audit('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><circle r="2"/></svg>')['valid'])
 def test_malformed_width(self):self.assertEqual(audit('<svg width="0 1024"></svg>')['reason'],'invalid_root_dimension')
 def test_incomplete(self):self.assertEqual(audit('<svg><path d="M0 0"/>')['reason'],'incomplete_svg')
 def test_duplicate_attribute(self):self.assertEqual(audit('<svg width="1" width="2"></svg>')['reason'],'invalid_xml')
 def test_external_reference(self):self.assertEqual(audit('<svg><use href="https://example.com/a.svg"/></svg>')['reason'],'unsafe_attribute')
 def test_empty_svg(self):self.assertEqual(audit('<svg/>')['reason'],'incomplete_svg')
 def test_no_shapes(self):self.assertEqual(audit('<svg></svg>')['reason'],'no_vector_elements')
 def test_css_style_rejected(self):self.assertEqual(audit('<svg><path style="fill:red" d="M0 0"/></svg>')['reason'],'unsafe_attribute')
 def test_script(self):self.assertEqual(audit('<svg><script/></svg>')['reason'],'unsupported_element')
if __name__=='__main__':unittest.main()
