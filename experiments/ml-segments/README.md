# Segment-based raster-to-SVG experiment

This is an experimental, direct raster-to-SVG pipeline. A neural network predicts a
variable-length ordered sequence of filled colored paths with move, line, quadratic
and cubic curve, and close commands. Each command and its numeric coordinates are
predicted together, rather than treating every coordinate as a separate text token.
The model does not call SVG-X or another tracer. The bounded decoder supports up to
256 segments and emits an SVG at 64×64 resolution. It cannot express gradients,
strokes, opacity, clipping, text, or arbitrary-length artwork. Paths may still be
geometrically wrong. The production desktop application does not use this model.

## Data and provenance

Training sources are pinned clean checkouts, not anonymous scraped images:

- [Twemoji](https://github.com/jdecked/twemoji), commit
  `b6b55fef1e8636b540a6d016a4729ca8cdf2e60b`. Graphics copyright Twitter, Inc. and
  contributors; CC BY 4.0.
- [OpenMoji](https://github.com/hfg-gmuend/openmoji), commit
  `2038866215b0d8217cc3f62e595ddef88edf9656`. Graphics by HfG Schwäbisch Gmünd
  and contributors; CC BY-SA 4.0.
- [Kitbitz illustration assets](https://github.com/CaptExcellent/kits-library-assets),
  commit `c67532ddf21cef61827de203344282cc9c2cecae`; original assets CC0 1.0.

The copied source license notices, original SVGs, source paths and revisions live in
the generated dataset. The normalized SVGs and raster inputs are modified versions of
the original artwork. Anyone redistributing source artwork or derived data must retain
appropriate attribution and comply with its individual license; in particular, OpenMoji
uses share-alike terms. This is not a determination about the license status of a
trained model or every possible model output.

The source files are normalized with picosvg 0.23.0, converting supported shapes,
transforms and strokes to paths. Unsupported features and labels over 256 segments
are excluded. Each normalized label is rendered and compared with its original;
examples exceeding RGB MSE 0.002, failing validation, or exceeding renderer limits are
excluded. The final split is:

| Source | Train | Validation | Test |
| --- | ---: | ---: | ---: |
| Twemoji | 2,560 | 238 | 244 |
| OpenMoji | 1,780 | 189 | 215 |
| Kitbitz | 22 | 10 | 1 |

The Kitbitz sample is **very small**: it is insufficient to establish performance on
illustrations. Emoji variants sharing their first Unicode codepoint stay in one split
across both emoji sources. Entire Kitbitz categories are assigned to one split. A
16×16 RGB thumbnail audit found 93 cross-split pairs; both endpoints were excluded.
The same audit found zero remaining matches across 5,259 images. This heuristic does
not guarantee semantic independence or find every near duplicate.

The encoder and transformer decoder are trained with command cross-entropy and
coordinate/color regression. A later training pass substitutes model predictions for
15% of prior commands and numeric values during training. Its checkpoint selection
uses rendered MSE on 12 validation images, assigning a penalty of 1 to unfinished or
blank output; this small validation selection can itself be overfit. Small random noise and brightness
perturbations are applied to inputs during training. This is not a differentiable
rendering loss; identical-looking images can have different underlying path sequences.
The 22 illustration examples are oversampled, so model selection uses a validation
subset that includes all three sources. This is a significant overfitting risk.

## Results

The RTX 2050 run trained 12,000 steps, then fine-tuned 8,000 steps with a freshly
initialized optimizer. A further 6,000-step pass used predicted-command exposure and
render-based checkpoint selection. It selected step zero: none of its later sampled
checkpoints beat the starting model on the 12-image rendered validation score. That
score is for selection, not the final test. The three runs took approximately 186,
126 and 128 seconds respectively, excluding data loading; peak PyTorch allocated tensor
memory in the final pass was approximately 61 MiB, not total GPU memory.

On 20 held-out emoji images from distinct groups (10 from each emoji source), the
selected checkpoint returned 11 valid nonblank SVGs. On those same 11 images its mean
RGB MSE was **0.13151**, compared with **0.001550** for SVG-X. SVG-X returned output on
all 20. An earlier checkpoint had 14 valid outputs with 0.12231 mean MSE versus
0.001279 for SVG-X on its corresponding valid subset. The samples differ between the
valid-only means; neither should be treated as a paired comparison between checkpoints.
The final result illustrates that validation selection did not translate to a test
improvement on this small set.

The final model produced valid outputs for five previously used ordinary development
images, with mean MSE **0.24430**, versus **0.005967** for SVG-X. The one held-out
Kitbitz image yielded 0.01441 versus 0.0000816; one image cannot establish illustration
generalization. All inputs were reduced to 64×64. Median cold-process wall time on the
emoji attempts was **1,995 ms** for the model and **178 ms** for SVG-X. These include
Python/PyTorch startup and weights loading, or Qt startup respectively; they are not
warm model-only or GPU inference measurements.

Individual comparisons are in `results/ml-segments-comparison-final.json`; the initial
comparison and training reports are also in `results/`. The generated contact sheets,
SVGs, dataset and checkpoints are in ignored `artifacts/` directories. The model has
not achieved usable visual parity, and the safe conversion wrapper does not make its
outputs accurate. More source diversity, higher resolution, a substantially stronger
image-conditioned architecture, and training that optimizes rendered appearance are
needed; the current experiments do not establish that any particular change will
solve the problem.

## End-to-end conversion

After training, run from any directory with the isolated Python interpreter selected:

```sh
SVGX_ML_PYTHON=/absolute/path/to/python node /absolute/path/to/repo/experiments/ml-segments/convert.mjs /absolute/path/to/run input.png new-output.svg cpu
```

The wrapper runs inference in a temporary directory, requires the model to finish,
validates SVG syntax and supported geometry, checks the rendered output is not blank,
and publishes a new file without overwriting an existing path. Publishing uses an
exclusive hard link in the output directory; filesystems without hard-link support may
reject the operation. Validation does not guarantee the output resembles the input.
The Python generator on its own writes untrusted experimental output; use the wrapper
for conversions. Checkpoints use NumPy arrays with pickle disabled.

## Reproduce

Install `picosvg==0.23.0`, CairoSVG, NumPy, Pillow and a hardware-compatible PyTorch in an
isolated Python environment. Run from the repository root with pinned, clean checkouts
at the paths below and a built native SVG-X executable. Existing output directories
are deliberately not overwritten.

```sh
python experiments/ml-segments/prepare.py artifacts/segments-normalized-v3 --twemoji /tmp/svgx-twemoji --openmoji /tmp/svgx-openmoji --limit 3500 --workers 4
python experiments/ml-segments/prepare-kits.py /tmp/svgx-kits artifacts/segments-kits-v3 --workers 2
python experiments/ml-segments/merge.py artifacts/segments-merged artifacts/segments-normalized-v3 artifacts/segments-kits-v3
node experiments/ml-segments/build.mjs artifacts/segments-merged artifacts/segments-render-checked
python experiments/ml-segments/audit.py artifacts/segments-render-checked /tmp/svgx-segments-audit.json --device cuda
python experiments/ml-segments/filter-audit.py artifacts/segments-render-checked artifacts/segments-final /tmp/svgx-segments-audit.json
python experiments/ml-segments/audit.py artifacts/segments-final /tmp/svgx-segments-audit-final.json --device cuda
python experiments/ml-segments/test_model.py
python experiments/ml-segments/model.py train artifacts/segments-final artifacts/segments-run --steps 12000 --batch 6 --device cuda
python experiments/ml-segments/model.py train artifacts/segments-final artifacts/segments-run-finetune --init artifacts/segments-run --lr .0001 --steps 8000 --batch 6 --device cuda
python experiments/ml-segments/model.py train artifacts/segments-final artifacts/segments-run-scheduled --init artifacts/segments-run-finetune --lr .00005 --steps 6000 --batch 6 --scheduled .15 --render-selection --device cuda
node experiments/ml-segments/compare.mjs artifacts/segments-run-scheduled artifacts/segments-comparison-final /absolute/path/to/python artifacts/segments-final
node experiments/ml-segments/contact.mjs artifacts/segments-comparison-final artifacts/segments-final
node experiments/ml-segments/contact-external.mjs artifacts/segments-comparison-final artifacts/action-external-input/samples
```

The comparison also uses the earlier pilot's `artifacts/action-external-input/samples`
for five previously seen ordinary development images. It measures RGB MSE against the
same white-flattened 64×64 input and counts unfinished, invalid or blank model results
as failures. SVG-X is compared on the same successful subset for valid-only MSE.
Cold process timings include Python/PyTorch initialization for the model and Qt
initialization for SVG-X; they do not measure warmed inference or GPU throughput.
