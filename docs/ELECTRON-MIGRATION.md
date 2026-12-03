# Cross-platform desktop runtime migration

## Current direction

The active desktop migration uses [C++ and Qt Quick](../experiments/native-prototype/README.md) with no webview. The shared deterministic tracing code still runs in Qt's JavaScript engine, with native contour and component passes. Electron remains the supported distribution while Qt completes release qualification. The Tauri spike is paused and its build workflow is manual.

1. Profile native quantization, component merging, and boundary tracing independently. Establish matched browser, Electron, and Qt latency endpoints before claiming a host speedup.
2. Measure peak memory and cancellation on real photo batches. Add persistent recovery and qualify exclusive publication on removable volumes and network shares.
3. Validate Windows and macOS codec, installer, and launch workflows. Verify upgrade, signing, and platform accessibility before distributing Qt as the default.

See the [December audit](SVGX-END-TO-END-AUDIT.md) for the Linux baseline, output hashes, and the known scan-quality gap.

The [deduplication pass](SVGX-END-TO-END-AUDIT.md#deduplication-and-complexity-pass) already shares Qt and browser export dispatch. The next candidate is color-component discovery and merging. Evaluate the shared kernel with identical label maps and tie ordering, verify cancellation through the worker and Qt paths, and retain the faster implementation when a shared candidate misses those checks.

## Options

| Option                        | Strengths                                                                                  | Costs and risks                                                                                                                                                                                          |
| ----------------------------- | ------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Tauri + existing UI           | Reuses UI, workers and vector model; replaces Electron/Node runtime; incremental migration | WebKit differences, Rust rewrite of desktop services, Linux system dependencies and graphics compatibility. [Tauri documents Linux graphics issues](https://v2.tauri.app/develop/debug/linux-graphics/). |
| Native Qt Quick + native core | No web runtime required; native UI and more control over memory and distribution           | Largest rewrite: UI, conversion algorithms or a JS runtime, worker orchestration, and tests. Evaluate Qt licensing and deployment.                                                                       |
| Qt WebEngine + existing UI    | Reuses frontend and Qt desktop integration                                                 | [Qt WebEngine uses Chromium](https://doc.qt.io/qt-6/qtwebengine-overview.html), so it does not directly address the bundled browser overhead.                                                            |
| Browser-only/PWA              | Removes desktop shell for single-file work                                                 | Current native batch directories, safe exclusive publication, native decoding and LAN service need replacements or lose functionality; browser filesystem support differs by engine.                     |

## Paused Tauri spike

The prototype supports the shared single-image UI, app version, and native save dialogs. Native batch, LAN hosting, platform packaging, and full end-to-end validation are not yet ported. Electron remains the supported desktop host until those features and the release gates below pass. The Tauri identifier is separate from the Electron identifier during the migration, so their app data is isolated; settings migration must be designed and tested before replacement.

With the pinned Node/npm toolchain, Rust, and the [platform prerequisites](https://v2.tauri.app/start/prerequisites/) installed, run `npm run tauri:dev` or `npm run tauri:build -- --debug --no-bundle`. Linux requires WebKitGTK and GTK development packages; Windows needs WebView2 and the Microsoft C++ build tools; macOS needs Xcode command-line tools. The build workflow covers all three operating systems, but a compile alone does not establish UI, dialog or conversion parity.

## Original Tauri investigation plan

1. **Baseline and compatibility spike.** Record current package/install size, startup to usable UI, process count, idle and peak RSS, conversion latency, batch throughput and cancellation latency. Run the current corpus and browser E2E in WebKitGTK, focusing on module workers, canvas, `createImageBitmap`, image formats, downloads, accessibility and large files. Test Wayland/X11 and at least one NVIDIA configuration. Verify output parity and identify actual bottlenecks.
2. **Create a desktop boundary.** Replace direct `window.electronAPI` calls with a typed host interface and Electron/browser adapters. Keep the vector document, tracing, export and settings shared. Contract-test cancellation, errors and filesystem permissions before adding another host.
3. **Build a narrow Tauri spike.** Load the existing production frontend locally; implement version, native directory selection and one export. Restrict capabilities and commands to the app window; do not expose arbitrary paths. Measure packaged DEB and AppImage independently. Test system-WebKit version and Linux distribution support.
4. **Port batch services.** Implement opaque directory grants, handle-based bounded reads, image decoding with orientation and pixel limits, exclusive staged publication, collision handling, cancellation and cleanup. Choose and audit a native decoder that meets the existing PNG/JPEG/GIF/WebP/AVIF/TIFF/BMP matrix; document HEIC dependencies. Avoid copying full RGBA buffers across IPC where possible, and measure the actual cost. Preserve output and failure-report behavior with contract tests.
5. **Port remaining desktop features.** Save dialogs, open output directory, version, app lifecycle, settings, desktop integration, optional LAN hosting and its security headers. Decide explicitly whether LAN support stays in the desktop app or becomes a separate opt-in service. Preserve loopback defaults and no native capabilities for remote clients.
6. **Release gate.** Run conversion and export-consumer corpus, security/race and cancellation tests, accessibility, native dialog and packaged smoke tests on supported Linux distributions. Verify Windows and macOS, including WebView2/WKWebView, native dialogs, installers and signing. Compare measured results to the baseline and only retire Electron after parity and migration criteria pass.
