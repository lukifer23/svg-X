#pragma once

#include <algorithm>
#include <cstddef>
#include <cstdint>
#include <limits>
#include <unordered_map>
#include <utility>
#include <vector>

namespace svgx {

struct ComponentCounts {
    std::int32_t initial;
    std::int32_t remaining;
};

struct ComponentLimits {
    std::int32_t provisional;
    std::size_t edges;
    std::uint64_t graphBytes;
};

namespace detail {

struct Component {
    int label;
    int area;
    std::vector<std::pair<int, double>> edges;
    std::unordered_map<int, std::size_t> index;
};

inline bool addBoundary(Component &component, int target, double length,
                        std::size_t &edges, std::size_t maximum) {
    // Small lattice regions rarely need a hash table. Keep insertion order
    // through index promotion, because it decides exact merge ties.
    if (component.index.empty()) {
        for (auto &edge : component.edges) {
            if (edge.first == target) {
                edge.second += length;
                return true;
            }
        }
        if (component.edges.size() >= 12) {
            for (std::size_t i = 0; i < component.edges.size(); ++i)
                component.index.emplace(component.edges[i].first, i);
        }
    } else {
        const auto found = component.index.find(target);
        if (found != component.index.end()) {
            component.edges[found->second].second += length;
            return true;
        }
    }
    if (edges >= maximum) return false;
    ++edges;
    if (!component.index.empty()) component.index.emplace(target, component.edges.size());
    component.edges.emplace_back(target, length);
    return true;
}

inline int rootOf(std::vector<int> &parents, int id) {
    while (parents[id] != id) {
        parents[id] = parents[parents[id]];
        id = parents[id];
    }
    return id;
}

} // namespace detail

// Labels are replaced in place after all merges succeed. A cancelled caller
// discards its private label buffer and receives no vector output.
template <class Cancelled>
bool mergeColorComponents(std::uint8_t *labels, int width, int height,
                          const double *differences, int paletteSize,
                          int budget, int minimumArea, ComponentCounts &counts,
                          const ComponentLimits &limits, Cancelled cancelled) {
    using namespace detail;
    const auto pixels = std::int64_t(width) * height;
    if (width <= 0 || height <= 0 || pixels > std::numeric_limits<int>::max() ||
        std::uint64_t(pixels) * 4 + 8 > limits.graphBytes || paletteSize < 1 || paletteSize > 255)
        return false;

    std::vector<int> at(std::size_t(pixels), -1), parents, areas;
    std::vector<std::uint8_t> colors;
    for (int y = 0; y < height; ++y) {
        if (cancelled()) return false;
        const int begin = y * width;
        int previousLabel = 255;
        int previousId = -1;
        for (int pixel = begin; pixel < begin + width; ++pixel) {
            const int label = labels[pixel];
            int id = -1;
            if (label != 255) {
                if (label >= paletteSize) return false;
                if (label == previousLabel) id = previousId;
                if (y > 0 && labels[pixel - width] == label) {
                    const int above = at[pixel - width];
                    if (id < 0) id = above;
                    else if (above != id) {
                        const int leftRoot = rootOf(parents, id);
                        const int aboveRoot = rootOf(parents, above);
                        id = std::min(leftRoot, aboveRoot);
                        parents[std::max(leftRoot, aboveRoot)] = id;
                    }
                }
                if (id < 0) {
                    if (parents.size() >= std::size_t(limits.provisional)) return false;
                    id = int(parents.size());
                    parents.push_back(id);
                    areas.push_back(0);
                    colors.push_back(std::uint8_t(label));
                }
                ++areas[id];
            }
            at[pixel] = id;
            previousLabel = label;
            previousId = id;
        }
    }

    std::vector<Component> components;
    std::vector<int> finalIds(parents.size());
    for (int id = 0; id < int(parents.size()); ++id) {
        if ((id & 65535) == 0 && cancelled()) return false;
        const int parent = parents[id];
        if (parent == id) {
            finalIds[id] = int(components.size());
            components.push_back({colors[id], areas[id], {}, {}});
        } else {
            // Unions point to an earlier provisional ID.
            finalIds[id] = finalIds[parent];
            components[finalIds[id]].area += areas[id];
        }
    }

    const int initial = int(components.size());
    if (initial <= budget && minimumArea <= 1) {
        counts = {initial, initial};
        return !cancelled();
    }

    const std::uint64_t graphBase = 8 + std::uint64_t(pixels) * 4 + std::uint64_t(initial) * 12;
    const auto adjacencyLimit = graphBase < limits.graphBytes
        ? (limits.graphBytes - graphBase) / 8 : 0;
    const auto initialEdgeLimit = std::size_t(std::min<std::uint64_t>(limits.edges, adjacencyLimit));
    std::size_t edges = 0;
    const auto connect = [&](int left, int right) {
        return left == right ||
            (addBoundary(components[left], right, 1, edges, initialEdgeLimit) &&
             addBoundary(components[right], left, 1, edges, initialEdgeLimit));
    };
    for (int y = 0; y < height; ++y) {
        if (cancelled()) return false;
        const int end = (y + 1) * width;
        for (int pixel = y * width; pixel < end; ++pixel) {
            if (at[pixel] < 0) continue;
            const int source = at[pixel] = finalIds[at[pixel]];
            // Right before down preserves the reference lattice edge order.
            if (pixel + 1 < end && at[pixel + 1] >= 0 &&
                !connect(source, finalIds[at[pixel + 1]])) return false;
            if (y + 1 < height && at[pixel + width] >= 0 &&
                !connect(source, finalIds[at[pixel + width]])) return false;
        }
    }

    parents.resize(initial);
    std::vector<int> ordered(initial);
    for (int i = 0; i < initial; ++i) parents[i] = ordered[i] = i;
    std::sort(ordered.begin(), ordered.end(), [&](int left, int right) {
        const int a = components[left].area;
        const int b = components[right].area;
        return a == b ? left < right : a < b;
    });

    int remaining = initial;
    bool changed = true;
    std::vector<std::pair<int, double>> neighbors;
    while (changed) {
        changed = false;
        for (const int source : ordered) {
            if (cancelled()) return false;
            auto &component = components[source];
            if (parents[source] != source || (remaining <= budget && component.area >= minimumArea))
                continue;

            neighbors.clear();
            int target = -1;
            int bestArea = -1;
            double bestBoundary = -1;
            double bestDifference = std::numeric_limits<double>::infinity();
            for (const auto &edge : component.edges) {
                const int root = rootOf(parents, edge.first);
                if (root == source) continue;
                const double boundary = edge.second;
                neighbors.emplace_back(root, boundary);
                const int area = components[root].area;
                const double difference = differences[component.label * paletteSize + components[root].label];
                if (target < 0 || difference < bestDifference ||
                    (difference == bestDifference &&
                     (boundary > bestBoundary || (boundary == bestBoundary && area > bestArea)))) {
                    target = root;
                    bestDifference = difference;
                    bestBoundary = boundary;
                    bestArea = area;
                }
            }
            if (target < 0) continue;
            parents[source] = target;
            components[target].area += component.area;
            for (const auto &neighbor : neighbors) {
                const int root = neighbor.first;
                if (root == target) continue;
                if (!addBoundary(components[target], root, neighbor.second, edges, limits.edges) ||
                    !addBoundary(components[root], target, neighbor.second, edges, limits.edges))
                    return false;
            }
            --remaining;
            changed = true;
        }
    }

    if (remaining != initial) {
        colors.resize(initial);
        for (int id = 0; id < initial; ++id)
            colors[id] = std::uint8_t(components[rootOf(parents, id)].label);
        for (int pixel = 0; pixel < pixels; ++pixel) {
            if ((pixel & 65535) == 0 && cancelled()) return false;
            if (at[pixel] >= 0) labels[pixel] = colors[at[pixel]];
        }
    }
    counts = {initial, remaining};
    return !cancelled();
}

} // namespace svgx
