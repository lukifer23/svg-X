# Direct raster-to-SVG research pilot

This work tests whether a local model can emit SVG directly from an image. It is an experiment, not the conversion engine in the desktop app. Model-generated SVG must pass the same security and fidelity checks as any other untrusted SVG before it can be previewed or exported.

## Hardware and environment

The test machine has a Ryzen 5 7535HS (six cores / twelve threads), approximately 30 GiB usable RAM, and an RTX 2050 with 4 GiB VRAM. The GPU was available outside the execution sandbox. A workspace virtual environment contains PyTorch 2.15.0+cu132, NumPy 2.5.5 and Pillow 13.0.0; these are experiment dependencies, not native-app runtime requirements.

## Direct SVG experiment

`experiments/ml-direct/direct.py` generates 8,000 original 64×64 RGB/shape-label examples. Each source has one to four rectangles or ellipses on white, occupying fixed spatial slots. Splits are assigned by source before training. The 720,836-parameter model predicts presence, shape type, geometry and RGB fill and writes SVG markup itself: it does not call SVG-X or another tracer. The training run used 1,500 steps, batch size 64, 59,939,840 bytes peak GPU allocation reported by PyTorch, and selected its checkpoint using validation loss.

On 800 held-out examples from this same synthetic distribution, model raster MSE was 0.00548 (22.61 dB PSNR); presence accuracy was 100% and type accuracy on present objects was 99.91%. Those percentages apply only to this constrained shape distribution. On a separately rendered 24-image held-out subset, mean per-image PSNR for actual SVG files was 22.98 dB for the model and 35.13 dB for the existing SVG-X color converter; the source SVG rendered at 33.65 dB against the Pillow-generated input, illustrating a renderer difference. On five independent illustrations, photographs and a scan resized to 64×64, the model averaged 8.96 dB versus 23.64 dB for SVG-X. These five images are exploratory development inputs, not a population-level benchmark.

The direct model cannot represent freeform paths, arbitrary numbers of objects, overlapping layers, gradients, text or the structure of real images. The tiny SVGs on real inputs therefore omit most content. The model is a feasibility baseline, not a general vectorizer. The local run contains weights and examples under `artifacts/direct-svg-run/`, and the independent-image comparison is under `artifacts/direct-svg-external-white/`.

Machine-readable reports: [synthetic test](../results/ml-direct-synthetic-report.json), [tracer comparison](../results/ml-direct-tracer-comparison.json), and [independent images](../results/ml-direct-external-report.json).

On the same 24 held-out synthetic 64×64 inputs, a loaded model's median read/infer/write time was 0.60 ms on CUDA and 0.69 ms on CPU. Starting a new Python process for each of three inputs took medians of 1,661 ms on CUDA and 1,381 ms on CPU, including Python and model startup. SVG-X's fresh process took 154–155 ms median across 24 inputs, including startup; its own reported conversion stage took 85–86 ms. The warm-model number excludes process and model startup, and the model solves a much simpler problem, so those figures are not an equal-capability speed comparison. GPU allocator statistics exclude driver and context memory. See [GPU timing](../results/ml-direct-timing-cuda.json) and [CPU timing](../results/ml-direct-timing-cpu.json).

`artifacts/direct-svg-comparison-final.png` shows the input, the model's SVG and SVG-X's SVG side by side. All three inputs are reduced to 64×64 before conversion and enlarged for display. The generated SVG files are retained alongside the reports for inspection.

[Per-image diagnostics](../results/ml-direct-external-diagnostics.json) rank this small sample by the raster error gap between the model and SVG-X. They also record coarse color diversity, edge density and predicted shape count; these numbers describe the images and are not evidence of causation. The model's fixed four-shape vocabulary is already a known representational ceiling. More examples of curved boundaries, thin lines, overlaps, varied colors and realistic backgrounds are useful only alongside a variable-length path and layer representation. Keep related source families out of different splits and reserve additional real images that are not used to choose revisions.

Reproduce from the repository root with the experiment's Python environment:

