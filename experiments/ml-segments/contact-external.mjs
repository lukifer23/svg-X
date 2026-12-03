import {readFile} from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
const [dirArg,sourceArg]=process.argv.slice(2);if(!sourceArg)throw Error('Usage: contact-external.mjs COMPARISON EXTERNAL_INPUT_SAMPLES');const dir=path.resolve(dirArg),source=path.resolve(sourceArg),report=JSON.parse(await readFile(path.join(dir,'report.json'),'utf8'));
const rows=report.records.filter(r=>r.set==='external'),tile=180,header=30,composite=[];const title=Buffer.from('<svg width="540" height="30"><rect width="540" height="30" fill="#192333"/><g fill="white" font-family="sans-serif" font-size="15"><text x="12" y="21">Input</text><text x="192" y="21">ML model</text><text x="372" y="21">SVG-X</text></g></svg>');composite.push({input:title,left:0,top:0});
for(const [row,item] of rows.entries()){
 const failed=Buffer.from('<svg width="180" height="180"><rect width="180" height="180" fill="#eeeeee"/><text x="22" y="95" font-family="sans-serif" font-size="17" fill="#a32f2f">No valid output</text></svg>');
 for(const [col,file] of [[0,path.join(source,`${item.id}-input.png`)],[1,item.model_valid?path.join(dir,`external-${item.id}-model.svg`):null],[2,path.join(dir,`external-${item.id}-svgx.svg`)]]){const img=await sharp(file??failed).flatten({background:'#fff'}).resize(tile,tile,{kernel:'nearest'}).png().toBuffer();composite.push({input:img,left:col*tile,top:header+row*tile});}
}
await sharp({create:{width:tile*3,height:header+rows.length*tile,channels:3,background:'white'}}).composite(composite).png().toFile(path.join(dir,'external-comparison.png'));
