# Unlimited-SVG precision and runtime evaluation

This experiment compares Baidu's [Unlimited-SVG](https://huggingface.co/baidu/Unlimited-SVG)
with SVG-X's native conversion backend. Unlimited-SVG is an image-to-SVG model with
3.336 billion total parameters; the model card reports about 0.5 billion activated per
token. The open weights are MIT-licensed. Its publisher's official setup requires a
BF16-capable NVIDIA GPU and uses a 2,048×2,048 image view.

## Retained model

Only one Unlimited-SVG language-model quant and the required vision projector are
retained in `artifacts/unlimited-svg/weights/`:

- `Unlimited-SVG-IQ4_XS.gguf`: 1,640,745,760 bytes, SHA-256
  `3e49d3d8281a114bc556c04a47ab4c2b564b4d727d04b4e4b52f8b81e570e53e`.
- `mmproj-Unlimited-SVG-BF16.gguf`: 867,582,080 bytes, SHA-256
  `b2dbddb377e0da59512e471fa47851b0da8a4e684be088a2079146b2527831d8`.

The previous locally produced Q2 and a temporary BF16 control were removed before
the next model was downloaded. Q2 historical results below are kept for comparison.
The BF16 control matched source SHA-256
`2144689c261ada7b059edb17067ff85e0a251d29784fa5eaabb8934e9fb42b3b`;
Q2 was derived from it using the publisher's importance matrix. On the same circle,
CPU runtime, projector and decoding settings, BF16 produced a valid SVG and Q2
produced an invalid width. IQ4 also produced a valid SVG in the matched CPU test.
These results implicate Q2 representation or its quantized execution path for this
case, but do not distinguish numerical quantization loss from a kernel defect.
BF16 also produced an incomplete bicycle at the 4,096-token limit; that is a
generation-budget observation, not proof that a longer run could not complete.

## Runtime and safety

The runtime is llama.cpp commit `ce94c097bc2e6d8023728ce9f85de8247264d8b7`, with
Xylolabs' projector patch (`vendor-projector.patch`, upstream Git blob
`64eba21c51498e026593b6a5a1b681e92cd3c181`) and the local
`gpu-allocation-check.patch`, `cuda-pool-oom.patch`, and `generation-stop-reason.patch`. Apply them with:

```sh
experiments/unlimited-svg/apply-runtime-patches.sh /path/to/llama.cpp
```

The local patches check failed multimodal graph-buffer reservations and return a
backend error for the reproduced CUDA virtual-memory pool exhaustion. Before the fix,
a deliberately tested GPU out-of-memory path continued with invalid scheduler state
and segfaulted. After the fix, the same test exited with code 1 and an explicit error.
See `docs/CRASH-INVESTIGATION-2026-12-02.md`. The patch is local and not an upstream
release. Reapply and revalidate it when updating the runtime.

The fast GPU-vision build requires `GGML_CUDA_FA=ON`; this experiment built the
`f16-f16` flash-attention kernels for CUDA compute capability 8.6. When those
kernels were disabled, asking for flash attention caused the runtime to assign
unsupported attention operators to the CPU. The runner now detects and stops that
unexpected fallback instead of treating it as a successful GPU test.

With flash attention disabled, the 4 GB RTX 2050 could not fit the 2,048-pixel
GPU vision graph, even with the language model on CPU. Enabling CUDA flash-attention
kernels made GPU vision plus two language layers fit in the tested configuration.
The full model plus vision still exceeded device memory; failures are reported,
not silently retried. The older tests explicitly put vision on CPU and the language
model on GPU (`--no-mmproj-offload -ngl 99`). CPU peak RSS is a process maximum from `wait4`, not PSS;
per-process GPU use is sampled and could miss a short peak. Driver/context allocations
and concurrent GPU processes are not reliably included.

`prepare-input.py` composites transparency on white and pads the original to a gray
2,048-square canvas, following the quant publisher's instructions. The evaluation
uses the same original source image for SVG-X, with the native backend's own default
resize settings. Their internal resolutions and algorithms are different, so these
are whole-conversion comparisons, not isolated decoder-throughput measurements. The
model timings do not include the separate one-time `prepare-input.py` image-padding
step; SVG-X timings include its input decoding and preprocessing.

## IQ4 comparison

With CUDA flash-attention kernels enabled, the 4 GB GPU ran the 2,048-pixel
vision encoder and two language-model layers; the remaining language layers ran
explicitly on CPU. This is a deliberate split, with no runtime fallback. Three
layers fit the small 4,096-context circle trial with very little VRAM headroom;
four layers ran out of memory, so two layers were used for this comparison.
The full model plus vision did not fit. These are cold, single runs, and model
padding is excluded while SVG-X preprocessing is included.

