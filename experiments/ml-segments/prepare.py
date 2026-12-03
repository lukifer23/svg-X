#!/usr/bin/env python3
"""Normalize licensed vector art to command/continuous-coordinate labels."""
import argparse,hashlib,json,re,subprocess
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path
from picosvg.svg import SVG
from picosvg.svg_types import SVGPath
from lxml import etree
SOURCES={'twemoji':('b6b55fef1e8636b540a6d016a4729ca8cdf2e60b','assets/svg','CC-BY-4.0','https://github.com/jdecked/twemoji','LICENSE-GRAPHICS'),'openmoji':('2038866215b0d8217cc3f62e595ddef88edf9656','color/svg','CC-BY-SA-4.0','https://github.com/hfg-gmuend/openmoji','LICENSE.txt')}
MAX=256

def normalize(job):
 kind,filename=job;file=Path(filename)
 try:
  raw=file.read_bytes()
  if len(raw)>100_000 or re.search(br'<!\s*(DOCTYPE|ENTITY)|<\?xml-stylesheet',raw,re.I):return ('unsafe-or-large',None)
  normal=SVG.fromstring(raw).topicosvg(ndigits=3,drop_unsupported=False);root=normal.svg_root;vb=[float(x) for x in root.get('viewBox','').replace(',',' ').split()]
  if len(vb)!=4 or vb[2]<=0 or vb[3]<=0:return ('viewbox',None)
  labels=[]
  for element in root:
   tag=etree.QName(element).localname
   if tag=='defs' and len(element)==0:continue
   if tag!='path' or any(k not in ('d','fill','id') for k in element.attrib):return ('unsupported-path',None)
   fill=element.get('fill','#000000');m=re.fullmatch(r'#([0-9a-fA-F]{6})',fill)
   if fill=='black':m=re.fullmatch(r'#([0-9a-fA-F]{6})','#000000')
   if not m:
    short=re.fullmatch(r'#([0-9a-fA-F]{3})',fill)
    if short:m=re.fullmatch(r'#([0-9a-fA-F]{6})','#'+''.join(x*2 for x in short.group(1)))
   if not m:return ('unsupported-path',None)
   color=[int(m.group(1)[i:i+2],16)/255 for i in (0,2,4)];labels.append([3,*color,0,0,0])
   p=SVGPath(d=element.get('d','')).absolute().expand_shorthand().arcs_to_cubics().explicit_lines()
   for cmd,args in p.as_cmd_seq():
    kind_id={'M':4,'L':5,'Q':6,'C':7,'Z':8}.get(cmd)
    if kind_id is None or len(args)>6:return ('unsupported-path',None)
    nums=[(v-vb[i%2])/vb[2+i%2] for i,v in enumerate(args)]
    if any(not -.5<=v<=1.5 for v in nums):return ('unsupported-path',None)
    labels.append([kind_id,*nums,*([0]*(6-len(nums)))])
  if not labels:return ('unsupported-path',None)
  if len(labels)>MAX:return ('too-many-segments',None)
  return (None,(kind,file.stem.lower(),raw,normal.tostring(),labels))
 except Exception as exc:return ('normalization-error:'+type(exc).__name__,None)

def prepare(out,paths,limit,workers):
 out.mkdir();(out/'normalized').mkdir();(out/'original').mkdir();(out/'licenses').mkdir();rows=[];reasons={};counts={}
 jobs=[]
 for kind,src in paths:
  expected,folder,license,repo,notice=SOURCES[kind];revision=subprocess.check_output(['git','-C',str(src),'rev-parse','HEAD'],text=True).strip()
  if revision!=expected or subprocess.check_output(['git','-C',str(src),'status','--porcelain'],text=True).strip():raise ValueError(f'{kind} checkout must be clean and pinned')
  (out/'licenses'/f'{kind}.txt').write_bytes((src/notice).read_bytes());files=sorted((src/folder).glob('*.svg'),key=lambda p:hashlib.sha256(p.name.lower().encode()).digest())[:limit];counts[kind]={'processed':len(files),'accepted':0};jobs.extend((kind,str(f)) for f in files)
 with ProcessPoolExecutor(max_workers=workers) as pool:
  for n,(reason,result) in enumerate(pool.map(normalize,jobs,chunksize=8)):
   if reason:reasons[reason]=reasons.get(reason,0)+1
   else:
    kind,name,raw,normal,labels=result;revision,_,license,repo,_=SOURCES[kind];group=name.split('-')[0];h=hashlib.sha256(group.encode()).digest()[0];split='train' if h<204 else 'validation' if h<230 else 'test';ident=kind+'-'+name
    (out/'original'/f'{ident}.svg').write_bytes(raw);(out/'normalized'/f'{ident}.svg').write_text(normal)
    rows.append({'id':ident,'group':group,'split':split,'source':kind,'license':license,'sourceRevision':revision,'sourceRepository':repo,'original':f'original/{ident}.svg','normalized':f'normalized/{ident}.svg','segments':labels});counts[kind]['accepted']+=1
   if (n+1)%500==0:print(json.dumps({'processed':n+1,'counts':counts}),flush=True)
 (out/'examples.jsonl').write_text(''.join(json.dumps(r,separators=(',',':'))+'\n' for r in rows));(out/'metadata.json').write_text(json.dumps({'maxSegments':MAX,'split':'first lowercase Unicode codepoint shared across sources; hash bucket','counts':counts,'exclusions':reasons,'attribution':'Twemoji graphics by Twitter, Inc. and contributors CC BY 4.0; OpenMoji by HfG Schwäbisch Gmünd and contributors CC BY-SA 4.0; retain full license notices and attribution'},indent=2)+'\n');print(json.dumps({'counts':counts,'exclusions':reasons}),flush=True)
if __name__=='__main__':
 p=argparse.ArgumentParser();p.add_argument('output',type=Path);p.add_argument('--twemoji',type=Path,required=True);p.add_argument('--openmoji',type=Path,required=True);p.add_argument('--limit',type=int,default=3500);p.add_argument('--workers',type=int,default=4);a=p.parse_args()
 if not 1<=a.workers<=8 or not 1<=a.limit<=10000:p.error('bad limits')
 prepare(a.output,[('twemoji',a.twemoji),('openmoji',a.openmoji)],a.limit,a.workers)
