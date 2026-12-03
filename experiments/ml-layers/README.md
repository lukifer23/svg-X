# Direct colored-path experiment

This experiment generates a raster and ordered SVG path labels from original synthetic
geometry, then trains a neural network to predict the paths directly. It uses no tracer
to produce the model's output. It is a research experiment, not an application feature.

The new dataset has 20,000 independent 64×64 examples (16,000 train, 2,000 validation,
2,000 test), each containing two to five overlapping opaque, colored quadrilaterals on
white. Generation seed: 8241. Labels contain ordered vertices and colors, from which
`svg()` reconstructs SVG paths. The generated data is offered under CC0-1.0. This data
supplements the existing icon and synthetic datasets; the model was trained **only** on
this new dataset. Random independent image splits do not establish performance on unseen
real-world source families.

The CNN has 1,266,908 parameters and predicts up to five paths with four straight-line
vertices and one opaque color per path. Output order supplies the layer order. It cannot
represent curves, strokes, transparency, text, backgrounds other than white, or more
than five paths. Overlap hides parts of the labels: a pixel can have many plausible
underlying layer arrangements, making supervised label loss an imperfect proxy for
rendered quality. The training loss predicts presence, vertex positions, and color; it
does not directly optimize the rendered result.

On an RTX 2050 4 GB, 3,000 steps at batch 64 took 35.2 seconds including evaluation of
2,000 test images (data loading excluded). Peak PyTorch allocated GPU tensor memory was
68,659,712 bytes, not total device memory. Lowest validation loss occurred at step
3,000; this run does not prove convergence. Seed: 42.

## Matched measurements

On 24 held-out synthetic images, mean rendered RGB MSE (lower is better) was 0.03989
for the model versus 0.000976 for SVG-X. On five external images, it was 0.19590 versus
0.005967. Both were evaluated against the same 64×64 input raster, with a white
background. External images are development examples used in prior experiments, not a
new untouched holdout. All 29 model SVGs passed the existing strict validator. Five
external comparisons are too few for general performance claims.

Median cold CPU process wall time on the 24 synthetic examples was about 1,501 ms for
model inference versus 172 ms for SVG-X. Each model invocation includes Python/PyTorch
startup and checkpoint loading; SVG-X includes Qt process startup. Times are not a
comparison of warmed inference engines, nor of GPU inference. The model's synthetic
SVGs averaged 434 bytes versus 1,683 bytes for SVG-X, but the outputs represent much
less detail. The comparison renders the model output using sharp, as it does SVG-X;
training's full-test MSE uses Pillow and is not directly interchangeable.

The full per-image results are in `results/ml-layers-comparison.json`, and training
history is in `results/ml-layers-training.json`. Generated data, checkpoint, individual
SVGs and the external contact sheet are in ignored `artifacts/` directories. The first
column of the sheet is the input, the second the model, and the third SVG-X.

## Reproduce

From the repository root, using an isolated Python environment with NumPy, Pillow and
PyTorch, and a built native SVG-X executable:

```sh
python experiments/ml-layers/layers.py generate artifacts/layers-data --count 20000 --seed 8241
python experiments/ml-layers/layers.py train artifacts/layers-data artifacts/layers-run --steps 3000 --batch 64 --device cuda --seed 42
python experiments/ml-layers/test_layers.py
node experiments/ml-layers/compare.mjs artifacts/layers-run artifacts/layers-comparison /absolute/path/to/python
```

The comparison also expects `artifacts/action-external-input/samples` from the earlier
pilot; see `docs/ML-VECTORIZATION-PILOT.md`. Output directories must not already exist.
The model does not load pickle checkpoints and inference does not overwrite SVG files.
Further work needs a variable-length curved-path/layer representation, broader licensed
real-world training sources, a rendering-aware objective, and independently held-out
source families. These results do not establish that scaling the current representation
will solve the general task.
