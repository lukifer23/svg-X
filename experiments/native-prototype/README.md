# Native Qt desktop development build

This C++ / Qt Quick app uses a desktop interface without a browser or webview. It embeds the shared TypeScript conversion core, transpiled for Qt's JavaScript engine, and compiles the same C++ color-component kernel used by the browser and Electron workers. It supports all three tracing modes, settings, SVG preview, four export formats, cancellation, bounded-parallel folder processing, resume and retry, failure reports, and opt-in LAN hosting for browser clients. Tracing runs on a background thread. Batch exports serialize only the selected format.

The staged build passed the Linux Wayland UI and conversion workflow. The [December audit](../../docs/SVGX-END-TO-END-AUDIT.md) records measurements and remaining release gates. Qt decoding and resizing can produce different working pixels from browser or Sharp decoding. The latest native batch keeps recovery data locally across restarts. The destination filesystem must support exclusive rename. Hosted native checks passed conversion, batch, settings, and LAN on all three operating systems. Packaged smoke tests passed on Windows, macOS with Cocoa, and staged Linux. [Hosted verification](https://github.com/lukifer23/svg-X/actions/runs/47011409279). Windows and macOS codec qualification is still open.

## Build and run

Install the pinned Node/npm toolchain and locked npm dependencies for the build, plus Qt 6 Core, GUI, QML, Quick, Quick Controls, Concurrent and SVG development tools. Linux also needs the libheif development package for AVIF and HEIC decoding; the package script requires a binary linked against it. Node is not needed to run the built prototype. Linux needs an appropriate Qt platform plugin; Windows and macOS require their platform toolchains and Qt deployments.

```sh
./experiments/native-prototype/build.sh
./experiments/native-prototype/build/svgx-native-prototype
```

On Windows, use an x64 Visual Studio Native Tools PowerShell with Qt, Node and npm on `PATH`, then run `./experiments/native-prototype/build-windows.ps1`. This creates a console build for tests and a separate GUI build for deployment. On macOS, `build.sh` creates the application bundle. GitHub Actions exercises both build paths with their platform toolchains.

For local Linux development packaging, run `experiments/native-prototype/packaging/package-linux.sh`, then run `makepkg --nodeps` in `build/package-linux` on an Arch-based system. The package relies on system Qt packages and does not bundle Qt. On macOS use `packaging/package-macos.sh`; on Windows use `packaging/package-windows.ps1` after building. Those scripts create unsigned development bundles and run UI and conversion checks on the deployed copy using the platform plugin. When Inno Setup 6 is available, the Windows script also builds a per-user development installer. Signing, notarization, upgrades, and verification of the packaged Qt and third-party license inventory are release requirements. The [native CI workflow](../../.github/workflows/native-desktop.yml) runs the development packaging scripts on their target operating systems.

For headless folder work, use `--batch input-directory output-directory color svg`.
Append a width and height to request bounded, aspect-preserving resizing. Run
`--resume-batch` to continue pending files or `--retry-batch` after repairing
failed files. The GUI and these commands use the same queue. Put
`--state-dir directory` immediately after the batch command to use a separate
queue for automation. Use the Windows console build for command output.

Command-line testing: `build/svgx-native-prototype --convert input.png bw output.svg` (or `color` / `centerline`) writes an SVG atomically and reports total decode, conversion, serialization, and preview time. The CLI defaults to Qt's offscreen platform on Linux and uses the native platform on Windows and macOS. It does not measure upload-to-preview latency or support export formats other than SVG.

The conversion core's compatibility experiment bundles the production TypeScript, downlevels its syntax and provides `flatMap` and stable-sort compatibility for Qt. `check-core-parity.mjs` compares all three modes and four serializers byte-for-byte on shared synthetic pixels and artwork in Node and Qt, including compact and plain color SVG. Native contour and component passes have additional comparisons against the JavaScript implementations. SVG optimization additionally has raster-equivalence checks for B&W and centerline outputs. Linux builds linked with libheif exercise real AVIF and HEIC fixtures, including AVIF alpha and bounded resizing; Windows and macOS codec coverage is not yet established. This is not a comprehensive parity test. EXIF-aware resizing has a regression test, but the native decoder and resize path have not been compared across platforms. Performance still needs work; see `LINUX-RESULTS.md` for the limits of the measurements.

## Requirements before replacement

- Preserve all three modes and settings, including color palettes and fitted curves, centerline cleanup and faded scan recovery. Reproduce the authoritative vector document and SVG, EPS, DXF, and JSON exports. Decide explicitly whether outputs must be byte-identical or meet agreed fidelity/topology tolerances; use existing tests and held-out corpora to verify.
- Assess and optimize the current Qt JavaScript engine integration or port the conversion engine to native code. Merely moving the UI does not port browser APIs, web workers or TypeScript dependencies; evaluate any runtime and license before choosing. Parallel work, cancellation, memory limits and error handling must be native and responsive.
- Implement equivalent production-quality UI and accessibility: preview, zoom, source, settings, diagnostics, keyboard navigation, mobile/window resizing and native dialogs. Preview the actual vector output, not the source. Check color, typography, spacing and keyboard/screen-reader behavior on all three platforms.
- Port batch grants, race-resistant reads, decoder limits, exclusive staged publication, resume/retry, cancellation, collision handling and reports. Match supported image formats, EXIF orientation and transparency, including platform decoder differences. Preserve single-export safety and the optional opt-in LAN service with its trust boundaries.
- Migrate settings and user data, reproduce application identity and delivery, and ship tested signed Windows/macOS builds and Linux packages. Audit Qt modules, platform plugins, codecs, licenses and update paths. Native code must not expose a general arbitrary-file IPC interface.
- Add Linux, Windows and macOS CI: unit and algorithm corpus tests, independent export-consumer tests, native UI and file-dialog tests, batch cancellation/security tests, package install/upgrade and smoke tests. Validate behavior on Windows Web-free runtime and macOS as well as Linux.
- Agree on and measure startup, idle/peak memory, UI responsiveness, single and batch throughput, package size, fidelity and output size against the existing application on the same hardware and datasets. Include tail latency and memory on complex images. This prototype does not establish any of those parity claims.

Run `./experiments/native-prototype/check.sh` for the cross-engine checks. Run the binary with `--self-test tests/fixtures/review/color-bicycle.png` and `--ui-test`, then run `python3 experiments/native-prototype/test-lan.py` for local checks. `test-lan-client.mjs` also tests conversion through the LAN browser client using Electron as a test browser. The native CI matrix also compares the same exports on Linux, Windows, and macOS.

`benchmark-linux.py` measures mapped-window time and aggregate process-tree PSS after three seconds for this prototype, the existing Tauri spike and unpacked Electron. It needs a running Hyprland desktop, the three prebuilt binaries and Python 3. It runs three warm-cache trials. Mapped time is not time to usable UI, and this prototype's much smaller feature set makes the comparison exploratory only.

`benchmarks/measure.py --output results.json` runs simple artwork, a detailed scan, an illustration and a photograph in B&W and color, with one warmup and three measured fresh processes per case. It records wall time, peak process RSS, stage timings and output hashes. `--compare-reference` also runs the shared JavaScript reference algorithms in Qt and checks byte-identical output. It is a Linux benchmark, not an Electron or Tauri conversion comparison; `/proc` RSS includes shared mappings and differs from the PSS measurement above.
