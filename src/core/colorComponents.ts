interface LabColor {
  l: number;
  a: number;
  b: number;
}

export interface LabelComponent {
  id: number;
  label: number;
  area: number;
  neighbors: Map<number, number>;
}

interface Component {
  label: number;
  area: number;
  /** Pairs of neighbor ID and boundary length, in first-seen order. */
  edges: number[];
  index?: Map<number, number>;
}

export type ComponentMerger = typeof mergeComponentsToBudget;

export function paletteDifferences(palette: LabColor[]): number[] {
  const differences: number[] = [];
  for (const left of palette) {
    for (const right of palette) {
      differences.push(
        (left.l - right.l) ** 2 +
          (left.a - right.a) ** 2 +
          (left.b - right.b) ** 2,
      );
    }
  }
  return differences;
}

function scan(labels: Uint8Array, width: number, height: number) {
  const componentAt = new Int32Array(labels.length);
  const parents: number[] = [];
  const areas: number[] = [];
  const colors: number[] = [];
  const rootOf = (id: number): number => {
    while (parents[id] !== id) {
      parents[id] = parents[parents[id]];
      id = parents[id];
    }
    return id;
  };
  // A raster pass only needs the two neighbors it has already visited.
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * width;
    const rowEnd = rowStart + width;
    let previousColor = 255;
    let previousId = -1;
    for (let pixel = rowStart; pixel < rowEnd; pixel += 1) {
      const color = labels[pixel];
      let id = -1;
      if (color !== 255) {
        if (color === previousColor) id = previousId;
        if (y > 0 && labels[pixel - width] === color) {
          const above = componentAt[pixel - width];
          if (id < 0) id = above;
          else if (above !== id) {
            const leftRoot = rootOf(id);
            const aboveRoot = rootOf(above);
            id = Math.min(leftRoot, aboveRoot);
            parents[Math.max(leftRoot, aboveRoot)] = id;
          }
        }
        if (id < 0) {
          id = parents.length;
          parents.push(id);
          areas.push(0);
          colors.push(color);
        }
        areas[id] += 1;
      }
      componentAt[pixel] = id;
      previousColor = color;
      previousId = id;
    }
  }
  const components: Component[] = [];
  const finalIds = new Int32Array(parents.length);
  for (let id = 0; id < parents.length; id += 1) {
    const parent = parents[id];
    if (parent === id) {
      const index = components.length;
      finalIds[id] = index;
      components.push({
        label: colors[id],
        area: areas[id],
        edges: [],
      });
    } else {
      // Unions point at an earlier provisional ID. That preserves the
      // row-major component IDs and lets us resolve aliases in one pass.
      const index = finalIds[parent];
      finalIds[id] = index;
      components[index].area += areas[id];
    }
  }
  return { components, componentAt, finalIds };
}

function addBoundary(component: Component, neighbor: number, length: number) {
  const edges = component.edges;
  if (component.index) {
    const offset = component.index.get(neighbor);
    if (offset !== undefined) {
      edges[offset + 1] += length;
      return;
    }
  } else {
    for (let offset = 0; offset < edges.length; offset += 2) {
      if (edges[offset] !== neighbor) continue;
      edges[offset + 1] += length;
      return;
    }
    // Large merged regions need indexed lookup. Ordinary lattice components
    // have few neighbors and can use the ordered edge array directly.
    if (edges.length >= 24) {
      component.index = new Map();
      for (let offset = 0; offset < edges.length; offset += 2) {
        component.index.set(edges[offset], offset);
      }
    }
  }
  component.index?.set(neighbor, edges.length);
  edges.push(neighbor, length);
}

function connectComponents(
  width: number,
  height: number,
  { components, componentAt, finalIds }: ReturnType<typeof scan>,
): void {
  // Probe right first. First-seen edge order resolves exact score ties.
  for (let y = 0; y < height; y += 1) {
    const start = y * width;
    const end = start + width;
    const hasBelow = y + 1 < height;
    for (let pixel = start; pixel < end; pixel += 1) {
      const provisional = componentAt[pixel];
      if (provisional < 0) continue;
      const source = finalIds[provisional];
      componentAt[pixel] = source;
      const right = pixel + 1 < end ? componentAt[pixel + 1] : -1;
      if (right >= 0) {
        const id = finalIds[right];
        if (id !== source) {
          addBoundary(components[source], id, 1);
          addBoundary(components[id], source, 1);
        }
      }
      const below = hasBelow ? componentAt[pixel + width] : -1;
      if (below >= 0) {
        const id = finalIds[below];
        if (id !== source) {
          addBoundary(components[source], id, 1);
          addBoundary(components[id], source, 1);
        }
      }
    }
  }
}

