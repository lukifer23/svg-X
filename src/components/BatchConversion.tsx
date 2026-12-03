import React, { memo, useState, useEffect, useRef, useCallback } from "react";
import {
  FolderInput,
  FolderOutput,
  Play,
  Square,
  X,
  RotateCw,
  Loader2,
  CheckCircle2,
  AlertCircle,
  ImageIcon,
  FolderOpen,
  Settings,
  Clock,
  SkipForward,
} from "lucide-react";
import {
  TracingParams,
  getOptimizedFilename,
  processImageBatch,
} from "../utils/imageProcessor";
import type { ExportFormat } from "../core/vectorDocument";
import ModalFrame from "./ModalFrame";

interface BatchConversionProps {
  potraceParams: TracingParams;
  onClose: () => void;
}

interface ProcessingItem {
  fileId: string;
  fileName: string;
  status: "pending" | "processing" | "completed" | "failed";
  error?: string;
  outputName?: string;
  retryCount: number;
}

const outputFormats: readonly ExportFormat[] = ["svg", "eps", "dxf", "json"];

interface ResizeOptions {
  enabled: boolean;
  width: number;
  height: number;
  maintainAspectRatio: boolean;
}

interface DirectoryGrant {
  grantId: string;
  displayPath: string;
}

const ConfirmDialog: React.FC<{
  message: string;
  onConfirm: () => void;
  onCancel: () => void;
}> = ({ message, onConfirm, onCancel }) => (
  <ModalFrame
    label="Confirm batch conversion"
    onClose={onCancel}
    overlayClassName="!z-[60]"
    panelClassName="bg-white rounded-lg shadow-xl max-w-sm w-full p-5"
  >
    <p className="text-sm text-gray-700 mb-4 whitespace-pre-wrap">{message}</p>
    <div className="flex justify-end gap-2">
      <button
        onClick={onCancel}
        className="px-3 py-1.5 text-sm bg-gray-100 hover:bg-gray-200 rounded transition-colors"
      >
        Cancel
      </button>
      <button
        onClick={onConfirm}
        className="px-3 py-1.5 text-sm bg-blue-600 hover:bg-blue-700 text-white rounded transition-colors"
      >
        Continue
      </button>
    </div>
  </ModalFrame>
);

function formatDuration(ms: number): string {
  if (ms < 60000) return `${Math.round(ms / 1000)}s`;
  const m = Math.floor(ms / 60000);
  const s = Math.round((ms % 60000) / 1000);
  return `${m}m ${s}s`;
}

const BatchItemRow = memo(function BatchItemRow({
  item,
}: {
  item: ProcessingItem;
}) {
  return (
    <div
      className={`flex justify-between items-center px-3 py-2 text-sm ${
        item.status === "processing"
          ? "bg-blue-50"
          : "bg-white hover:bg-gray-50"
      }`}
    >
      <div className="truncate max-w-xs text-gray-700" title={item.fileName}>
        {item.fileName}
        {item.retryCount > 0 && (
          <span className="ml-1 text-xs text-gray-400">
            (retry {item.retryCount})
          </span>
        )}
        {item.outputName && (
          <span
            className="block truncate text-xs text-gray-600"
            title={item.outputName}
          >
            {item.outputName}
          </span>
        )}
      </div>
      <div className="flex items-center gap-1 shrink-0 ml-2">
        {item.status === "pending" && (
          <span className="text-gray-400 text-xs">Pending</span>
        )}
        {item.status === "processing" && (
          <span className="flex items-center text-blue-600 text-xs gap-1">
            <Loader2 className="w-3.5 h-3.5 animate-spin" /> Processing
          </span>
        )}
        {item.status === "completed" && (
          <span className="flex items-center text-green-700 text-xs gap-1">
            <CheckCircle2 className="w-3.5 h-3.5" /> Done
          </span>
        )}
        {item.status === "failed" && (
          <span
            className="flex items-center text-red-600 text-xs gap-1 cursor-help"
            title={item.error}
          >
            <AlertCircle className="w-3.5 h-3.5" />
            <span>Failed</span>
            {item.error && (
              <span className="hidden sm:inline text-red-400 truncate max-w-[120px]">
                : {item.error}
              </span>
            )}
          </span>
        )}
      </div>
    </div>
  );
});

