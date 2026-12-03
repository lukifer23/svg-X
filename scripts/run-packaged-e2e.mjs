import { _electron as electron, chromium, expect } from "@playwright/test";
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  access,
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:net";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";

const execute = promisify(execFile);
const availablePort = async () => {
  const probe = createServer();
  probe.listen(0, "127.0.0.1");
  await once(probe, "listening");
  const { port } = probe.address();
  await promisify(probe.close.bind(probe))();
  return String(port);
};

// The portable wrapper forwards arguments but does not relay Electron's stderr.
const launchPortable = async (options, profile) => {
  const child = spawn(
    options.executablePath,
    ["--remote-debugging-port=0", ...options.args],
    { env: options.env, stdio: "ignore" },
  );
  const exited = new Promise((resolve) => {
    child.once("error", resolve);
    child.once("exit", resolve);
  });
  const activePort = path.join(profile, "DevToolsActivePort");
  let browser;
  const stopProcessTree = async () => {
    if (child.pid && child.exitCode === null && child.signalCode === null) {
      await execute("taskkill", ["/pid", String(child.pid), "/t", "/f"], {
        timeout: 10_000,
      });
      await exited;
    }
  };
  const close = async () => {
    try {
      if (browser?.isConnected()) {
        const session = await browser.newBrowserCDPSession();
        await session.send("Browser.close").catch(() => {});
      }
      const result = await Promise.race([
        exited.then(() => "exited"),
        delay(10_000, "timeout", { ref: false }),
      ]);
      if (result === "timeout")
        throw new Error("Portable EXE did not exit after closing the app");
    } finally {
      await stopProcessTree();
    }
  };
  try {
    let endpoint;
    await expect
      .poll(
        async () => {
          endpoint = await readFile(activePort, "utf8")
            .then((value) => {
              const [port, socket] = value.trim().split(/\r?\n/);
              if (
                /^\d+$/.test(port) &&
                socket?.startsWith("/devtools/browser/")
              )
                return `ws://127.0.0.1:${port}${socket}`;
              return null;
            })
            .catch((error) => {
              if (error.code !== "ENOENT") throw error;
              return null;
            });
          return Boolean(endpoint);
        },
        { timeout: 60_000, message: "Portable EXE opened a DevTools endpoint" },
      )
      .toBe(true);
    const appOrigin = `http://127.0.0.1:${options.env.SVGX_PORT}`;
    const targetsUrl = new URL(endpoint);
    targetsUrl.protocol = "http:";
    targetsUrl.pathname = "/json/list";
    await expect
      .poll(
        async () => {
          if (child.exitCode !== null || child.signalCode !== null)
            return false;
          try {
            const [health, targets] = await Promise.all([
              fetch(`${appOrigin}/api/health`, {
                signal: AbortSignal.timeout(1000),
              }),
              fetch(targetsUrl, { signal: AbortSignal.timeout(1000) }),
            ]);
            if (!health.ok || !targets.ok || !(await health.json()).ok)
              return false;
            return (await targets.json()).some(
              (target) =>
                target.type === "page" &&
                target.url === `${appOrigin}/` &&
                target.title === "SVG-X - Image to SVG Converter",
            );
          } catch {
            return false;
          }
        },
        {
          timeout: 60_000,
          message: "Portable EXE served its renderer before DevTools attached",
        },
      )
      .toBe(true);
    console.log("Connecting to the portable app's loopback DevTools socket");
    browser = await chromium.connectOverCDP(endpoint, {
      timeout: 60_000,
      noDefaults: true,
    });
    return {
      firstWindow: async () => {
        const [context] = browser.contexts();
        return (
          context.pages()[0] ??
          context.waitForEvent("page", { timeout: 30_000 })
        );
      },
      close,
    };
  } catch (error) {
    await stopProcessTree().catch((closeError) => console.error(closeError));
    throw error;
  }
};

