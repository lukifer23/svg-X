# SVG-X end-to-end review

Scope includes the shared conversion core, native Qt workflows, and the
existing browser and Electron integration. Product findings prioritize the
native desktop path in use on this machine. Prior audit notes are context;
fresh tests and captures establish the findings below.

1. Open and preview. Native import clears the current result when it starts,
   so a failed decode or cancelled conversion discards a usable preview.
   Commit the new result and its source filename together after success.
2. Tune and export. Check grayscale cleanup, palette boundaries, color
   circle export, and SVG/EPS/DXF/JSON handling. Consolidate palettes only
   for entries that map to the same exported RGB. Keep intentional color
   differences and the existing speckle threshold.
3. Configure a folder batch. The dialog takes mode and export format from
   controls behind the modal. Show the settings the batch will use and name
   its recovery actions. Validate a new job before replacing an existing
   job's recovery state.
4. Convert, stop, and resume. Batch membership checks and pending-file
   deletion repeatedly scan the queue. Track membership directly, preserve
   the input order in the final pending list, and serialize work for
   stop-on-error batches.
5. Profile native color conversion. The native component graph is packed
   into a byte buffer and unpacked inside C++. Keep that data native until
   the actual bridge return and compare output hashes and performance.
6. Verify through the Linux application and shared engine. Run render
   fidelity, topology, noise, export, batch recovery, UI and LAN checks.
   Record measured changes and clearly distinguish remaining platform gaps.

## Implemented changes

- Native import commits a successful conversion and its source identity together.
  After a decode failure or cancellation, the previous preview and export stay
  available. The preview toolbar names the retained source.
- Batch configuration exposes mode and format inside the dialog. Validation
  preserves the previous job, including its settings and output directory.
  Invalid inputs and settings have a visible error beside the batch actions.
- Batch recovery tracks each file once and rebuilds the pending list in input
  order. Strict stop-on-error uses a single worker, so a later file cannot be
  published after the first failure. Missing queued inputs are reported. Large
  explicit resizes run serially to limit concurrent memory use.
- Shared color tracing consolidates labels only when the exported RGB values
  are identical. It removes artificial boundaries and budget use while
  preserving intentionally distinct neighboring colors. The duplicate-paint
  fixture includes a one-level RGB difference as a negative control.
- The Qt component merger keeps the topology graph in native memory through
  the merge and skips building adjacency when no merge is needed. This removes
  a full serialization round trip and its temporary allocations.

## UI evidence

1. [Batch configuration before](media/native-audit/02-batch-before.png)
   and [after](media/native-audit/02-batch-after.png). Mode and
   format are in the dialog and resize dimensions appear when needed. The
   selectors have accessible names.
2. [Preview after a failed import](media/native-audit/03-preview-after-bad-import.png).
   The previous art, source name, export actions and decode error remain visible.
   The regression also verifies that the previous original remains protected.
3. [Batch recovery](media/native-audit/04-batch-retry.png).
   Retry and failure report actions enable after a failure. The native UI test
   confirms that invalid new settings leave the original output target intact.

Captures were made at the default Linux window size with the Qt offscreen
platform. Screen-reader behavior, high-DPI layouts and platform-native picker
keyboard navigation require separate validation.

## Performance and accuracy

The [native A/B data](../results/native-end-to-end-audit.json) records 22
independent conversions on a Ryzen 5 7535HS. All seven fixtures produced
byte-identical SVGs across the baseline and the revised build. Coverage
includes full-color artwork, photographs, monochrome scans and centerline
drawings. Five alternating bicycle pairs gave median wall times of 4.785 s
before and 4.754 s after, with peak process RSS of 150.1 and 152.7 MiB.
The difference is small and does not establish a speed or memory improvement.
Fresh produce took 7.63 s after the changes in one run, with 6.81 s inside
tracing. The next native profile should measure quantization, merging and
boundary tracing separately inside Qt.

The [shared pipeline baseline](../results/pipeline-audit-before.json) and
[retest](../results/pipeline-audit-after.json) match output hashes on all four
fixtures. Shared stage timings vary by fixture. The [production browser preview
benchmark](../results/preview-latency-audit.json) made 64 uploads across 16
photo and tracing-setting combinations. Warm median time to a decoded and
painted preview ranged from 249 to 860 ms in local Chrome 158, with 367 ms for
the default polygon bicycle case. The native measurements include process
startup and a file export, so these timings have different endpoints.

The [ten-case scan-lighting run](../results/scan-lighting-audit.json)
and the three archival qualification tests exercised faded strokes, paper
grain and topology. Synthetic curved loops matched 3/3 reference enclosures.
The 250-pixel faded Velocipede case recovered the annotated rim at 0.970 IoU while
matching none of 13 enclosures in the separate whole-image comparison against
the clean trace. That difference warrants targeted topology improvements.
The current noise thresholds were retained. Learned restoration was skipped
because the test requires an explicit checkpoint.

