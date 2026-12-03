#!/usr/bin/env python3
"""Image-conditioned structured SVG segment transformer. Experimental, untrusted output."""
import argparse,json,math,random,sys,time
from pathlib import Path
import numpy as np
from PIL import Image
import torch
from torch import nn

class Model(nn.Module):
 def __init__(self,maxlen):
  super().__init__();self.maxlen=maxlen
  self.image=nn.Sequential(nn.Conv2d(3,32,5,2,2),nn.ReLU(),nn.Conv2d(32,64,3,2,1),nn.ReLU(),nn.Conv2d(64,96,3,2,1),nn.ReLU(),nn.Conv2d(96,128,3,2,1),nn.ReLU());self.image_pos=nn.Parameter(torch.zeros(1,16,128))
  self.kind=nn.Embedding(9,128,padding_idx=0);self.coords=nn.Sequential(nn.Linear(6,128),nn.Tanh());self.position=nn.Embedding(maxlen,128)
  layer=nn.TransformerDecoderLayer(128,4,256,dropout=.1,batch_first=True,norm_first=True);self.decoder=nn.TransformerDecoder(layer,2);self.out_kind=nn.Linear(128,9);self.out_num=nn.Linear(128,6)
 def encode(self,x):return self.image(x).flatten(2).transpose(1,2)+self.image_pos
 def decode(self,memory,kinds,values):
  length=kinds.shape[1];pos=torch.arange(length,device=kinds.device);x=self.kind(kinds)*math.sqrt(128)+self.coords(values)+self.position(pos)[None,:,:]
  mask=torch.ones((length,length),dtype=torch.bool,device=x.device).triu(1);z=self.decoder(x,memory,tgt_mask=mask);return self.out_kind(z),self.out_num(z)
 def forward(self,x,k,v):return self.decode(self.encode(x),k,v)

# 3=path/color, 4=move, 5=line, 6=quadratic, 7=cubic, 8=close; 2=end.
DIMS={2:0,3:3,4:2,5:2,6:4,7:6,8:0}
def decode(model,images,maxsegments,device):
 states=[{'phase':'path','ended':False,'segments':[]} for _ in range(len(images))]
 with torch.inference_mode():
  memory=model.encode(images.to(device));kinds=torch.ones((len(states),1),dtype=torch.long,device=device);values=torch.zeros((len(states),1,6),device=device)
  if device=='cuda':torch.cuda.synchronize()
  start=time.perf_counter()
  for _ in range(maxsegments+1):
   rawkind,rawnum=model.decode(memory,kinds,values);logits=rawkind[:,-1];raw=rawnum[:,-1];masked=torch.full_like(logits,-torch.inf)
   for i,s in enumerate(states):
    if s['ended']:masked[i,0]=0
    elif s['phase']=='path':masked[i,3]=logits[i,3]
    elif s['phase']=='move':masked[i,4]=logits[i,4]
    elif s['phase']=='draw':masked[i,5:8]=logits[i,5:8]
    else:masked[i,2:9]=logits[i,2:9]
   choice=masked.argmax(-1);newvalues=torch.where((choice==3).unsqueeze(-1),raw.sigmoid(),raw.sigmoid()*2-.5)
   # Unused numeric dimensions must agree with the teacher-forcing inputs.
   for i,t in enumerate(choice.tolist()):newvalues[i,DIMS.get(t,0):]=0
   kinds=torch.cat((kinds,choice[:,None]),1);values=torch.cat((values,newvalues[:,None,:]),1)
   for s,t,v in zip(states,choice.tolist(),newvalues.tolist()):
    if s['ended']:continue
    if t==2:s['ended']=True;continue
    s['segments'].append([t,*v])
    if t==3:s['phase']='move'
    elif t==4 and s['phase']=='move':s['phase']='draw'
    else:s['phase']='command'
   if all(s['ended'] for s in states):break
  if device=='cuda':torch.cuda.synchronize()
  seconds=time.perf_counter()-start
 return states,seconds

