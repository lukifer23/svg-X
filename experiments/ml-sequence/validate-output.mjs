// Conservative validation for the experimental model's simple SVG vocabulary.
import {optimize} from 'svgo';
import {validateSvg} from '../../scripts/training-svg-validation.mjs';
const arity={M:2,L:2,H:1,V:1,C:6,S:4,Q:4,T:2,A:7,Z:0};
const numberPattern='[-+]?(?:(?:\\d+\\.?\\d*)|(?:\\.\\d+))(?:[eE][-+]?\\d+)?';
const tokenPattern=new RegExp(`[a-zA-Z]|${numberPattern}|[\\s,]+`,'gy');
const numeric=new RegExp(`^${numberPattern}$`);
export function validatePath(data){
 if(typeof data!=='string'||!data.trim()||/,\s*,|[a-zA-Z]\s*,|,\s*[a-zA-Z]|,\s*$/.test(data))throw new Error('Invalid path separators');
 let cursor=0,command=null,args=[],completed=false,first=true;
 while(cursor<data.length){
  tokenPattern.lastIndex=cursor;const match=tokenPattern.exec(data);
  if(!match||match.index!==cursor)throw new Error('Invalid path token');
  cursor=tokenPattern.lastIndex;const token=match[0];if(/^[\s,]+$/.test(token))continue;
  if(/^[a-zA-Z]$/.test(token)){
   if(!Object.hasOwn(arity,token.toUpperCase()))throw new Error('Invalid path command');
   if(command!==null&&(args.length||(arity[command.toUpperCase()]>0&&!completed)))throw new Error('Incomplete path command');
   if(first&&!/[Mm]/.test(token))throw new Error('Path must begin with move');
   first=false;command=token;args=[];completed=arity[token.toUpperCase()]===0;continue;
  }
  if(!numeric.test(token)||command===null||arity[command.toUpperCase()]===0)throw new Error('Unexpected path number');
  const value=Number(token);if(!Number.isFinite(value)||Math.abs(value)>1000000)throw new Error('Path coordinate outside limits');
  if(command.toUpperCase()==='A'&&(args.length===3||args.length===4)&&!['0','1'].includes(token))throw new Error('Invalid arc flag');
  args.push(value);
  if(args.length===arity[command.toUpperCase()]){args=[];completed=true;}
 }
 if(first||args.length||(command&&arity[command.toUpperCase()]>0&&!completed))throw new Error('Incomplete path data');
}
export function validateModelSvg(text){
 validateSvg(text,'model output');let shapes=0;
 const allowed=new Set(['svg','g','path','rect','circle','ellipse','line','polyline','polygon']);
 const num=(attrs,key,required=false,nonnegative=false)=>{
  if(attrs[key]===undefined){if(required)throw new Error(`Missing ${key}`);return;}
  const value=attrs[key];if(!numeric.test(value)||!Number.isFinite(Number(value))||Math.abs(Number(value))>1000000||(nonnegative&&Number(value)<0))throw new Error(`Invalid ${key}`);
 };
 optimize(text,{plugins:[{name:'validate-model-geometry',fn:()=>({element:{enter(node){
  const tag=node.name.toLowerCase(),a=node.attributes;if(!allowed.has(tag))throw new Error(`Unsupported model element ${tag}`);
  if(tag==='path'){validatePath(a.d);shapes++;}
  if(tag==='circle'){num(a,'cx');num(a,'cy');num(a,'r',true,true);shapes++;}
  if(tag==='ellipse'){num(a,'cx');num(a,'cy');num(a,'rx',true,true);num(a,'ry',true,true);shapes++;}
  if(tag==='rect'){num(a,'x');num(a,'y');num(a,'width',true,true);num(a,'height',true,true);num(a,'rx',false,true);num(a,'ry',false,true);shapes++;}
  if(tag==='line'){for(const key of ['x1','y1','x2','y2'])num(a,key);shapes++;}
  if(tag==='polyline'||tag==='polygon'){
   if(typeof a.points!=='string'||!a.points.trim())throw new Error('Invalid points');
   const values=a.points.trim().split(/[\s,]+/);if(values.length<4||values.length%2||values.some(v=>!numeric.test(v)||!Number.isFinite(Number(v))||Math.abs(Number(v))>1000000))throw new Error('Invalid points');shapes++;
  }
 }}})}]});
 if(!shapes)throw new Error('SVG has no supported shapes');
}
