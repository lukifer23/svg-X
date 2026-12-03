// Validate untrusted generated SVG text before rendering and compare with SVG-X.
import {execFileSync} from 'node:child_process';
import {readFile,writeFile} from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import {validateModelSvg} from './validate-output.mjs';
const [directory,binary='experiments/native-prototype/build/svgx-native-prototype']=process.argv.slice(2);
if(!directory)throw new Error('Usage: node evaluate.mjs RUN_DIRECTORY [NATIVE_BINARY]');
const root=path.resolve(directory),samples=path.join(root,'samples');
const run=JSON.parse(await readFile(path.join(root,'report.json'),'utf8'));const results=[];
async function pixels(value){
 const {data,info}=await sharp(value,{limitInputPixels:1000000,failOn:'error'}).flatten({background:'#fff'}).resize(64,64,{fit:'fill'}).toColourspace('srgb').removeAlpha().raw().toBuffer({resolveWithObject:true});
 if(info.width!==64||info.height!==64||info.channels!==3)throw new Error('Unexpected raster size');return data;
}
function mse(a,b){let sum=0;for(let i=0;i<a.length;i++){const delta=(a[i]-b[i])/255;sum+=delta*delta;}return sum/a.length;}
for(const sample of run.samples){
 const prefix=path.join(samples,sample.id), clean=await pixels(`${prefix}-clean.png`), native=`${prefix}-native.svg`;
 const timing=JSON.parse(execFileSync(path.resolve(binary),['--convert',`${prefix}-input.png`,'color',native],{encoding:'utf8'}));
 const nativeMse=mse(await pixels(await readFile(native)),clean);
 const fragment=await readFile(`${prefix}-output.txt`,'utf8');
 const text=run.wrapper ? run.wrapper.start+fragment+run.wrapper.end : fragment;
 let safe=false,error=null,modelMse=null,blank=null;
 try{
  if(!sample.ended)throw new Error('Model did not emit end-of-sequence');
  if(Buffer.byteLength(text)>1024*1024)throw new Error('Output exceeds size limit');
  validateModelSvg(text);
  const image=await pixels(Buffer.from(text));modelMse=mse(image,clean);blank=image.every(value=>value>=250);safe=true;
  await writeFile(`${prefix}-safe.svg`,text,{flag:'wx'});
 }catch(e){error=String(e.message||e).slice(0,300);}
 results.push({...sample,safe_svg:safe,blank_output:blank,error,model_mse:modelMse,native_mse:nativeMse,native_elapsed_ms:timing.elapsed_ms});
}
const valid=results.filter(r=>r.safe_svg);const summary={sample_count:results.length,valid_safe_count:valid.length,
 nonblank_count:valid.filter(r=>!r.blank_output).length,
 model_mean_mse_valid_only:valid.length?valid.reduce((s,r)=>s+r.model_mse,0)/valid.length:null,
 native_mean_mse_valid_subset:valid.length?valid.reduce((s,r)=>s+r.native_mse,0)/valid.length:null,
 native_mean_mse_all:results.reduce((s,r)=>s+r.native_mse,0)/results.length};
await writeFile(path.join(root,'evaluation.json'),JSON.stringify({summary,results,note:'Generated text is accepted only if it ends and passes SVG safety and rasterization checks. Model MSE is conditional on valid outputs; never compare it directly to the baseline on all inputs.'},null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify(summary,null,2));