def svg(state):
 if not state['ended']:return None
 paths=[];fill=None;parts=[]
 def flush():
  if parts:paths.append('<path fill="'+fill+'" d="'+' '.join(parts)+'"/>')
 for row in state['segments']:
  t,*v=row
  if t==3:
   flush();parts=[];fill='#'+''.join(f'{max(0,min(255,round(x*255))):02x}' for x in v[:3])
  else:
   n=DIMS[t];parts.append({4:'M',5:'L',6:'Q',7:'C',8:'Z'}[t]+' '+' '.join(f'{x:.5f}' for x in v[:n]))
 flush();return '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 1 1">'+''.join(paths)+'</svg>'

def load(run,device):
 meta=json.loads((run/'metadata.json').read_text());model=Model(meta['maxSegments']+2).to(device)
 with np.load(run/'weights.npz',allow_pickle=False) as w:
  if set(w.files)!=set(model.state_dict()):raise ValueError('wrong checkpoint')
  model.load_state_dict({k:torch.from_numpy(w[k].copy()) for k in w.files})
 return model.eval(),meta

def train(a):
 if a.device=='cuda' and not torch.cuda.is_available():raise RuntimeError('CUDA unavailable')
 a.out.mkdir();torch.set_num_threads(4);torch.manual_seed(a.seed);random.seed(a.seed);rng=np.random.default_rng(a.seed)
 meta=json.loads((a.data/'metadata.json').read_text());rows=[json.loads(line) for line in (a.data/'examples.jsonl').read_text().splitlines()];limit=meta['maxSegments']+2
 imgs=np.empty((len(rows),3,64,64),np.uint8);kinds=np.zeros((len(rows),limit),np.int64);vals=np.zeros((len(rows),limit,6),np.float32);lengths=np.zeros(len(rows),np.int32)
 for i,row in enumerate(rows):
  seg=row['segments'];seq=[[1,0,0,0,0,0,0]]+seg+[[2,0,0,0,0,0,0]]
  if len(seq)>limit:raise ValueError('label exceeds limit')
  kinds[i,:len(seq)]=[x[0] for x in seq];vals[i,:len(seq)]=[x[1:] for x in seq];lengths[i]=len(seq)
  with Image.open(a.data/row['input']) as im:imgs[i]=np.asarray(im.convert('RGB')).transpose(2,0,1)
 imgs=torch.from_numpy(imgs);kinds=torch.from_numpy(kinds);vals=torch.from_numpy(vals);splits={s:np.array([i for i,r in enumerate(rows) if r['split']==s]) for s in ('train','validation','test')}
 if any(len(x)==0 for x in splits.values()):raise ValueError('empty split')
 source_train={source:np.array([i for i in splits['train'] if rows[i]['source']==source]) for source in ('twemoji','openmoji','kits')}
 if any(not len(v) for v in source_train.values()):raise ValueError('missing training source')
 validation=np.array([i for source in ('twemoji','openmoji','kits') for i in [j for j in splits['validation'] if rows[j]['source']==source][:48]])
 model=Model(limit).to(a.device)
 if a.init is not None:
  prior,prior_meta=load(a.init,a.device)
  if prior_meta['maxSegments']!=meta['maxSegments']:raise ValueError('initial checkpoint has a different segment limit')
  model.load_state_dict(prior.state_dict())
 opt=torch.optim.AdamW(model.parameters(),lr=a.lr);cross=nn.CrossEntropyLoss(ignore_index=0);dimensions=torch.tensor([0,0,0,3,2,2,4,6,0],device=a.device);best=float('inf');history=[];started=time.perf_counter()
 def loss(ids,augment=False):
  n=int(lengths[ids].max());x=imgs[ids].to(a.device).float().div_(255);ki=kinds[ids,:n].to(a.device);va=vals[ids,:n].to(a.device)
  if augment:
   brightness=torch.empty((len(ids),1,1,1),device=a.device).uniform_(.93,1.07);x=(x*brightness+torch.randn_like(x)*.01).clamp(0,1)
  kin=ki[:,:-1];vin=va[:,:-1]
  if augment and a.scheduled>0 and n>2:
   with torch.no_grad():
    pk,pv=model(x,kin,vin);pk=pk[:,:-1,2:].argmax(-1)+2;pv=pv[:,:-1];pv=torch.where((pk==3).unsqueeze(-1),pv.sigmoid(),pv.sigmoid()*2-.5)
    mask=torch.arange(6,device=a.device)[None,None,:]<dimensions[pk][:,:,None];pv=pv*mask
    selected=(torch.rand_like(pk,dtype=torch.float)<a.scheduled)&(kin[:,1:]!=0)
    kin=torch.cat((kin[:,:1],torch.where(selected,pk,kin[:,1:])),1);vin=torch.cat((vin[:,:1],torch.where(selected.unsqueeze(-1),pv,vin[:,1:])),1)
  lk,lv=model(x,kin,vin);target=ki[:,1:];tv=va[:,1:];valid=torch.arange(6,device=a.device)[None,None,:]<dimensions[target][:,:,None];pred=torch.where((target==3).unsqueeze(-1),lv.sigmoid(),lv.sigmoid()*2-.5)
  error=(torch.nn.functional.smooth_l1_loss(pred,tv,reduction='none')*valid).sum()/valid.sum().clamp_min(1)
  return cross(lk.reshape(-1,9),target.reshape(-1))+8*error
 def rendered_validation():
  import io,cairosvg
  selected=np.array([j for source in ('twemoji','openmoji','kits') for j in [i for i in validation if rows[i]['source']==source][:4]])
  states,_=decode(model,imgs[selected].float().div_(255),meta['maxSegments'],a.device);errors=[];completed=0
  for i,state in zip(selected,states):
   output=svg(state)
   if output is None:errors.append(1.);continue
   try:
    raw=cairosvg.svg2png(bytestring=output.encode(),output_width=64,output_height=64)
    with Image.open(io.BytesIO(raw)) as rendered:
     rendered=rendered.convert('RGBA');white=Image.new('RGBA',rendered.size,'white');white.alpha_composite(rendered);arr=np.asarray(white.convert('RGB'),dtype=np.float32)/255
    if (arr>=250/255).all():errors.append(1.);continue
    target=imgs[i].permute(1,2,0).numpy().astype(np.float32)/255;errors.append(float(np.square(arr-target).mean()));completed+=1
   except Exception:errors.append(1.)
  return float(np.mean(errors)),completed,len(selected)
 if a.init is not None:
  model.eval()
  with torch.inference_mode():initial_loss=float(np.mean([loss(validation[i:i+a.batch]).item() for i in range(0,len(validation),a.batch)]))
  if a.render_selection:best,finished,total=rendered_validation();record={'step':0,'validation_loss':initial_loss,'render_mse_with_failure_penalty':best,'render_completed':finished,'render_count':total}
  else:best=initial_loss;record={'step':0,'validation_loss':best}
  beststep=0;weights={k:v.detach().cpu().clone() for k,v in model.state_dict().items()};history.append(record);print(json.dumps(record),flush=True)
 for step in range(1,a.steps+1):
  model.train();opt.zero_grad(set_to_none=True);v=loss(np.array([rng.choice(source_train[('twemoji','openmoji','twemoji','openmoji','twemoji','kits')[i%6]]) for i in range(a.batch)]),True);v.backward();nn.utils.clip_grad_norm_(model.parameters(),1);opt.step()
  if step%250==0 or step==a.steps:
   model.eval();vset=validation
   with torch.inference_mode():valid=float(np.mean([loss(vset[i:i+a.batch]).item() for i in range(0,len(vset),a.batch)]))
   record={'step':step,'training_loss':v.item(),'validation_loss':valid};metric=valid
   if a.render_selection:
    if step%1000==0 or step==a.steps:
     metric,finished,total=rendered_validation();record.update({'render_mse_with_failure_penalty':metric,'render_completed':finished,'render_count':total})
    else:metric=None
   history.append(record);print(json.dumps(record),flush=True)
   if metric is not None and metric<best:best=metric;beststep=step;weights={k:v.detach().cpu().clone() for k,v in model.state_dict().items()}
 model.load_state_dict(weights);model.eval();np.savez_compressed(a.out/'weights.npz',**{k:v.numpy() for k,v in weights.items()});(a.out/'metadata.json').write_text(json.dumps(meta,indent=2)+'\n')
 sample=[];seen=set()
 for i in splits['test']:
  if rows[i]['group'] not in seen:sample.append(int(i));seen.add(rows[i]['group'])
  if len(sample)>=16:break
 states,seconds=decode(model,imgs[sample].float().div_(255),meta['maxSegments'],a.device);records=[{'id':rows[i]['id'],'ended':s['ended'],'segments':len(s['segments'])} for i,s in zip(sample,states)]
 report={'parameters':sum(p.numel() for p in model.parameters()),'device':a.device,'gpu':torch.cuda.get_device_name(0) if a.device=='cuda' else None,'steps':a.steps,'best_step':beststep,'batch':a.batch,'seed':a.seed,'learning_rate':a.lr,'scheduled_sampling':a.scheduled,'render_selection':a.render_selection,'initialized_from':str(a.init) if a.init else None,'seconds_train_and_sample':time.perf_counter()-started,'gpu_peak_tensor_bytes':torch.cuda.max_memory_allocated() if a.device=='cuda' else None,'generation_batch_seconds':seconds,'split_counts':{k:len(v) for k,v in splits.items()},'samples':records,'history':history}
 (a.out/'report.json').write_text(json.dumps(report,indent=2)+'\n');print(json.dumps({k:v for k,v in report.items() if k!='history'}),flush=True)

