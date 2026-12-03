import type { Point } from "./geometry";
import type {
  VectorDocument,
  VectorShape,
  VectorSubpath,
} from "./vectorDocument";

interface Polygon {
  points: Point[];
  left: number;
  right: number;
  top: number;
  bottom: number;
  area: number;
}

const equal = (a: Point, b: Point) => a.x === b.x && a.y === b.y;

function polygon(path: VectorSubpath): Polygon | undefined {
  if (!path.closed || path.commands[path.commands.length - 1]?.type !== "Z")
    return;
  const points: Point[] = [];
  let left = Infinity;
  let right = -Infinity;
  let top = Infinity;
  let bottom = -Infinity;
  for (let i = 0; i < path.commands.length - 1; i++) {
    const command = path.commands[i];
    if (command.type !== (i === 0 ? "M" : "L")) return;
    const { x, y } = command;
    if (!Number.isSafeInteger(x) || !Number.isSafeInteger(y)) return;
    points.push(command);
    left = Math.min(left, x);
    right = Math.max(right, x);
    top = Math.min(top, y);
    bottom = Math.max(bottom, y);
  }
  if (points.length > 1 && equal(points[0], points[points.length - 1])) {
    points.pop();
  }
  if (points.length < 3) return;
  let twiceArea = 0;
  let previous = points[points.length - 1];
  for (const point of points) {
    twiceArea += previous.x * point.y - previous.y * point.x;
    previous = point;
  }
  return { points, left, right, top, bottom, area: twiceArea / 2 };
}

function reversed(a: Polygon, b: Polygon) {
  const count = a.points.length;
  if (b.points.length !== count || b.area !== -a.area) return false;
  const start = b.points.findIndex((point) => equal(a.points[0], point));
  return (
    start >= 0 &&
    a.points.every((point, i) =>
      equal(point, b.points[(start - i + count) % count]),
    )
  );
}

function fitCircle(ring: Polygon) {
  const width = ring.right - ring.left;
  const height = ring.bottom - ring.top;
  if (Math.min(width, height) < 20 || Math.abs(width - height) > 1) return;
  const cx = (ring.left + ring.right) / 2;
  const cy = (ring.top + ring.bottom) / 2;
  const radius = Math.sqrt(ring.area / Math.PI);
  if (!(radius > 0) || Math.abs(radius - (width + height) / 4) > 0.6) return;
  // Require every vertex and edge midpoint to lie within one pixel of the
  // ideal circle. The midpoint check also rejects long chords.
  const inner = (radius - 0.85) ** 2;
  const outer = (radius + 0.85) ** 2;
  const inBand = (x: number, y: number) => {
    const distance = (x - cx) ** 2 + (y - cy) ** 2;
    return distance >= inner && distance <= outer;
  };
  let previous = ring.points[ring.points.length - 1];
  for (const point of ring.points) {
    if (
      !inBand(point.x, point.y) ||
      !inBand((previous.x + point.x) / 2, (previous.y + point.y) / 2)
    )
      return;
    previous = point;
  }
  return { cx, cy, radius };
}

const opaqueFill = (shape: VectorShape) =>
  shape.opacity === 1 &&
  shape.stroke === "none" &&
  /^(?:#[0-9a-f]{3}(?:[0-9a-f]{3})?|rgb\(\d{1,3},\d{1,3},\d{1,3}\))$/i.test(
    shape.fill,
  );

export function findSvgCircles(document: VectorDocument) {
  const background = document.shapes[0];
  // Limit recognition to uncomplicated, opaque color compositions. In a
  // busy image keep the exact shared edges between all traced regions.
  if (
    document.mode !== "color" ||
    !background ||
    !opaqueFill(background) ||
    background.fillRule !== "evenodd" ||
    background.subpaths.length < 2 ||
    background.subpaths.length > 32
  )
    return;
  const frame = polygon(background.subpaths[0]);
  if (
    !frame ||
    frame.points.length !== 4 ||
    frame.left !== 0 ||
    frame.top !== 0 ||
    frame.right !== document.width ||
    frame.bottom !== document.height ||
    frame.area !== document.width * document.height
  )
    return;
  const holes = background.subpaths.slice(1).map(polygon);
  // Each background island must be a hole. Preserve nested paint and reject
  // any neighboring hole close enough to interact with a smoothed contour.
  if (holes.some((hole) => !hole || hole.area >= 0)) return;
  const matched = new Set<number>();
  const circles = new Map<
    VectorShape,
    NonNullable<ReturnType<typeof fitCircle>>
  >();
  for (const shape of document.shapes.slice(1)) {
    if (shape.subpaths.length !== 1 || !opaqueFill(shape)) continue;
    const ring = polygon(shape.subpaths[0]);
    if (
      !ring ||
      ring.left < 1 ||
      ring.top < 1 ||
      ring.right > document.width - 1 ||
      ring.bottom > document.height - 1
    )
      continue;
    const circle = fitCircle(ring);
    if (!circle) continue;
    const index = holes.findIndex((hole) => hole && reversed(ring, hole));
    if (index < 0 || matched.has(index)) continue;
    const nearby = holes.some(
      (hole, other) =>
        hole &&
        other !== index &&
        hole.left <= ring.right + 1 &&
        hole.right >= ring.left - 1 &&
        hole.top <= ring.bottom + 1 &&
        hole.bottom >= ring.top - 1,
    );
    if (nearby) continue;
    matched.add(index);
    circles.set(shape, circle);
  }
  if (!circles.size) return;
  return {
    circles,
    backgroundSubpaths: background.subpaths.filter(
      (_, i) => !matched.has(i - 1),
    ),
  };
}
