import { readFile, writeFile, mkdtemp, rm } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import sharp from "sharp";

const [probe, bundle] = process.argv.slice(2);
if (!probe || !bundle) throw new Error("Usage: node check-core-parity.mjs PROBE BUNDLE");
const source = await readFile(bundle, "utf8");
const sandbox = {};
runInNewContext(source, sandbox);
const settings = {threshold:128,turdSize:0,turnPolicy:"minority",alphaMax:1,optCurve:true,optTolerance:0.2,blackOnWhite:true,invert:false,foregroundColor:"#000000",backgroundColor:"transparent",colorSteps:3,fillStrategy:"dominant",strokeWidth:2,maxPaths:2000};
const dir = await mkdtemp(join(tmpdir(), "svgx-core-"));
try {
  const raw = Buffer.alloc(32 * 32 * 4);
  for (let y=0; y<32; y++) for (let x=0; x<32; x++) {
    const p=(y*32+x)*4;
    raw[p] = x<16 ? 0 : 220;
    raw[p+1] = y<16 ? 30 : 180;
    raw[p+2] = (x+y)%11<3 ? 50 : 230;
    raw[p+3] = x<2 ? 0 : 255;
  }
  const photo = await sharp("tests/fixtures/formats/artwork.jpg").resize(64, 64).ensureAlpha().raw().toBuffer();
  const full = await sharp("tests/fixtures/formats/artwork.jpg").ensureAlpha().raw().toBuffer();
  for (const [name, pixels, size] of [["synthetic", raw, 32], ["artwork", photo, 64], ["artwork-full", full, 192]]) {
    const file=join(dir,`${name}.rgba`); await writeFile(file,pixels);
    for (const mode of ["bw","color","centerline"]) for (const format of ["svg","eps","dxf","json"]) {
      const buffer = pixels.buffer.slice(pixels.byteOffset, pixels.byteOffset + pixels.byteLength);
      const expected = sandbox.SvgxCore.convert(buffer,size,size,{...settings,mode},format);
      const actual = execFileSync(probe,[bundle,file,mode,format,String(size),String(size)],{encoding:"utf8",maxBuffer:20*1024*1024});
      if (actual !== expected) {
        let at = 0;
        while (at < actual.length && at < expected.length && actual[at] === expected[at]) at++;
        throw new Error(`${name}/${mode}/${format} differs at ${at}: Qt=${JSON.stringify(actual.slice(at, at + 100))} Node=${JSON.stringify(expected.slice(at, at + 100))}`);
      }
      console.log(`${name}/${mode}/${format}: exact match (${Buffer.byteLength(actual)} bytes)`);
    }
    const buffer = pixels.buffer.slice(pixels.byteOffset, pixels.byteOffset + pixels.byteLength);
    const expected = sandbox.SvgxCore.convert(buffer, size, size, {...settings, mode: "color", optimizeSvg: false}, "svg");
    const actual = execFileSync(probe, [bundle, file, "color", "svg", String(size), String(size), "plain"], {encoding:"utf8", maxBuffer:20*1024*1024});
    if (actual !== expected) throw new Error(`${name}/color/plain-svg differs across JS engines`);
    console.log(`${name}/color/plain-svg: exact match (${Buffer.byteLength(actual)} bytes)`);
  }
} finally { await rm(dir,{recursive:true,force:true}); }
