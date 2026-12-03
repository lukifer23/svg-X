import { beforeEach, expect, test, vi } from "vitest";

const tauri = vi.hoisted(() => ({ active: false, invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => tauri.active,
  invoke: tauri.invoke,
}));

import { desktopHost } from "./desktop";

beforeEach(() => {
  tauri.active = false;
  tauri.invoke.mockReset();
  vi.stubGlobal("window", {});
});

test("routes version and save through the selected desktop host", async () => {
  const request = {
    defaultName: "image.svg",
    format: "svg" as const,
    content: "svg",
  };
  expect(desktopHost.canSave()).toBe(false);
  expect(await desktopHost.getVersion()).toBeNull();
  const saveExport = vi.fn().mockResolvedValue({ success: true });
  vi.stubGlobal("window", {
    electronAPI: { saveExport, getAppVersion: async () => "1" },
  });
  expect(await desktopHost.getVersion()).toBe("1");
  await desktopHost.saveExport(request);
  expect(saveExport).toHaveBeenCalledWith(request);
  tauri.active = true;
  tauri.invoke.mockResolvedValue({ success: true });
  await desktopHost.saveExport(request);
  expect(tauri.invoke).toHaveBeenCalledWith("save_export", request);
});
