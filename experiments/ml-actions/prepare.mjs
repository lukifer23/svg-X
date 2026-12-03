// Build bounded, quantized path-action labels from safe authored SVG icons.
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import path from 'node:path';
import {optimize} from 'svgo';
import sharp from 'sharp';
import {parsePathData} from '../../node_modules/svgo/lib/path.js';
import {validateModelSvg} from '../ml-sequence/validate-output.mjs';
const [sequenceData,output]=process.argv.slice(2);
if(!sequenceData||!output)throw new Error('Usage: node prepare.mjs LUCIDE_FRAGMENT_DATA NEW_DIRECTORY');
const base=path.resolve(sequenceData),dest=path.resolve(output),meta=JSON.parse(await readFile(path.join(base,'metadata.json'),'utf8'));
if(meta.format!=='lucide-fragment'||!meta.wrapper)throw new Error('Expected prepared Lucide fragments');
const root=path.resolve(base,meta.dataset),rows=(await readFile(path.join(base,'examples.jsonl'),'utf8')).trim().split('\n').map(JSON.parse);
const commands=[...'MmLlHhVvCcSsQqTtAaZz'], baseNumber=3+commands.length, maxActions=128;
const cache=new Map(),accepted=[],rejectionCounts={},rejectedSources=[];let total=0, rejected=0, maxQuantizationMse=0;
async function raster(svg){return sharp(Buffer.from(svg),{limitInputPixels:1000000,failOn:'error'}).flatten({background:'#fff'}).resize(64,64,{fit:'fill'}).toColourspace('srgb').removeAlpha().raw().toBuffer();}
for(const row of rows){
 if(!cache.has(row.reference)){
  total++;let paths=[],unsupported=false;
  const original=meta.wrapper.start+row.svg+meta.wrapper.end;
  optimize(original,{plugins:[{name:'extract',fn:()=>({element:{enter(node){
   const tag=node.name.toLowerCase();if(tag==='path'){if(Object.keys(node.attributes).some(k=>k!=='d'))unsupported=true;paths.push(node.attributes.d);}
   else if(tag==='g'){if(Object.keys(node.attributes).length)unsupported=true;}
   else if(tag!=='svg')unsupported=true;
  }}})}]});
  let label=null, reason='unsupported-structure';
  if(!unsupported&&paths.length===1){
   reason='unsupported-path';
   const parsed=parsePathData(paths[0]);let actions=[],parts=[];
   if(parsed.length&&['M','m'].includes(parsed[0].command)){
    for(const item of parsed){
     const commandIndex=commands.indexOf(item.command);if(commandIndex<0){unsupported=true;break;}
     actions.push(3+commandIndex);const values=[];
     for(const value of item.args){const q=Math.round(value*4);if(!Number.isFinite(value)||q < -512||q > 512){unsupported=true;break;}actions.push(baseNumber+q+512);values.push(q/4);}
     parts.push(item.command+(values.length?' '+values.join(' '):''));if(unsupported)break;
    }
    if(!unsupported&&actions.length>maxActions)reason='too-many-actions';
    if(!unsupported&&actions.length<=maxActions){
     reason='quantization-error';
     const fragment=`<path d="${parts.join(' ')}"/>`;const quantized=meta.wrapper.start+fragment+meta.wrapper.end;
     try{
      validateModelSvg(quantized);const [a,b]=await Promise.all([raster(original),raster(quantized)]);let sum=0;
      for(let i=0;i<a.length;i++){const d=(a[i]-b[i])/255;sum+=d*d;}
      const mse=sum/a.length;if(mse<=0.005){label={actions,mse};maxQuantizationMse=Math.max(maxQuantizationMse,mse);}
     }catch(error){reason='validation-or-render-error';} // Exclusions are counted and recorded; labels are never silently repaired.
    }
   }
  }
  if(!label){rejected++;rejectionCounts[reason]=(rejectionCounts[reason]||0)+1;rejectedSources.push({reference:row.reference,reason});}cache.set(row.reference,label);
 }
 const label=cache.get(row.reference);if(label)accepted.push({input:row.input,target:row.target,reference:row.reference,split:row.split,group:row.group,actions:label.actions});
}
const counts=Object.fromEntries(['train','validation','test'].map(s=>[s,accepted.filter(r=>r.split===s).length]));
if(Object.values(counts).some(n=>!n))throw new Error('Empty split after action filtering');
await mkdir(dest);
await writeFile(path.join(dest,'examples.jsonl'),accepted.map(r=>JSON.stringify(r)).join('\n')+'\n',{flag:'wx'});
await writeFile(path.join(dest,'metadata.json'),JSON.stringify({dataset:path.relative(dest,root),wrapper:meta.wrapper,commands,baseNumber,maxActions,numberMin:-128,numberMax:128,numberStep:0.25,counts,uniqueReferences:total,rejectedReferences:rejected,rejectionCounts,rejectedSources,maxQuantizationMse,acceptedRows:accepted.length},null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify({counts,uniqueReferences:total,rejectedReferences:rejected,acceptedRows:accepted.length,maxQuantizationMse}));