| Input | IQ4 result, time, RGB MSE | SVG-X result, time, RGB MSE |
| --- | --- | --- |
| Circle | Valid, 7.41 s, 0.000941 | Color: 0.142 s, 0.000760 |
| Three shapes | Valid, 8.27 s, 0.006211 | Color: 0.152 s, 0.001247 |
| Bicycle | Incomplete at 4,096 tokens, 59.70 s | Color: 4.70 s, 0.005741 |
| Patent | Valid but source lettering and details omitted, 23.26 s, 0.019256 | B/W: 0.354 s, 0.066536; color: 0.585 s, 0.003060 |

The IQ4 process peaked at approximately 2.4–2.6 GiB RSS, with 3,630–3,650 MiB
GPU memory sampled. RSS is not proportional memory, and sampled GPU usage can
miss peaks. Visual comparisons are in `artifacts/unlimited-svg/iq4-gpu-evaluation/`
and measurements in `results/unlimited-svg-iq4-gpu-comparison.json`.

Earlier, the published IQ4 quant was tested with all language-model layers on the GPU and
the image encoder explicitly on CPU, at temperature zero and the same image
preparation as Q2. These are individual cold runs; the shapes, bicycle and patent
runs overlapped a CUDA build, so their timings are exploratory. Image padding is
outside the model timings, while SVG-X timings include its preprocessing.

| Input | IQ4 result | IQ4 RGB MSE | SVG-X RGB MSE |
| --- | --- | ---: | ---: |
| Red circle | Structurally valid | 0.000941 | 0.000760 |
| Three colored shapes | Structurally valid | 0.006230 | 0.001247 |
| Bicycle | Incomplete at 4,096 tokens; repeated elements | — | 0.005741 |
| Patent | Structurally valid; lettering and details invented | 0.018238 | 0.066536 B/W; 0.003060 color |

The model reconstructs the patent as clean vectors but is not a faithful transcription;
the comparison image makes that visible. B/W and color are different SVG-X presets.
MSE is measured on white at 512×512 and is not a measure of semantic fidelity.
An additional bicycle trial with an 8,192-token cap and repetition penalty 1.1
also did not complete (124.7 seconds while the CUDA build was active); changing
both settings at once does not isolate their individual effects.
The runner now detects runtime messages indicating unexpected CPU fallback or
unsupported multimodal GPU operators and stops the child; this is distinct from
the explicit CPU vision/GPU language configuration above. Detailed data is in
`results/unlimited-svg-iq4-comparison.json` and the comparison image is in
`artifacts/unlimited-svg/iq4-evaluation/`.

## Historical Q2 results and failure attribution

These are exploratory single runs, not a statistically powered benchmark. All Q2
runs used the same Q2_K weight and matching publisher-patched projector. The
model received the publisher's 2,048-square input; SVG-X used its native default
conversion sizing. Image error is RGB MSE against the original at 512×512 on white;
lower is better. Q2's language layers ran on the RTX 2050 and its vision encoder ran
on CPU. Timings are cold process wall times including model/Qt startup; Q2 timing excludes
the separately executed image-padding step. The GPU memory
numbers are per-process sampled peaks, not total device usage.

| Input | Q2 result | Q2 time | SVG-X result and time |
| --- | --- | ---: | --- |
| Red circle, 128×128 | Complete but invalid width `0 1024`; tolerant renderer MSE 0.00406 | 39.0 s | Color: valid, MSE 0.000760, 0.142 s |
| Three colored shapes, 128×128 | Valid, MSE 0.00536 | 42.9 s | Color: valid, MSE 0.00125, 0.152 s |
| Bicycle, 1,254×1,254 | Incomplete at 4,096 tokens; duplicate width appears in partial output | 67.3 s | Color: valid, MSE 0.00574, 4.70 s |
| Patent scan, 250×250 | Incomplete at 4,096 tokens with repeated numeric content | 66.4 s | B/W: valid, MSE 0.0665, 0.354 s; color: valid, MSE 0.00306, 0.585 s |

The patent B/W and color modes are shown separately because the source is a sepia
scan. The black-and-white preset visibly loses detail; the color result preserves more.
The circle's malformed SVG renders in the tested tolerant library but is not a valid
width attribute and is counted as invalid. Incomplete SVGs were not patched or scored.
The historical Q2 runs consumed approximately 4.35 GiB peak process RSS and 1,786–2,016 MiB
sampled GPU memory. In the CPU-only circle test, the process used about 5.41 GiB peak
RSS and took 40.7 s. These figures include model/encoder loading and may include shared
pages; they do not show peak total GPU/system memory.

