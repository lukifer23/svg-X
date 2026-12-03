import { readFile, writeFile, mkdtemp, rm } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import sharp from "sharp";
import { optimize } from "svgo/browser";

const [probe, corePath, svgoPath] = process.argv.slice(2);
if (!probe || !corePath || !svgoPath) throw new Error("Expected core probe and bundled scripts");
const sandbox = {};
runInNewContext(await readFile(corePath, "utf8"), sandbox);
const settings = {threshold:128,turdSize:0,turnPolicy:"minority",alphaMax:1,optCurve:true,optTolerance:0.2,blackOnWhite:true,invert:false,foregroundColor:"#000000",backgroundColor:"transparent",colorSteps:3,fillStrategy:"dominant",strokeWidth:2,maxPaths:2000};
const raw = await sharp("tests/fixtures/formats/artwork.jpg").resize(64,64).ensureAlpha().raw().toBuffer();
const dir = await mkdtemp(join(tmpdir(),"svgx-svgo-"));
try {
  for (const mode of ["bw", "centerline"]) {
    const bytes = raw.buffer.slice(raw.byteOffset,raw.byteOffset+raw.byteLength);
    const svg = sandbox.SvgxCore.convert(bytes,64,64,{...settings,mode},"svg");
    const input = join(dir,`${mode}.svg`); await writeFile(input,svg);
    const actual = execFileSync(probe,["--svgo",svgoPath,input],{encoding:"utf8",maxBuffer:20*1024*1024});
    const expected = optimize(svg,{plugins:[{name:"preset-default",params:{overrides:{cleanupIds:false}}}]}).data;
    const raster = async text => sharp(Buffer.from(text)).ensureAlpha().raw().toBuffer();
    if (!(await raster(actual)).equals(await raster(expected))) throw new Error(`${mode} optimized rendering differs`);
    console.log(`${mode}: Qt and browser SVGO render identical pixels`);
  }
} finally { await rm(dir,{recursive:true,force:true}); }
