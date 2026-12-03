# SVG-X crash investigation — 2026-12-02

This investigation used local `coredumpctl` records and targeted reproductions. It
covers the crashes visible to the current account in the preceding seven days; it
does not establish that other crashes never occurred. No core files are included in
this report. Core dumps can contain private data.

## Electron benchmark shutdown

Six packaged Electron crashes on November 29 used the
`/tmp/svgx-compare-*` profiles created by
`experiments/native-prototype/benchmark-linux.py`. Their main-thread stacks begin at
the same executable offsets. The four additional packaged crashes used `/tmp/opencode/svgx-*` diagnostic
profiles. All four cores contain Chromium's fatal GPU-process message. Sending
SIGTERM to the whole process group reproduced that signature and SIGTRAP. The
historical signal sender for each of those four records is unknown.

The benchmark previously sent SIGTERM to its entire process group while the Electron
browser was still running. A controlled reproduction using an isolated profile,
crash dumps disabled and the same group-wide termination reliably returned SIGTRAP.
Captured Chromium stderr showed that the GPU process was terminated, Chromium
repeatedly tried to restart it, and it then terminated with `GPU process isn't usable`.
A second reproduction terminated only the Electron parent and exited normally.

The benchmark now terminates and waits for the parent first, then signals any remaining
process-group members. If the parent does not exit within five seconds, it is killed
and waited for before group cleanup. It also records child stderr for startup errors
instead of discarding it, and handles a process exiting between the poll and terminate
calls. Two complete Electron benchmark trials launched, mapped their windows, measured
memory, and shut down with the corrected code. These observations establish a root
cause for the reproduced benchmark cleanup crash; they do not prove the cause of all
Electron crashes or guarantee that unrelated crashes cannot occur.

The development core (455303) contained Chromium's sandbox-host shutdown
check with EPERM. Launching Electron inside the restricted command runner
reproduced the same check and SIGTRAP. Chromium initialized normally in the
desktop environment. The development launcher checks Unix IPC before starting
Electron, starts Vite and Electron in separate POSIX process groups, and relays
shutdown to each parent. Chromium sandboxing stays enabled. Vite no longer opens
a second browser during desktop development, and Electron displays its window
when the page is ready and exits with a failure status on startup errors.

## Native Qt self-test

The original core and shared-engine reproduction failed at the same Qt 6.12
instruction and null register during garbage collection. A hardware watchpoint
identified the earlier overwrite through `Object.defineProperty`,
`internalDefineOwnProperty`, and the setter branch of `Object::setProperty`.
The backing `MemberData` array had two allocated and two used entries. Qt
selected zero-based index 2 and wrote a null setter over the adjacent object's
header. The collector later dereferenced that header. Tests with both the
interpreter and synchronous collection reproduced the crash.

Qt's property transition code can reuse setter metadata associated with a
different object shape. The observed failure is the inconsistent index and
array size above. The native SVGO build prevents that transition in the two CSS
Tree lexers by creating lazy properties as accessors from the start and caching
their values inside the getters. A control that retained the original shared
engine passed the self-test with the revised bundle. Production also releases
the tracing engine before creating the optimizer engine. Qt itself was not
patched, and the application fix covers the implicated optimizer path.

The final native suite passed pixel parity for optimized B/W and centerline
SVG, conversion and export parity, UI smoke, batch cancellation and retry, and
the LAN connection-limit and dual-stack checks.

## Unlimited-SVG test runtime

One December 2 `llama-mtmd-cli` SIGABRT occurred in our exploratory mixed-conversion
run. Its logged C++ exception said the model's custom chat template was unsupported
without Jinja; the systemd stack showed an uncaught exception in the runtime's chat
formatter. The tested configuration used a projector from a different conversion and
is not the final Q2 setup.

The selected quantization publisher specifies a pinned runtime patch, its matching
vision projector, and the `deepseek-ocr` chat template. The benchmark runner now
requires that explicit template for `llama-mtmd-cli`, preventing the missing-template
invocation before spawning a model process. The Q2 CPU run with the matching patched
runtime and explicit template completed without a process crash. Its malformed SVG
width is a separate output-validity failure; it is not silently repaired.

### GPU vision allocation failure

A subsequent controlled test explicitly placed the 2,048-pixel vision encoder on the
4 GB RTX 2050. The CUDA allocator failed to reserve a 2,536.51 MiB graph buffer, then
the process segfaulted. Under GDB with core dumps disabled, the failing stack was
`ggml_gallocr_alloc_graph` → `ggml_backend_sched_alloc_graph` →
`mtmd_subcontext::encode` → `mtmd_batch_encode`.

In the pinned patched llama.cpp source,
`mtmd_subcontext::reserve_compute_meta` ignored the boolean result of
`ggml_backend_sched_reserve`. After the reservation failed, execution continued with
an invalid scheduler state. The local patch
`experiments/unlimited-svg/gpu-allocation-check.patch` checks that return value and
throws an exception, which the existing `mtmd_batch_encode` API catches and reports.
After rebuilding, the same GPU allocation failure under GDB reported
`failed to reserve multimodal compute graph buffers` and exited with code 1; no
SIGSEGV occurred. This is an error-path fix, not evidence that the vision graph fits in
4 GB. It is a local patch to a pinned third-party runtime and must be reapplied when
rebuilding or rebasing that runtime; it has not been submitted upstream.