const exportFixtures = [
  ["bw", "B&W", "wright-patent-scan.png"],
  ["color", "Color", "color-bicycle.png"],
  ["centerline", "Centerline", "wright-patent-scan.png"],
];
const exportFormats = [
  ["svg", /^Download SVG$/],
  ["eps", /^EPS$/],
  ["dxf", /^DXF$/],
  ["json", /^JSON Paths$/],
];

const browserExports = async (browser, origin, mode, label, fixture) => {
  const page = await browser.newPage();
  try {
    await page.goto(origin);
    expect(await page.evaluate(() => Boolean(window.electronAPI))).toBe(false);
    await page.getByRole("button", { name: "Open settings panel" }).click();
    await page.getByRole("radio", { name: label }).click();
    await page.getByRole("button", { name: "Close settings panel" }).click();
    await page
      .locator('input[type="file"]')
      .setInputFiles(path.resolve("tests/fixtures/review", fixture));
    await expect(page.getByText("Conversion complete!")).toBeVisible({
      timeout: 60_000,
    });
    const outputs = {};
    for (const [extension, name] of exportFormats) {
      if (extension !== "svg")
        await page.getByRole("button", { name: "More export formats" }).click();
      const action = page.getByRole("button", { name });
      await expect(action).toBeVisible();
      const [download] = await Promise.all([
        page.waitForEvent("download"),
        action.click(),
      ]);
      expect(path.extname(download.suggestedFilename())).toBe(`.${extension}`);
      outputs[extension] = await readFile(await download.path());
    }
    expect(outputs.svg.toString()).toMatch(/<svg[\s\S]*<path/);
    expect(outputs.eps.toString()).toMatch(/^%!PS-Adobe-[\s\S]*moveto/);
    expect(outputs.dxf.toString()).toMatch(/\nENTITIES\n[\s\S]*\nPOLYLINE\n/);
    const document = JSON.parse(outputs.json.toString());
    expect(document.mode).toBe(mode);
    expect(document.shapes.some((shape) => shape.subpaths.length > 0)).toBe(
      true,
    );
    return outputs;
  } finally {
    await page.close();
  }
};

const chooseDirectory = async (directory, title) => {
  if (process.env.SVGX_GTK_PICKER !== "1") {
    console.log(`Select the real directory in the native picker: ${directory}`);
    return;
  }
  const run = (...args) => execute("xdotool", args, { timeout: 20_000 });
  const { stdout } = await run(
    "search",
    "--sync",
    "--onlyvisible",
    "--name",
    `^${title}$`,
  );
  const dialog = stdout.trim().split(/\s+/)[0];
  await run("windowfocus", "--sync", dialog, "key", "ctrl+l");
  await delay(200);
  await run("key", "ctrl+a");
  await run("type", "--clearmodifiers", "--delay", "10", `${directory}/`);
  // Open commits the folder typed into GTK's location field.
  await run("key", "--clearmodifiers", "alt+o");
};

const packageRoot = process.env.SVGX_PACKAGE_ROOT || "release";
const expectedVersion = JSON.parse(
  await readFile(new URL("../package.json", import.meta.url), "utf8"),
).version;
const candidates =
  process.platform === "win32"
    ? [`${packageRoot}/win-unpacked/SVG-X.exe`]
    : process.platform === "darwin"
      ? [
          `${packageRoot}/mac-arm64/SVG-X.app/Contents/MacOS/SVG-X`,
          `${packageRoot}/mac/SVG-X.app/Contents/MacOS/SVG-X`,
        ]
      : [`${packageRoot}/linux-unpacked/svg-x`];
let executablePath;
for (const candidate of process.env.SVGX_PACKAGE_EXE
  ? [process.env.SVGX_PACKAGE_EXE]
  : candidates) {
  try {
    await access(candidate);
    executablePath = path.resolve(candidate);
    break;
  } catch {
    // Try the next platform-specific builder output.
  }
}
if (!executablePath)
  throw new Error(
    `Packaged executable not found: ${process.env.SVGX_PACKAGE_EXE || candidates.join(", ")}`,
  );
