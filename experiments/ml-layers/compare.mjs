// Compare rendered model SVGs with SVG-X on identical held-out rasters.
import {execFileSync} from 'node:child_process';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {performance} from 'node:perf_hooks';
import path from 'node:path';
import sharp from 'sharp';
const [runArg,outArg,python]=process.argv.slice(2);
if(!python||!runArg||!outArg)throw Error('Usage: compare.mjs RUN NEW_OUTPUT PYTHON');
const run=path.resolve(runArg),out=path.resolve(outArg),bin=path.resolve('experiments/native-prototype/build/svgx-native-prototype');
const external=path.resolve('artifacts/action-external-input/samples');await mkdir(out);
async function pixels(input){const {data,info}=await sharp(input).flatten({background:'#fff'}).toColourspace('srgb').removeAlpha().raw().toBuffer({resolveWithObject:true});if(info.width!==64||info.height!==64||info.channels!==3)throw Error('wrong raster size');return data;}
const records=[];
for(const [set,count] of [['synthetic',24],['external',5]]){
 for(let i=0;i<count;i++){
  const id=String(i).padStart(2,'0');const input=path.join(set==='synthetic'?path.join(run,'samples'):external,`${id}-input.png`);
  const model=path.join(out,`${set}-${id}-model.svg`),native=path.join(out,`${set}-${id}-svgx.svg`);
  const env={...process.env,QT_QPA_PLATFORM:'offscreen'};let start=performance.now();
  execFileSync(python,['experiments/ml-layers/layers.py','infer',path.join(run,'weights.npz'),input,model],{env,stdio:'pipe'});const modelMs=performance.now()-start;
  start=performance.now();const nativeOutput=JSON.parse(execFileSync(bin,['--convert',input,'color',native],{env,encoding:'utf8'}));const nativeMs=performance.now()-start;
  const target=await pixels(input);const entry={set,id,model_wall_ms:modelMs,svgx_wall_ms:nativeMs,svgx_internal_ms:nativeOutput.elapsed_ms};
  for(const [kind,file] of [['model',model],['svgx',native]]){const data=await readFile(file);const rgb=await pixels(data);let sum=0;for(let j=0;j<rgb.length;j++){const d=(rgb[j]-target[j])/255;sum+=d*d;}entry[`${kind}_mse`]=sum/rgb.length;entry[`${kind}_bytes`]=data.length;}
  records.push(entry);console.log(JSON.stringify(entry));
 }
}
const summary={};for(const set of ['synthetic','external']){const rows=records.filter(r=>r.set===set);summary[set]={count:rows.length};for(const key of ['model_mse','svgx_mse','model_wall_ms','svgx_wall_ms','svgx_internal_ms','model_bytes','svgx_bytes']){const values=rows.map(r=>r[key]).sort((a,b)=>a-b);summary[set][key+'_mean']=values.reduce((a,b)=>a+b,0)/values.length;summary[set][key+'_median']=(values[Math.floor((values.length-1)/2)]+values[Math.floor(values.length/2)])/2;}}
await writeFile(path.join(out,'report.json'),JSON.stringify({summary,records,note:'Model subprocess includes Python/PyTorch startup and model loading; SVG-X subprocess includes Qt startup. Inputs are 64x64. Synthetic samples are held out from the same generated distribution; external images are out of distribution.'},null,2)+'\n');
const tiles=[];for(let i=0;i<5;i++){const id=String(i).padStart(2,'0');for(const [col,file] of [[0,path.join(external,`${id}-input.png`)],[1,path.join(out,`external-${id}-model.svg`)],[2,path.join(out,`external-${id}-svgx.svg`)]]){const buf=await sharp(file).flatten({background:'#fff'}).resize(192,192,{kernel:'nearest'}).png().toBuffer();tiles.push({input:buf,left:col*192,top:i*192});}}
await sharp({create:{width:576,height:960,channels:3,background:'white'}}).composite(tiles).png().toFile(path.join(out,'external-comparison.png'));
console.log(JSON.stringify(summary,null,2));
