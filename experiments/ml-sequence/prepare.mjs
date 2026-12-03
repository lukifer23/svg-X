// Prepare safe, canonical SVG text labels from an audited paired dataset.
import {readFile,writeFile,mkdir,lstat,realpath,open} from 'node:fs/promises';
import path from 'node:path';
import {optimize} from 'svgo';
import {validateSvg} from '../../scripts/training-svg-validation.mjs';
const [input,output,maxArg='512',format='full']=process.argv.slice(2);
const max=Number(maxArg);
if(!input||!output||!Number.isInteger(max)||max<64||max>1024||!['full','lucide-fragment'].includes(format))throw new Error('Usage: node prepare.mjs DATASET NEW_DIRECTORY [MAX_CHARS] [full|lucide-fragment]');
const header='<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" viewBox="0 0 24 24">';
const wrapper=format==='lucide-fragment'?{start:header,end:'</svg>'}:null;
const root=await realpath(path.resolve(input)), dest=path.resolve(output);await mkdir(dest);
const rows=(await readFile(path.join(root,'manifest.jsonl'),'utf8')).trim().split('\n').map(JSON.parse);
const cache=new Map(), accepted=[], skipped=new Set(), vocab=new Set();
const checked=new Set();
async function asset(relative,dir,ext){
 if(typeof relative!=='string'||relative!==`${dir}/${path.basename(relative)}`||!relative.endsWith(ext))throw new Error(`Invalid ${dir} path`);
 const file=path.join(root,relative);
 if(!checked.has(file)){
  const info=await lstat(file);
  if(!info.isFile()||(await realpath(file))!==file||info.size<1||info.size>(dir==='reference'?2*1024*1024:50*1024*1024))throw new Error(`Invalid dataset file: ${relative}`);
  checked.add(file);
 }
 return file;
}
async function readSvg(file){
 const handle=await open(file,'r');
 try{
  const info=await handle.stat();if(!info.isFile()||info.size<1||info.size>2*1024*1024)throw new Error('Invalid SVG size');
  const bytes=Buffer.allocUnsafe(info.size+1);let length=0;
  while(length<bytes.length){const {bytesRead}=await handle.read(bytes,length,bytes.length-length,null);if(!bytesRead)break;length+=bytesRead;}
  if(length!==info.size)throw new Error('SVG changed during read');return bytes.subarray(0,length).toString('utf8');
 }finally{await handle.close();}
}
for(const row of rows){
 if(!/^[a-f0-9]{64}$/.test(row.sourceSha256||'')||row.reference!==`reference/${row.sourceSha256}.svg`||row.target!==`target/${row.sourceSha256}.png`)throw new Error('Invalid source digest or label paths');
 await asset(row.input,'input','.png');await asset(row.target,'target','.png');
 if(wrapper && !row.source.startsWith('lucide/'))continue;
 if(!cache.has(row.reference)){
  const source=await readSvg(await asset(row.reference,'reference','.svg'));
  validateSvg(source,row.reference);const canonical=optimize(source,{multipass:false}).data;
  validateSvg(canonical,row.reference);cache.set(row.reference,canonical);
 }
 const full=cache.get(row.reference);
 if(wrapper&&(!full.startsWith(wrapper.start)||!full.endsWith(wrapper.end)))throw new Error(`Unexpected Lucide SVG container: ${row.reference}`);
 const target=wrapper?full.slice(wrapper.start.length,-wrapper.end.length):full;
 if([...target].length>max){skipped.add(row.reference);continue;}
 for(const ch of target)vocab.add(ch);
 accepted.push({input:row.input,target:row.target,reference:row.reference,split:row.split,group:row.group,svg:target});
}
const counts=Object.fromEntries(['train','validation','test'].map(s=>[s,accepted.filter(r=>r.split===s).length]));
if(Object.values(counts).some(c=>c===0))throw new Error('Every split needs examples after length filtering');
await writeFile(path.join(dest,'examples.jsonl'),accepted.map(r=>JSON.stringify(r)).join('\n')+'\n',{flag:'wx'});
await writeFile(path.join(dest,'metadata.json'),JSON.stringify({dataset:path.relative(dest,root),format,wrapper,maxChars:max,characters:[...vocab].sort(),counts,uniqueReferences:cache.size,skippedReferences:skipped.size,acceptedRows:accepted.length,note:'Canonical SVG text from validated local sources; long targets excluded.'},null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify({counts,uniqueReferences:cache.size,skippedReferences:skipped.size,characters:vocab.size}));
