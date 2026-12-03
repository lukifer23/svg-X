// Compare model-generated SVGs with SVG-X color traces on the same held-out inputs.
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
const [runDir, binary = 'experiments/native-prototype/build/svgx-native-prototype'] = process.argv.slice(2);
if (!runDir) throw new Error('Usage: node experiments/ml-direct/compare.mjs RUN_DIRECTORY [NATIVE_BINARY]');
const samples = path.resolve(runDir,'samples'), out = path.resolve(runDir,'tracer-comparison');
await mkdir(out);
async function pixels(file) {
  const {data,info} = await sharp(file).flatten({background:'#fff'}).toColourspace('srgb').removeAlpha().raw().toBuffer({resolveWithObject:true});
  if (info.width !== 64 || info.height !== 64 || info.channels !== 3) throw new Error('Unexpected raster dimensions');
  return data;
}
const records = [];
for (let i=0; i<24; i++) {
  const id=String(i).padStart(2,'0'); const image=path.join(samples,`${id}-input.png`);
  const native=path.join(out,`${id}-native.svg`); const learned=path.join(samples,`${id}-model.svg`);
  const result=JSON.parse(execFileSync(path.resolve(binary),['--convert',image,'color',native],{encoding:'utf8'}));
  const target=await pixels(image);
  for (const [kind,file] of [['model',learned],['native',native],['ground-truth-svg',path.join(samples,`${id}-target.svg`)]]) {
    const data=await readFile(file); const actual=await pixels(data); let squared=0;
    for(let n=0;n<actual.length;n++){const delta=(actual[n]-target[n])/255;squared+=delta*delta;}
    const mse=squared/actual.length;
    records.push({id,kind,mse,psnr_db:-10*Math.log10(Math.max(mse,1e-12)),svg_bytes:data.length,...(kind==='native'?{elapsed_ms:result.elapsed_ms}:{})});
  }
}
const summary={};
for(const kind of ['model','native','ground-truth-svg']){
 const group=records.filter(r=>r.kind===kind);
 summary[kind]=Object.fromEntries(['mse','psnr_db','svg_bytes'].map(k=>[k,group.reduce((s,r)=>s+r[k],0)/group.length]));
}
await writeFile(path.join(runDir,'tracer-comparison.json'),JSON.stringify({count:24,summary,records,note:'Held-out synthetic flat-shape inputs only; not evidence of general image vectorization.'},null,2)+'\n');
console.log(JSON.stringify(summary,null,2));