def main():
 p=argparse.ArgumentParser();sub=p.add_subparsers(dest='command',required=True);t=sub.add_parser('train');t.add_argument('data',type=Path);t.add_argument('out',type=Path);t.add_argument('--init',type=Path);t.add_argument('--scheduled',type=float,default=0);t.add_argument('--render-selection',action='store_true');t.add_argument('--lr',type=float,default=.0003);t.add_argument('--steps',type=int,default=6000);t.add_argument('--batch',type=int,default=6);t.add_argument('--seed',type=int,default=42);t.add_argument('--device',choices=['cuda','cpu'],default='cuda')
 f=sub.add_parser('infer');f.add_argument('run',type=Path);f.add_argument('input',type=Path);f.add_argument('output',type=Path);f.add_argument('--device',choices=['cuda','cpu'],default='cpu');a=p.parse_args()
 if a.command=='train':
  if a.steps<1 or not 1<=a.batch<=16 or not 0<a.lr<=.01 or not 0<=a.scheduled<=.5:p.error('bad limits')
  train(a)
 else:
  torch.set_num_threads(4);model,meta=load(a.run,a.device)
  with Image.open(a.input) as im:
   if im.width*im.height>100_000_000:raise ValueError('image too large')
   im=im.convert('RGBA');bg=Image.new('RGBA',im.size,'white');bg.alpha_composite(im);data=np.asarray(bg.convert('RGB').resize((64,64),Image.Resampling.LANCZOS)).copy()
  x=torch.from_numpy(data).permute(2,0,1).float().div_(255).unsqueeze(0);states,seconds=decode(model,x,meta['maxSegments'],a.device);output=svg(states[0])
  if output is not None:
   with a.output.open('x') as f:f.write(output)
  print(json.dumps({'ended':states[0]['ended'],'segments':len(states[0]['segments']),'generation_ms':seconds*1000}))
if __name__=='__main__':main()
