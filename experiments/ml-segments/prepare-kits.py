#!/usr/bin/env python3
"""Normalize pinned CC0 illustration kits, holding out whole kit categories."""
import argparse,hashlib,json,subprocess
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path
from prepare import normalize
def main():
 p=argparse.ArgumentParser();p.add_argument('source',type=Path);p.add_argument('output',type=Path);p.add_argument('--workers',type=int,default=2);a=p.parse_args();revision=subprocess.check_output(['git','-C',str(a.source),'rev-parse','HEAD'],text=True).strip()
 if revision!='c67532ddf21cef61827de203344282cc9c2cecae' or subprocess.check_output(['git','-C',str(a.source),'status','--porcelain'],text=True).strip():raise ValueError('Kits checkout must be clean and pinned')
 a.output.mkdir();(a.output/'original').mkdir();(a.output/'normalized').mkdir();(a.output/'licenses').mkdir();(a.output/'licenses/kits.txt').write_bytes((a.source/'LICENSE.md').read_bytes())
 files=sorted((a.source/'kits').glob('*/*.svg'),key=lambda f:hashlib.sha256(str(f.relative_to(a.source)).encode()).digest());rows=[];excluded={}
 with ProcessPoolExecutor(max_workers=a.workers) as pool:
  for i,(f,(reason,result)) in enumerate(zip(files,pool.map(normalize,[('kits',str(f)) for f in files],chunksize=4))):
   if reason:excluded[reason]=excluded.get(reason,0)+1
   else:
    _,_,raw,normal,labels=result;rel=str(f.relative_to(a.source));ident='kits-'+hashlib.sha256(rel.encode()).hexdigest()[:24];group='kits:'+f.parent.name;split='test' if f.parent.name=='winter-kit' else 'validation' if f.parent.name=='space-kit' else 'train'
    (a.output/'original'/f'{ident}.svg').write_bytes(raw);(a.output/'normalized'/f'{ident}.svg').write_text(normal);rows.append({'id':ident,'group':group,'split':split,'source':'kits','license':'CC0-1.0','sourceRevision':revision,'sourceRepository':'https://github.com/CaptExcellent/kits-library-assets','sourcePath':rel,'original':f'original/{ident}.svg','normalized':f'normalized/{ident}.svg','segments':labels})
   if (i+1)%200==0:print(json.dumps({'processed':i+1,'accepted':len(rows)}),flush=True)
 (a.output/'examples.jsonl').write_text(''.join(json.dumps(r,separators=(',',':'))+'\n' for r in rows));(a.output/'metadata.json').write_text(json.dumps({'source':'kits','processed':len(files),'accepted':len(rows),'excluded':excluded,'license':'CC0-1.0','split':'entire winter-kit held out, space-kit validation, other kits training'},indent=2)+'\n');print(json.dumps({'processed':len(files),'accepted':len(rows),'excluded':excluded}),flush=True)

if __name__=='__main__':main()