The malformed width is present in raw model output, before our evaluator; it occurs on
both CPU and GPU. The public BF16 demo returned a structurally complete SVG for the
same original circle. A separate Q2 run approximating that demo's JPEG preprocessing
still produced duplicate/malformed width attributes. This narrows the problem but
**does not isolate quantization**: the BF16 demo and Q2 run use different model
representations, runtimes and potentially library versions. The later matched local
BF16-versus-Q2 test above isolates the difference to the Q2 representation or
quantized execution path for the circle. The Q2 run did produce
a valid three-shape SVG, so the local pipeline can succeed for at least this case.

A second patent run changed only decoding to repetition penalty 1.1 with a 128-token
window. The initial 893-token run of repeated `512` values disappeared, but the SVG
still did not close within 4,096 tokens (68.4 s). This shows the observed repetition
is sensitive to decoding settings; it does not establish that all loops are solved.
The benchmark runner previously reported the child process's zero exit as success even
for incomplete output. It now preserves the raw output, records a structural audit,
and exits nonzero for incomplete or structurally invalid SVG; regression tests cover
both cases. The structural check is not a complete SVG sanitizer or visual-quality
assessment.

Detailed records: `results/unlimited-svg-q2-comparison.json` and
`results/unlimited-svg-q2-diagnosis.json`. The generated visual comparison and individual
SVGs are under ignored `artifacts/unlimited-svg/q2-evaluation-final/`. Preliminary Q4
results used a different projector and preprocessing and are not a controlled
quantization comparison.

## Run a conversion

From the repository root, after building the patched CUDA runtime, with a compatible
CUDA runtime on the library path:

```sh
python experiments/unlimited-svg/prepare-input.py INPUT.png artifacts/unlimited-svg/prepared/input.png
LD_LIBRARY_PATH=/path/to/cuda/lib:$LD_LIBRARY_PATH \\
python experiments/unlimited-svg/run-local.py --timeout 300 --gpu-monitor OUTPUT_DIRECTORY \\
  artifacts/unlimited-svg/llama-xyl-cuda/bin/llama-mtmd-cli \\
  -m artifacts/unlimited-svg/weights/Unlimited-SVG-IQ4_XS.gguf \\
  --mmproj artifacts/unlimited-svg/weights/mmproj-Unlimited-SVG-BF16.gguf \\
  --image artifacts/unlimited-svg/prepared/input.png -p ' SVG:' \\
  --chat-template deepseek-ocr --temp 0 -t 6 -n 4096 -c 8192 \\
  --flash-attn on -ngl 2 --fit off --no-warmup
```

The output directory must be new. Model output is untrusted and is captured as text.
The runner rejects incomplete or structurally invalid output and records the reason;
its structural check is not a complete sanitizer or path-geometry validation, so output
must be independently checked before being opened or published.
The runner also fails if the runtime reports an unexpected CPU fallback or unsupported multimodal GPU operators. The benchmark evaluator does not repair malformed attributes or invent a closing SVG
when generation truncates. A limited renderer may display a malformed SVG; that is
reported separately from validity. `run-local.py` refuses this runtime without the
required explicit chat template, which prevents the earlier unhandled template abort.

The public demo was also briefly tested on original/public repository fixtures. It
runs remotely, may JPEG-encode inputs, and was subject to shared ZeroGPU quotas; its
queue and timing are not local performance or memory measurements. Preliminary Q4
experiments used a different projector and image preprocessing; they are retained only
as historical outputs and are not treated as matched Q2 results.

## Complex bicycle termination

The larger greedy control used a 20,480-token context, a 16,384-token output cap,
CPU vision, and all language layers on CUDA. It used 3,280 MiB sampled GPU memory,
ran 211.7 seconds, and performed 16,383 timed decode steps after the first generated
token. Its raw output contains 463 identical flower references and 68 identical
malformed fragments. It never closed the SVG. The process itself exited normally.

A separate controlled run kept those weights, input, split, prompt, context,
temperature and cap, and enabled DRY repetition control (multiplier 0.8,
allowed length 12, a 1,024-token history, and no sequence breakers). It emitted a
closing SVG and stopped on an end-of-generation token after 11,333 sampled tokens
in 141.4 seconds, with the same sampled GPU peak. The structural check passed,
but the comparison found two incomplete Bézier paths and a duplicate
`flower-basket` ID. A tolerant renderer displayed the original text as emitted,
with an invalid-output badge. Its pixel MSE was 0.12346, compared with 0.00574 for
the rebuilt native SVG-X conversion in 5.00 seconds. This trial demonstrates
completion under a different sampler. It does not establish reliable SVG validity
or fidelity on complex images.

