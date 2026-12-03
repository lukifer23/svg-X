// Experimental inference: never save generated content as SVG before validation.
import {execFile} from 'node:child_process';
import {mkdtemp,open,readFile,rm,link} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {promisify} from 'node:util';
import sharp from 'sharp';
import {validateModelSvg} from './validate-output.mjs';
const [run,image,output,device='cpu']=process.argv.slice(2);
if(!run||!image||!output||!['cpu','cuda'].includes(device))throw new Error('Usage: node convert.mjs RUN_DIRECTORY INPUT_IMAGE NEW_OUTPUT.svg [cpu|cuda]');
const python=process.env.SVGX_ML_PYTHON||'python3', scratch=await mkdtemp(path.join(tmpdir(),'svgx-ml-infer-'));
try{
 const raw=path.join(scratch,'output.txt');
 const vocabulary=JSON.parse(await readFile(path.join(run,'vocabulary.json'),'utf8'));
 const generator=Array.isArray(vocabulary.commands)?'experiments/ml-actions/generate.py':'experiments/ml-sequence/generate.py';
 const {stdout}=await promisify(execFile)(python,[generator,path.join(run,'weights.npz'),path.join(run,'vocabulary.json'),image,raw,'--device',device],{timeout:180000,maxBuffer:1024*1024});
 const info=JSON.parse(stdout),fragment=await readFile(raw,'utf8');
 const text=vocabulary.wrapper?vocabulary.wrapper.start+fragment+vocabulary.wrapper.end:fragment;
 if(!info.ended)throw new Error('Model did not finish SVG generation');
 if(Buffer.byteLength(text)>1024*1024)throw new Error('Generated SVG is too large');
 validateModelSvg(text);
 const {data}=await sharp(Buffer.from(text),{limitInputPixels:1000000,failOn:'error'}).flatten({background:'#fff'}).resize(64,64,{fit:'fill'}).raw().toBuffer({resolveWithObject:true});
 if(data.every(value=>value>=250))throw new Error('Generated SVG is blank');
 const stage=await mkdtemp(path.join(path.dirname(path.resolve(output)),'.svgx-model-'));
 try{
  const staged=path.join(stage,'output.svg');
  const file=await open(staged,'wx');try{await file.writeFile(text,'utf8');}finally{await file.close();}
  await link(staged,output);
 }finally{await rm(stage,{recursive:true,force:true});}
 console.log(JSON.stringify({...info,output}));
}finally{await rm(scratch,{recursive:true,force:true});}
