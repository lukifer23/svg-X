// Check action ranges, path geometry, source splits and repeated-label consistency.
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {validateModelSvg} from '../ml-sequence/validate-output.mjs';
const [directory]=process.argv.slice(2);if(!directory)throw new Error('Usage: node check-labels.mjs ACTION_DATA');
const meta=JSON.parse(await readFile(path.join(directory,'metadata.json'),'utf8'));
const rows=(await readFile(path.join(directory,'examples.jsonl'),'utf8')).trim().split('\n').map(JSON.parse);
const groups=new Map(),references=new Map();let count=0;
for(const row of rows){
 if(!Array.isArray(row.actions)||!row.actions.length||row.actions.length>meta.maxActions)throw new Error('Invalid action count');
 const parts=row.actions.map(id=>{
  if(!Number.isInteger(id)||id<3||id>=meta.baseNumber+1025)throw new Error('Action outside vocabulary');
  return id<meta.baseNumber?meta.commands[id-3]:String((id-meta.baseNumber-512)/4);
 });
 validateModelSvg(meta.wrapper.start+`<path d="${parts.join(' ')}"/>`+meta.wrapper.end);
 if(groups.has(row.group)&&groups.get(row.group)!==row.split)throw new Error('Source group crosses splits');
 groups.set(row.group,row.split);
 const signature=JSON.stringify(row.actions),old=references.get(row.reference);
 if(old&&(old.signature!==signature||old.split!==row.split))throw new Error('Reference labels or splits differ');
 references.set(row.reference,{signature,split:row.split});count++;
}
console.log(JSON.stringify({rows:count,uniqueReferences:references.size,groups:groups.size}));
