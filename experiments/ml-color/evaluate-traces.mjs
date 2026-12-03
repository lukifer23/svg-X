// Evaluate fixed SVG-X tracing on held-out raster pairs from the restoration pilot.
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';

const [runDir, binary = 'experiments/native-prototype/build/svgx-native-prototype', countArg = '12'] = process.argv.slice(2);
const count = Number(countArg);
if (!runDir || !Number.isInteger(count) || count < 1 || count > 100) throw new Error('Usage: node experiments/ml-color/evaluate-traces.mjs RUN_DIRECTORY [NATIVE_BINARY] [COUNT]');
const samples = path.resolve(runDir, 'samples');
const output = path.resolve(runDir, 'traces');
await mkdir(output);
const results = [];
const pixels = async (image, width, height) => {
  const { data, info } = await sharp(image).flatten({background:'#ffffff'}).toColourspace('srgb').removeAlpha().raw().toBuffer({resolveWithObject:true});
  if (info.width !== width || info.height !== height || info.channels !== 3) throw new Error('Unexpected image size or channels');
  return data;
};
for (let i = 0; i < count; i++) {
  const id = String(i).padStart(2, '0');
  const clean = path.join(samples, `${id}-clean.png`);
  const input = path.join(samples, `${id}-input.png`);
  const model = path.join(samples, `${id}-denoised.png`);
  const blur = path.join(output, `${id}-blur.png`);
  await sharp(input).blur(0.7).png().toFile(blur);
  const { width, height } = await sharp(clean).metadata();
  const reference = await pixels(clean, width, height);
  const source = JSON.parse(await readFile(path.join(samples, `${id}-source.json`), 'utf8'));
  for (const mode of ['bw', 'color']) for (const [variant, image] of [['clean',clean], ['input',input], ['blur',blur], ['model',model]]) {
    const svg = path.join(output, `${id}-${mode}-${variant}.svg`);
    const details = JSON.parse(execFileSync(path.resolve(binary), ['--convert', image, mode, svg], {encoding:'utf8', maxBuffer: 1024 * 1024}));
    const actual = await pixels(await readFile(svg), width, height);
    let squared = 0, absolute = 0, intersection = 0, union = 0;
    for (let p = 0; p < actual.length; p += 3) {
      for (let c = 0; c < 3; c++) { const delta = (actual[p+c] - reference[p+c]) / 255; squared += delta*delta; absolute += Math.abs(delta); }
      const a = 0.2126*actual[p] + 0.7152*actual[p+1] + 0.0722*actual[p+2] < 128;
      const b = 0.2126*reference[p] + 0.7152*reference[p+1] + 0.0722*reference[p+2] < 128;
      if (a && b) intersection++; if (a || b) union++;
    }
    const mse = squared / actual.length;
    results.push({id, group:source.group, mode, variant, mse, mae:absolute/actual.length,
      psnr_db:-10*Math.log10(Math.max(mse, 1e-12)), threshold_iou:union ? intersection/union : 1,
      svg_bytes:details.svg_bytes, elapsed_ms:details.elapsed_ms});
  }
  console.log(`Compared SVG traces for held-out source ${id}`);
}
const summary = {};
for (const mode of ['bw','color']) for (const variant of ['clean','input','blur','model']) {
  const group = results.filter((r) => r.mode === mode && r.variant === variant);
  summary[`${mode}-${variant}`] = Object.fromEntries(['mse','mae','psnr_db','threshold_iou','svg_bytes','elapsed_ms'].map((key) => [key, group.reduce((sum,r) => sum+r[key],0)/group.length]));
}
await writeFile(path.join(runDir, 'tracing-report.json'), JSON.stringify({count, note:'SVGs rendered by sharp against clean raster; see each input source and degradation for the evaluation scope.', summary, results}, null, 2) + '\n');
console.log(JSON.stringify(summary, null, 2));