console.log(`Testing packaged executable: ${executablePath}`);

const testStartupShutdown = async () => {
  const port = await availablePort();
  const profile = await mkdtemp(path.join(os.tmpdir(), "svgx-startup-quit-"));
  const child = spawn(
    executablePath,
    ["--no-sandbox", `--user-data-dir=${profile}`],
    {
      env: { ...process.env, SVGX_PORT: port, SVGX_LAN: "0" },
      stdio: ["ignore", "ignore", "pipe"],
    },
  );
  let stderr = "";
  child.stderr.setEncoding("utf8").on("data", (chunk) => {
    stderr = (stderr + chunk).slice(-4096);
  });
  const exited = once(child, "exit");
  try {
    await expect
      .poll(
        async () => {
          if (child.exitCode !== null || child.signalCode !== null)
            return false;
          try {
            const response = await fetch(
              `http://127.0.0.1:${port}/api/health`,
              {
                signal: AbortSignal.timeout(250),
              },
            );
            return response.ok && (await response.json()).ok;
          } catch {
            return false;
          }
        },
        { intervals: [5], timeout: 10_000 },
      )
      .toBe(true);
    child.kill("SIGTERM");
    const result = await Promise.race([
      exited,
      delay(5_000, null, { ref: false }),
    ]);
    expect(result, stderr).toEqual([0, null]);
    console.log("Packaged Electron handled SIGTERM during startup.");
  } finally {
    if (child.exitCode === null && child.signalCode === null)
      child.kill("SIGKILL");
    await exited.catch(() => {});
    await rm(profile, { recursive: true, force: true });
  }
};

if (process.platform === "linux" && !executablePath.endsWith(".AppImage"))
  await testStartupShutdown();

