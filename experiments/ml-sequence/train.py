#!/usr/bin/env python3
"""Train a small image-to-SVG character model; generated text is untrusted."""
import argparse
import json
import math
import random
import time
from pathlib import Path
import numpy as np
from PIL import Image
import torch
from torch import nn

class ImageToSvg(nn.Module):
    def __init__(self, vocab_size, max_length):
        super().__init__(); self.max_length=max_length
        self.image=nn.Sequential(nn.Conv2d(3,32,5,2,2),nn.ReLU(),nn.Conv2d(32,64,3,2,1),nn.ReLU(),
            nn.Conv2d(64,96,3,2,1),nn.ReLU(),nn.Conv2d(96,128,3,2,1),nn.ReLU())
        self.image_pos=nn.Parameter(torch.zeros(1,16,128))
        self.embed=nn.Embedding(vocab_size,128,padding_idx=0); self.position=nn.Embedding(max_length,128)
        layer=nn.TransformerDecoderLayer(128,4,256,dropout=0.1,batch_first=True,norm_first=True)
        self.decoder=nn.TransformerDecoder(layer,2); self.output=nn.Linear(128,vocab_size)
    def encode(self,images):
        features=self.image(images).flatten(2).transpose(1,2)
        return features+self.image_pos
    def decode(self,memory,tokens):
        length=tokens.shape[1]
        positions=torch.arange(length,device=tokens.device)
        x=self.embed(tokens)*math.sqrt(128)+self.position(positions)[None,:,:]
        mask=torch.ones((length,length),device=tokens.device,dtype=torch.bool).triu(1)
        return self.output(self.decoder(x,memory,tgt_mask=mask))
    def forward(self,images,tokens):return self.decode(self.encode(images),tokens)

