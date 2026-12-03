// Cold-process comparisons; never render unvalidated generated SVG.
import {execFileSync} from 'node:child_process';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {performance} from 'node:perf_hooks';
import path from 'node:path';
import {createHash} from 'node:crypto';
import sharp from 'sharp';
import {validateModelSvg} from '../ml-sequence/validate-output.mjs';
const [runArg,outArg,python,dataArg]=process.argv.slice(2);if(!dataArg)throw Error('Usage: compare.mjs RUN NEW_OUTPUT PYTHON DATASET');
const run=path.resolve(runArg),out=path.resolve(outArg),bin=path.resolve('experiments/native-prototype/build/svgx-native-prototype');await mkdir(out);
const dataset=path.resolve(dataArg);const data=(await readFile(path.join(dataset,'examples.jsonl'),'utf8')).trim().split('\n').map(JSON.parse);const groups=new Set(),chosen=[];for(const source of ['twemoji','openmoji']){const candidates=data.filter(r=>r.split==='test'&&r.source===source).sort((a,b)=>createHash('sha256').update(a.id).digest('hex').localeCompare(createHash('sha256').update(b.id).digest('hex')));let count=0;for(const row of candidates){if(groups.has(row.group))continue;groups.add(row.group);chosen.push(row);if(++count===10)break;}}if(chosen.length!==20)throw Error('Insufficient independent test groups');const illustration=data.filter(r=>r.split==='test'&&r.source==='kits').sort((a,b)=>createHash('sha256').update(a.id).digest('hex').localeCompare(createHash('sha256').update(b.id).digest('hex'))).slice(0,5);const external=path.resolve('artifacts/action-external-input/samples');const records=[];
async function pixels(input){const {data,info}=await sharp(input,{limitInputPixels:1e6,failOn:'error'}).flatten({background:'#fff'}).resize(64,64).removeAlpha().raw().toBuffer({resolveWithObject:true});if(info.channels!==3)throw Error('Wrong raster channels');return data;}
function mse(a,b){let sum=0;for(let i=0;i<a.length;i++){const d=(a[i]-b[i])/255;sum+=d*d;}return sum/a.length;}
for(const [set,items] of [['icons',chosen],['illustrations',illustration],['external',Array.from({length:5},(_,i)=>({id:String(i).padStart(2,'0')}))]]){
 for(const [index,item] of items.entries()){
  const id=set!=='external'?String(index).padStart(2,'0'):item.id;
  const input=set!=='external'?path.join(dataset,item.input):path.join(external,`${id}-input.png`),model=path.join(out,`${set}-${id}-model.svg`),native=path.join(out,`${set}-${id}-svgx.svg`);const env={...process.env,QT_QPA_PLATFORM:'offscreen'};
  let start=performance.now();const details=JSON.parse(execFileSync(python,['experiments/ml-segments/model.py','infer',run,input,model],{env,encoding:'utf8',timeout:180000}));const modelWall=performance.now()-start;
  start=performance.now();const nativeInfo=JSON.parse(execFileSync(bin,['--convert',input,'color',native],{env,encoding:'utf8'}));const nativeWall=performance.now()-start;
  const target=await pixels(input),ref=await pixels(await readFile(native));const entry={set,id,...(set!=='external'?{name:item.id,source:item.source,group:item.group,input:item.input}:{}),model_wall_ms:modelWall,model_ended:details.ended,model_segments:details.segments,model_generation_ms:details.generation_ms,svgx_wall_ms:nativeWall,svgx_internal_ms:nativeInfo.elapsed_ms,svgx_mse:mse(target,ref),model_valid:false};
  if(details.ended){try{const data=await readFile(model);validateModelSvg(data.toString());const rendered=await pixels(data);let nonwhite=0;for(const byte of rendered)if(byte<250)nonwhite++;if(nonwhite<3)throw Error('Blank output');entry.model_valid=true;entry.model_mse=mse(target,rendered);entry.model_bytes=data.length;}catch(e){entry.invalid_reason=String(e.message);}}
  records.push(entry);console.log(JSON.stringify(entry));
 }
}
const summary={};for(const set of ['icons','illustrations','external']){const rows=records.filter(r=>r.set===set);if(!rows.length)continue;const valid=rows.filter(r=>r.model_valid),median=values=>{values.sort((a,b)=>a-b);return (values[Math.floor((values.length-1)/2)]+values[Math.floor(values.length/2)])/2;};summary[set]={attempts:rows.length,valid:valid.length,model_mse_mean_valid:valid.length?valid.reduce((s,r)=>s+r.model_mse,0)/valid.length:null,svgx_mse_mean_same_valid:valid.length?valid.reduce((s,r)=>s+r.svgx_mse,0)/valid.length:null,svgx_mse_mean_all:rows.reduce((s,r)=>s+r.svgx_mse,0)/rows.length,model_cold_wall_ms_median:median(rows.map(r=>r.model_wall_ms)),svgx_cold_wall_ms_median:median(rows.map(r=>r.svgx_wall_ms))};}
for(const source of ['twemoji','openmoji']){const rows=records.filter(r=>r.set==='icons'&&r.source===source),valid=rows.filter(r=>r.model_valid);summary[source]={attempts:rows.length,valid:valid.length,model_mse_mean_valid:valid.length?valid.reduce((n,r)=>n+r.model_mse,0)/valid.length:null,svgx_mse_mean_same_valid:valid.length?valid.reduce((n,r)=>n+r.svgx_mse,0)/valid.length:null};}
await writeFile(path.join(out,'report.json'),JSON.stringify({summary,records,note:'Cold CPU inference includes Python startup and checkpoint load; SVG-X includes Qt startup. Unfinished, unsafe, invalid and blank model outputs are counted as failures and excluded from matched valid-only MSE. Inputs are 64x64.'},null,2)+'\n');console.log(JSON.stringify(summary,null,2));
