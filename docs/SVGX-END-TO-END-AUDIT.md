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

1. Native batch publication requires filesystem hard links. Qualify atomic
   no-overwrite publication on removable volumes and network shares.
2. Native recovery lives in the current session. Resume across application
   exits needs a persistent job record and a way to reconcile outputs that
   were committed just before an exit.
3. Measure throughput and peak memory on batches of production-size photos,
   including large explicit resizes. The 40-file stress test exercises queue
   correctness on small raster inputs.
4. Validate native packages, codecs and actual launches on Windows and macOS.
   The Linux staging and tests cannot establish target-OS behavior.