## Runtime verification

- Linux Qt tests checked the preview and settings UI, native codecs, batch
  collisions, strict stop, retry, cancellation and IPv4/IPv6 LAN serving. A
  40-file cancellation and resume test checked that each input produced one
  output. On the staged build that test completed in 3.34 s on small images.
- The working build and staged Linux Qt binary passed their UI checks. The
  staged binary also passed with its window on the live Wayland desktop.
  A separately rebuilt Electron Linux package passed its launch and conversion
  smoke test. Seven Chromium functional tests passed, including browser
  tracing/export, cancel and recovery, and the network dialog's accessibility
  checks.
- The shared suite passed all 137 tests. Node and Qt agreed byte for byte on
  SVG, EPS, DXF and JSON fixtures. `npm audit` reported zero vulnerabilities for
  the npm dependency graph. Qt and system libraries have separate lifecycles.

## Remaining release blockers

1. Qualify exclusive rename and recovery on removable volumes and network
   shares.
2. Measure peak memory and concurrent photo throughput across platforms.
3. Qualify the Windows and macOS codec matrix, accessibility, signing, and
   installation upgrades. The unsigned development packages passed hosted
   launch and conversion smoke tests.

## Deduplication and complexity pass

Measured against `ef81b07`, the TypeScript, JavaScript, C++, and QML source
under `src/`, `desktop/`, and `experiments/native-prototype/`, excluding tests,
went from 12,948 lines to 12,595 lines. The Qt TypeScript bridge fell from 155
to 93 lines. The settings and batch dialogs together fell from 1,797 to 1,533
lines. These counts keep all hosts, converters, and export formats in scope.

- Qt preview and batch conversion share one JavaScript entry point and the
  worker's format dispatcher. The test-only eager export path is gone. The
  native suite now checks cached exports against direct batch exports and
  compares the vector document from accelerated and reference tracing.
- The browser and Qt share alpha compositing, Potrace options, and export
  dispatch. Browser monochrome tracing builds the bitmap in one pass, including
  compositing, reflection, inversion, and thresholding. It avoids a full-size
  RGBA copy. Serial and parallel color tracing share their convergence test
  and iteration limit. Combining the hot assignment and accumulation loops
  slowed the Node pipeline, so the final version keeps them specialized.
- The settings panel uses the same focus lifecycle as the other modals.
  Electron's batch queue owns progress counts and shares one abort signal per
  run. Retry is a linear pass. Recent-time history holds eight items, and rows
  with unchanged state skip rendering through React memoization.

The pinned Node [baseline](../results/pipeline-dedup-before.json) and
[retest](../results/pipeline-dedup-after.json) produced matching Color SVG hashes
for all four fixtures. Color trace time stayed within about 2% across those fixtures.
On the still-life fixture, monochrome tracing took 166.4 ms before and 150.2 ms
after. Those timings measure the trace kernel on this host.

The [paired B&W trace benchmark](../results/bw-dedup-audit.json) compared the
complete vector documents from the two implementations. Geometry matched for
three real images and a translucent, inverted fixture using the left-turn
policy. The three real images traced 5%, 7%, and 24% faster in the new path.

The [paired native benchmark](../results/native-dedup-audit.json) ran five
fresh processes per build and mode. The bicycle SVG was byte-identical in both
modes. Median native color time went from 4.912 s to 4.854 s, and median B&W
time stayed near 2.85 s. Those measurements include startup and export.

Further reduction needs decisions about where shared code should live. The
largest targets are the JS and C++ color-component implementations, the two
desktop batch services, and independent SVG evaluation tools in the ML
experiments. Unifying the production implementations requires benchmarks on both
hosts and guarantees for cancellation, collision-safe writes, and output parity.

## Color-component follow-up

The browser and Qt now share palette distance calculation and color conversion
dispatch. The portable component engine uses compact ordered adjacency,
indexed lookup for high-degree regions, and stable integer area ordering. It
skips adjacency construction when the image is already within budget and small
component cleanup is disabled. Raster component IDs and the first-seen order
used for equal merge scores are preserved.

The portable engine is faster than the previous TypeScript engine on Qt and
Node. The dedicated C++ graph still gives lower Qt wall times on detailed
images, so Qt continues to use it by default. `--reference` explicitly selects
the portable engine for comparison. Conversion tests cover equal-score ties,
transparency, high-degree neighbors, complexity bounds, and Qt cancellation.

