#!/usr/bin/env python3
"""Create a new corpus excluding the endpoints of audited cross-split matches."""
import json,os,shutil,sys
from pathlib import Path
src,dst,audit=map(Path,sys.argv[1:]);report=json.loads(audit.read_text());excluded=set(report['excluded_ids']);rows=[json.loads(x) for x in (src/'examples.jsonl').read_text().splitlines()];kept=[r for r in rows if r['id'] not in excluded]
dst.mkdir();shutil.copytree(src/'input',dst/'input',copy_function=os.link);shutil.copytree(src/'reference',dst/'reference',copy_function=os.link);shutil.copytree(src/'licenses',dst/'licenses')
meta=json.loads((src/'metadata.json').read_text());meta['similarityAudit']={'threshold':report['threshold_mse'],'originalCrossSplitMatches':report['cross_split_matches'],'excludedIds':sorted(excluded)};meta['finalCounts']={s:{k:sum(r['source']==s and r['split']==k for r in kept) for k in ('train','validation','test')} for s in ('twemoji','openmoji','kits')}
(dst/'metadata.json').write_text(json.dumps(meta,indent=2)+'\n');(dst/'examples.jsonl').write_text(''.join(json.dumps(r,separators=(',',':'))+'\n' for r in kept));print(json.dumps(meta['finalCounts']))
