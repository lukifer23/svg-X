# Variable-length colored path experiment

This direct raster-to-SVG experiment predicts an ordered sequence of colored paths and
SVG path commands, including cubic and quadratic Bézier curves. The model, not SVG-X,
predicts path count, color and geometry. SVG-X is used separately as a baseline. This
is research code; it is not integrated into the desktop app.

## Data and attribution

The experiment uses authored Twemoji graphics from
[jdecked/twemoji](https://github.com/jdecked/twemoji), commit
`b6b55fef1e8636b540a6d016a4729ca8cdf2e60b`. Twemoji graphics are copyright Twitter,
Inc. and other contributors, licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
The preparation step copies the source's full graphics license and preserves each
original SVG, filename, revision and source attribution. Quantizing geometry and color,
rendering to raster and excluding unsupported artwork are modifications. Retain the
license and attribution with redistributed data or artwork.

Of 4,009 SVG files, 996 met this experiment's restricted requirements: path-only
structure, supported solid colors, at most 384 action tokens and acceptable
quantization error. Most excluded files exceeded the length cap or used unsupported
SVG elements or attributes. Two detected cross-split near-duplicate pairs were excluded
in their entirety, leaving 992 source images: 783 train, 130 validation and 79 test.
The model was trained solely on this Twemoji subset. This is more real-world colored
artwork than the earlier synthetic colored-path model, but it is still one emoji style;
it is not diverse enough to support claims about arbitrary artwork or photography.

Data splits hash the first Unicode codepoint so variants sharing that codepoint stay in
the same split. An additional 16×16 RGB thumbnail audit (mean squared error below
0.001) detected no cross-split matches after filtering. This is a narrow heuristic:
visually or semantically similar images may still cross splits. Test comparisons select
20 distinct test groups by a fixed hash ordering, without selecting for success. Five
ordinary development images used in earlier experiments provide an out-of-distribution
check; they are not untouched test data.

## Model and evaluation

An image encoder and autoregressive transformer predict a bounded token sequence. A
constrained decoder enforces path starts, RGB color tokens, valid command arities and
arc flags. Color channels are quantized to 16 levels and coordinates to quarter units
in a 36×36 viewbox. The sequence can represent multiple paths and curved commands,
but it cannot represent SVG features outside this grammar, such as strokes, gradients,
transforms and clipping. Targets longer than 384 actions are excluded. Unfinished
sequences are counted as failures, not repaired into completed SVGs. Other invalid,
unsafe or blank outputs are also failures; validation is required before rendering
or use. The output is experimental and must not be used as an untrusted SVG sanitizer.

Training uses token cross-entropy, not rendered-image loss. Unobserved geometry, token
ordering and the small, filtered corpus are potential problems. The model is trained at
64×64 resolution and does not preserve original full-resolution detail.

The comparison measures mean RGB MSE against the **same input raster**, rendered on a
white background. Valid-only model quality is compared with SVG-X on the same cases;
all conversion attempts are counted separately. Latencies are cold CPU wall-clock
process times: Python/PyTorch startup and weights loading are included for the model,
and Qt startup is included for SVG-X. They are not warm GPU inference comparisons.
The GPU training report's peak is PyTorch tensor allocation, not total device use.

## Results from this run

On the RTX 2050, training and a 20-image GPU generation sample took 49.0 seconds
(data loading excluded); the 909,769-parameter model reached its best recorded
validation loss at step 3,750 of 5,000. Peak PyTorch allocated tensor memory was
181,911,040 bytes, not total GPU memory.

Of 20 held-out icon attempts, eight produced valid nonblank SVGs. On those same eight,
mean rendered RGB MSE was 0.14705 for the model versus 0.000738 for SVG-X. Of five
ordinary development-image attempts, four produced valid nonblank SVGs; their matched
MSE was 0.13114 versus 0.005935. Every valid output in this sample contained multiple
paths and curved commands. SVG-X produced outputs on all 25 inputs. The small sample,
filtered artwork and development-image reuse limit these findings.

Median cold CPU process times were 2,537 ms for the model and 167 ms for SVG-X on
the icon attempts. These include unfinished model attempts and the process startup
costs described above. Individual measurements are recorded in
`results/ml-curves-comparison.json`, the training history in
`results/ml-curves-training.json`, and the post-filter audit in
`results/ml-curves-data-audit.json`. The experiment does not establish an advantage
in quality or cold-start performance over SVG-X.

## Reproduction

From the repository root, with the pinned clean checkout in `/tmp/svgx-twemoji`, the
isolated Python environment containing PyTorch, Pillow and NumPy, and a built native
SVG-X executable:

```sh
node experiments/ml-curves/prepare.mjs /tmp/svgx-twemoji artifacts/curves-twemoji-regrouped
python experiments/ml-curves/audit.py artifacts/curves-twemoji-regrouped > /tmp/curves-audit.json
python experiments/ml-curves/filter-audit.py artifacts/curves-twemoji-regrouped artifacts/curves-twemoji-final /tmp/curves-audit.json
python experiments/ml-curves/audit.py artifacts/curves-twemoji-final
python experiments/ml-curves/test_model.py
python experiments/ml-curves/model.py train artifacts/curves-twemoji-final artifacts/curves-twemoji-final-run --steps 5000 --batch 4 --samples 20 --device cuda
node experiments/ml-curves/compare.mjs artifacts/curves-twemoji-final-run artifacts/curves-twemoji-comparison /absolute/path/to/python artifacts/curves-twemoji-final
node experiments/ml-curves/contact.mjs artifacts/curves-twemoji-comparison artifacts/curves-twemoji-final
```

Output directories must be new. The comparison also requires the prior experiment's
`artifacts/action-external-input/samples`; see `docs/ML-VECTORIZATION-PILOT.md`. The
filter refuses a truncated audit report. Checkpoints use NumPy arrays without pickle.
Generated datasets, checkpoints and SVG outputs reside under ignored `artifacts/`.
