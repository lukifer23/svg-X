#!/usr/bin/env python3
"""Merge normalized corpora without changing their source or split metadata."""
import json,os,shutil,sys
from pathlib import Path
out,emoji,kits=map(Path,sys.argv[1:]);out.mkdir();
for d in ('normalized','original','licenses'):(out/d).mkdir()
rows=[];metadata=[]
for source in (emoji,kits):
 metadata.append(json.loads((source/'metadata.json').read_text()))
 for folder in ('original','normalized','licenses'):
  for file in (source/folder).iterdir():os.link(file,out/folder/file.name)
 rows.extend(json.loads(line) for line in (source/'examples.jsonl').read_text().splitlines())
assert len({r['id'] for r in rows})==len(rows)
(out/'metadata.json').write_text(json.dumps({'maxSegments':256,'sources':metadata,'attribution':'Twemoji graphics by Twitter, Inc. and contributors CC BY 4.0; OpenMoji by HfG Schwäbisch Gmünd and contributors CC BY-SA 4.0; Kitbitz assets CC0 1.0; retain all notices'},indent=2)+'\n');(out/'examples.jsonl').write_text(''.join(json.dumps(r,separators=(',',':'))+'\n' for r in rows));print(json.dumps({'rows':len(rows),'sources':{s:sum(r['source']==s for r in rows) for s in ('twemoji','openmoji','kits')}}))
