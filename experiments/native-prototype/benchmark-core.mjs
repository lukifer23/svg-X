import { readFile, writeFile, mkdtemp, rm } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { performance } from "node:perf_hooks";
import sharp from "sharp";
const [probe, bundle] = process.argv.slice(2);
if (!probe || !bundle) throw new Error("Usage: benchmark-core PROBE BUNDLE");
const sandbox = {}; runInNewContext(await readFile(bundle, "utf8"), sandbox);
const settings = {mode:"bw",threshold:128,turdSize:0,turnPolicy:"minority",alphaMax:1,optCurve:true,optTolerance:0.2,blackOnWhite:true,invert:false,foregroundColor:"#000000",backgroundColor:"transparent",colorSteps:3,fillStrategy:"dominant",strokeWidth:2,maxPaths:2000};
const {data,info} = await sharp("tests/fixtures/review/color-bicycle.png").resize(1000,1000,{fit:"inside",withoutEnlargement:true}).ensureAlpha().raw().toBuffer({resolveWithObject:true});
const dir = await mkdtemp(join(tmpdir(),"svgx-core-bench-"));
try {
  const file = join(dir,"pixels.rgba"); await writeFile(file,data);
  const startNode = performance.now();
  const expected = sandbox.SvgxCore.convert(data.buffer.slice(data.byteOffset,data.byteOffset+data.byteLength),info.width,info.height,settings,"svg");
  const nodeMs = performance.now() - startNode;
  const startQt = performance.now();
  const actual = execFileSync(probe,[bundle,file,"bw","svg",String(info.width),String(info.height)],{encoding:"utf8",maxBuffer:100*1024*1024});
  const qtMs = performance.now() - startQt;
  console.log(JSON.stringify({dimensions:[info.width,info.height],node_ms:nodeMs,qt_process_ms:qtMs,exact_output:actual===expected,svg_bytes:Buffer.byteLength(actual)},null,2));
} finally { await rm(dir,{recursive:true,force:true}); }
