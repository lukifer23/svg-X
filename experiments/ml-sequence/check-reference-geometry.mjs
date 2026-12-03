import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {validateModelSvg} from './validate-output.mjs';
const [directory]=process.argv.slice(2);if(!directory)throw new Error('Usage: node check-reference-geometry.mjs PREPARED_DIRECTORY');
const meta=JSON.parse(await readFile(path.join(directory,'metadata.json'),'utf8'));
const rows=(await readFile(path.join(directory,'examples.jsonl'),'utf8')).trim().split('\n').map(JSON.parse),seen=new Set();
let accepted=0;const rejected=[];
for(const row of rows){
 if(seen.has(row.reference))continue;seen.add(row.reference);
 const text=meta.wrapper?meta.wrapper.start+row.svg+meta.wrapper.end:row.svg;
 try{validateModelSvg(text);accepted++;}catch(error){rejected.push({reference:row.reference,error:String(error.message||error)});}
}
console.log(JSON.stringify({uniqueReferences:seen.size,accepted,rejected},null,2));
if(rejected.length)process.exitCode=1;
