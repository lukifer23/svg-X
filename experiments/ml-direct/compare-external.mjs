import {execFileSync} from 'node:child_process';
import {readFile,writeFile} from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
const [directory,binary='experiments/native-prototype/build/svgx-native-prototype']=process.argv.slice(2);
if(!directory) throw new Error('Usage: node compare-external.mjs OUTPUT_DIRECTORY [NATIVE_BINARY]');
const root=path.resolve(directory), sources=JSON.parse(await readFile(path.join(root,'sources.json'),'utf8'));
async function pixels(data){const {data:rgb,info}=await sharp(data).flatten({background:'#fff'}).toColourspace('srgb').removeAlpha().raw().toBuffer({resolveWithObject:true});if(info.width!==64||info.height!==64||info.channels!==3)throw new Error('Invalid dimensions');return rgb;}
const records=[];
for(const {id,source} of sources){
 const input=path.join(root,`${id}-input.png`),native=path.join(root,`${id}-native.svg`);
 const reference=await pixels(input);
 const timings=JSON.parse(execFileSync(path.resolve(binary),['--convert',input,'color',native],{encoding:'utf8'}));
 for(const [kind,file] of [['model',path.join(root,`${id}-model.svg`)],['native',native]]){
  const data=await readFile(file),actual=await pixels(data);let squared=0;
  for(let i=0;i<actual.length;i++){let delta=(actual[i]-reference[i])/255;squared+=delta*delta;}
  const mse=squared/actual.length;
  records.push({id,source,kind,mse,psnr_db:-10*Math.log10(Math.max(mse,1e-12)),svg_bytes:data.length,...(kind==='native'?{elapsed_ms:timings.elapsed_ms}:{})});
 }
}
const summary={};for(const kind of ['model','native']){const group=records.filter(r=>r.kind===kind);summary[kind]=Object.fromEntries(['mse','psnr_db','svg_bytes'].map(k=>[k,group.reduce((sum,r)=>sum+r[k],0)/group.length]));}
await writeFile(path.join(root,'report.json'),JSON.stringify({count:sources.length,summary,records,note:'Independent images forcibly resized to 64x64; the direct model is trained only on rectangles and ellipses.'},null,2)+'\n');
console.log(JSON.stringify(summary,null,2));