const BatchConversion: React.FC<BatchConversionProps> = ({
  potraceParams,
  onClose,
}) => {
  const [inputDirectory, setInputDirectory] = useState<DirectoryGrant | null>(
    null,
  );
  const [outputDirectory, setOutputDirectory] = useState<DirectoryGrant | null>(
    null,
  );
  const [phase, setPhase] = useState<"idle" | "processing" | "cancelling">(
    "idle",
  );
  const isProcessing = phase !== "idle";
  const isCancelling = phase === "cancelling";
  const [isSelectingInput, setIsSelectingInput] = useState(false);
  const [outputFormat, setOutputFormat] = useState<ExportFormat>("svg");
  const [isSavingReport, setIsSavingReport] = useState(false);
  const [savedReport, setSavedReport] = useState<string | null>(null);
  const [processingItems, setProcessingItems] = useState<ProcessingItem[]>([]);
  const isElectronEnvironment = !!window.electronAPI;
  const [errorMessage, setErrorMessage] = useState<string | null>(() =>
    window.electronAPI
      ? null
      : "Batch conversion requires the Electron app. Please run SVG-X as a desktop application.",
  );
  const [confirm, setConfirm] = useState<{
    message: string;
    resolve: (v: boolean) => void;
  } | null>(null);
  const [resizeOptions, setResizeOptions] = useState<ResizeOptions>({
    enabled: false,
    width: 512,
    height: 512,
    maintainAspectRatio: true,
  });
  const [showResizeSettings, setShowResizeSettings] = useState(false);
  const [skipFailed, setSkipFailed] = useState(true);
  const [autoOpenOutput, setAutoOpenOutput] = useState(false);
  // ETA tracking
  const [avgMsPerFile, setAvgMsPerFile] = useState<number | null>(null);
  const [concurrency, setConcurrency] = useState(1);

  const resizeOptionsRef = useRef<ResizeOptions>(resizeOptions);
  const isCancelled = useRef(false);
  const activeRun = useRef<string | null>(null);
  const activeController = useRef<AbortController | null>(null);
  const completedTimes = useRef<number[]>([]);

  useEffect(() => {
    resizeOptionsRef.current = resizeOptions;
  }, [resizeOptions]);
  const updateItemAtIndex = useCallback(
    (idx: number, update: Partial<ProcessingItem>) => {
      setProcessingItems((prev) => {
        if (idx < 0 || idx >= prev.length) return prev;
        const next = prev.slice();
        next[idx] = { ...next[idx], ...update };
        return next;
      });
    },
    [],
  );

  const showConfirm = (message: string): Promise<boolean> =>
    new Promise((resolve) => setConfirm({ message, resolve }));

  const handleSelectInputDirectory = async () => {
    if (!window.electronAPI) return;
    setIsSelectingInput(true);
    try {
      const selectedDir = await window.electronAPI.selectInputDirectory();
      if (!selectedDir) return;
      setErrorMessage(null);

      const files = await window.electronAPI.listBatchInputs(
        selectedDir.grantId,
      );

      const items: ProcessingItem[] = files.map((file) => ({
        fileId: file.id,
        fileName: file.name,
        status: "pending",
        retryCount: 0,
      }));
      setInputDirectory(selectedDir);

      if (items.length === 0) {
        setErrorMessage(
          "No supported image files found (PNG, JPG, GIF, BMP, WEBP, AVIF, HEIC, TIFF).",
        );
      }

      setProcessingItems(items);
      setSavedReport(null);
      completedTimes.current = [];
      setAvgMsPerFile(null);
    } catch (error) {
      setErrorMessage(
        `Error selecting directory: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      setIsSelectingInput(false);
    }
  };

  const handleSelectOutputDirectory = async () => {
    if (!window.electronAPI) return;
    try {
      const selectedDir = await window.electronAPI.selectOutputDirectory();
      if (selectedDir) {
        setOutputDirectory(selectedDir);
        setSavedReport(null);
      }
    } catch (error) {
      setErrorMessage(
        `Error selecting directory: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  };

  const cancelProcessing = useCallback(() => {
    isCancelled.current = true;
    setPhase("cancelling");
    activeController.current?.abort();
    const id = activeRun.current;
    if (id)
      void window.electronAPI?.cancelBatch(id).catch((error) => {
        setErrorMessage(error instanceof Error ? error.message : String(error));
      });
  }, []);

  const executeBatch = useCallback(
    async (
      items: ProcessingItem[],
      indices: number[],
      controller: AbortController,
    ) => {
      const electronApi = window.electronAPI;
      if (!electronApi || !inputDirectory || !outputDirectory) return;
      let nextIndex = 0;
      const { signal } = controller;
      const resize = resizeOptionsRef.current;
      const largeResize =
        resize.enabled && resize.width * resize.height > 1_000_000;
      const serial = !skipFailed || potraceParams.highestQuality || largeResize;
      const workerCount = serial
        ? 1
        : Math.max(
            1,
            Math.min(
              4,
              (navigator.hardwareConcurrency || 2) - 1,
              indices.length,
            ),
          );
      setConcurrency(workerCount);

      const worker = async (runId: string) => {
        while (!signal.aborted) {
          const queuePosition = nextIndex++;
          if (queuePosition >= indices.length) return;
          const itemIndex = indices[queuePosition];
          const item = items[itemIndex];
          const started = performance.now();
          updateItemAtIndex(itemIndex, {
            status: "processing",
            error: undefined,
          });
          try {
            const fileData = await electronApi.readBatchInput({
              runId,
              fileId: item.fileId,
              resize,
              highestQuality: potraceParams.highestQuality,
            });
            signal.throwIfAborted();
            const content = await processImageBatch(
              fileData,
              potraceParams,
              signal,
              outputFormat,
            );
            signal.throwIfAborted();
            const output = await electronApi.writeBatchOutput({
              runId,
              baseName: getOptimizedFilename(item.fileName),
              content,
            });
            const elapsed = performance.now() - started;
            const recent = completedTimes.current;
            if (recent.length === 8) recent.shift();
            recent.push(elapsed);
            const average =
              recent.reduce((sum, value) => sum + value, 0) / recent.length;
            setAvgMsPerFile(average);
            updateItemAtIndex(itemIndex, {
              status: "completed",
              outputName: output.name,
            });
          } catch (error) {
            if (
              signal.aborted ||
              (error instanceof DOMException && error.name === "AbortError")
            ) {
              updateItemAtIndex(itemIndex, {
                status: "pending",
                error: undefined,
              });
              return;
            }
            const message =
              error instanceof Error ? error.message : String(error);
            updateItemAtIndex(itemIndex, { status: "failed", error: message });
            if (!skipFailed) cancelProcessing();
          }
        }
      };

      try {
        const runId = await electronApi.beginBatch({
          inputGrantId: inputDirectory.grantId,
          outputGrantId: outputDirectory.grantId,
          format: outputFormat,
        });
        activeRun.current = runId;
        try {
          if (!signal.aborted)
            await Promise.all(
              Array.from({ length: workerCount }, () => worker(runId)),
            );
        } finally {
          await electronApi.finishBatch(runId);
        }
      } catch (error) {
        setErrorMessage(error instanceof Error ? error.message : String(error));
      } finally {
        activeRun.current = null;
        activeController.current = null;
        setPhase("idle");
      }
    },
    [
      inputDirectory,
      outputDirectory,
      outputFormat,
      potraceParams,
      skipFailed,
      cancelProcessing,
      updateItemAtIndex,
    ],
  );

  const startBatchProcessing = async () => {
    if (
      isSelectingInput ||
      !inputDirectory ||
      !outputDirectory ||
      processingItems.length === 0
    )
      return;
    const pendingIndices = processingItems.flatMap((item, index) =>
      item.status === "pending" ? [index] : [],
    );
    const resuming =
      pendingIndices.length > 0 &&
      pendingIndices.length < processingItems.length;
    const confirmed = await showConfirm(
      `Process ${resuming ? pendingIndices.length : processingItems.length} images from:\n${inputDirectory.displayPath}\n\n${outputFormat.toUpperCase()} files will be saved to:\n${outputDirectory.displayPath}`,
    );
    setConfirm(null);
    if (!confirmed) return;
    if (resuming) {
      startRun(processingItems, pendingIndices);
      return;
    }
    const resetItems = processingItems.map((item) => ({
      ...item,
      status: "pending" as const,
      error: undefined,
      outputName: undefined,
    }));
    startRun(
      resetItems,
      resetItems.map((_item, index) => index),
    );
  };

  const startRun = (items: ProcessingItem[], indices: number[]) => {
    isCancelled.current = false;
    completedTimes.current = [];
    setAvgMsPerFile(null);
    setSavedReport(null);
    setProcessingItems(items);
    setPhase("processing");
    const controller = new AbortController();
    activeController.current = controller;
    void executeBatch(items, indices, controller);
  };

  const retryFailed = () => {
    const indices: number[] = [];
    const items = processingItems.map((item, index) => {
      if (item.status !== "failed") return item;
      indices.push(index);
      return {
        ...item,
        status: "pending" as const,
        error: undefined,
        retryCount: item.retryCount + 1,
      };
    });
    if (indices.length) startRun(items, indices);
  };

  const openOutputDirectory = useCallback(async () => {
    if (!outputDirectory || !window.electronAPI?.openGrantedDirectory) return;
    try {
      await window.electronAPI.openGrantedDirectory(outputDirectory.grantId);
    } catch {
      /* silently skip */
    }
  }, [outputDirectory]);

  // Auto-open output folder when batch completes
  const prevIsProcessing = useRef(isProcessing);
  useEffect(() => {
    if (
      prevIsProcessing.current &&
      !isProcessing &&
      autoOpenOutput &&
      !isCancelled.current
    ) {
      openOutputDirectory();
    }
    prevIsProcessing.current = isProcessing;
  }, [isProcessing, autoOpenOutput, openOutputDirectory]);

  const total = processingItems.length;
  const failures: ProcessingItem[] = [];
  let completed = 0;
  let currentlyProcessing: ProcessingItem | undefined;
  for (const item of processingItems) {
    if (item.status === "completed") completed += 1;
    if (item.status === "failed") failures.push(item);
    if (item.status === "processing") currentlyProcessing ??= item;
  }
  const failed = failures.length;
  const hasFailed = failed > 0;
  const remaining = total - completed - failed;
  const percentage = total
    ? Math.round(((completed + failed) / total) * 100)
    : 0;
  const batchDone = !isProcessing && total > 0 && remaining === 0;
  const etaMs =
    isProcessing && avgMsPerFile && remaining
      ? (remaining / concurrency) * avgMsPerFile
      : null;
  const formatLocked =
    isProcessing || hasFailed || (!batchDone && completed > 0);
  const saveFailureReport = async () => {
    const electronApi = window.electronAPI;
    if (!electronApi || !outputDirectory || !hasFailed || isSavingReport)
      return;
    setIsSavingReport(true);
    setErrorMessage(null);
    try {
      const content = JSON.stringify(
        {
          version: 1,
          outputFormat,
          failures: failures.map(({ fileName, error, retryCount }) => ({
            fileName,
            error,
            retryCount,
          })),
        },
        null,
        2,
      );
      const result = await electronApi.saveBatchFailureReport({
        outputGrantId: outputDirectory.grantId,
        content: content + "\n",
      });
      setSavedReport(result.name);
    } catch (error) {
      setErrorMessage(
        `Could not save failure report: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      setIsSavingReport(false);
    }
  };
  const settingsSummary = [
    potraceParams.mode === "color"
      ? `Color (${potraceParams.colorSteps} steps, ${potraceParams.fillStrategy})`
      : potraceParams.mode === "centerline"
        ? "Stroke"
        : "B&W",
    `threshold ${potraceParams.threshold}`,
    `speckle ${potraceParams.turdSize}`,
    outputFormat === "svg" && potraceParams.svgoOptimize
      ? "SVG optimization on"
      : "",
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <>
      {confirm && (
        <ConfirmDialog
          message={confirm.message}
          onConfirm={() => {
            setConfirm(null);
            confirm.resolve(true);
          }}
          onCancel={() => {
            setConfirm(null);
            confirm.resolve(false);
          }}
        />
      )}

      <ModalFrame
        label="Batch conversion"
        onClose={() => {
          if (!isProcessing && !isSavingReport) onClose();
        }}
        panelClassName="bg-white rounded-lg w-full max-w-3xl max-h-[85vh] overflow-y-auto p-4 sm:p-6 shadow-xl"
      >
        <div className="flex justify-between items-start mb-4">
          <div>
            <h2 className="text-xl font-bold">Batch Conversion</h2>
            <div className="flex items-center gap-1 mt-1 text-xs text-gray-500">
              <Settings className="w-3 h-3" />
              <span>{settingsSummary}</span>
            </div>
          </div>
          <button
            onClick={onClose}
            disabled={isProcessing || isSavingReport}
            className="p-1.5 rounded-full hover:bg-gray-200 transition-colors disabled:opacity-40"
            aria-label="Close batch conversion"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {errorMessage && (
          <div
            role="alert"
            className="mb-4 p-3 bg-red-50 border border-red-200 text-red-700 rounded-lg text-sm"
          >
            <div className="flex items-start gap-2">
              <AlertCircle className="w-4 h-4 mt-0.5 flex-shrink-0" />
              <div>
                <p className="font-medium mb-1">
                  {isElectronEnvironment ? "Error" : "Electron Required"}
                </p>
                <p>{errorMessage}</p>
                {!isElectronEnvironment && (
                  <code className="block mt-2 px-2 py-1 bg-gray-100 text-gray-800 rounded text-xs font-mono">
                    npm run electron:dev
                  </code>
                )}
              </div>
            </div>
          </div>
        )}

        <div className="space-y-5">
          {/* Batch options row */}
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <label className="flex items-center gap-2 text-gray-700">
              Output format
              <select
                value={outputFormat}
                onChange={(event) =>
                  setOutputFormat(event.target.value as ExportFormat)
                }
                disabled={formatLocked || isSavingReport}
                className="min-h-11 rounded border border-gray-300 bg-white px-2 disabled:bg-gray-100"
              >
                {outputFormats.map((format) => (
                  <option key={format} value={format}>
                    {format.toUpperCase()}
                  </option>
                ))}
              </select>
            </label>
            <label
              className="flex items-center gap-2 cursor-pointer"
              title="Continue processing remaining files when one fails"
            >
              <input
                type="checkbox"
                checked={skipFailed}
                onChange={(e) => setSkipFailed(e.target.checked)}
                disabled={isProcessing}
                className="h-4 w-4 text-blue-600 rounded border-gray-300"
              />
              <SkipForward className="w-3.5 h-3.5 text-gray-500" />
              <span className="text-gray-700">Skip failed files</span>
            </label>

            <label
              className="flex items-center gap-2 cursor-pointer"
              title="Automatically open output folder when batch completes"
            >
              <input
                type="checkbox"
                checked={autoOpenOutput}
                onChange={(e) => setAutoOpenOutput(e.target.checked)}
                disabled={isProcessing}
                className="h-4 w-4 text-blue-600 rounded border-gray-300"
              />
              <FolderOpen className="w-3.5 h-3.5 text-gray-500" />
              <span className="text-gray-700">
                Open output folder when done
              </span>
            </label>

            <button
              onClick={() => setShowResizeSettings((v) => !v)}
              className="btn btn-secondary flex items-center gap-1.5 text-xs ml-auto"
              disabled={isProcessing}
            >
              <ImageIcon className="w-3.5 h-3.5" />
              Resize Options
            </button>
          </div>

          {showResizeSettings && (
            <div className="border rounded-lg p-4 bg-gray-50 text-sm">
              <div className="flex items-center justify-between mb-3">
                <h3 className="font-medium text-gray-800">
                  Pre-resize Options
                </h3>
                <button
                  onClick={() => setShowResizeSettings(false)}
                  className="p-1 hover:bg-gray-200 rounded"
                  aria-label="Close resize options"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="space-y-3">
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={resizeOptions.enabled}
                    onChange={(e) =>
                      setResizeOptions((p) => ({
                        ...p,
                        enabled: e.target.checked,
                      }))
                    }
                    className="h-4 w-4 text-blue-600 rounded border-gray-300"
                  />
                  Resize images before vectorization
                </label>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs text-gray-600 mb-1">
                      Width (px)
                    </label>
                    <input
                      type="number"
                      value={resizeOptions.width}
                      min={1}
                      max={8192}
                      onChange={(e) =>
                        setResizeOptions((p) => ({
                          ...p,
                          width: Math.max(1, parseInt(e.target.value) || 1),
                        }))
                      }
                      disabled={!resizeOptions.enabled}
                      className="w-full px-2 py-1.5 border rounded text-sm disabled:opacity-50"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-gray-600 mb-1">
                      Height (px)
                    </label>
                    <input
                      type="number"
                      value={resizeOptions.height}
                      min={1}
                      max={8192}
                      onChange={(e) =>
                        setResizeOptions((p) => ({
                          ...p,
                          height: Math.max(1, parseInt(e.target.value) || 1),
                        }))
                      }
                      disabled={!resizeOptions.enabled}
                      className="w-full px-2 py-1.5 border rounded text-sm disabled:opacity-50"
                    />
                  </div>
                </div>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={resizeOptions.maintainAspectRatio}
                    onChange={(e) =>
                      setResizeOptions((p) => ({
                        ...p,
                        maintainAspectRatio: e.target.checked,
                      }))
                    }
                    disabled={!resizeOptions.enabled}
                    className="h-4 w-4 text-blue-600 rounded border-gray-300 disabled:opacity-50"
                  />
                  <span className={resizeOptions.enabled ? "" : "opacity-50"}>
                    Maintain aspect ratio
                  </span>
                </label>
              </div>
            </div>
          )}

          {/* Directory selection */}
          <div className="space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center gap-3">
              <button
                onClick={handleSelectInputDirectory}
                aria-busy={isSelectingInput}
                disabled={isProcessing || isSelectingInput || isSavingReport}
                className="btn btn-primary flex items-center gap-2"
              >
                <FolderInput className="w-4 h-4" /> Select Input Directory
              </button>
              {inputDirectory && (
                <span
                  className="text-sm text-gray-600 truncate"
                  title={inputDirectory.displayPath}
                >
                  <span className="font-medium">Input:</span>{" "}
                  {inputDirectory.displayPath}
                </span>
              )}
            </div>

            <div className="flex flex-col sm:flex-row sm:items-center gap-3">
              <button
                onClick={handleSelectOutputDirectory}
                disabled={isProcessing || isSavingReport}
                className="btn btn-primary flex items-center gap-2"
              >
                <FolderOutput className="w-4 h-4" /> Select Output Directory
              </button>
              {outputDirectory && (
                <span
                  className="text-sm text-gray-600 truncate"
                  title={outputDirectory.displayPath}
                >
                  <span className="font-medium">Output:</span>{" "}
                  {outputDirectory.displayPath}
                </span>
              )}
            </div>
          </div>

          {/* File list + progress */}
          {processingItems.length > 0 && (
            <div className="border rounded-lg overflow-hidden">
              <div className="p-3 bg-gray-50 border-b">
                <div className="flex justify-between items-baseline mb-2">
                  <div className="font-medium text-sm">
                    {total} file{total !== 1 ? "s" : ""}
                    {currentlyProcessing && (
                      <span
                        className="ml-2 text-xs text-blue-600 font-normal truncate max-w-[160px]"
                        title={currentlyProcessing.fileName}
                      >
                        — {currentlyProcessing.fileName}
                      </span>
                    )}
                  </div>
                  {isProcessing && etaMs !== null && etaMs > 0 && (
                    <span className="text-xs text-gray-500 flex items-center gap-1">
                      <Clock className="w-3 h-3" />
                      ETA {formatDuration(etaMs)}
                    </span>
                  )}
                </div>
                <div className="w-full bg-gray-200 rounded-full h-2 mb-2">
                  <div
                    className="bg-blue-600 h-2 rounded-full transition-all duration-300"
                    style={{ width: `${percentage}%` }}
                  />
                </div>
                <div className="flex justify-between text-xs text-gray-600">
                  <span>
                    Done:{" "}
                    <span className="text-green-700 font-medium">
                      {completed}
                    </span>
                  </span>
                  <span>
                    Failed:{" "}
                    <span className="text-red-600 font-medium">{failed}</span>
                  </span>
                  <span>
                    Remaining:{" "}
                    <span className="text-blue-600 font-medium">
                      {remaining}
                    </span>
                  </span>
                  {avgMsPerFile && (
                    <span className="hidden sm:inline text-gray-400">
                      {formatDuration(avgMsPerFile)}/file
                    </span>
                  )}
                </div>
              </div>

              <div className="max-h-60 overflow-y-auto divide-y divide-gray-100">
                {processingItems.map((item) => (
                  <BatchItemRow key={item.fileId} item={item} />
                ))}
              </div>
            </div>
          )}

          {/* Action buttons */}
          {!isProcessing && hasFailed && (
            <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
              <div className="font-semibold mb-1">
                Failure Report ({failures.length})
              </div>
              <div className="max-h-24 overflow-y-auto space-y-1">
                {failures.map((f) => (
                  <div key={f.fileId}>
                    {f.fileName}: {f.error}
                  </div>
                ))}
              </div>
              <button
                type="button"
                className="btn btn-secondary mt-2"
                onClick={saveFailureReport}
                disabled={isSavingReport}
              >
                Save Failure Report
              </button>
              {savedReport && <p role="status">Saved {savedReport}</p>}
            </div>
          )}
          <div className="flex flex-wrap justify-end gap-2">
            {!isProcessing && hasFailed && (
              <button
                onClick={retryFailed}
                disabled={isSelectingInput || isSavingReport}
                className="btn btn-secondary flex items-center gap-2"
              >
                <RotateCw className="w-4 h-4" /> Retry Failed ({failed})
              </button>
            )}

            {(batchDone || (!isProcessing && completed > 0)) &&
              outputDirectory &&
              typeof window.electronAPI?.openGrantedDirectory ===
                "function" && (
                <button
                  onClick={openOutputDirectory}
                  className="btn btn-secondary flex items-center gap-2"
                >
                  <FolderOpen className="w-4 h-4" /> Open Output Folder
                </button>
              )}

            {isProcessing ? (
              <button
                onClick={cancelProcessing}
                disabled={isCancelling}
                className="btn flex items-center gap-2 bg-red-600 hover:bg-red-700 text-white"
              >
                <Square className="w-4 h-4" />{" "}
                {isCancelling ? "Cancelling…" : "Cancel"}
              </button>
            ) : (
              <button
                onClick={startBatchProcessing}
                disabled={
                  !inputDirectory ||
                  !outputDirectory ||
                  isSelectingInput ||
                  isSavingReport ||
                  processingItems.length === 0
                }
                className="btn btn-primary flex items-center gap-2 disabled:opacity-40 disabled:cursor-not-allowed"
              >
                <Play className="w-4 h-4" />{" "}
                {processingItems.some((item) => item.status === "pending") &&
                completed + failed > 0
                  ? "Resume Pending Files"
                  : "Start Batch Processing"}
              </button>
            )}
          </div>
        </div>
      </ModalFrame>
    </>
  );
};

export default BatchConversion;