```sh
python experiments/ml-direct/direct.py generate artifacts/direct-svg-data --count 8000 --seed 314
python experiments/ml-direct/direct.py train artifacts/direct-svg-data artifacts/direct-svg-run --steps 1500 --batch 64 --device cuda
node experiments/ml-direct/compare.mjs artifacts/direct-svg-run
python experiments/ml-direct/external.py artifacts/direct-svg-run/weights.npz artifacts/direct-svg-external-white --device cuda
node experiments/ml-direct/compare-external.mjs artifacts/direct-svg-external-white
python experiments/ml-direct/measure.py artifacts/direct-svg-run --device cuda
node experiments/ml-direct/contact-sheet.mjs
python experiments/ml-direct/test_direct.py
```

All destinations must be new. `infer` accepts a checkpoint, raster input and new SVG output path; it resizes the input to 64×64 and retains the same four-shape limitations. CPU and GPU inference can differ slightly numerically. The code saves model tensors as NumPy arrays and loads them with pickle disabled. These steps are seeded, but exact GPU training reproducibility across hardware and library versions is not guaranteed.

## Restoration comparison

This separate experiment is **not** a direct SVG generator. The first color-restoration training set contained 2,400 procedurally generated SVGs and 7,200 degraded/clean pairs, with 120 source-family groups. The second added varied paper colors and thin curves: 3,600 candidate SVGs generated 10,800 pairs. The audit identified eight cross-split silhouette similarities; both endpoints were excluded (11 source candidates), and a rebuild of 3,589 sources / 10,767 pairs passed the audit with zero flagged pairs. Generated shapes share procedural styles, so split isolation does not prove real-world generalization. The dataset contains source SVG, clean RGB and degraded RGB; the run additionally writes model-restored RGB and SVG-X traces.

The 38,755-parameter second model used 1,200 steps and batch size 16; PyTorch reported 146,125,312 bytes peak GPU allocation. On 120 distinct held-out synthetic sources, clean-raster PSNR was 15.79 dB for degraded input and 18.16 dB for the model. Five independently sourced development images were degraded in a controlled way and compared after tracing. Average per-image color SVG PSNR changed from 16.82 to 17.79 dB, and B&W threshold IoU from 0.693 to 0.751. Individual images still regressed. These same images informed the revision from the first model, so they are development results, not an untouched test set; the true input degradation is also synthetic. The first model substantially worsened the patent scan. Neither restoration model is enabled in the app.

Reproduce the first dataset, audit and model with `scripts/generate-color-pilot.mjs`, `scripts/build-training-dataset.mjs`, `scripts/audit-training-dataset.mjs`, and `experiments/ml-color/train.py`. For mixed data pass `mixed-v2` as the fourth generator argument. `scripts/filter-near-duplicates.mjs` can generate a new manifest excluding both endpoints of the audit warnings; rebuild and audit that manifest before training. `experiments/ml-color/evaluate-real.py` and `evaluate-traces.mjs` preserve per-image results and mark their scope. The generated data and reports remain local under `artifacts/`.

The separate [open-icon data audit](../results/ml-open-icons-audit.json) covers 2,364 authored Lucide and Maki SVGs and 7,092 pairs. Its initial split had 1,184 similar cross-split silhouettes; grouping connected similarity families and rebuilding produced zero flagged pairs across 839,375 cross-split comparisons. The largest resulting group contains 213 sources. The upstream revisions, skipped exact duplicates and ISC/CC0 licenses are recorded. This corpus is not part of the four-shape model training above. The silhouette heuristic does not prove the absence of all leakage, and the sources remain predominantly icon-style linework.

## Direct path-text experiment

`experiments/ml-sequence/` trains a small image encoder and autoregressive character decoder to emit SVG markup, including path commands, directly from a raster. Labels are validated and optimized source SVGs from the grouped icon corpus; paths longer than a fixed limit are omitted and counted. Generated text is untrusted: the evaluator requires an end token, limits size, rejects unsafe SVG constructs and only then attempts rasterization. It does not repair incomplete output or count embedded images as vectors.

