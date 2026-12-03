import type { VectorDocument, VectorShape } from "./vectorDocument";

export function paintedTrace(
  mode: "bw" | "centerline",
  width: number,
  height: number,
  background: string,
  foreground: Omit<VectorShape, "id" | "opacity">,
): VectorDocument {
  const shapes: VectorShape[] = [];
  if (background !== "transparent") {
    shapes.push({
      id: `${mode}-background`,
      fill: background,
      stroke: "none",
      strokeWidth: 0,
      opacity: 1,
      fillRule: "nonzero",
      subpaths: [
        {
          closed: true,
          commands: [
            { type: "M", x: 0, y: 0 },
            { type: "L", x: width, y: 0 },
            { type: "L", x: width, y: height },
            { type: "L", x: 0, y: height },
            { type: "Z" },
          ],
        },
      ],
    });
  }
  if (foreground.subpaths.length) {
    // Preserve document key order for exported JSON and cached geometry.
    const { fill, stroke, strokeWidth, fillRule, subpaths } = foreground;
    shapes.push({
      id: `${mode}-foreground`,
      fill,
      stroke,
      strokeWidth,
      opacity: 1,
      fillRule,
      subpaths,
    });
  }
  return { version: 1, width, height, mode, shapes };
}
