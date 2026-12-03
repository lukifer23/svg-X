const path = require("node:path");
const fs = require("node:fs/promises");
const { constants } = require("node:fs");
const { channel } = require("node:diagnostics_channel");
const batchInputChecked = channel("svg-x:batch:input-checked");

const isAllowedNavigation = (candidate, allowedOrigins) => {
  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    return false;
  }
  if (parsed.username || parsed.password) return false;
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
  return allowedOrigins.has(parsed.origin);
};

const isSafeExternalUrl = (candidate) => {
  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    return false;
  }
  return parsed.protocol === "https:" && !parsed.username && !parsed.password;
};

const safeChild = (root, fileName) => {
  if (
    typeof fileName !== "string" ||
    fileName !== path.basename(fileName) ||
    fileName.includes("\0")
  ) {
    throw new Error("Invalid file identifier");
  }
  const resolvedRoot = path.resolve(root);
  const target = path.resolve(resolvedRoot, fileName);
  const relative = path.relative(resolvedRoot, target);
  if (relative.startsWith("..") || path.isAbsolute(relative))
    throw new Error("Path escapes the selected directory");
  return target;
};

const validateText = (content, maximumBytes) => {
  if (
    typeof content !== "string" ||
    Buffer.byteLength(content, "utf8") > maximumBytes
  ) {
    throw new Error(
      `Export exceeds the ${Math.floor(maximumBytes / 1024 / 1024)} MB limit`,
    );
  }
};

const readBatchFile = async (root, name, maximumBytes, signal) => {
  const target = safeChild(root, name);
  const info = await fs.lstat(target);
  if (!info.isFile()) throw new Error("Batch input must be a regular file");
  if (batchInputChecked.hasSubscribers) batchInputChecked.publish({ target });
  const handle = await fs.open(
    target,
    constants.O_RDONLY | (constants.O_NOFOLLOW || 0),
  );
  try {
    const opened = await handle.stat();
    if (!opened.isFile() || opened.dev !== info.dev || opened.ino !== info.ino)
      throw new Error("Batch input changed before opening");
    if (opened.size > maximumBytes)
      throw new Error("Input exceeds the 50 MB limit");
    // Read at most the limit plus one byte even if the file grows after stat.
    const chunks = [];
    let total = 0;
    while (total <= maximumBytes) {
      signal?.throwIfAborted();
      const buffer = Buffer.allocUnsafe(
        Math.min(1024 * 1024, maximumBytes + 1 - total),
      );
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, null);
      if (!bytesRead) break;
      total += bytesRead;
      chunks.push(buffer.subarray(0, bytesRead));
    }
    if (total > maximumBytes) throw new Error("Input exceeds the 50 MB limit");
    return Buffer.concat(chunks, total);
  } finally {
    await handle.close();
  }
};

module.exports = {
  isAllowedNavigation,
  isSafeExternalUrl,
  safeChild,
  readBatchFile,
  validateText,
};
