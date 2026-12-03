import { _electron as electron, expect } from "@playwright/test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

const root = process.cwd();
const temp = await mkdtemp(path.join(tmpdir(), "svgx-lan-client-"));
const executable = process.env.SVGX_NATIVE_EXECUTABLE || "experiments/native-prototype/build/svgx-native-prototype";
const server = spawn(path.resolve(executable), ["--serve-test"], { stdio: ["ignore", "pipe", "pipe"] });
let app;
try {
  const [chunk] = await once(server.stdout, "data");
  const port = Number(chunk.toString().trim());
  if (!port) throw new Error("No LAN test port");
  const main = path.join(temp, "main.cjs");
  await writeFile(main, `const {app,BrowserWindow}=require('electron'); app.whenReady().then(()=>{const w=new BrowserWindow({show:false,webPreferences:{nodeIntegration:false,contextIsolation:true}});w.loadURL('http://127.0.0.1:${port}/');});`);
  app = await electron.launch({ args: [main, "--no-sandbox"], cwd: root, env: { ...process.env } });
  const window = await app.firstWindow();
  await window.getByRole("button", { name: "Color", exact: true }).click();
  await window.locator('input[type="file"]').setInputFiles(path.resolve("tests/fixtures/formats/artwork.jpg"));
  await expect(window.getByText("Conversion complete!")).toBeVisible({timeout: 60_000});
  const svg = await window.getByRole("img", {name:"Converted SVG preview"}).evaluate(async image => (await fetch(image.currentSrc)).text());
  if (!svg.includes("<path")) throw new Error("LAN client did not produce SVG paths");
  console.log("LAN browser client loaded and converted an image.");
} finally {
  await app?.close();
  server.kill("SIGTERM");
  await rm(temp, { recursive: true, force: true });
}
