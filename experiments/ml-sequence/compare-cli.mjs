// Cold-process timing and fidelity on the same held-out icons. Invalid model outputs remain failures.
import {execFile} from 'node:child_process';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {performance} from 'node:perf_hooks';
import {promisify} from 'node:util';
import path from 'node:path';
import sharp from 'sharp';
const [runDir,outDir,binary='experiments/native-prototype/build/svgx-native-prototype',sampleRun=runDir]=process.argv.slice(2);
if(!runDir||!outDir)throw new Error('Usage: node compare-cli.mjs RUN NEW_OUTPUT_DIRECTORY [NATIVE_BINARY] [SAMPLE_DIRECTORY]');
const root=path.resolve(runDir),sampleRoot=path.resolve(sampleRun),out=path.resolve(outDir),samples=path.join(sampleRoot,'samples');await mkdir(out);
const report=JSON.parse(await readFile(path.join(sampleRoot,'report.json'),'utf8')),run=promisify(execFile),results=[];
async function pixels(value){return sharp(value,{limitInputPixels:1000000,failOn:'error'}).flatten({background:'#fff'}).resize(64,64,{fit:'fill'}).toColourspace('srgb').removeAlpha().raw().toBuffer();}
function mse(a,b){let v=0;for(let i=0;i<a.length;i++){const d=(a[i]-b[i])/255;v+=d*d;}return v/a.length;}
for(const sample of report.samples){
 const input=path.join(samples,`${sample.id}-input.png`),clean=await pixels(path.join(samples,`${sample.id}-clean.png`));
 const record={id:sample.id,group:sample.group};
 for(const mode of ['bw','color']){
  const dest=path.join(out,`${sample.id}-native-${mode}.svg`),start=performance.now();
  const {stdout}=await run(path.resolve(binary),['--convert',input,mode,dest],{timeout:180000,maxBuffer:1024*1024});
  record[`native_${mode}_wall_ms`]=performance.now()-start;
  record[`native_${mode}_internal_ms`]=JSON.parse(stdout).elapsed_ms;
  record[`native_${mode}_mse`]=mse(await pixels(await readFile(dest)),clean);
 }
 const dest=path.join(out,`${sample.id}-model.svg`),start=performance.now();
 try{
  const {stdout}=await run(process.execPath,['experiments/ml-sequence/convert.mjs',root,input,dest,'cpu'],{timeout:180000,maxBuffer:1024*1024});
  record.model_wall_ms=performance.now()-start;record.model=JSON.parse(stdout);record.model_mse=mse(await pixels(await readFile(dest)),clean);record.model_valid=true;
 }catch(error){record.model_wall_ms=performance.now()-start;record.model_valid=false;record.error=String(error.stderr||error.message).slice(0,500);}
 results.push(record);console.log(`Compared ${sample.id}: model ${record.model_valid?'valid':'rejected'}`);
}
const valid=results.filter(r=>r.model_valid),mean=(rows,key)=>rows.length?rows.reduce((sum,r)=>sum+r[key],0)/rows.length:null;
const median=values=>{const a=values.slice().sort((x,y)=>x-y);return a.length%2?a[(a.length-1)/2]:(a[a.length/2-1]+a[a.length/2])/2;};
const summary={count:results.length,valid_model_outputs:valid.length,model_mean_mse_valid_only:mean(valid,'model_mse'),
 native_color_mean_mse_valid_subset:mean(valid,'native_color_mse'),native_bw_mean_mse_valid_subset:mean(valid,'native_bw_mse'),
 model_median_cold_wall_ms:median(results.map(r=>r.model_wall_ms)),native_color_median_cold_wall_ms:median(results.map(r=>r.native_color_wall_ms)),
 native_bw_median_cold_wall_ms:median(results.map(r=>r.native_bw_wall_ms))};
await writeFile(path.join(out,'report.json'),JSON.stringify({summary,results,note:'64x64 inputs; see sample groups for source identity. Each cold ML run starts Node and Python/PyTorch. Invalid or blank model outputs are failures and excluded from the conditional MSE.'},null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify(summary,null,2));
