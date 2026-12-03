// Use only SVGs that passed the independent safety and rasterization checks.
import {readFile,writeFile} from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
const [runDir]=process.argv.slice(2);if(!runDir)throw new Error('Usage: node contact-sheet.mjs RUN_DIRECTORY');
const root=path.resolve(runDir),samples=path.join(root,'samples'),report=JSON.parse(await readFile(path.join(root,'evaluation.json'),'utf8'));
const rows=['00','02','07'];const overlays=[];
for(let row=0;row<rows.length;row++){
 const id=rows[row],result=report.results.find(x=>x.id===id);
 for(let col=0;col<4;col++){
  const file=[`${id}-input.png`,`${id}-clean.png`,`${id}-safe.svg`,`${id}-native.svg`][col];
  if(col===2&&!result.safe_svg)continue;
  const image=await sharp(path.join(samples,file)).flatten({background:'#fff'}).resize(192,192,{kernel:'nearest'}).png().toBuffer();
  overlays.push({input:image,left:16+col*208,top:66+row*240});
 }
}
const background=`<svg xmlns="http://www.w3.org/2000/svg" width="848" height="786"><rect width="848" height="786" fill="#f1f3f6"/><g font-family="sans-serif" fill="#1d2738" font-size="15"><text x="20" y="24">Degraded input</text><text x="228" y="24">Clean target</text><text x="436" y="24">Path model SVG</text><text x="644" y="24">SVG-X SVG</text>${rows.map((id,i)=>`<text x="20" y="${54+i*240}">Held-out icon ${id}</text>${report.results.find(x=>x.id===id).safe_svg?'':`<text x="440" y="${160+i*240}" fill="#a32020">Rejected: invalid SVG</text>`}`).join('')}</g></svg>`;
await writeFile(path.join(root,'comparison.png'),await sharp(Buffer.from(background)).composite(overlays).png().toBuffer(),{flag:'wx'});
