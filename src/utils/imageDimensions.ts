import { imageSize } from "image-size";

export const MAX_IMAGE_PIXELS = 100_000_000;

export const validateImageDimensions = (bytes: Uint8Array): void => {
  let width: number | undefined;
  let height: number | undefined;
  try {
    ({ width, height } = imageSize(bytes));
  } catch {
    throw new Error("Unable to determine image dimensions safely.");
  }
  if (!width || !height || width * height > MAX_IMAGE_PIXELS)
    throw new Error("Image exceeds the 100 megapixel limit.");
};
