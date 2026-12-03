import { readFile } from "node:fs/promises";
import { expect, test } from "vitest";
import { validateImageDimensions } from "./imageDimensions";

test("accepts supported fixture headers and rejects oversized and unreadable images", async () => {
  for (const format of ["jpg", "gif", "bmp", "webp", "avif", "tiff"]) {
    const bytes = await readFile(`tests/fixtures/formats/artwork.${format}`);
    expect(() => validateImageDimensions(bytes)).not.toThrow();
  }
  const png = Buffer.alloc(24);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(png);
  png.writeUInt32BE(13, 8);
  png.write("IHDR", 12);
  png.writeUInt32BE(10001, 16);
  png.writeUInt32BE(10000, 20);
  expect(() => validateImageDimensions(png)).toThrow(/megapixel/);
  expect(() => validateImageDimensions(new Uint8Array([1, 2, 3]))).toThrow();
});