The [paired Node benchmark](../results/color-components-node.json) used the
same quantized labels in both implementations. On four real inputs, median
component discovery and merge times fell 24–33%. The candidate matched every
label and all three component counts on those inputs and 1,000 additional
seeded label maps. Those timings exclude decoding, quantization, and export.

The [Qt A/B runs](../results/color-components-qt.json) produced byte-identical
SVGs on the bicycle, still-life, and produce fixtures. In three fresh bicycle
runs per variant, median CLI time was 4.85 s on the previous native build,
4.83 s with the updated C++ path, and 6.89 s with the portable path. All three
timings include process startup, preview render, and export. The follow-up adds
100 application source lines for the portable graph and retains the native
kernel to preserve Linux conversion performance.

The Chromium eight-image worker check passed at 2.19× pooled throughput
relative to sequential processing, with exact SVG parity and peak JS heap
growth of 74.8 MiB. The shared release suite passed all 138 tests, and all
eight Chromium functional workflows passed.

## Shared production color kernel

The production browser and Electron conversion workers run the color-component
kernel as embedded WebAssembly. Qt builds the same C++ source directly. The
TypeScript graph stays available for inspection and explicit reference checks.
Kernel failures surface as conversion errors. Cancellation continues to end the
browser worker or interrupt the Qt native conversion. The wasm host blocks
file and clock calls, and the browser policies allow WebAssembly compilation
without enabling JavaScript string evaluation.

The embedded artifact is checked by `npm run verify:assets`. Normal builds
consume that artifact without a compiler dependency. To rebuild it after an
algorithm change, set `WASI_SDK_PATH` to the extracted 34.0 SDK and run
`npm run build:color-kernel`. Vendored license texts ship under
`assets/licenses/` in the web bundle and installed LAN client.

The [paired Node benchmark](../results/color-kernel-wasm-node.json) compared the
WebAssembly kernel with the optimized TypeScript implementation. It matched
labels and component counts across four real images and 1,000 seeded maps.
Median component time fell 22–31% on the four images. Chromium's eight-image
worker benchmark passed at 2.29× sequential throughput. A staged Linux Qt
package passed on Wayland, its LAN client converted color, and the Electron
LAN smoke matched all 12 loopback and LAN exports.

The [paired Qt comparison](../results/color-kernel-native-qt.json) produced
byte-identical exports on all three fixtures. Median bicycle conversion was
4.84 s before and 4.80 s after across three pairs. The single still-life and
produce pairs were 6.38 to 6.36 s and 7.87 to 7.58 s, respectively.

Hosted builds of the prior checkpoint exposed two toolchain blockers. Windows
now locates the installed C++ tools through `vswhere`. The macOS job uses Qt
6.11.1 to pick up the ARM yield intrinsic fix for its current Xcode compiler.