def main():
    p=argparse.ArgumentParser();p.add_argument('data',type=Path);p.add_argument('output',type=Path)
    p.add_argument('--steps',type=int,default=1200);p.add_argument('--batch',type=int,default=6)
    p.add_argument('--device',choices=['cpu','cuda'],default='cuda');p.add_argument('--seed',type=int,default=2026)
    p.add_argument('--samples',type=int,default=12);a=p.parse_args()
    if a.steps<1 or not 1<=a.batch<=16 or not 1<=a.samples<=24: p.error('invalid limits')
    if a.device=='cuda' and not torch.cuda.is_available():raise RuntimeError('CUDA is unavailable')
    a.output.mkdir(parents=False,exist_ok=False)
    random.seed(a.seed);np.random.seed(a.seed);torch.manual_seed(a.seed)
    if a.device=='cuda':torch.cuda.manual_seed_all(a.seed)
    torch.set_num_threads(4);device=torch.device(a.device)
    meta=json.loads((a.data/'metadata.json').read_text());root=Path(meta['dataset'])
    if not root.is_absolute():root=(a.data/root).resolve()
    rows=[json.loads(line) for line in (a.data/'examples.jsonl').read_text().splitlines()]
    chars=meta['characters']; token_of={ch:index+3 for index,ch in enumerate(chars)}
    maximum=meta['maxChars']+2
    tokens=np.zeros((len(rows),maximum),dtype=np.int64);lengths=np.empty(len(rows),dtype=np.int32)
    images=np.empty((len(rows),3,64,64),dtype=np.uint8)
    for i,row in enumerate(rows):
        sequence=[1]+[token_of[ch] for ch in row['svg']]+[2]
        if len(sequence)>maximum:raise ValueError('Label exceeds configured length')
        tokens[i,:len(sequence)]=sequence;lengths[i]=len(sequence)
        with Image.open(root/row['input']) as im:
            array=np.asarray(im.convert('RGB').resize((64,64),Image.Resampling.LANCZOS),dtype=np.uint8)
            images[i]=array.transpose(2,0,1)
    tokens=torch.from_numpy(tokens); images=torch.from_numpy(images)
    splits={key:np.array([i for i,row in enumerate(rows) if row['split']==key]) for key in ('train','validation','test')}
    if any(len(indices)==0 for indices in splits.values()):raise ValueError('Empty split')
    model=ImageToSvg(len(chars)+3,maximum).to(device); optimizer=torch.optim.AdamW(model.parameters(),lr=0.0003)
    criterion=nn.CrossEntropyLoss(ignore_index=0)
    rng=np.random.default_rng(a.seed);best=None;best_loss=float('inf');best_step=0;history=[];start=time.perf_counter()
    def loss(ids):
        length=int(lengths[ids].max());x=images[ids].to(device).float().div_(255)
        t=tokens[ids,:length].to(device); logits=model(x,t[:,:-1]);return criterion(logits.reshape(-1,len(chars)+3),t[:,1:].reshape(-1))
    for step in range(1,a.steps+1):
        model.train();optimizer.zero_grad(set_to_none=True)
        batch=rng.choice(splits['train'],size=a.batch,replace=True)
        value=loss(batch);value.backward();torch.nn.utils.clip_grad_norm_(model.parameters(),1);optimizer.step()
        if step%100==0 or step==a.steps:
            model.eval()
            with torch.inference_mode():
                subset=splits['validation'][:min(48,len(splits['validation']))]
                validation=np.mean([loss(subset[i:i+a.batch]).item() for i in range(0,len(subset),a.batch)])
            record={'step':step,'training_loss':value.item(),'validation_loss':float(validation)}
            history.append(record);print(json.dumps(record),flush=True)
            if validation<best_loss:
                best_loss=validation;best_step=step;best={k:v.detach().cpu().clone() for k,v in model.state_dict().items()}
    model.load_state_dict(best);model.eval();np.savez_compressed(a.output/'weights.npz',**{k:v.numpy() for k,v in best.items()})
    (a.output/'vocabulary.json').write_text(json.dumps({'characters':chars,'maxChars':meta['maxChars'],'wrapper':meta.get('wrapper')},indent=2)+'\n')
    # Evaluate distinct held-out source SVGs rather than multiple augmentations.
    selected=[];seen=set()
    for idx in splits['test']:
        reference=rows[idx]['reference']
        if reference not in seen: selected.append(int(idx));seen.add(reference)
        if len(selected)>=a.samples:break
    output=a.output/'samples';output.mkdir()
    with torch.inference_mode():
        batch=images[selected].to(device).float().div_(255);memory=model.encode(batch)
        generated=torch.ones((len(selected),1),dtype=torch.long,device=device)
        done=torch.zeros(len(selected),dtype=torch.bool,device=device); first_end=[None]*len(selected)
        if device.type=='cuda':torch.cuda.synchronize()
        start_generation=time.perf_counter()
        for index in range(meta['maxChars']+1):
            choice=model.decode(memory,generated)[:,-1,:].argmax(dim=-1)
            choice=torch.where(done,torch.zeros_like(choice),choice)
            for j,value in enumerate(choice.tolist()):
                if value==2 and first_end[j] is None:first_end[j]=index
            done |= choice==2;generated=torch.cat((generated,choice[:,None]),dim=1)
            if done.all():break
        if device.type=='cuda':torch.cuda.synchronize()
        generation_seconds=time.perf_counter()-start_generation
    records=[]
    for i,idx in enumerate(selected):
        decoded=[]
        for token in generated[i,1:].tolist():
            if token==2:break
            if token>=3 and token-3<len(chars):decoded.append(chars[token-3])
        text=''.join(decoded);ident=f'{i:02d}'
        (output/f'{ident}-output.txt').write_text(text)
        Image.fromarray(images[idx].permute(1,2,0).numpy()).save(output/f'{ident}-input.png')
        Image.open(root/rows[idx]['target']).convert('RGB').resize((64,64),Image.Resampling.LANCZOS).save(output/f'{ident}-clean.png')
        records.append({'id':ident,'source':rows[idx]['reference'],'group':rows[idx]['group'],'ended':first_end[i] is not None,'characters':len(text)})
    report={'device':a.device,'gpu':torch.cuda.get_device_name(0) if device.type=='cuda' else None,
      'parameters':sum(p.numel() for p in model.parameters()),'steps':a.steps,'batch':a.batch,'seed':a.seed,'best_step':best_step,
      'split_rows':{k:len(v) for k,v in splits.items()},'max_chars':meta['maxChars'],'vocabulary_size':len(chars),
      'peak_gpu_bytes':torch.cuda.max_memory_allocated() if device.type=='cuda' else None,
      'train_and_sample_seconds':round(time.perf_counter()-start,2),'batch_generation_seconds':round(generation_seconds,3),
      'wrapper':meta.get('wrapper'),'samples':records,'history':history,'warning':'Generated text is untrusted and may be invalid or unsafe; do not render without validation.'}
    (a.output/'report.json').write_text(json.dumps(report,indent=2)+'\n');print(json.dumps({'samples':records,'generation_seconds':generation_seconds},indent=2),flush=True)
if __name__=='__main__':main()
