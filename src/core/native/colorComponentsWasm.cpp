#include "colorComponents.hpp"
#include <cstdlib>

extern "C" {

void *svgx_alloc(std::size_t size) {
    return std::malloc(size);
}

void svgx_free(void *buffer) {
    std::free(buffer);
}

int svgx_merge(std::uint8_t *labels, int width, int height, const double *differences,
               int paletteSize, int budget, int minimumArea, svgx::ComponentCounts *counts) {
    constexpr svgx::ComponentLimits limits{
        std::numeric_limits<int>::max(),
        std::numeric_limits<int>::max(),
        std::numeric_limits<std::uint64_t>::max(),
    };
    return svgx::mergeColorComponents(labels, width, height, differences, paletteSize,
        budget, minimumArea, *counts, limits, [] { return false; });
}

}
