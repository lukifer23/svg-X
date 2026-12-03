// Experimental end-to-end conversion: generated content is untrusted until validated.
import {execFile} from 'node:child_process';
import {mkdtemp,readFile,open,link,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import sharp from 'sharp';
import {validateModelSvg} from '../ml-sequence/validate-output.mjs';
const [run,image,output,device='cpu']=process.argv.slice(2);if(!run||!image||!output||!['cpu','cuda'].includes(device))throw Error('Usage: node convert.mjs RUN INPUT NEW_OUTPUT.svg [cpu|cuda]');
const python=process.env.SVGX_ML_PYTHON||'python3',scratch=await mkdtemp(path.join(tmpdir(),'svgx-segment-infer-'));
try{
 const candidate=path.join(scratch,'candidate.txt');const {stdout}=await promisify(execFile)(python,[fileURLToPath(new URL('./model.py',import.meta.url)),'infer',run,image,candidate,'--device',device],{timeout:180000,maxBuffer:1024*1024});const info=JSON.parse(stdout);
 if(!info.ended)throw Error('Model did not finish the SVG sequence');const text=await readFile(candidate,'utf8');if(Buffer.byteLength(text)>1024*1024)throw Error('Generated SVG exceeds size limit');validateModelSvg(text);
 const data=await sharp(Buffer.from(text),{limitInputPixels:1000000,failOn:'error'}).flatten({background:'#fff'}).resize(64,64).raw().toBuffer();if(data.every(v=>v>=250))throw Error('Generated SVG is blank');
 const dir=await mkdtemp(path.join(path.dirname(path.resolve(output)),'.svgx-segment-'));try{const file=path.join(dir,'output.svg');const handle=await open(file,'wx');try{await handle.writeFile(text,'utf8');}finally{await handle.close();}await link(file,output);}finally{await rm(dir,{recursive:true,force:true});}
 console.log(JSON.stringify({...info,output}));
}finally{await rm(scratch,{recursive:true,force:true});}