The first run used 6,597 examples from 2,199 source SVGs with labels up to 512 characters, 1,200 steps and a 667,097-parameter model. None of 12 distinct held-out sources produced a completed output. The second used the easier subset of 368 source SVGs (1,104 augmented examples) with a 256-character limit, 4,000 steps and 634,072 parameters. Ten of 12 samples emitted an end token; three passed the conservative syntax, path-geometry, safety and nonblank raster checks. On those same three samples, model mean raster MSE was 0.231 versus 0.051 for SVG-X color. The second run used approximately 53.4 MB of peak PyTorch GPU allocation, excluding the CUDA context. A third run removed the repeated SVG header from training labels and used 5,760 pairs from 1,920 Lucide sources, 8,000 steps and a 633,301-parameter model. Eleven of 12 outputs ended, but none passed the conservative geometry checks; eight had incomplete path commands and two had invalid arc flags. The same validator accepted all 1,920 filtered reference SVGs, but this does not prove coverage of the entire SVG specification. This is a small held-out icon sample, and the runs differ in both data and training duration, so their differences cannot be attributed to a single change.

See the [full-label evaluation](../results/ml-sequence-full-evaluation.json), [short-label evaluation](../results/ml-sequence-short-evaluation.json), [fragment-model evaluation](../results/ml-sequence-fragment-evaluation.json), and the local visual comparison at `artifacts/sequence-short-strict-eval/comparison.png`. The results show a real but inadequate direct path-generation experiment, not a production model. Text validity and nonblank output are necessary but do not establish geometric fidelity, semantic correctness or safety against every SVG attack.

The separate [cold-process comparison](../results/ml-sequence-cli-comparison.json) invokes the actual CPU conversion command for the same 12 held-out icons. Three model outputs passed the additional nonblank check. On those same three, mean raster MSE was 0.231 for the model, 0.051 for SVG-X color, and 0.055 for SVG-X B&W. Median process wall times across all 12 attempts were 1,915 ms for the model command, including Node and Python/PyTorch startup, 168 ms for SVG-X color, and 260 ms for SVG-X B&W. These small-sample CPU results do not measure a persistent model service or GPU inference, and invalid model outputs remain failures rather than being excluded from the success rate.

The experiment's `convert.mjs` invokes the model on a raster and writes a new SVG only after completion, syntax and safety validation, rasterization and a nonblank check. Set `SVGX_ML_PYTHON` to the experiment's Python interpreter, then run `node experiments/ml-sequence/convert.mjs RUN INPUT NEW_OUTPUT.svg cpu`. It intentionally fails rather than writing incomplete or rejected output. This validation is an experimental gate, not a comprehensive SVG security audit.

## Structured path-action experiment

`experiments/ml-actions/` tests a more constrained direct representation. The model predicts path commands and quarter-unit coordinates; a grammar mask limits choices to valid next actions, and code supplies a fixed monochrome SVG container. The model supplies the geometry. It still cannot represent arbitrary numbers of paths, full color, text, layers or photographs. Labels are derived from validated authored Lucide SVGs and checked by rasterizing the quantized path against the original. Of 1,920 candidate sources, 694 met the single-path, length, coordinate and quantization limits; 1,226 exclusions are recorded by source and reason in the local data metadata. The maximum accepted quantization MSE was 0.00497. The resulting 2,082 paired examples retain the existing grouped split. [Data summary](../results/ml-actions-data-summary.json).

The 872,632-parameter model trained for 8,000 steps; its selected checkpoint was at step 3,250, after which validation loss worsened while training loss continued falling. On 12 distinct held-out icons, nine outputs completed, passed conservative SVG/path checks and were nonblank. On those same nine, mean raster MSE was 0.224 for the model, 0.059 for SVG-X color, and 0.088 for SVG-X B&W. Median cold-process wall time across all 12 attempts was 1,745 ms for the model command, including Node and Python/PyTorch startup, versus 180 ms for SVG-X color and 265 ms for B&W. [Training report](../results/ml-actions-training.json) · [matched CLI comparison](../results/ml-actions-cli-comparison.json) · [visual comparison](../artifacts/action-icon-eval/comparison.png).

