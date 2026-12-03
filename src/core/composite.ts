export function compositeOverWhite(pixels: Uint8ClampedArray): void {
  for (let index = 0; index < pixels.length; index += 4) {
    const opacity = pixels[index + 3];
    if (opacity === 255) continue;
    const alpha = opacity / 255;
    const white = 255 * (1 - alpha);
    for (let channel = index; channel < index + 3; channel += 1) {
      pixels[channel] = Math.round(pixels[channel] * alpha + white);
    }
    pixels[index + 3] = 255;
  }
}
