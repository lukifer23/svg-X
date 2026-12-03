import { invoke, isTauri } from "@tauri-apps/api/core";
import type { ExportFormat } from "../core/vectorDocument";

export interface SaveExportRequest {
  defaultName: string;
  format: ExportFormat;
  content: string;
}

export const desktopHost = {
  async getVersion(): Promise<string | null> {
    if (isTauri()) return invoke<string>("app_version");
    return (await window.electronAPI?.getAppVersion?.()) ?? null;
  },
  canSave(): boolean {
    return isTauri() || !!window.electronAPI?.saveExport;
  },
  saveExport(request: SaveExportRequest): Promise<{ success: true } | null> {
    if (isTauri()) return invoke("save_export", { ...request });
    if (window.electronAPI) return window.electronAPI.saveExport(request);
    return Promise.reject(new Error("Native save is unavailable"));
  },
};
