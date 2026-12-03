// Render bounded, safely validated model SVGs and SVG-X outputs against the same inputs.
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import {optimize} from 'svgo';
import {validateSvg} from '../../scripts/training-svg-validation.mjs';
import {validatePath} from '../ml-sequence/validate-output.mjs';
const [manifestArg,outArg,labelArg='Unlimited-SVG Q2',fit='fill']=process.argv.slice(2);if(!outArg)throw Error('Usage: evaluate.mjs MANIFEST NEW_OUTPUT [MODEL_LABEL] [contain|fill]');if(!['contain','fill'].includes(fit))throw Error('Unsupported aspect-fit policy');const cases=JSON.parse(await readFile(manifestArg,'utf8')),out=path.resolve(outArg);await mkdir(out);
const allowed=new Set(['svg','g','defs','path','rect','circle','ellipse','polygon','polyline','line','lineargradient','radialgradient','stop','clippath','mask','pattern','marker','use','text','tspan','title','desc']);
function checked(text) {
  if (Buffer.byteLength(text) > 4 * 1024 * 1024) throw Error("SVG too large");
  validateSvg(text, "generated SVG");
  let count = 0;
  const elementCounts = {};
  let explicitCurveCommands = 0;
  let root;
  const issues = [];
  const ids = new Map();
  optimize(text, {plugins:[{name:"allow-static-vector",fn:()=>({element:{enter(n) {
    const tag = n.name.toLowerCase();
    if (!allowed.has(tag)) throw Error("Unsupported element " + n.name);
    elementCounts[tag] = (elementCounts[tag] ?? 0) + 1;
    if (tag === "path") {
      explicitCurveCommands += n.attributes.d?.match(/[ACQSTacqst]/g)?.length ?? 0;
      try {
        validatePath(n.attributes.d);
      } catch (error) {
        issues.push(`Invalid path${n.attributes.id ? ` #${n.attributes.id}` : ""}: ${error.message}`);
      }
    }
    if (tag === "svg") {
      root ??= n;
      for (const key of ["width", "height"]) {
        const value = n.attributes[key];
        if (value !== undefined && (!/^(?:\d+(?:\.\d*)?|\.\d+)(?:px|pt|pc|mm|cm|in|%)?$/.test(value) || Number.parseFloat(value) <= 0)) {
          issues.push("Invalid SVG " + key + ": " + value);
        }
      }
    }
    if (["path","rect","circle","ellipse","polygon","polyline","line","text"].includes(tag)) count++;
    const id = n.attributes.id;
    if (id !== undefined) {
      if (ids.has(id)) {
        issues.push("Duplicate SVG id: " + id);
        ids.get(id).push(n);
      } else {
        ids.set(id, [n]);
      }
    }
  }}})}]});
  if (!count || !root) throw Error("No vector elements");
  const ancestors = new Set();
  const sizes = new Map();
  function expandedSize(element) {
    if (ancestors.has(element)) throw Error("Circular SVG reference");
    if (ancestors.size >= 128) throw Error("SVG nesting limit exceeded");
    if (sizes.has(element)) return sizes.get(element);
    ancestors.add(element);
    let total = 1;
    for (const child of element.children) {
      if (child.type === "element") total += expandedSize(child);
    }
    const href = element.attributes.href ?? element.attributes["xlink:href"];
    const references = [];
    if (href) references.push({id:href.slice(1),count:1});
    if (!href && element.name.toLowerCase() === "use") throw Error("Missing SVG use reference");
    for (const [attribute,value] of Object.entries(element.attributes)) {
      const reference = value.match(/^url\(\s*#([\w.-]+)\s*\)$/i);
      if (reference) {
        const count = attribute === "marker-mid" || attribute === "marker"
          ? Math.max(2, element.attributes.d?.length ?? element.attributes.points?.length ?? 0)
          : 1;
        references.push({id:reference[1],count});
      }
    }
    for (const reference of references) {
      const targets = ids.get(reference.id);
      if (!targets) {
        issues.push("Missing local SVG reference: " + reference.id);
        continue;
      }
      for (const target of targets) total += reference.count * expandedSize(target);
    }
    if (total > 250_000) throw Error("SVG expanded element limit exceeded");
    ancestors.delete(element);
    sizes.set(element, total);
    return total;
  }
  expandedSize(root);
  return {count, issues, elementCounts, explicitCurveCommands};
}
async function pixels(src){const {data,info}=await sharp(src,{limitInputPixels:100000000,failOn:'error'}).autoOrient().flatten({background:'#fff'}).resize(512,512,{fit,background:'#fff'}).removeAlpha().toColourspace('srgb').raw().toBuffer({resolveWithObject:true});if(info.channels!==3)throw Error('Unexpected RGB format');return data;}
function mse(a,b){let sum=0;for(let i=0;i<a.length;i++){let d=(a[i]-b[i])/255;sum+=d*d;}return sum/a.length;}
const records=[],tiles=[];const tile=256,header=30,rowHeight=tile+(fit==='contain'?22:0);const label=labelArg.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[c]));const title=Buffer.from(`<svg width="768" height="30"><rect width="768" height="30" fill="#192333"/><g fill="white" font-family="sans-serif" font-size="15"><text x="10" y="21">Input</text><text x="266" y="21">${label}</text><text x="522" y="21">SVG-X</text></g></svg>`);tiles.push({input:title,left:0,top:0});
for(const [i,item] of cases.entries()){
 const target=await pixels(await readFile(item.input));const record={id:item.id,input:item.input,category:item.category,native_mode:item.mode,profile:item.profile,model_preprocess_seconds:item.model_preprocess_seconds,model_run:item.modelRun,native_run:item.nativeRun};
 if(fit==='contain'){
  if(!/^[a-z0-9-]+$/.test(item.id))throw Error('Invalid case ID');
  const caption=Buffer.from(`<svg width="768" height="22"><rect width="768" height="22" fill="#e4e9f0"/><text x="10" y="16" font-family="sans-serif" font-size="13" fill="#192333">${item.id}</text></svg>`);
  tiles.push({input:caption,left:0,top:header+i*rowHeight});
 }
 const top=header+(i+1)*rowHeight-tile;
 const inputTile=await sharp(await readFile(item.input),{limitInputPixels:100000000}).autoOrient().flatten({background:'#fff'}).resize(tile,tile,{fit,background:'#fff'}).png().toBuffer();tiles.push({input:inputTile,left:0,top});
 for(const [col,kind] of [[1,'model'],[2,'svgx']]){
  let source,svgText;
  try{
   if(kind==='model'){const raw=await readFile(path.join(item.modelRun,'stdout.txt'),'utf8');const match=raw.match(/<svg\b[\s\S]*?<\/svg>/i);if(!match)throw Error('No complete SVG element in output');svgText=match[0];source=Buffer.from(svgText);}else{source=await readFile(item.nativeSvg);svgText=source.toString('utf8');}
   const {count:shapes,issues,elementCounts,explicitCurveCommands}=checked(svgText);const rendered=await pixels(source);const error=mse(target,rendered);record[kind]={valid:issues.length===0,rendered:true,validation_issues:issues,mse:error,psnr_db:-10*Math.log10(Math.max(error,1e-12)),bytes:source.length,vector_elements:shapes,element_counts:elementCounts,explicit_curve_commands:explicitCurveCommands};
   await writeFile(path.join(out,`${item.id}-${kind}.svg`),source,{flag:'wx'});const image=await sharp(source,{limitInputPixels:100000000}).flatten({background:'#fff'}).resize(tile,tile,{fit,background:'#fff'}).png().toBuffer();tiles.push({input:image,left:col*tile,top});if(issues.length){const badge=Buffer.from('<svg width="256" height="26"><rect width="256" height="26" fill="#9d2b2b"/><text x="8" y="18" font-family="sans-serif" font-size="14" fill="white">Invalid SVG; renderer tolerant</text></svg>');tiles.push({input:badge,left:col*tile,top});}
  }catch(e){record[kind]={valid:false,reason:String(e.message)};const fail=Buffer.from(`<svg width="${tile}" height="${tile}"><rect width="100%" height="100%" fill="#eee"/><text x="36" y="128" font-family="sans-serif" font-size="16" fill="#a22">No valid complete SVG</text></svg>`);tiles.push({input:fail,left:col*tile,top});}
 }
 for(const [kind,key] of [['model','modelRun'],['svgx','nativeRun']]){try{record[kind].resources=JSON.parse(await readFile(path.join(item[key],'resources.json'),'utf8'));}catch(e){record[kind].resource_error=String(e.message);}}
 records.push(record);
}
await sharp({create:{width:tile*3,height:header+rowHeight*cases.length,channels:3,background:'#fff'}}).composite(tiles).png().toFile(path.join(out,'comparison.png'));await writeFile(path.join(out,'report.json'),JSON.stringify({records,fit,note:'RGB MSE/PSNR against the original raster at 512x512 on white. Model failures count as failures and are not assigned invented images. CPU cold runs include model loading; SVG-X cold runs include Qt startup.'},null,2)+'\n',{flag:'wx'});console.log(JSON.stringify(records,null,2));
