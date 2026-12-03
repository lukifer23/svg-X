import {readFile,writeFile} from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
const [evaluation,inputs]=process.argv.slice(2);
if(!evaluation||!inputs)throw new Error('Usage: node contact-external.mjs EVALUATION INPUT_DIRECTORY');
const root=path.resolve(evaluation),samples=path.join(path.resolve(inputs),'samples');
const report=JSON.parse(await readFile(path.join(root,'report.json'),'utf8'));
const rows=[['00','Color illustration'],['02','Produce photograph'],['04','Patent scan']],cells=[];
for(let y=0;y<rows.length;y++){
 const [id]=rows[y],result=report.results.find(r=>r.id===id);
 const files=[path.join(samples,`${id}-input.png`),path.join(root,`${id}-model.svg`),path.join(root,`${id}-native-color.svg`)];
 for(let x=0;x<files.length;x++){
  if(x===1&&!result.model_valid)continue;
  const raw=await sharp(files[x]).flatten({background:'#fff'}).resize(64,64,{fit:'fill'}).png().toBuffer();
  const image=await sharp(raw).resize(256,256,{kernel:'nearest'}).png().toBuffer();
  cells.push({input:image,left:16+x*272,top:64+y*300});
 }
}
const labels=`<svg xmlns="http://www.w3.org/2000/svg" width="832" height="964"><rect width="832" height="964" fill="#f1f3f6"/><g font-family="sans-serif" font-size="15" fill="#1d2738"><text x="20" y="25">Input (64×64)</text><text x="292" y="25">Structured ML SVG</text><text x="564" y="25">SVG-X color SVG</text>${rows.map(([id,label],i)=>`<text x="20" y="${54+i*300}">${label}</text>${report.results.find(r=>r.id===id).model_valid?'':`<text x="296" y="${180+i*300}" fill="#a32020">Rejected: no valid output</text>`}`).join('')}</g></svg>`;
await writeFile(path.join(root,'comparison.png'),await sharp(Buffer.from(labels)).composite(cells).png().toBuffer(),{flag:'wx'});
