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
const configuration = {plugins:[{name:"preset-default",params:{overrides:{cleanupIds:false}}}]};
const optimizeInQt = async (name, svg) => {
  const input = join(dir, `${name}.svg`);
  await writeFile(input, svg);
  return execFileSync(probe, ["--svgo", svgoPath, input], {encoding:"utf8", maxBuffer:20*1024*1024});
};
try {
  for (const mode of ["bw", "centerline"]) {
    const bytes = raw.buffer.slice(raw.byteOffset,raw.byteOffset+raw.byteLength);
    const svg = sandbox.SvgxCore.convert(bytes,64,64,{...settings,mode},"svg");
    const actual = await optimizeInQt(mode, svg);
    const expected = optimize(svg, configuration).data;
    const raster = async text => sharp(Buffer.from(text)).ensureAlpha().raw().toBuffer();
    if (!(await raster(actual)).equals(await raster(expected))) throw new Error(`${mode} optimized rendering differs`);
    console.log(`${mode}: Qt and browser SVGO render identical pixels`);
  }
  // Cover both quote styles, entities, line breaks, numeric syntax and path
  // counts around removeHiddenElems' two-command lookahead.
  const syntax = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" data-label='rock &amp;
roll'><path d='M+1e1 2.5 L.6-.5
q 5 -2 7 3 a2 2 0 01 5 5z'/><path d=""/><path d="M0 0"/><path d="M0 0h5"/></svg>`;
  const largePath = "M1 1h14q1 0 0 1l-12 8c-1 0-2-1-2-2z".repeat(8500);
  const compound = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><path d="${largePath}"/></svg>`;
  const parsed = await optimizeInQt("svg-syntax", syntax);
  const reference = optimize(syntax, configuration).data;
  if (!parsed.includes('data-label="rock &amp; roll"') ||
      parsed.match(/<path [^>]+\/>/g)?.join("") !== reference.match(/<path [^>]+\/>/g)?.join(""))
    throw new Error("SVGO changed the quoted attribute or SVG path syntax");
  console.log("svg-syntax: Qt preserved the quoted attribute and matched path bytes");
  if (await optimizeInQt("large-compound-path", compound) !== optimize(compound, configuration).data)
    throw new Error("Large compound path SVG bytes differ");
  console.log("large-compound-path: Qt and browser SVGO output identical bytes");
} finally { await rm(dir,{recursive:true,force:true}); }
