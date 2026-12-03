import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import electron from "electron";

const port = Number(process.env.SVGX_PORT || process.env.PORT || 3001);
if (!Number.isInteger(port) || port < 1 || port >= 65535) {
  throw new Error(
    "SVGX_PORT must be an integer from 1 to 65534 in desktop development",
  );
}

async function checkLinuxSandboxIpc() {
  if (process.platform !== "linux") return;
  const directory = await mkdtemp(join(tmpdir(), "svgx-ipc-"));
  const path = join(directory, "socket");
  const server = net.createServer((socket) => socket.resume());
  try {
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(path, resolve);
    });
    await new Promise((resolve, reject) => {
      const client = net.createConnection(path);
      client.once("connect", () => client.end());
      client.once("error", reject);
      client.once("close", (hadError) => {
        if (!hadError) resolve();
      });
      client.setTimeout(3000, () => {
        client.destroy(new Error("Local IPC shutdown timed out"));
      });
    });
  } catch (error) {
    throw new Error(
      `Electron needs local Unix socket IPC to initialize its Linux sandbox. Run SVG-X in a desktop environment that permits it (${error.message}).`,
      { cause: error },
    );
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  }
}

function start(command, args, env) {
  // Keep terminal group signals away from Chromium's helper processes.
  // The launcher forwards shutdown to the browser parent.
  const child = spawn(command, args, {
    env,
    stdio: "inherit",
    detached: process.platform !== "win32",
  });
  const finished = new Promise((resolve) => {
    child.once("error", (error) => resolve({ error }));
    child.once("exit", (code, signal) => resolve({ code, signal }));
  });
  return { child, finished };
}

async function waitForVite(signal) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    signal.throwIfAborted();
    const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(1000)]);
    try {
      const response = await fetch(`http://127.0.0.1:${port}/`, {
        signal: requestSignal,
      });
      await response.body?.cancel();
      if (response.ok) return;
    } catch {
      signal.throwIfAborted();
    }
    await delay(100, undefined, { signal });
  }
  throw new Error(`Vite did not become ready on port ${port}`);
}

function unexpectedExit(name, { code, signal, error }) {
  return error ?? new Error(`${name} exited with ${signal ?? code}`);
}

async function main() {
  await checkLinuxSandboxIpc();
  const env = { ...process.env, SVGX_PORT: String(port) };
  const vite = start(
    process.execPath,
    ["node_modules/vite/bin/vite.js", "--strictPort"],
    {
      ...env,
      VITE_SVGX_DESKTOP_DEV: "1",
    },
  );
  const shutdown = new AbortController();
  let requestedSignal;
  let browser;
  const stop = (signal) => {
    requestedSignal ??= signal;
    shutdown.abort();
    browser?.child.kill(signal);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  try {
    await Promise.race([
      waitForVite(shutdown.signal),
      vite.finished.then((result) => {
        throw unexpectedExit("Vite", result);
      }),
    ]);
    browser = start(electron, [".", ...process.argv.slice(2)], env);
    const first = await Promise.race([
      browser.finished.then((result) => ({ name: "Electron", result })),
      vite.finished.then((result) => ({ name: "Vite", result })),
    ]);
    if (
      !requestedSignal &&
      (first.name === "Vite" || first.result.code !== 0)
    ) {
      throw unexpectedExit(first.name, first.result);
    }
  } catch (error) {
    if (!requestedSignal) throw error;
  } finally {
    shutdown.abort();
    if (browser) {
      browser.child.kill();
      await browser.finished;
    }
    vite.child.kill();
    await vite.finished;
    process.removeListener("SIGINT", stop);
    process.removeListener("SIGTERM", stop);
  }
}

try {
  await main();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
