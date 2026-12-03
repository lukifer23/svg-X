import { createRequire } from "node:module";
import path from "node:path";
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { channel } from "node:diagnostics_channel";
import { unlinkSync, symlinkSync } from "node:fs";
import { describe, expect, test } from "vitest";

const require = createRequire(import.meta.url);
const security = require("../../desktop/security.cjs") as {
  isAllowedNavigation: (candidate: string, origins: Set<string>) => boolean;
  isSafeExternalUrl: (candidate: string) => boolean;
  safeChild: (root: string, name: string) => string;
  validateText: (content: unknown, maximumBytes: number) => void;
  readBatchFile: (
    root: string,
    name: string,
    maximumBytes: number,
  ) => Promise<Buffer>;
};

describe("desktop trust boundaries", () => {
  const origins = new Set(["http://localhost:3001"]);

  test("allows only the exact configured origin", () => {
    expect(
      security.isAllowedNavigation("http://localhost:3001/settings", origins),
    ).toBe(true);
    for (const hostile of [
      "http://localhost:3001@evil.example/",
      "http://localhost:3001.evil.example/",
      "https://localhost:3001/",
      "javascript:alert(1)",
      "not a URL",
    ]) {
      expect(security.isAllowedNavigation(hostile, origins)).toBe(false);
    }
  });

  test("opens only credential-free HTTPS links outside the app", () => {
    expect(security.isSafeExternalUrl("https://example.com/docs")).toBe(true);
    expect(security.isSafeExternalUrl("http://example.com/docs")).toBe(false);
    expect(security.isSafeExternalUrl("https://user:pass@example.com")).toBe(
      false,
    );
    expect(security.isSafeExternalUrl("file:///etc/passwd")).toBe(false);
    expect(security.isSafeExternalUrl("not a url")).toBe(false);
  });

  test("keeps child names inside the granted root", () => {
    const root = path.resolve("fixtures", "output");
    expect(security.safeChild(root, "drawing.svg")).toBe(
      path.join(root, "drawing.svg"),
    );
    for (const hostile of ["../secret.svg", "folder/secret.svg", "a\0.svg"])
      expect(() => security.safeChild(root, hostile)).toThrow();
  });

  test("enforces output type and encoded byte limits", () => {
    expect(() => security.validateText("é", 2)).not.toThrow();
    expect(() => security.validateText("é", 1)).toThrow(/limit/);
    expect(() => security.validateText(new Uint8Array(), 10)).toThrow(/limit/);
  });

  test("reads only bounded regular files and rejects symlinks", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "svgx-secure-read-"));
    try {
      await writeFile(path.join(root, "image.png"), "12345");
      expect(
        (await security.readBatchFile(root, "image.png", 5)).toString(),
      ).toBe("12345");
      await expect(
        security.readBatchFile(root, "image.png", 4),
      ).rejects.toThrow(/limit/);
      if (process.platform !== "win32") {
        await symlink("image.png", path.join(root, "link.png"));
        await expect(
          security.readBatchFile(root, "link.png", 10),
        ).rejects.toThrow();
        const checkpoint = channel("svg-x:batch:input-checked");
        const swap = () => {
          unlinkSync(path.join(root, "image.png"));
          symlinkSync("/etc/passwd", path.join(root, "image.png"));
        };
        checkpoint.subscribe(swap);
        try {
          await expect(
            security.readBatchFile(root, "image.png", 10),
          ).rejects.toThrow();
        } finally {
          checkpoint.unsubscribe(swap);
        }
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