### CUDA temporary-pool exhaustion

With CUDA flash attention enabled, the full-resolution vision graph plus four
offloaded language layers exceeded the RTX 2050's available memory. This failed
later than the graph-buffer reservation described above: `cuMemCreate` returned
`CUDA_ERROR_OUT_OF_MEMORY` inside `ggml_cuda_pool_vmm::alloc`, whose `CU_CHECK`
called `ggml_abort`, producing SIGABRT. The core's stack reaches this call through
CUDA matrix multiplication and `ggml_backend_cuda_graph_compute`.

The local `cuda-pool-oom.patch` turns this specific driver out-of-memory result
into `GGML_STATUS_ALLOC_FAILED` at the backend boundary; it also cleans up an
interrupted graph capture. In a rebuilt runtime, the same four-layer case returned
exit code 1 with an explicit allocation error instead of aborting. A two-layer
vision-on-GPU conversion subsequently completed. This change addresses the
reproduced VMM allocation path; it is not a claim that every CUDA error path has
been made recoverable. The patch must be reapplied and revalidated on runtime updates.
An instrumented temporary build also injected the same exception just after CUDA
graph capture began; it returned the allocation error and exited without hanging.
That tests the capture cleanup entry path, not every possible concurrent-stream or
mid-capture failure. The injection was removed from the production runtime.

## Follow-up stress checks

On Linux, the rebuilt Electron dev launcher and directory package each passed
five mapped-window cycles with Chromium sandboxing enabled. Each cycle made
12 successful HTTP health requests. Dev cycles sent SIGTERM to the launcher
process group and packaged cycles terminated the browser parent. All ten
processes exited normally. The native suite and three subsequent native
conversion and LAN stress cycles passed.

The same IQ4 model and vision projector passed six consecutive cold model
conversions of the circle and three-color fixtures. The runs took 7.49–9.39 s
and sampled 3,630 MiB of GPU memory each. The selected mode explicitly offloads
vision and two language layers. The fixtures passed SVG structural checks
without an unexpected CPU fallback.

## Dependency checks

The December 2 dependency audit also flagged critical and high-severity issues in the
transitive build-time dependencies `cross-spawn` and `tar`. The project now overrides
those dependencies to `cross-spawn` 7.1.2 and `tar` 8.1.0. The latter is a major
version change for transitive consumers. With the project's pinned Node 24, the full
131-test CI check and audit passed, and a Linux directory package was built in `/tmp`,
launched with an isolated profile, and shut down cleanly. This does not validate Windows
or macOS packaging and does not attribute the recorded crashes to those advisories.

## Batch follow-up

A Qt batch CLI benchmark reproduced a SIGABRT before the queue or conversion
engine started. The core reached `QGuiApplicationPrivate::createPlatformIntegration`.
The command inherited the desktop's `QT_QPA_PLATFORM=wayland;xcb` in a process
with no display access. Batch CLI commands now create a Qt core application
and never initialize a display platform. The packaged regression starts the
real batch process with both desktop variables present and checks restart
and retry. The development GUI smoke tests still exercise the target
window system.

An Electron shutdown test also reproduced a separate startup hang. The
unfixed Linux package hung in eight of eight Wayland runs when sent SIGTERM
after the HTTP listener started and before the window mapped. Electron
cancelled the pending navigation, SVG-X reported it as a startup failure,
and its synchronous error dialog blocked exit. The app now tracks quit
requests and window destruction while loading, and closes a listener that
finishes starting after its window has closed. Genuine startup errors still
reach the error handler. The rebuilt package exited normally in eight
early and five mapped-window trials with Chromium's sandbox enabled.
The mapped-window trials each passed 12 health checks.

Three native LAN stress cycles passed. The retained IQ4 model completed
fresh circle and three-shape conversions in 7.69 s and 8.38 s, respectively,
at 3,650 MiB sampled GPU memory with the existing two-layer GPU offload.
Both outputs passed structural checks. The current runs exposed no new
allocator failure.

Windows native LAN validation caught a TCP reset on an oversized header.
The listener had queued a `431` response and closed while incoming bytes
were still unread. The listener now half-closes its write side after sending
the response and drains a bounded amount of trailing data. A fragmented
oversized-header test reproduced the reset in the old Linux package and
passes with the revised listener.

## Worker stalls and duplicate launches

The old vector pool left a slot occupied when the browser rejected a
transfer with `DataCloneError`. A local reproduction transferred a detached
buffer and then submitted a valid B&W conversion. The old pool stalled on
the second conversion. The shared scheduler now terminates and replaces
the failed worker and releases the reservation. The same reproduction
completed the second conversion with the revised pool.

The local process scan found no leftover Electron or Qt test instance or
listener on the test ports. The local reproduction had launched Vite with
its default browser-opening behavior. Its tab on loopback port 4379 was
still open in Chrome. The tab was closed and the window disappeared.
Vite now opens a browser only on request with `--open`. Electron acquires
its profile lock before
starting its server and focuses the original window on a duplicate launch.

The system journal and Crashpad had no new SVG-X crash record during this
investigation. The packaged Linux smoke test matched 12 LAN and loopback
exports and exited normally. These checks establish a cause for the worker
stall. The latest reported process crashes remain unclassified.