function orderByArea(components: Component[]): Uint32Array {
  let order = new Uint32Array(components.length);
  let largest = 0;
  for (let id = 0; id < order.length; id += 1) {
    order[id] = id;
    largest = Math.max(largest, components[id].area);
  }
  // Stable radix passes preserve raster order on equal areas. Qt's typed
  // arrays do not provide sort, and sparse area values rule out a dense table.
  let scratch = new Uint32Array(order.length);
  const offsets = new Uint32Array(256);
  for (let shift = 0; shift < 32 && largest >>> shift; shift += 8) {
    offsets.fill(0);
    for (let i = 0; i < order.length; i += 1)
      offsets[(components[order[i]].area >>> shift) & 255] += 1;
    let offset = 0;
    for (let digit = 0; digit < offsets.length; digit += 1) {
      const count = offsets[digit];
      offsets[digit] = offset;
      offset += count;
    }
    for (let i = 0; i < order.length; i += 1) {
      const id = order[i];
      const digit = (components[id].area >>> shift) & 255;
      scratch[offsets[digit]++] = id;
    }
    const previous = order;
    order = scratch;
    scratch = previous;
  }
  return order;
}

export function findLabelComponents(
  labels: Uint8Array,
  width: number,
  height: number,
): { components: LabelComponent[]; componentAt: Int32Array } {
  const graph = scan(labels, width, height);
  connectComponents(width, height, graph);
  return {
    componentAt: graph.componentAt,
    components: graph.components.map(({ label, area, edges }, id) => {
      const neighbors = new Map<number, number>();
      for (let offset = 0; offset < edges.length; offset += 2) {
        neighbors.set(edges[offset], edges[offset + 1]);
      }
      return { id, label, area, neighbors };
    }),
  };
}

export const mergeComponentsToBudget = (
  labels: Uint8Array,
  width: number,
  height: number,
  palette: LabColor[],
  budget: number,
  minimumArea = 1,
): {
  labels: Uint8Array;
  initial: number;
  remaining: number;
  merged: number;
} => {
  const graph = scan(labels, width, height);
  const { components, componentAt } = graph;
  const initial = components.length;
  if (initial <= budget && minimumArea <= 1)
    return { labels, initial, remaining: initial, merged: 0 };

  connectComponents(width, height, graph);
  const parent = new Int32Array(initial);
  const ordered = orderByArea(components);
  for (let id = 0; id < initial; id += 1) parent[id] = id;
  const find = (id: number): number => {
    while (parent[id] !== id) {
      parent[id] = parent[parent[id]];
      id = parent[id];
    }
    return id;
  };
  const paletteSize = palette.length;
  const differences = Float64Array.from(paletteDifferences(palette));
  let remaining = initial;
  const neighborRoots: number[] = [];
  const boundaryLengths: number[] = [];

  let changed = true;
  while (changed) {
    changed = false;
    for (let position = 0; position < ordered.length; position += 1) {
      const source = ordered[position];
      if (parent[source] !== source) continue;
      const sourceComponent = components[source];
      if (remaining <= budget && sourceComponent.area >= minimumArea) continue;
      const differenceOffset = sourceComponent.label * paletteSize;
      // Keep the original neighbor order and individual boundary lengths.
      // Two entries can resolve to the same root after earlier merges.
      let neighborCount = 0;
      let target = -1;
      let bestDifference = Number.POSITIVE_INFINITY;
      let bestBoundary = -1;
      let bestArea = -1;
      const edges = sourceComponent.edges;
      for (let offset = 0; offset < edges.length; offset += 2) {
        const root = find(edges[offset]);
        const boundary = edges[offset + 1];
        if (root === source) continue;
        neighborRoots[neighborCount] = root;
        boundaryLengths[neighborCount] = boundary;
        neighborCount += 1;
        const colorDifference =
          differences[differenceOffset + components[root].label];
        const area = components[root].area;
        const better =
          target < 0 ||
          colorDifference < bestDifference ||
          (colorDifference === bestDifference &&
            (boundary > bestBoundary ||
              (boundary === bestBoundary && area > bestArea)));
        if (better) {
          target = root;
          bestDifference = colorDifference;
          bestBoundary = boundary;
          bestArea = area;
        }
      }
      if (target < 0) continue;
      parent[source] = target;
      const targetComponent = components[target];
      targetComponent.area += sourceComponent.area;
      // Only the source root changed. Its links were already skipped above.
      for (let index = 0; index < neighborCount; index += 1) {
        const neighborRoot = neighborRoots[index];
        if (neighborRoot === target) continue;
        const boundary = boundaryLengths[index];
        addBoundary(targetComponent, neighborRoot, boundary);
        addBoundary(components[neighborRoot], target, boundary);
      }
      remaining -= 1;
      changed = true;
    }
  }

  if (remaining === initial) return { labels, initial, remaining, merged: 0 };
  const finalLabels = new Uint8Array(initial);
  for (let id = 0; id < initial; id += 1)
    finalLabels[id] = components[find(id)].label;
  const mergedLabels = labels.slice();
  for (let pixel = 0; pixel < componentAt.length; pixel += 1) {
    if (componentAt[pixel] >= 0)
      mergedLabels[pixel] = finalLabels[componentAt[pixel]];
  }
  return {
    labels: mergedLabels,
    initial,
    remaining,
    merged: initial - remaining,
  };
};