const port = await availablePort();
const lanEnabled = process.env.SVGX_TEST_LAN === "1";
const userDataDir = await mkdtemp(path.join(os.tmpdir(), "svg-x-e2e-"));
const nativeBatch = async (window) => {
  const input = path.join(userDataDir, "batch-input");
  const output = path.join(userDataDir, "batch-output");
  await Promise.all([mkdir(input), mkdir(output)]);
  const names = [
    "art.png",
    "art!.png",
    ...Array.from({ length: 30 }, (_, index) => `artwork-${index}.png`),
  ];
  const formats = ["avif", "bmp", "gif", "jpg", "tiff", "webp"];
  for (const format of formats) names.push(`mixed.${format}`);
  await Promise.all(
    names.map((name) =>
      copyFile(
        name.startsWith("mixed.")
          ? `tests/fixtures/formats/artwork${path.extname(name)}`
          : "tests/fixtures/review/color-bicycle.png",
        path.join(input, name),
      ),
    ),
  );
  const brokenName = "000-broken.png";
  const brokenPath = path.join(input, brokenName);
  await writeFile(brokenPath, Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  const original =
    '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>';
  await writeFile(path.join(output, "art.svg"), original);
  const batch = window.getByRole("dialog", {
    name: "Batch conversion",
    exact: true,
  });
  const outputFormat = batch.getByRole("combobox", { name: "Output format" });
  await expect(outputFormat).toHaveValue("svg");
  await batch
    .getByRole("button", { name: "Select Input Directory" })
    .evaluate((button) => button.click());
  await chooseDirectory(input, "Select Input Directory Containing Images");
  const pickerTimeout = process.env.SVGX_GTK_PICKER === "1" ? 20_000 : 180_000;
  await expect(batch.getByTitle(input, { exact: true })).toBeVisible({
    timeout: pickerTimeout,
  });
  await batch
    .getByRole("button", { name: "Select Output Directory" })
    .evaluate((button) => button.click());
  await chooseDirectory(output, "Select Output Directory");
  await expect(batch.getByTitle(output, { exact: true })).toBeVisible({
    timeout: pickerTimeout,
  });
  const start = async (name) => {
    await batch.getByRole("button", { name }).click();
    await window
      .getByRole("dialog", { name: "Confirm batch conversion" })
      .getByRole("button", { name: "Continue" })
      .click();
  };
  const skipFailed = batch.getByRole("checkbox", { name: "Skip failed files" });
  await skipFailed.uncheck();
  await start("Start Batch Processing");
  await expect(
    batch.getByRole("button", { name: "Resume Pending Files" }),
  ).toBeEnabled({
    timeout: 60_000,
  });
  expect(await readdir(output)).toEqual(["art.svg"]);
  await skipFailed.check();

  const started = performance.now();
  await start("Resume Pending Files");
  await expect(batch.getByText("Done", { exact: true }).first()).toBeVisible({
    timeout: 60_000,
  });
  const cancelling = performance.now();
  await batch.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(
    batch.getByRole("button", { name: "Resume Pending Files" }),
  ).toBeVisible({ timeout: 60_000 });
  const cancelMs = performance.now() - cancelling;
  const paused = await readdir(output);
  expect(paused.length).toBeGreaterThan(1);
  expect(paused.length).toBeLessThan(names.length + 1);
  expect(paused.every((name) => name.endsWith(".svg"))).toBe(true);
  const preserved = await Promise.all(
    paused.map(async (name) => [
      name,
      await readFile(path.join(output, name), "utf8"),
    ]),
  );
  await start("Resume Pending Files");
  await expect(batch.getByText(/Remaining:\s*0/)).toBeVisible({
    timeout: 60_000,
  });
  await expect(
    batch.getByRole("button", { name: "Start Batch Processing" }),
  ).toBeEnabled();
  const queueMs = performance.now() - started;
  const files = await readdir(output);
  expect(files).toHaveLength(names.length + 1);
  expect(files).toEqual(
    expect.arrayContaining(["art.svg", "art-1.svg", "art-2.svg"]),
  );
  expect(files.every((name) => name.endsWith(".svg"))).toBe(true);
  expect(files).not.toContain("000-broken.svg");
  expect(await readFile(path.join(output, "art.svg"), "utf8")).toBe(original);
  for (const [name, saved] of preserved)
    expect(await readFile(path.join(output, name), "utf8")).toBe(saved);
  for (const name of files.filter((name) => name !== "art.svg"))
    expect(await readFile(path.join(output, name), "utf8")).toMatch(
      /<svg[\s\S]*<path/,
    );
  const completed = await Promise.all(
    files.map(async (name) => [
      name,
      await readFile(path.join(output, name), "utf8"),
    ]),
  );
  const retry = batch.getByRole("button", {
    name: "Retry Failed (1)",
    exact: true,
  });
  await expect(retry).toBeVisible();
  await expect(outputFormat).toBeDisabled();
  const saveReport = batch.getByRole("button", { name: "Save Failure Report" });
  await saveReport.click();
  const reportName = "svg-x-batch-failures.json";
  await expect(
    batch.getByText(`Saved ${reportName}`, { exact: true }),
  ).toBeVisible();
  const report = await readFile(path.join(output, reportName), "utf8");
  expect(JSON.parse(report)).toEqual({
    version: 1,
    outputFormat: "svg",
    failures: [
      { fileName: brokenName, error: expect.any(String), retryCount: 0 },
    ],
  });
  await saveReport.click();
  await expect(
    batch.getByText("Saved svg-x-batch-failures-1.json", { exact: true }),
  ).toBeVisible();
  expect(
    await readFile(path.join(output, "svg-x-batch-failures-1.json"), "utf8"),
  ).toBe(report);
  await copyFile("tests/fixtures/review/color-bicycle.png", brokenPath);
  const retryStarted = performance.now();
  await retry.click();
  await expect(
    batch.getByRole("button", { name: "Start Batch Processing" }),
  ).toBeEnabled({ timeout: 60_000 });
  const retryMs = performance.now() - retryStarted;
  expect(await readFile(path.join(output, "000-broken.svg"), "utf8")).toMatch(
    /<svg[\s\S]*<path/,
  );
  expect(await readdir(output)).toHaveLength(names.length + 4);
  for (const [name, saved] of completed)
    expect(await readFile(path.join(output, name), "utf8")).toBe(saved);
  await expect(retry).toHaveCount(0);
  await expect(saveReport).toHaveCount(0);
  expect(await readFile(path.join(output, reportName), "utf8")).toBe(report);
  console.log(
    `Native batch passed: ${paused.length - 1} complete at cancellation, ${names.length} after resume, one repaired retry; queue ${queueMs.toFixed(0)} ms, cancel drain ${cancelMs.toFixed(0)} ms, retry ${retryMs.toFixed(0)} ms.`,
  );

  const formatInput = path.join(userDataDir, "format-input");
  await mkdir(formatInput);
  await copyFile(
    "tests/fixtures/formats/artwork.jpg",
    path.join(formatInput, "sample.jpg"),
  );
  await batch
    .getByRole("button", { name: "Select Input Directory" })
    .evaluate((button) => button.click());
  await chooseDirectory(
    formatInput,
    "Select Input Directory Containing Images",
  );
  await expect(batch.getByTitle(formatInput, { exact: true })).toBeVisible({
    timeout: pickerTimeout,
  });
  await writeFile(path.join(output, "sample.dxf"), "preserve me");
  for (const [format, name] of [
    ["eps", "sample.eps"],
    ["dxf", "sample-1.dxf"],
    ["json", "sample.json"],
  ]) {
    await outputFormat.selectOption(format);
    await start("Start Batch Processing");
    await expect(batch.getByTitle(name, { exact: true })).toBeVisible({
      timeout: 60_000,
    });
    await expect(outputFormat).toBeEnabled();
    const content = await readFile(path.join(output, name), "utf8");
    if (format === "eps") expect(content).toMatch(/^%!PS-Adobe-[\s\S]*moveto/);
    else if (format === "dxf")
      expect(content).toMatch(/\nENTITIES\n[\s\S]*\nPOLYLINE\n/);
    else
      expect(JSON.parse(content)).toMatchObject({
        mode: "color",
        shapes: expect.arrayContaining([
          expect.objectContaining({
            subpaths: expect.arrayContaining([
              expect.objectContaining({
                commands: expect.any(Array),
              }),
            ]),
          }),
        ]),
      });
  }
  expect(await readFile(path.join(output, "sample.dxf"), "utf8")).toBe(
    "preserve me",
  );
  console.log("Native EPS, DXF, JSON and failure report exports passed.");
};
const launchArgs = [`--user-data-dir=${userDataDir}`];
if (process.platform === "linux") launchArgs.push("--no-sandbox");
if (process.env.SVGX_GTK_PICKER === "1")
  launchArgs.push("--gtk-version=3", "--xdg-portal-required-version=999");
const launchOptions = {
  executablePath,
  env: { ...process.env, SVGX_PORT: port, SVGX_LAN: lanEnabled ? "1" : "0" },
  args: launchArgs,
  timeout: 60_000,
};
const testDuplicateProfile = async () => {
  const secondPort = await availablePort();
  const child = spawn(launchOptions.executablePath, launchOptions.args, {
    env: { ...launchOptions.env, SVGX_PORT: secondPort },
    stdio: "ignore",
  });
  const exited = once(child, "exit");
  try {
    const result = await Promise.race([
      exited,
      delay(35_000, null, { ref: false }),
    ]);
    expect(
      result,
      "A duplicate launch should hand off to the original window",
    ).toEqual([0, null]);
    expect(
      await fetch(`http://127.0.0.1:${port}/api/health`).then((response) =>
        response.json(),
      ),
    ).toMatchObject({ ok: true });
    console.log(
      "Duplicate profile launch exited and the original app stayed healthy.",
    );
  } finally {
    if (child.pid && child.exitCode === null && child.signalCode === null) {
      if (process.platform === "win32") {
        await execute("taskkill", ["/pid", String(child.pid), "/t", "/f"], {
          timeout: 10_000,
        });
      } else {
        child.kill("SIGTERM");
        const stopped = await Promise.race([
          exited,
          delay(5_000, null, { ref: false }),
        ]);
        if (!stopped) child.kill("SIGKILL");
      }
    }
    await exited;
  }
};

let application;
let failed = false;
try {
  application =
    process.platform === "win32" && process.env.SVGX_TEST_PORTABLE === "1"
      ? await launchPortable(launchOptions, userDataDir)
      : await electron.launch(launchOptions);
  const window = await application.firstWindow();
  await window.waitForLoadState("domcontentloaded");
  if ((await window.title()) !== "SVG-X - Image to SVG Converter")
    throw new Error(`Unexpected packaged title: ${await window.title()}`);
  const desktopVersion = await window.evaluate(() =>
    window.electronAPI?.getAppVersion?.(),
  );
  if (desktopVersion !== expectedVersion)
    throw new Error(
      `Expected packaged version ${expectedVersion}, received ${String(desktopVersion)}`,
    );
  if (!executablePath.endsWith(".AppImage")) await testDuplicateProfile();
  const healthResponse = await fetch(`http://127.0.0.1:${port}/api/health`);
  const requiredHeaders = [
    "content-security-policy",
    "cross-origin-opener-policy",
    "cross-origin-resource-policy",
    "permissions-policy",
    "referrer-policy",
    "x-content-type-options",
  ];
  for (const header of requiredHeaders)
    if (!healthResponse.headers.get(header))
      throw new Error(`Packaged server omitted security header: ${header}`);
  const health = await healthResponse.json();
  if (health.ok !== true || health.lanEnabled !== lanEnabled)
    throw new Error(
      `Invalid packaged health response: ${JSON.stringify(health)}`,
    );
  const networkInfo = await fetch(
    `http://127.0.0.1:${port}/api/network-info`,
  ).then((response) => response.json());
  if (
    networkInfo.lanEnabled !== lanEnabled ||
    (!lanEnabled && networkInfo.networkUrls.length !== 0)
  )
    throw new Error(
      `LAN was advertised without opt-in: ${JSON.stringify(networkInfo)}`,
    );
  if (lanEnabled) {
    const actualAddresses = new Set(
      Object.values(os.networkInterfaces()).flatMap((entries) =>
        (entries ?? [])
          .filter((entry) => !entry.internal)
          .map((entry) => entry.address),
      ),
    );
    const advertised = networkInfo.networkUrls.map((url) => new URL(url));
    for (const origin of advertised)
      expect(origin.hostname).not.toMatch(/^\[fe[89ab][\da-f]:/i);
    let reachable;
    for (const origin of advertised) {
      try {
        if (!actualAddresses.has(origin.hostname.replace(/^\[|\]$/g, "")))
          continue;
        const info = await fetch(new URL("/api/network-info", origin), {
          signal: AbortSignal.timeout(2500),
        });
        const home = await fetch(origin, { signal: AbortSignal.timeout(2500) });
        const asset = (await home.text()).match(
          /<script[^>]+src="([^"]+)"/,
        )?.[1];
        if (!info.ok || !(await info.json()).lanEnabled || !home.ok || !asset)
          continue;
        const js = await fetch(new URL(asset, origin), {
          signal: AbortSignal.timeout(2500),
        });
        if (!js.ok) continue;
        await js.arrayBuffer();
        reachable = origin.href;
        break;
      } catch {
        // Some advertised adapters, for example VPNs, can block local probes.
      }
    }
    if (!reachable)
      throw new Error(
        "LAN listener was unreachable through every advertised non-loopback address",
      );
    const browser = await chromium.launch();
    try {
      const loopback = `http://127.0.0.1:${port}`;
      for (const [mode, label, fixture] of exportFixtures) {
        const reference = await browserExports(
          browser,
          loopback,
          mode,
          label,
          fixture,
        );
        const lan = await browserExports(
          browser,
          reachable,
          mode,
          label,
          fixture,
        );
        for (const [extension, bytes] of Object.entries(reference)) {
          expect(
            lan[extension].equals(bytes),
            `${mode} ${extension} parity`,
          ).toBe(true);
          console.log(
            `${mode} ${extension} SHA-256 ${createHash("sha256").update(bytes).digest("hex")}`,
          );
        }
      }
    } finally {
      await browser.close();
    }
    console.log(
      `Same-host LAN (${reachable}) and loopback matched all 12 exports without desktop IPC`,
    );
  }

  await window.getByRole("button", { name: "Open settings panel" }).click();
  await window.getByRole("radio", { name: /Color/ }).click();
  await window.getByRole("button", { name: "Close settings panel" }).click();
  const batchTrigger = window.getByRole("button", {
    name: "Open batch conversion",
  });
  await batchTrigger.focus();
  await batchTrigger.evaluate((button) => button.click());
  await window
    .getByRole("dialog", { name: "Batch conversion" })
    .waitFor({ state: "visible" });
  if (process.env.SVGX_NATIVE_BATCH === "1" && !application.evaluate) {
    await nativeBatch(window);
  } else if (process.env.SVGX_NATIVE_BATCH === "1") {
    let sampling = true;
    let peakWorkingSet = 0;
    let samples = 0;
    let sampleError;
    const sampleMemory = async () => {
      while (sampling) {
        try {
          const workingSet = await application.evaluate(({ app }) =>
            app
              .getAppMetrics()
              .reduce((total, { memory }) => total + memory.workingSetSize, 0),
          );
          peakWorkingSet = Math.max(peakWorkingSet, workingSet);
          samples += 1;
        } catch (error) {
          sampleError = error;
          break;
        }
        await delay(250);
      }
    };
    const measurements = sampleMemory();
    try {
      await nativeBatch(window);
    } catch (error) {
      console.error(
        await window
          .getByRole("dialog", { name: "Batch conversion" })
          .innerText({ timeout: 2000 })
          .catch(() => ""),
      );
      throw error;
    } finally {
      sampling = false;
      await measurements;
    }
    if (sampleError) throw sampleError;
    expect(peakWorkingSet).toBeGreaterThan(0);
    console.log(
      `Native batch peak sampled aggregate working set: ${(peakWorkingSet / 1024).toFixed(1)} MiB (${samples} samples).`,
    );
  }
  await window.getByRole("button", { name: "Close batch conversion" }).click();
  await expect(
    window.getByRole("dialog", { name: "Batch conversion" }),
  ).toBeHidden();
  await window
    .locator('input[type="file"]')
    .setInputFiles(path.resolve("tests/fixtures/review/color-bicycle.png"));
  await window
    .getByText(/Conversion complete!|Conversion failed — see error above/)
    .waitFor({ timeout: 60_000 });
  if (
    await window
      .getByText("Conversion failed — see error above")
      .isVisible()
      .catch(() => false)
  ) {
    const errorText = await window.locator("body").innerText();
    throw new Error(`Packaged conversion failed:\n${errorText}`);
  }
  const preview = window.getByRole("img", { name: "Converted SVG preview" });
  await expect(preview).toBeVisible();
  const svg = await preview.evaluate(async (image) => {
    await image.decode();
    return (await fetch(image.currentSrc)).text();
  });
  expect(svg).toContain('fill-rule="evenodd"');
} catch (error) {
  failed = true;
  throw error;
} finally {
  try {
    await application?.close();
  } catch (error) {
    if (!failed) throw error;
    console.error(error);
  } finally {
    await rm(userDataDir, {
      recursive: true,
      force: true,
      maxRetries: 10,
    }).catch((error) => {
      if (!failed) throw error;
      console.error(error);
    });
  }
}

console.log(`Packaged SVG-X smoke passed on ${process.platform}`);
