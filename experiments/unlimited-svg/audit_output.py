#!/usr/bin/env python3
"""Inspect model text without repairing it or rendering untrusted SVG."""
import re,xml.etree.ElementTree as ET
NUMBER=re.compile(r'^(?:\d+(?:\.\d*)?|\.\d+)(?:px|pt|pc|mm|cm|in|%)?$')
FORBIDDEN={'script','foreignobject','image','feimage','style','animate','animatemotion','animatetransform','set'}
def audit(raw):
 if len(raw)>4*1024*1024:return {'valid':False,'reason':'output_too_large'}
 match=re.search(r'<svg\b[\s\S]*?</svg\s*>',raw,re.I)
 if not match:return {'valid':False,'reason':'incomplete_svg'}
 text=match.group()
 if re.search(r'<!\s*(?:DOCTYPE|ENTITY)|<\?xml-stylesheet',text,re.I):return {'valid':False,'reason':'unsafe_xml'}
 try:root=ET.fromstring(text)
 except ET.ParseError as error:return {'valid':False,'reason':'invalid_xml','detail':str(error)}
 if root.tag.rsplit('}',1)[-1]!='svg':return {'valid':False,'reason':'not_svg_root'}
 for key in ('width','height'):
  value=root.get(key)
  if value is not None and (not NUMBER.fullmatch(value) or float(re.match(r'[\d.]+',value).group())<=0):return {'valid':False,'reason':'invalid_root_dimension','attribute':key,'value':value}
 shapes=0
 for element in root.iter():
  if element.tag.rsplit('}',1)[-1] in {'path','rect','circle','ellipse','line','polyline','polygon','text'}:shapes+=1
  if element.tag.rsplit('}',1)[-1].lower() in FORBIDDEN:return {'valid':False,'reason':'unsupported_element'}
  for key,value in element.attrib.items():
   attr=key.rsplit('}',1)[-1].lower()
   if attr in {'style','base'} or attr.startswith('on') or (attr=='href' and not re.fullmatch(r'#[\w.-]+',value)) or ('url(' in value.lower() and not re.fullmatch(r'url\(\s*#[\w.-]+\s*\)',value,re.I)):
    return {'valid':False,'reason':'unsafe_attribute'}
 if not shapes:return {'valid':False,'reason':'no_vector_elements'}
 return {'valid':True,'reason':'passed_structural_checks','bytes':len(text.encode())}