This is a different filtered dataset and training run from the character models, so the validity rates are not a controlled ablation. It does demonstrate that structured output can avoid malformed paths, while also showing that syntax alone does not teach correct geometry. PyTorch reported about 46.8 MB peak tensor allocation; one `nvidia-smi` sample during training showed approximately 971 MiB total GPU use, which includes context and other GPU allocations. Neither number establishes deployment memory on another machine. This model remains experimental and is not enabled in SVG-X.

On five independent artwork and photo inputs reduced to 64×64, three action-model outputs passed validation. For those same three inputs, the model's mean raster MSE was 0.342, versus 0.007 for SVG-X color and 0.099 for SVG-X B&W. The model only emits monochrome paths, so this comparison demonstrates its limitation on full-color inputs rather than an equal-capability quality contest. Median cold-process times across all five attempts were 1,844 ms for the model, 212 ms for SVG-X color, and 312 ms for SVG-X B&W. [Per-image results](../results/ml-actions-external-comparison.json).

The experimental conversion command also supports this structured checkpoint. It stages output beside the destination and publishes without overwriting an existing file; the destination filesystem must support hard links. Successful validation does not mean the predicted geometry is correct.

The local image `artifacts/action-external-eval-correct/comparison.png` renders the same three 64×64 inputs through the structured model and SVG-X. To reproduce the action experiment after preparing the audited Lucide fragments:

```sh
node experiments/ml-sequence/prepare.mjs artifacts/open-icons-grouped-dataset artifacts/sequence-fragment-verified-data 256 lucide-fragment
node experiments/ml-actions/prepare.mjs artifacts/sequence-fragment-verified-data artifacts/action-icon-data
node experiments/ml-actions/check-labels.mjs artifacts/action-icon-data
python experiments/ml-actions/train.py artifacts/action-icon-data artifacts/action-icon-run --steps 8000 --batch 8 --device cuda
node experiments/ml-sequence/evaluate.mjs artifacts/action-icon-run
node experiments/ml-sequence/compare-cli.mjs artifacts/action-icon-run artifacts/action-cli-eval
```

Use new output directories. The old run's sampled text was normalized to render integer arc flags as `0` or `1`; the normalization was checked to preserve every predicted numeric value. The fixed serializer now emits those numbers correctly during inference.

## Open baselines and next gates

[StarVector](https://github.com/joanrod/star-vector) publishes an Apache-2.0 image-to-SVG model and [1B weights](https://huggingface.co/starvector/starvector-1b-im2svg); its model card identifies limitations and reports training on SVG-Stack. A third party publishes a [quantized GGUF conversion](https://huggingface.co/oxide-lab/starvector-1b-im2svg-GGUF), which requires its own runtime rather than llama.cpp. The runtime repository is archived and CUDA support is machine-dependent; both runtime and weights need review before product use. [SuperSVG](https://openaccess.thecvf.com/content/CVPR2024/html/Hu_SuperSVG_Superpixel-based_Scalable_Vector_Graphics_Synthesis_CVPR_2024_paper.html) is another research approach that predicts vector paths by region. Neither has been shown here to run successfully or fit this machine's deployment needs.

The downloaded third-party quantized 1B checkpoint was tested with the archived Rust runtime on CPU, limited to four Rayon threads. For one synthetic image, a 256-token run exited successfully but emitted incomplete XML containing an embedded raster image, so it was not a valid editable vector result. A 512-token run on the bicycle illustration timed out at 120 seconds without writing an output file. The CLI writes its file after generation, so the timeout does not say how much it generated internally. CUDA compilation failed with this host's compiler/toolkit combination. These two tests do not establish the quality of the official model, the unquantized weights, or other runtimes. The local commands and checkpoint hash are recorded in `artifacts/starvector-baseline/report.json`.

Before considering a direct model for SVG-X, build a substantially more diverse, rights-reviewed and deduplicated corpus with held-out artwork families; preserve original vector labels, color, layers, transparency and provenance. Expand the output representation to variable-length paths and layered geometry, and test malformed/hostile SVG handling. Evaluate on untouched real image families against the existing converter using raster fidelity, topology, color, editability, output complexity, latency, memory and failure rates. Train small tiled or compact models with measured VRAM limits first. A small synthetic success or larger dataset alone does not establish generalization or perfection.
