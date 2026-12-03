const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { decodeBmp } = require("./bmp.cjs");
const { batchResizeOptions, decodeToRgba } = require("./decode.cjs");
const { writeUniqueOutput } = require("./files.cjs");
const { readBatchFile, validateText } = require("./security.cjs");

const IMAGE_EXTENSIONS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".bmp",
  ".webp",
  ".avif",
  ".heic",
  ".heif",
  ".tif",
  ".tiff",
]);
const MAX_INPUT_BYTES = 50 * 1024 * 1024;
const MAX_OUTPUT_BYTES = 25 * 1024 * 1024;
const EXPORT_FORMATS = new Map([
  ["svg", { extension: "svg", name: "SVG Files" }],
  ["eps", { extension: "eps", name: "EPS Files" }],
  ["dxf", { extension: "dxf", name: "DXF Files" }],
  ["json", { extension: "json", name: "JSON Path Files" }],
]);

const getExportFormat = (format) => {
  const info = EXPORT_FORMATS.get(format);
  if (!info) throw new Error("Unsupported export format");
  return info;
};

const writeBatchFailureReport = (outputRoot, content) => {
  validateText(content, MAX_OUTPUT_BYTES);
  return writeUniqueOutput(outputRoot, "svg-x-batch-failures", "json", content);
};

const decodeInput = async (name, bytes, resizeOptions, signal) => {
  const extension = path.extname(name).toLowerCase();
  if (!IMAGE_EXTENSIONS.has(extension))
    throw new Error(`Unsupported image format: ${extension}`);
  if (extension === ".bmp") {
    signal.throwIfAborted();
    return decodeToRgba({ raw: decodeBmp(bytes) }, resizeOptions, signal);
  }
  return decodeToRgba({ bytes }, resizeOptions, signal);
};

const createBatchRun = (inputRoot, outputRoot, format = "svg") => {
  const { extension } = getExportFormat(format);
  const controller = new AbortController();
  const { signal } = controller;
  const pending = new Set();
  let drain;

  const perform = (work) => {
    const operation = Promise.resolve()
      .then(() => {
        signal.throwIfAborted();
        return work();
      })
      .finally(() => pending.delete(operation));
    // Once finish starts, newly submitted calls can only reject at the gate.
    if (!signal.aborted) pending.add(operation);
    return operation;
  };

  return {
    id: randomUUID(),
    read: ({ fileId, resize, highestQuality }) =>
      perform(async () => {
        const input = await readBatchFile(
          inputRoot,
          fileId,
          MAX_INPUT_BYTES,
          signal,
        );
        signal.throwIfAborted();
        const result = await decodeInput(
          fileId,
          input,
          batchResizeOptions(resize, highestQuality),
          signal,
        );
        signal.throwIfAborted();
        return result;
      }),
    write: ({ baseName, content }) =>
      perform(() => {
        validateText(content, MAX_OUTPUT_BYTES);
        return writeUniqueOutput(
          outputRoot,
          baseName,
          extension,
          content,
          signal,
        );
      }),
    cancel: () => controller.abort(),
    finish: () => {
      controller.abort();
      drain ??= Promise.allSettled(pending).then(() => undefined);
      return drain;
    },
  };
};

module.exports = {
  createBatchRun,
  getExportFormat,
  IMAGE_EXTENSIONS,
  MAX_OUTPUT_BYTES,
  writeBatchFailureReport,
};
