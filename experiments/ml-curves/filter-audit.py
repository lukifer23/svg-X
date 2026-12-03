#!/usr/bin/env python3
"""Exclude both endpoints of reported cross-split thumbnail matches."""
import json,os,shutil,sys
from pathlib import Path
src,dst,audit=map(Path,sys.argv[1:]);report=json.loads(audit.read_text())
if report['cross_split_matches']!=len(report['examples']):raise ValueError('Audit output truncated; cannot safely filter')
excluded={x for pair in report['examples'] for x in (pair['first'],pair['second'])}
rows=[json.loads(x) for x in (src/'examples.jsonl').read_text().splitlines()];kept=[r for r in rows if r['name'] not in excluded]
dst.mkdir();shutil.copytree(src/'input',dst/'input',copy_function=os.link);shutil.copytree(src/'reference',dst/'reference',copy_function=os.link);shutil.copyfile(src/'LICENSE-GRAPHICS',dst/'LICENSE-GRAPHICS')
meta=json.loads((src/'metadata.json').read_text());meta['counts']={s:sum(r['split']==s for r in kept) for s in ('train','validation','test')};meta['excludedCrossSplitNearMatches']=sorted(excluded);meta['nearMatchAudit']=report
(dst/'metadata.json').write_text(json.dumps(meta,indent=2)+'\n');(dst/'examples.jsonl').write_text(''.join(json.dumps(r)+'\n' for r in kept));print(json.dumps({'excluded':sorted(excluded),'counts':meta['counts']}))