The native matrix passed across Linux, Windows, and macOS, including the
Windows Qt deployment, the staged Linux binary, and the macOS bundle using
Cocoa. Dialogs initialize their controls before opening. The Windows parity
probe writes raw bytes so CRLF translation cannot affect cross-engine
comparison. The separate CI run passed Chromium, Firefox, and WebKit plus all
three unsigned Electron packaging jobs. Both runs verified commit
`4505a08`. [Native CI](https://github.com/lukifer23/svg-X/actions/runs/47011409279)
and [browser and Electron CI](https://github.com/lukifer23/svg-X/actions/runs/47011409302).

## Desktop batch work plan

1. Compare how Electron and Qt enumerate, claim, convert, publish, cancel,
   resume, and retry files. Consolidate repeated state transitions within each
   host first. Keep filesystem grants and worker ownership at the host boundary.
2. Persist native queue state in application data. Keep input and output
   identity in the record, checkpoint work before publication, and reconcile
   interrupted commits on restart. Resume remains an explicit action.
3. Publish completed files with a target-platform no-replace operation. Check
   collisions, cancellation, and recovery against actual files and processes.
   Record the filesystems exercised by the tests.
4. Run complete color and monochrome exports, mixed-success batches, real photo
   throughput and peak-memory measurements, and the native platform matrix.
   Record any filesystem, codec, or installer validation still pending.

## Batch recovery and photo measurement

The native GUI and CLI now share a persistent queue, exclusive publication,
and restart reconciliation. The hard-kill test preserves an existing file,
resumes pending work from a new process, and retries a repaired input.
The native checkpoint test verifies the pre-rename and post-rename cases
and rejects a substituted output directory. Electron runs strict-stop
batches serially so no later file has been claimed when a conversion fails.

Two fresh-process Linux trials per mode processed the same four real images
at an explicit 1,800-pixel aspect-preserving resize. The measurement includes
startup, decode, resize, conversion, filesystem publication, and checkpoints.

| Mode  | Four-file wall time | Peak process RSS |
| ----- | ------------------: | ---------------: |
| B&W   |       18.44–18.83 s |  881.1–881.5 MiB |
| Color |       57.40–57.49 s |  265.6–266.0 MiB |

Every SVG parsed and contained paths. All output hashes matched across trials
within each mode. The runs measure serial execution on one Linux host.
[Photo inputs, timings, and output hashes](../results/native-batch-recovery-photos.json).

A separate instrumented build read Linux's process high-water mark after
contour discovery, tracing, and SVGO. The still-life input raised the batch
high-water mark from about 350 MiB before optimization to about 880 MiB
during SVGO. This locates the high-water mark in the optimizer stage.

## SVGO memory follow-up

Profile the individual optimizer passes on the same 1,800-pixel still-life
input, then change the allocation pattern responsible for the peak. Repeat
the four-image B&W and color batches in fresh processes. Record wall time,
peak RSS, SVG sizes, and SHA-256 hashes. Check raster parity if any export
bytes differ, and run the native conversion and packaging checks.

The still-life profile attributed the high-water mark to temporary XML
attribute strings, a second path parse in the hidden-element pass, and
temporary data from path conversion and serialization. The native bundle
now reads quoted attribute spans, limits the hidden-element check to two
commands, reuses parsed command data, and appends repeated command arguments
in place. The Qt optimizer collects unreachable objects at two boundaries
on large paths. The original optimizer pass order and options still apply.

The same four images ran twice per version and mode in alternating order.
Wall time includes process startup, decode, resize, tracing, optimization,
publication, and checkpoints. The RSS high-water mark is for each whole
application process.

| Mode  | Baseline time | Optimized time | Baseline peak RSS | Optimized peak RSS |
| ----- | ------------: | -------------: | ----------------: | -----------------: |
| B&W   | 18.68–18.85 s |  12.25–12.37 s |   875.4–875.5 MiB |          267.9 MiB |
| Color | 56.69–57.15 s |  56.80–57.42 s |   260.4–262.0 MiB |    260.6–260.7 MiB |

B&W used 69% less peak memory and finished 34% sooner on this host. All
32 exports matched the prior SHA-256 for their input and mode, including
the baseline and optimized repeats. Every file parsed as SVG and contained
paths. [Photo batch timings and SVG hashes](../results/native-svgo-memory-photos.json).

## Next code-reduction pass

Measure maintained application source before and after the pass, excluding
generated bundles, fixtures, dependencies, and tests. Start with code that
implements the same conversion or export operation in more than one host.
Preserve cancellation, native acceleration, and the existing file and network
boundaries. Verify matching SVG bytes, feature coverage, and paired timings
before reporting savings across Linux, Windows, and macOS.

### Worker and trace consolidation results

The shared worker scheduler now owns cancellation, worker replacement,
interactive priority, and atomic band reservations. Vector and quantization
workers still run in separate pools. B&W and centerline reuse the same
document framing and preserve their paint styles and export field order.

The worker orchestration fell from 652 to 462 lines, a 29% reduction. The
maintained application source count fell from 14,231 to 13,998 lines
(1.6%) under the same file selection. The application-wide reduction target
remains open.

| Local Linux benchmark                  |   Before |    After |
| -------------------------------------- | -------: | -------: |
| Eight-image pooled color batch         |  55.4 ms |  54.0 ms |
| Warm color preview, median of 16 cases | 440.7 ms | 428.3 ms |

All 16 color preview cases matched SVG and raster hashes. The three real
native conversions also matched their prior SVG bytes. These timings are
paired local measurements. [Timings and hashes](../results/worker-pool-consolidation.json).

### Hosted performance and SVG parity

Each runner built and tested the baseline and candidate with the same
Chromium version. All 16 preview SVGs and rendered pixel hashes matched
within every pair. Median warm preview and pooled eight-image batch times
are in milliseconds.

| Host and run order     | Preview before → after | Batch before → after |
| ---------------------- | ---------------------: | -------------------: |
| Linux                  |          505.8 → 487.6 |          76.4 → 75.3 |
| Windows                |          629.2 → 579.7 |          75.3 → 80.6 |
| macOS, baseline first  |          312.9 → 343.9 |          41.4 → 46.4 |
| macOS, candidate first |          579.3 → 568.9 |          83.8 → 85.1 |

The macOS preview difference reversed with measurement order. Both macOS
pooled readings were slower with the candidate, with a 5.0 ms difference
in the baseline-first run and a 1.3 ms difference in the candidate-first
run. Each platform cleared the hosted batch throughput floor. The
packaged Electron duplicate-profile check and the native package suites
passed on all three operating systems.
[Paired runs](https://github.com/lukifer23/svg-X/actions/runs/47024600122) ·
[Reversed macOS run](https://github.com/lukifer23/svg-X/actions/runs/47025214639).