The runtime patch logs the stop reason and sample count, and the experiment runner
records them separately from process exit and SVG structure. See
`results/unlimited-svg-bicycle-diagnosis.json` and
`artifacts/unlimited-svg/crash-fix-comparison/final-render/comparison.png`.

## Extended output-quality benchmark

The fixed [16-case manifest](quality-cases.json) covers flat color, monochrome
icons, a line drawing, illustrations, archival scans and photos. It uses the
repository's raster fixtures and four clean Lucide rasters from the existing
`open-icons-dataset-v3` artifact. The dataset manifest records their sources,
licenses and revisions. Test selection does not establish exclusion from model
training. The artwork JPEG was generated from the bicycle PNG, so the 16 fixtures
include two variants of one composition. The QR-like sample is an icon and is not a scannable QR payload test.

The primary profile uses the one retained IQ4 model, GPU vision and two GPU
language layers, temperature zero, an 8,192-token context, a 4,096-token output
cap and DRY repetition control. SVG-X uses its default settings with the color
preset except for monochrome icons and the line drawing. A matched greedy
control changes only the sampler on four preselected inputs. A native curve
control enables the existing color curve fitting option on five inputs.

The evaluator renders against white and fits each SVG and raster into a 512-pixel
square while retaining aspect ratio. It records RGB pixel error, SVG byte size,
vector elements and explicit path curve commands. Pixel error measures agreement
with the raster and can favor faithfully reproduced antialiasing or stair-steps.
Element and command counts describe the file structure. They do not measure how
easy the file is to edit. An invalid output can be shown if the bounded renderer
accepts it, but it stays in the failure tally and is excluded from paired scores.
The benchmark uses cold, single-run timings. The summary includes model image
preparation in end-to-end time.

From the repository root with the patched CUDA runtime built and its libraries
on the loader path:

```sh
python experiments/unlimited-svg/quality-bench.py artifacts/unlimited-svg/quality-new
node experiments/unlimited-svg/evaluate.mjs artifacts/unlimited-svg/quality-new/manifest.json \
  artifacts/unlimited-svg/quality-new/evaluation 'Unlimited-SVG IQ4 DRY' contain
python experiments/unlimited-svg/summarize-quality.py \
  artifacts/unlimited-svg/quality-new/evaluation/report.json results/unlimited-svg-quality-new.json
```

The matched IQ4 control uses `--profile greedy --ids flower-2 artwork marconi
hummingbird`. For an individual native color curve run, append
`--color-curves` to `svgx-native-prototype --convert INPUT color OUTPUT`.

In the completed run, SVG-X passed the evaluator on 16/16 fixtures and IQ4 on
10/16. Five IQ4 documents hit the token cap and one finished with duplicate IDs
and missing references. On the ten valid pairs, SVG-X had lower pixel error in
every case. IQ4 files were smaller in every case, with a median model-to-SVG-X
size ratio of 0.244 and a median model-to-SVG-X pixel-error ratio of 4.53.
Median end-to-end times on those pairs were 13.16 s for IQ4 and 0.284 s for SVG-X.
The photophone is a practical example: IQ4 produced a 9.3 KB SVG versus 186.4 KB
for SVG-X, but the comparison shows it omitted or redrew source details.

The four matched sampler controls had the same completion and validity
outcomes. The flower's pixels were identical and DRY modestly improved Marconi's
pixel error. The native curve option slightly improved simple-shape pixel error
but generated 3.9–4.9 times larger files on those two inputs. On the bicycle,
it used 5.4 times the bytes and roughly twice the time with slightly higher
pixel error. These observations do not support changing the default.
The complete record is in `results/unlimited-svg-extended-quality.json`.

## SVG-X circle export follow-up

The optimized color SVG serializer recognizes sufficiently large, unoccluded
filled discs when an opaque canvas background contains the exact reversed
contour. It removes that one background cutout and emits an editable
`<circle>` on top. The fitted radius preserves the traced area. A narrow
radial tolerance and a clearance check exclude other contours. Plain SVG,
EPS, DXF and JSON still serialize the original vector document.

The native CLI re-exported all 16 fixtures. The isolated disc fell from
1,159 to 209 bytes and the three-shape image from 1,620 to 1,076 bytes. The
other 14 files were byte-for-byte identical to the prior run. All 16 new
outputs passed the same validator. Circle smoothing raises pixel error slightly
against the stair-stepped source on both changed fixtures. Both new SVG-X
outputs still have lower pixel error than their matched IQ4 outputs. See
`results/native-svg-circle-benchmark.json` for the before/after measurements.
