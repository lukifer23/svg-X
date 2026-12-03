// Convert a bounded subset of licensed authored SVGs to colored path-action labels.
import {readdir,readFile,writeFile,mkdir,copyFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import path from 'node:path';
import sharp from 'sharp';
import {optimize} from 'svgo';
import {parsePathData} from '../../node_modules/svgo/lib/path.js';
import {validateSvg} from '../../scripts/training-svg-validation.mjs';
import {validateModelSvg} from '../ml-sequence/validate-output.mjs';
const [source,output]=process.argv.slice(2);if(!source||!output)throw Error('Usage: prepare.mjs CLEAN_TWEMOJI_CHECKOUT NEW_OUTPUT');
const src=path.resolve(source),out=path.resolve(output),revision=execFileSync('git',['-C',src,'rev-parse','HEAD'],{encoding:'utf8'}).trim();
if(revision!=='b6b55fef1e8636b540a6d016a4729ca8cdf2e60b')throw Error('Unexpected source revision');
if(execFileSync('git',['-C',src,'status','--porcelain'],{encoding:'utf8'}).trim())throw Error('Checkout is not clean');
const commands=[...'MmLlHhVvCcSsQqTtAaZz'],pathToken=3,colorBase=4,commandBase=20,numberBase=commandBase+commands.length,maxActions=384;
const wrapper={start:'<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 36 36">',end:'</svg>'};
await mkdir(out);await mkdir(path.join(out,'input'));await mkdir(path.join(out,'reference'));await copyFile(path.join(src,'LICENSE-GRAPHICS'),path.join(out,'LICENSE-GRAPHICS'));
const rows=[],excluded={},files=(await readdir(path.join(src,'assets/svg'))).filter(x=>/^[a-f0-9-]+\.svg$/.test(x)).sort();let accepted=0,maxMse=0;const hashes=new Set();
function skip(reason){excluded[reason]=(excluded[reason]||0)+1;}
async function pixels(svg){return sharp(Buffer.from(svg),{limitInputPixels:1e6,failOn:'error'}).flatten({background:'#fff'}).resize(64,64).removeAlpha().raw().toBuffer();}
for(const name of files){
 const raw=await readFile(path.join(src,'assets/svg',name),'utf8'); if(Buffer.byteLength(raw)>100000){skip('size');continue;}
 const hash=createHash('sha256').update(raw).digest('hex');if(hashes.has(hash)){skip('exact-duplicate');continue;}hashes.add(hash);
 let invalid=false,paths=[];try{validateSvg(raw,name);optimize(raw,{plugins:[{name:'extract',fn:()=>({element:{enter(node){if(node.name==='svg'){if(node.attributes.viewBox!=='0 0 36 36')invalid=true;}else if(node.name==='path'){if(Object.keys(node.attributes).some(k=>!['fill','d'].includes(k)))invalid=true;paths.push(node.attributes);}else invalid=true;}}})}]});}catch{skip('invalid-svg');continue;}
 if(invalid||paths.length<1){skip('unsupported-structure');continue;}
 let actions=[],fragments=[];
 for(const item of paths){
  const color=item.fill??'#000000';let m=/^#([0-9a-f]{6})$/i.exec(color);if(!m){const short=/^#([0-9a-f]{3})$/i.exec(color);if(short)m=[short[0],short[1].split('').map(c=>c+c).join('')];}
  if(!m||!item.d){invalid=true;break;}const rgb=[0,2,4].map(i=>Math.round(parseInt(m[1].slice(i,i+2),16)/17));
  const parsed=parsePathData(item.d);if(!parsed.length||!['M','m'].includes(parsed[0].command)){invalid=true;break;}
  const parts=[];actions.push(pathToken,...rgb.map(x=>colorBase+x));
  for(const p of parsed){const ci=commands.indexOf(p.command);if(ci<0){invalid=true;break;}actions.push(commandBase+ci);const vals=[];
   for(const v of p.args){const q=Math.round(v*4);if(!Number.isFinite(q)||q< -512||q>512){invalid=true;break;}actions.push(numberBase+q+512);vals.push(q/4);}
   parts.push(p.command+(vals.length?' '+vals.join(' '):''));if(invalid)break;
  }
  const fill='#'+rgb.map(x=>(x*17).toString(16).padStart(2,'0')).join('');fragments.push(`<path fill="${fill}" d="${parts.join(' ')}"/>`);if(invalid)break;
 }
 if(invalid){skip('unsupported-path-or-color');continue;}if(actions.length>maxActions){skip('too-many-actions');continue;}
 const quant=wrapper.start+fragments.join('')+wrapper.end;let input,mse=0;
 try{validateModelSvg(quant);const [a,b]=await Promise.all([pixels(raw),pixels(quant)]);input=a;for(let i=0;i<a.length;i++){const d=(a[i]-b[i])/255;mse+=d*d;}mse/=a.length;}catch{skip('validation-or-render');continue;}
 if(mse>0.005){skip('quantization-error');continue;}maxMse=Math.max(maxMse,mse);
 const group=name.slice(0,-4).split('-')[0],hashGroup=parseInt(createHash('sha256').update(group).digest('hex').slice(0,8),16)%100,split=hashGroup<80?'train':hashGroup<90?'validation':'test';
 await sharp(input,{raw:{width:64,height:64,channels:3}}).png().toFile(path.join(out,'input',`${hash}.png`));
 await writeFile(path.join(out,'reference',`${hash}.svg`),raw,{flag:'wx'});
 rows.push({input:`input/${hash}.png`,reference:`reference/${hash}.svg`,name,group,split,actions,pathCount:paths.length,quantizationMse:mse});accepted++;
 if(accepted%500===0)console.log(JSON.stringify({accepted,processed:files.indexOf(name)+1}));
}
const counts=Object.fromEntries(['train','validation','test'].map(s=>[s,rows.filter(r=>r.split===s).length]));if(Object.values(counts).some(x=>!x))throw Error('Empty split');
await writeFile(path.join(out,'examples.jsonl'),rows.map(JSON.stringify).join('\n')+'\n',{flag:'wx'});
await writeFile(path.join(out,'metadata.json'),JSON.stringify({format:'twemoji-colored-path-actions-v1',sourceRepository:'https://github.com/jdecked/twemoji',sourceRevision:revision,license:'CC-BY-4.0',attribution:'Twemoji graphics, Copyright Twitter, Inc and other contributors, licensed CC BY 4.0; https://github.com/jdecked/twemoji',wrapper,commands,pathToken,colorBase,commandBase,numberBase,maxActions,counts,files:files.length,excluded,maxQuantizationMse:maxMse,splitMethod:'SHA-256 of first Unicode codepoint; groups variants sharing first codepoint, but does not guarantee semantic or visual deduplication'},null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify({counts,excluded,maxMse}));
