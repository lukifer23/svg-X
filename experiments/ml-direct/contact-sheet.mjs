import {writeFile} from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
const root='artifacts';
const rows=[
 {label:'Held-out synthetic shapes',source:`${root}/direct-svg-run/samples/02-input.png`,model:`${root}/direct-svg-run/samples/02-model.svg`,native:`${root}/direct-svg-run/tracer-comparison/02-native.svg`},
 {label:'Independent color illustration',source:`${root}/direct-svg-external-white/00-input.png`,model:`${root}/direct-svg-external-white/00-model.svg`,native:`${root}/direct-svg-external-white/00-native.svg`},
 {label:'Independent photograph',source:`${root}/direct-svg-external-white/03-input.png`,model:`${root}/direct-svg-external-white/03-model.svg`,native:`${root}/direct-svg-external-white/03-native.svg`},
];
const cells=[];
for(let row=0;row<rows.length;row++){
 for(const [col,key] of ['source','model','native'].entries()){
  const data=await sharp(rows[row][key]).flatten({background:'#fff'}).resize(256,256,{kernel:'nearest'}).png().toBuffer();
  cells.push({input:data,left:16+col*272,top:64+row*300});
 }
}
const labels=`<svg width="832" height="964" xmlns="http://www.w3.org/2000/svg"><rect width="832" height="964" fill="#f1f3f6"/><g font-family="sans-serif" fill="#1d2738"><text x="20" y="26" font-size="16" font-weight="bold">Input (64×64)</text><text x="292" y="26" font-size="16" font-weight="bold">Direct ML SVG</text><text x="564" y="26" font-size="16" font-weight="bold">SVG-X deterministic SVG</text>${rows.map((r,i)=>`<text x="20" y="${54+i*300}" font-size="14">${r.label}</text>`).join('')}</g></svg>`;
const data=await sharp(Buffer.from(labels)).composite(cells).png().toBuffer();
await writeFile(path.join(root,'direct-svg-comparison-final.png'),data,{flag:'wx'});
console.log('Wrote artifacts/direct-svg-comparison-final.png');
