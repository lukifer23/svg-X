# Exploratory Linux desktop measurements

**Historical measurement:** these numbers are from the earlier pixel-run prototype, before integration of the production conversion core and preview. They do not describe the current native build.

Measured locally on x86-64 Linux, AMD Ryzen 5 7535HS, Qt 6.12, Hyprland/Wayland, with a warm filesystem cache. Each app was launched three times. Mapped-window time is from process creation until Hyprland reports a mapped window, polled roughly every 25 ms; it does **not** prove the interface is rendered or usable. Idle memory is aggregate proportional set size (PSS) for the application process tree three seconds after mapping; GPU memory and unrelated system services are excluded. These are exploratory, not statistically rigorous.

| Build | Median mapped window | Median idle PSS | Median process count |
| --- | ---: | ---: | ---: |
| Native Qt prototype | 205.5 ms | 85.6 MiB | 1 |
| Tauri release prototype | 179.6 ms | 287.6 MiB | 3 |
| Electron unpacked | 396.5 ms | 322.5 MiB | 6 |

The native prototype has a much smaller UI and only a simplified B&W converter. The Tauri prototype runs the existing frontend but lacks batch and LAN. Electron has the most complete desktop host and was launched with `--no-sandbox` for the test. Process and GUI backends differ. The window timing is particularly imperfect: different frameworks map windows at different points in startup. None of these numbers establishes feature-parity startup, memory or conversion performance.

The native executable was 50,368 bytes and links to system Qt and its plugins. The optimized Tauri executable was 16,267,592 bytes and relies on system WebKitGTK and other libraries. The unpacked Electron directory occupied about 340 MiB and includes its runtime. These are **different packaging boundaries**, not comparable installer sizes. Qt and WebKit library sizes, platform plugins and deployment requirements are excluded from the first two. Real, comparable installed-size figures require packages for each platform.

The native prototype processed `tests/fixtures/review/color-bicycle.png` in 42 ms in one warm command-line run and wrote 336,885 bytes of SVG. It produces horizontal thresholded pixel runs rather than production Potrace geometry, so this time and output size must not be compared as equivalent conversion performance. Native output is not yet visually or functionally equivalent.

Reproduce using `benchmark-linux.py` after building the three binaries at the paths described in that script. Linux measurements do not establish Windows or macOS results. Test each platform's packages and identical representative workloads after native feature parity is implemented.

## Shared-core experiment

A later single warm run used identical 1000×1000 RGBA pixels from the bicycle fixture and the same production B&W options and SVG serializer. Node 24 took 1,700 ms inside the JavaScript call; a fresh Qt 6.12 `QJSEngine` process took 6,530 ms including process and engine startup. Their SVG outputs were byte-for-byte identical for this case. This is not a complete browser-versus-desktop benchmark and Qt's number includes startup, but it identifies a substantial runtime cost that must be resolved before claiming performance parity. A separate full native CLI run with its default options spent 6,601 ms tracing out of 6,905 ms total. More fixtures, repetitions, warm-engine comparisons and complete upload-to-preview measurements are needed.

The LAN service was subsequently updated to bind a dual-stack socket where available, with an IPv4 fallback. Its test connected over both IPv4 and IPv6 loopback on this Linux machine; that does not establish second-device reachability or behavior on Windows and macOS.

A later native B&W mask-preparation fast path reduced a comparable single end-to-end run from 6,905 ms to 5,570 ms; SVG output matched byte-for-byte. The later run spent 5,251 ms in the tracing stage. These are single runs, not a controlled statistical benchmark, and the remaining bottleneck is substantial. Tests also compare the accelerated mask path to the original on six settings combinations and varied RGBA pixels.

An experimental SVGO integration initially crashed in Qt's JavaScript garbage collector while the optimizer script was being evaluated in the tracing engine. Isolating SVGO in a separate engine allowed four subsequent self-test runs to pass, but this is not proof of the underlying Qt crash's cause or of long-term stability. The optimizer adds work and requires broader regression testing. Two small B&W and centerline fixtures produced pixel-identical renderings to browser SVGO despite attribute-order differences.

Further experiments moved B&W contour discovery and color component discovery into C++, retaining the shared curve-fitting and serialization code. On the same 1000×1000 bicycle fixture, one later B&W run took approximately 2.97 seconds including SVGO; this is not directly comparable to the earlier run without SVGO. One color run took approximately 7.43 seconds versus 8.22 seconds before the component pass, with matching SVG. These are single observations rather than controlled benchmarks, and color fitting remains a significant bottleneck. The native and original paths are compared in self-tests on synthetic inputs and the full-size fixture; this does not establish general output or performance parity.

Moving component merging into C++ reduced another single color run on the same fixture from approximately 7.43 to 4.95 seconds, with byte-identical SVG. This observation is likewise not a controlled benchmark; the self-test also compares the accelerated path to the original, including the other exports.

Three subsequent warm runs of the current native CLI on that fixture took 5.47, 5.09 and 5.05 seconds (median 5.09 seconds); all three SVGs matched the earlier output byte for byte. The older 7.43-second observation was one run, so the difference is indicative rather than a statistically controlled comparison.

## Current build startup and memory

A fresh three-trial warm-cache run on the same Linux machine measured the current native build rather than the earlier pixel-run prototype. Median mapped-window time and idle PSS were 268.6 ms and 95.5 MiB for native, 176.5 ms and 287.4 MiB for the Tauri spike, and 360.2 ms and 320.3 MiB for unpacked Electron. The process counts were one, three, and six respectively. The same methodological limits above apply: a mapped window is not proof of a usable UI, the builds do not have equal feature coverage, shared GPU/system memory is excluded, and Electron used `--no-sandbox`. These measurements do not establish Windows or macOS performance.

## Paired conversion benchmark

The later `benchmarks/measure.py --compare-reference` run used one warmup and three fresh-process measurements per case. Both paths use the same Qt application, decoder, settings and optimizer; the reference runs the original shared JavaScript tracing algorithms, while the accelerated path uses the C++ contour or component passes. Every measured SVG hash matched its paired reference. These are not Electron timings. [Raw measurements](../../results/native-benchmark-linux-comparison.json) record process wall time and Linux peak RSS.

| Input | Mode | Native median | Reference median |
| --- | --- | ---: | ---: |
| Simple shapes | B&W | 243 ms | 324 ms |
| Simple shapes | Color | 283 ms | 304 ms |
| Detailed scan | B&W | 405 ms | 466 ms |
| Detailed scan | Color | 648 ms | 789 ms |
| Illustration | B&W | 2,850 ms | 7,356 ms |
| Illustration | Color | 4,954 ms | 8,081 ms |
| Photograph | B&W | 1,334 ms | 2,807 ms |
| Photograph | Color | 3,575 ms | 4,040 ms |

The inputs, binary hash and individual runs are in the result. This is a small warm-cache corpus on one machine, not proof of acceptable tail latency, fidelity on all inputs, or performance on Windows and macOS.
