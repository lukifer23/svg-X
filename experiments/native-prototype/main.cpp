#include <QGuiApplication>
#include <QIcon>
#include <QQmlApplicationEngine>
#include <QQmlContext>
#include <QQuickImageProvider>
#include <QQuickWindow>
#include <QImageReader>
#include <QBuffer>
#include <QDataStream>
#include <QSvgRenderer>
#include <QPainter>
#include <QFile>
#include <QFileInfo>
#include <QSaveFile>
#include <QJSEngine>
#include <QFutureWatcher>
#include <QQuickStyle>
#include <QtConcurrentRun>
#include <QElapsedTimer>
#include <QJsonDocument>
#include <QJsonObject>
#include <QTextStream>
#include <QMutex>
#include <QMutexLocker>
#include <QThread>
#include <QThreadPool>
#include <QTemporaryDir>
#include <QSettings>
#include <QRegularExpression>
#include <QtMath>
#include <QDir>
#include <QTemporaryFile>
#include <QMetaObject>
#include <QSet>
#include <QTcpServer>
#include <QTcpSocket>
#include <QNetworkInterface>
#include <QTimer>
#include <QJsonArray>
#include <filesystem>
#include <functional>
#include <thread>
#include <vector>
#include <cmath>
#include <limits>
#include <atomic>
#include <memory>
#include <optional>
#include <cstring>
#ifdef SVGX_HAVE_LIBHEIF
#include <libheif/heif.h>
#endif
static_assert(Q_BYTE_ORDER == Q_LITTLE_ENDIAN, "Contour transfer requires a little-endian target");
#ifdef Q_OS_WIN
#include <windows.h>
#include <io.h>
#include <fcntl.h>
#else
#include <fcntl.h>
#include <sys/stat.h>
#include <unistd.h>
#endif

struct Result {
    QByteArray svg, eps, dxf, json, selected, documentJson;
    QImage preview, sourceImage;
    QString error;
    QString warning;
    double elapsedMs = 0;
    QVariantMap timings;
    bool cancelled = false;
};

struct Cancellation {
    std::atomic_bool requested{false};
    std::atomic_bool tracing{false};
    QMutex mutex;
    QSet<QJSEngine *> engines;
    void cancel() {
        requested.store(true);
        QMutexLocker lock(&mutex);
        for (QJSEngine *engine : engines) engine->setInterrupted(true);
    }
};

class RegisteredEngine {
public:
    RegisteredEngine(Cancellation &state, QJSEngine &engine) : m_state(state), m_engine(&engine) {
        QMutexLocker lock(&m_state.mutex);
        m_state.engines.insert(&engine);
        if (m_state.requested.load()) engine.setInterrupted(true);
    }
    ~RegisteredEngine() {
        QMutexLocker lock(&m_state.mutex);
        m_state.engines.remove(m_engine);
    }
private:
    Cancellation &m_state;
    QJSEngine *m_engine;
};

// C++ equivalent of findLabelComponents. The neighbor vector preserves the
// first-seen insertion order used by JS Map to resolve exact merge ties.
class NativeBridge : public QObject {
    Q_OBJECT
public:
    explicit NativeBridge(std::shared_ptr<Cancellation> cancellation) : m_cancellation(std::move(cancellation)) {}
    struct Component {
        int label = 0, area = 0;
        std::vector<std::pair<int, double>> neighbors;
        QHash<int, int> index;
    };
    struct ComponentGraph {
        std::vector<int> componentAt;
        std::vector<Component> entries;
        size_t links = 0;
    };
    static constexpr size_t linkLimit = 16000000;

    std::optional<ComponentGraph> components(const QByteArray &labels, int width, int height,
                                              int budget, int minimumArea) {
        const qint64 length64 = qint64(width) * height;
        // Use the previous packed graph size as a bound on input complexity.
        constexpr qint64 graphSizeLimit = 256LL * 1024 * 1024;
        constexpr size_t componentLimit = 1000000;
        if (width <= 0 || height <= 0 || length64 != labels.size() || length64 > (graphSizeLimit - 8) / 4) return {};
        const int length = int(length64);
        std::vector<int> at(length), parents, areas, colors;
        const auto rootOf = [&](int id) {
            while (parents[id] != id) { parents[id] = parents[parents[id]]; id = parents[id]; }
            return id;
        };
        for (int y = 0; y < height; ++y) {
            if (m_cancellation->requested.load()) return {};
            const int begin = y * width, end = begin + width;
            int previousColor = 255, previousId = -1;
            for (int pixel = begin; pixel < end; ++pixel) {
                const int color = static_cast<unsigned char>(labels.at(pixel));
                int id = -1;
                if (color != 255) {
                    if (color == previousColor) id = previousId;
                    if (y > 0 && static_cast<unsigned char>(labels.at(pixel - width)) == color) {
                        const int above = at[pixel - width];
                        if (id < 0) id = above;
                        else if (above != id) {
                            const int leftRoot = rootOf(id), aboveRoot = rootOf(above);
                            id = qMin(leftRoot, aboveRoot);
                            parents[qMax(leftRoot, aboveRoot)] = id;
                        }
                    }
                    if (id < 0) {
                        if (parents.size() >= componentLimit) return {};
                        id = int(parents.size()); parents.push_back(id); areas.push_back(0); colors.push_back(color);
                    }
                    ++areas[id];
                }
                at[pixel] = id; previousColor = color; previousId = id;
            }
        }
        std::vector<Component> result;
        std::vector<int> finalIds(parents.size());
        for (int id = 0; id < int(parents.size()); ++id) {
            const int parent = parents[id];
            if (parent == id) {
                finalIds[id] = int(result.size()); result.emplace_back();
                result.back().label = colors[id]; result.back().area = areas[id];
            } else { finalIds[id] = finalIds[parent]; result[finalIds[id]].area += areas[id]; }
        }
        if (int(result.size()) <= budget && minimumArea <= 1)
            return ComponentGraph{{}, std::move(result), 0};
        size_t links = 0;
        bool excessiveLinks = false;
        const auto add = [&](int source, int target) {
            Component &component = result[source];
            const auto it = component.index.constFind(target);
            if (it == component.index.cend()) {
                ++links;
                if (links > linkLimit || 8 + length64 * 4 + qint64(result.size()) * 12 + qint64(links) * 8 > graphSizeLimit) {
                    excessiveLinks = true;
                    return;
                }
                component.index.insert(target, int(component.neighbors.size()));
                component.neighbors.emplace_back(target, 1);
            } else ++component.neighbors[it.value()].second;
        };
        for (int y = 0; y < height; ++y) {
            if (m_cancellation->requested.load()) return {};
            const int begin = y * width, end = begin + width;
            for (int pixel = begin; pixel < end; ++pixel) {
                const int provisional = at[pixel];
                if (provisional < 0) continue;
                const int source = finalIds[provisional]; at[pixel] = source;
                if (pixel + 1 < end && at[pixel + 1] >= 0) {
                    const int right = finalIds[at[pixel + 1]];
                    if (right != source) { add(source, right); add(right, source); }
                }
                if (y + 1 < height && at[pixel + width] >= 0) {
                    const int below = finalIds[at[pixel + width]];
                    if (below != source) { add(source, below); add(below, source); }
                }
                if (excessiveLinks) return {};
            }
        }
        if (excessiveLinks) return {};
        return ComponentGraph{std::move(at), std::move(result), links};
    }
    // Preserve JS Map insertion order and stable area ordering: both are
    // observable when two merge candidates have equal scores.
    Q_INVOKABLE QByteArray merge(const QByteArray &labels, int width, int height,
                                 const QVariantList &differences, int paletteSize,
                                 int budget, int minimumArea) {
        if (paletteSize < 1 || paletteSize > 16 || differences.size() != paletteSize * paletteSize) return {};
        auto graph = components(labels, width, height, budget, minimumArea);
        if (!graph || m_cancellation->requested.load()) return {};
        auto &entries = graph->entries;
        const auto &at = graph->componentAt;
        const int length = labels.size(), count = int(entries.size());
        if (count <= budget && minimumArea <= 1) {
            QByteArray output;
            QDataStream out(&output, QIODevice::WriteOnly);
            out.setByteOrder(QDataStream::LittleEndian);
            out << qint32(count) << qint32(count) << qint32(0);
            output.append(labels);
            return output;
        }
        size_t links = graph->links;
        std::vector<int> parent(count), ordered(count);
        for (int i = 0; i < count; ++i) parent[i] = ordered[i] = i;
        std::stable_sort(ordered.begin(), ordered.end(), [&](int a, int b) { return entries[a].area < entries[b].area; });
        std::vector<double> scores; scores.reserve(differences.size());
        for (const QVariant &value : differences) scores.push_back(value.toDouble());
        const auto rootOf = [&](int id) {
            while (parent[id] != id) { parent[id] = parent[parent[id]]; id = parent[id]; }
            return id;
        };
        bool excessiveLinks = false;
        const auto add = [&](int source, int target, double boundary) {
            Component &entry = entries[source]; const auto it = entry.index.constFind(target);
            if (it == entry.index.cend()) {
                if (++links > linkLimit) { excessiveLinks = true; return; }
                entry.index.insert(target, int(entry.neighbors.size())); entry.neighbors.emplace_back(target, boundary);
            }
            else entry.neighbors[it.value()].second += boundary;
        };
        int remaining = count;
        bool changed = true;
        std::vector<std::pair<int, double>> neighbors;
        while (changed) {
            changed = false;
            for (const int source : ordered) {
                if (m_cancellation->requested.load()) return {};
                if (parent[source] != source || (remaining <= budget && entries[source].area >= minimumArea)) continue;
                neighbors.clear(); int target = -1, bestArea = -1; double bestBoundary = -1;
                double bestDifference = std::numeric_limits<double>::infinity();
                for (const auto &neighbor : entries[source].neighbors) {
                    const int root = rootOf(neighbor.first); const double boundary = neighbor.second;
                    if (root == source) continue;
                    neighbors.emplace_back(root, boundary);
                    const double difference = scores[entries[source].label * paletteSize + entries[root].label];
                    const int area = entries[root].area;
                    if (target < 0 || difference < bestDifference || (difference == bestDifference &&
                        (boundary > bestBoundary || (boundary == bestBoundary && area > bestArea)))) {
                        target = root; bestDifference = difference; bestBoundary = boundary; bestArea = area;
                    }
                }
                if (target < 0) continue;
                parent[source] = target; entries[target].area += entries[source].area;
                for (const auto &neighbor : neighbors) {
                    if (neighbor.first == target) continue;
                    add(target, neighbor.first, neighbor.second);
                    add(neighbor.first, target, neighbor.second);
                    if (excessiveLinks) return {};
                }
                --remaining; changed = true;
            }
        }
        QByteArray output; QDataStream out(&output, QIODevice::WriteOnly); out.setByteOrder(QDataStream::LittleEndian);
        out << qint32(count) << qint32(remaining) << qint32(count - remaining);
        QByteArray result = labels;
        if (remaining != count) {
            std::vector<char> finalLabels(count);
            for (int i = 0; i < count; ++i) finalLabels[i] = char(entries[rootOf(i)].label);
            for (int i = 0; i < length; ++i) {
                if ((i & 65535) == 0 && m_cancellation->requested.load()) return {};
                if (at[i] >= 0) result[i] = finalLabels[at[i]];
            }
        }
        output.append(result);
        return out.status() == QDataStream::Ok ? output : QByteArray();
    }
private:
    std::shared_ptr<Cancellation> m_cancellation;
};

static QVariantMap defaultSettings() {
    return {{"threshold", 128}, {"turdSize", 2}, {"turnPolicy", "minority"},
            {"alphaMax", 1.0}, {"optTolerance", 0.2}, {"optCurve", true},
            {"blackOnWhite", true}, {"invert", false}, {"foregroundColor", "#000000"},
            {"backgroundColor", "transparent"}, {"colorSteps", 8}, {"fillStrategy", "dominant"},
            {"strokeWidth", 2.0}, {"maxPaths", 2000}, {"normalizeScanLighting", false},
            {"highestQuality", false}, {"colorCurveFit", false}, {"centerlineCurveFit", false}, {"optimizeSvg", true}};
}

// Port of bitmapToPathList from @cadit-app/potrace-ts (MIT). Curve fitting and
// vector serialization remain shared with the existing production engine.
static QByteArray findContours(const QByteArray &mask, int width, int height,
                               const QVariantMap &settings,
                               const std::shared_ptr<Cancellation> &cancellation,
                               QString &error) {
    QByteArray target = mask;
    QByteArray packed;
    QDataStream out(&packed, QIODevice::WriteOnly);
    out.setByteOrder(QDataStream::LittleEndian);
    out << qint32(0);
    qint32 count = 0;
    const auto at = [width, height](const QByteArray &data, int x, int y) {
        return x >= 0 && y >= 0 && x < width && y < height && data.at(y * width + x) == 1;
    };
    const auto majority = [&](int x, int y) {
        for (int i = 2; i < 5; ++i) {
            int votes = 0;
            for (int a = -i + 1; a <= i - 1; ++a) {
                votes += at(target, x + a, y + i - 1) ? 1 : -1;
                votes += at(target, x + i - 1, y + a - 1) ? 1 : -1;
                votes += at(target, x + a - 1, y - i) ? 1 : -1;
                votes += at(target, x - i, y + a) ? 1 : -1;
            }
            if (votes > 0) return true;
            if (votes < 0) return false;
        }
        return false;
    };
    const QString policy = settings.value("turnPolicy").toString();
    const double turdSize = settings.value("turdSize").toDouble();
    const int length = width * height;
    int index = 0;
    while (index < length) {
        if (cancellation->requested.load()) return {};
        while (index < length && target.at(index) == 0) ++index;
        if (index == length) break;
        const int startX = index % width, startY = index / width;
        int x = startX, y = startY, dx = 0, dy = 1, maxX = x;
        qint64 area = 0;
        const bool hole = !at(mask, x, y);
        std::vector<std::pair<int, int>> points;
        do {
            points.emplace_back(x, y);
            maxX = qMax(maxX, x);
            x += dx; y += dy; area -= qint64(x) * dy;
            if (x == startX && y == startY) break;
            const bool left = at(target, x + (dx + dy - 1) / 2, y + (dy - dx - 1) / 2);
            const bool right = at(target, x + (dx - dy - 1) / 2, y + (dy + dx - 1) / 2);
            bool clockwise = false;
            if (right && !left) {
                if (policy == "black") clockwise = !hole;
                else if (policy == "white") clockwise = hole;
                else if (policy == "majority") clockwise = majority(x, y);
                else if (policy == "minority") clockwise = !majority(x, y);
                else clockwise = true; // right and mirrored-left policies
                const int old = dx;
                if (clockwise) { dx = -dy; dy = old; }
                else { dx = dy; dy = -old; }
            } else if (right) {
                const int old = dx; dx = -dy; dy = old;
            } else if (!left) {
                const int old = dx; dx = dy; dy = -old;
            }
            if ((points.size() & 4095U) == 0 && cancellation->requested.load()) return {};
            if (points.size() > 16000000) { error = QStringLiteral("Image contour exceeds the safe complexity limit."); return {}; }
        } while (true);
        if (area > turdSize) {
            if (area > std::numeric_limits<qint32>::max()) { error = QStringLiteral("Image contour area is too large."); return {}; }
            out << qint32(points.size()) << qint32(area) << qint32(hole ? 1 : 0);
            for (const auto &point : points) out << qint32(point.first) << qint32(point.second);
            if (packed.size() > 256LL * 1024 * 1024) { error = QStringLiteral("Image contours exceed the safe complexity limit."); return {}; }
            ++count;
        }
        int y1 = points.front().second;
        for (size_t i = 1; i < points.size(); ++i) {
            const int px = points[i].first, py = points[i].second;
            if (py != y1) {
                const int minY = qMin(y1, py);
                for (int j = px; j < maxX; ++j) {
                    if (j >= 0 && j < width && minY >= 0 && minY < height) {
                        const int offset = minY * width + j;
                        target[offset] = target.at(offset) == 1 ? 0 : 1;
                    }
                }
                y1 = py;
            }
            if ((i & 4095U) == 0 && cancellation->requested.load()) return {};
        }
    }
    out.device()->seek(0); out << count;
    if (out.status() != QDataStream::Ok) { error = QStringLiteral("Unable to prepare image contours."); return {}; }
    return packed;
}

// Open the selected file itself without following a final-component symlink.
// The byte limit applies to what is actually read, including a growing file.
static QByteArray readInput(const QString &path, QString &error) {
    constexpr qint64 limit = 50LL * 1024 * 1024;
    int fd = -1;
#ifdef Q_OS_WIN
    HANDLE handle = CreateFileW(reinterpret_cast<LPCWSTR>(path.utf16()), GENERIC_READ,
        FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, nullptr, OPEN_EXISTING,
        FILE_ATTRIBUTE_NORMAL | FILE_FLAG_OPEN_REPARSE_POINT, nullptr);
    if (handle == INVALID_HANDLE_VALUE) { error = QStringLiteral("Unable to open image."); return {}; }
    FILE_ATTRIBUTE_TAG_INFO attrs{};
    if (!GetFileInformationByHandleEx(handle, FileAttributeTagInfo, &attrs, sizeof(attrs)) ||
        (attrs.FileAttributes & (FILE_ATTRIBUTE_REPARSE_POINT | FILE_ATTRIBUTE_DIRECTORY))) {
        CloseHandle(handle); error = QStringLiteral("Image must be a regular file."); return {};
    }
    fd = _open_osfhandle(reinterpret_cast<intptr_t>(handle), _O_RDONLY | _O_BINARY);
    if (fd < 0) { CloseHandle(handle); error = QStringLiteral("Unable to open image."); return {}; }
#else
    fd = ::open(QFile::encodeName(path).constData(), O_RDONLY | O_NOFOLLOW | O_CLOEXEC);
    if (fd < 0) { error = QStringLiteral("Unable to open image or image is a symbolic link."); return {}; }
    struct stat info{};
    if (fstat(fd, &info) != 0 || !S_ISREG(info.st_mode)) {
        ::close(fd); error = QStringLiteral("Image must be a regular file."); return {};
    }
#endif
    QFile file;
    if (!file.open(fd, QIODevice::ReadOnly, QFileDevice::AutoCloseHandle)) {
#ifdef Q_OS_WIN
        _close(fd);
#else
        ::close(fd);
#endif
        error = QStringLiteral("Unable to read image."); return {};
    }
    const QByteArray bytes = file.read(limit + 1);
    if (bytes.size() > limit) { error = QStringLiteral("Image exceeds the 50 MB limit."); return {}; }
    if (file.error() != QFileDevice::NoError) { error = file.errorString(); return {}; }
    return bytes;
}

#ifdef SVGX_HAVE_LIBHEIF
static bool isHeif(const QByteArray &input) {
    if (input.size() < 12) return false;
    const auto type = heif_check_filetype(reinterpret_cast<const uint8_t *>(input.constData()), int(input.size()));
    return type == heif_filetype_yes_supported || type == heif_filetype_yes_unsupported;
}

static QImage decodeHeif(const QByteArray &input, QString &error, const std::shared_ptr<Cancellation> &cancellation) {
    using Context = std::unique_ptr<heif_context, decltype(&heif_context_free)>;
    using Handle = std::unique_ptr<heif_image_handle, decltype(&heif_image_handle_release)>;
    using Image = std::unique_ptr<heif_image, decltype(&heif_image_release)>;
    Context context(heif_context_alloc(), heif_context_free);
    if (!context) { error = QStringLiteral("Unable to allocate image decoder."); return {}; }
    heif_context_set_maximum_image_size_limit(context.get(), 32768);
    auto status = heif_context_read_from_memory_without_copy(context.get(), input.constData(), size_t(input.size()), nullptr);
    if (status.code != heif_error_Ok) { error = QStringLiteral("Unable to read AVIF/HEIF image: %1").arg(QString::fromUtf8(status.message)); return {}; }
    heif_image_handle *rawHandle = nullptr;
    status = heif_context_get_primary_image_handle(context.get(), &rawHandle);
    Handle handle(rawHandle, heif_image_handle_release);
    if (status.code != heif_error_Ok || !handle) { error = QStringLiteral("Unable to read AVIF/HEIF image: %1").arg(QString::fromUtf8(status.message)); return {}; }
    const int declaredWidth = heif_image_handle_get_width(handle.get()), declaredHeight = heif_image_handle_get_height(handle.get());
    if (declaredWidth < 1 || declaredHeight < 1 || qint64(declaredWidth) * declaredHeight > 100000000) {
        error = QStringLiteral("Image dimensions are invalid or exceed 100 megapixels."); return {};
    }
    if (cancellation->requested.load()) return {};
    heif_image *rawImage = nullptr;
    status = heif_decode_image(handle.get(), &rawImage, heif_colorspace_RGB, heif_chroma_interleaved_RGBA, nullptr);
    Image decoded(rawImage, heif_image_release);
    if (status.code != heif_error_Ok || !decoded) { error = QStringLiteral("Unable to decode AVIF/HEIF image: %1").arg(QString::fromUtf8(status.message)); return {}; }
    const int width = heif_image_get_width(decoded.get(), heif_channel_interleaved);
    const int height = heif_image_get_height(decoded.get(), heif_channel_interleaved);
    int stride = 0;
    const uint8_t *pixels = heif_image_get_plane_readonly(decoded.get(), heif_channel_interleaved, &stride);
    if (!pixels || width < 1 || height < 1 || qint64(width) * height > 100000000 || qint64(stride) < qint64(width) * 4) {
        error = QStringLiteral("Decoded AVIF/HEIF image has invalid dimensions."); return {};
    }
    QImage result(width, height, QImage::Format_RGBA8888);
    if (result.isNull()) { error = QStringLiteral("Unable to allocate decoded image."); return {}; }
    for (int y = 0; y < height; ++y) {
        if (cancellation->requested.load()) return {};
        std::memcpy(result.scanLine(y), pixels + qint64(y) * stride, size_t(width) * 4);
    }
    return result;
}
#endif

static Result convertImage(const QString &path, const QString &mode, const QVariantMap &settings, std::shared_ptr<Cancellation> cancellation, const QString &onlyFormat) {
    Result output;
    auto cancelled = [&] { output.cancelled = cancellation->requested.load(); return output.cancelled; };
    QElapsedTimer timer; timer.start();
    QByteArray input = readInput(path, output.error);
    if (!output.error.isEmpty() || cancelled()) return output;
    QBuffer buffer(&input);
    if (!buffer.open(QIODevice::ReadOnly)) { output.error = QStringLiteral("Unable to read image."); return output; }
    QImageReader reader(&buffer);
    reader.setAutoTransform(true);
    QImage decoded;
    const bool readableByQt = reader.canRead();
    if (!readableByQt) {
#ifdef SVGX_HAVE_LIBHEIF
        if (isHeif(input)) decoded = decodeHeif(input, output.error, cancellation);
        else
#endif
            output.error = QStringLiteral("Unsupported or invalid image format: %1").arg(reader.errorString());
        if (!output.error.isEmpty() || cancelled()) return output;
        if (decoded.isNull()) { output.error = QStringLiteral("Unable to decode image."); return output; }
    }
    const QSize size = readableByQt ? reader.size() : decoded.size();
    if (!size.isValid() || qint64(size.width()) * size.height() > 100000000) {
        output.error = QStringLiteral("Image dimensions are invalid or exceed 100 megapixels."); return output;
    }
    // QImageReader scales in encoded orientation, then applies EXIF rotation.
    // Calculate the requested box in displayed orientation first.
    const bool rotated = readableByQt && reader.transformation().testFlag(QImageIOHandler::TransformationRotate90);
    QSize target = rotated ? size.transposed() : size;
    bool scaleImage = false;
    if (settings.value("_resizeEnabled").toBool()) {
        const int width = settings.value("_resizeWidth").toInt(), height = settings.value("_resizeHeight").toInt();
        if (width < 1 || height < 1 || width > 8192 || height > 8192) {
            output.error = QStringLiteral("Resize dimensions must be between 1 and 8192."); return output;
        }
        if (settings.value("_resizeAspect", true).toBool()) target.scale(width, height, Qt::KeepAspectRatio);
        else target = QSize(width, height);
        scaleImage = true;
        if (readableByQt) reader.setScaledSize(rotated ? target.transposed() : target);
    } else {
        const int limit = settings.value("highestQuality").toBool() ? 2000 : 1000;
        target.scale(limit, limit, Qt::KeepAspectRatio);
        const QSize encodedTarget = rotated ? target.transposed() : target;
        scaleImage = encodedTarget.width() < size.width() || encodedTarget.height() < size.height();
        if (scaleImage && readableByQt) reader.setScaledSize(encodedTarget);
    }
    const QImage image = (readableByQt ? reader.read() : scaleImage ? decoded.scaled(target, Qt::IgnoreAspectRatio, Qt::SmoothTransformation) : decoded).convertToFormat(QImage::Format_RGBA8888);
    if (cancelled()) return output;
    if (image.isNull()) { output.error = reader.errorString(); return output; }
    QByteArray bytes;
    const bool nativeMask = mode == "bw" && !settings.value("_referenceBw").toBool();
    if (nativeMask) {
        bytes.resize(image.width() * image.height());
        const bool mirrored = settings.value("turnPolicy").toString() == "left";
        const bool invert = settings.value("invert").toBool() || !settings.value("blackOnWhite").toBool();
        const int threshold = settings.value("threshold").toInt();
        for (int y = 0; y < image.height(); ++y) {
            if (cancelled()) return output;
            const uchar *row = image.constScanLine(y);
            for (int x = 0; x < image.width(); ++x) {
                const int sourceX = mirrored ? image.width() - 1 - x : x;
                const uchar *pixel = row + sourceX * 4;
                const double alpha = pixel[3] / 255.0;
                int rgb[3];
                for (int c = 0; c < 3; ++c) {
                    rgb[c] = int(std::floor(pixel[c] * alpha + 255.0 * (1.0 - alpha) + 0.5));
                    if (invert) rgb[c] = 255 - rgb[c];
                }
                const int lum = int(std::floor(0.2126 * rgb[0] + 0.7153 * rgb[1] + 0.0721 * rgb[2] + 0.5));
                bytes[y * image.width() + x] = char(lum <= threshold ? 1 : 0);
            }
        }
    } else {
        bytes = QByteArray(reinterpret_cast<const char *>(image.constBits()), image.sizeInBytes());
    }
    const bool nativeContours = nativeMask && !settings.value("_referenceOutline").toBool();
    if (nativeContours) {
        bytes = findContours(bytes, image.width(), image.height(), settings, cancellation, output.error);
        if (!output.error.isEmpty() || cancelled()) return output;
    }

    const bool eager = settings.value("_eagerExports").toBool();
    // Copy the results before releasing the tracing engine and its heap.
    {
        QFile source(QStringLiteral(":/core.js"));
        if (!source.open(QIODevice::ReadOnly)) { output.error = QStringLiteral("Conversion engine is missing."); return output; }
        NativeBridge bridge(cancellation);
        QJSEngine engine;
        RegisteredEngine registration(*cancellation, engine);
        if (mode == "color" && !settings.value("_referenceColor").toBool()) {
            QJSEngine::setObjectOwnership(&bridge, QJSEngine::CppOwnership);
            engine.globalObject().setProperty("svgxNative", engine.newQObject(&bridge));
        }
        QJSValue result = engine.evaluate(QString::fromUtf8(source.readAll()), QStringLiteral("core.js"));
        if (cancelled()) return output;
        if (result.isError()) { output.error = result.toString(); return output; }
        QJSValue options = engine.toScriptValue(settings);
        options.setProperty("mode", mode);
        options.setProperty("optCurve", settings.value(mode == "color" ? "colorCurveFit" : mode == "centerline" ? "centerlineCurveFit" : "optCurve").toBool());
        const QString functionName = nativeContours
            ? (onlyFormat.isEmpty() ? (eager ? QStringLiteral("convertContoursAll") : QStringLiteral("convertContoursPreview")) : QStringLiteral("convertContours"))
            : nativeMask ? (onlyFormat.isEmpty() ? (eager ? QStringLiteral("convertMaskAll") : QStringLiteral("convertMaskPreview")) : QStringLiteral("convertMask"))
            : (onlyFormat.isEmpty() ? (eager ? QStringLiteral("convertAll") : QStringLiteral("convertPreview")) : QStringLiteral("convert"));
        QJSValue fn = engine.globalObject().property(QStringLiteral("SvgxCore")).property(functionName);
        cancellation->tracing.store(true);
        QJSValueList args{engine.toScriptValue(bytes), image.width(), image.height(), options};
        if (!onlyFormat.isEmpty()) args.append(onlyFormat);
        result = fn.call(args);
        if (cancelled()) return output;
        if (result.isError()) {
            output.error = result.toString() + QStringLiteral(" (line ") + result.property("lineNumber").toString() + QStringLiteral(")");
            return output;
        }
        if (!onlyFormat.isEmpty()) {
            output.selected = result.toString().toUtf8();
        } else {
            output.svg = result.property("svg").toString().toUtf8();
            if (eager) {
                output.eps = result.property("eps").toString().toUtf8();
                output.dxf = result.property("dxf").toString().toUtf8();
                output.json = result.property("json").toString().toUtf8();
            } else {
                output.documentJson = result.property("documentJson").toString().toUtf8();
            }
            output.timings = result.property("timings").toVariant().toMap();
        }
    }
    auto optimizeSvg = [&](const QByteArray &svg) {
        if (!settings.value("optimizeSvg", true).toBool() || mode == "color") return svg;
        QFile optimizer(QStringLiteral(":/svgo.js"));
        if (!optimizer.open(QIODevice::ReadOnly)) { output.warning = QStringLiteral("SVG optimization was unavailable."); return svg; }
        // Evaluating SVGO in the tracing engine reproducibly crashes Qt 6.12's GC
        // during the native self-test. Keep its heap and lifetime independent.
        QJSEngine optimizerEngine;
        RegisteredEngine optimizerRegistration(*cancellation, optimizerEngine);
        QJSValue loaded = optimizerEngine.evaluate(QString::fromUtf8(optimizer.readAll()), QStringLiteral("svgo.js"));
        if (loaded.isError()) { output.warning = QStringLiteral("SVG optimization was unavailable."); return svg; }
        QJSValue optimize = optimizerEngine.globalObject().property("SvgxSvgo").property("run");
        QJSValue optimized = optimize.call({QString::fromUtf8(svg)});
        if (optimized.isError() || !optimized.isString()) { output.warning = QStringLiteral("SVG optimization failed; original SVG retained."); return svg; }
        return optimized.toString().toUtf8();
    };
    if (!onlyFormat.isEmpty()) {
        if (onlyFormat == "svg") output.selected = optimizeSvg(output.selected);
        if (cancelled()) return output;
        output.elapsedMs = timer.nsecsElapsed() / 1000000.0;
        return output;
    }
    output.svg = optimizeSvg(output.svg);
    if (cancelled()) return output;
    output.sourceImage = image;
    QSvgRenderer renderer(output.svg);
    if (!renderer.isValid()) { output.error = QStringLiteral("Generated SVG could not be rendered."); return output; }
    QSize previewSize = renderer.defaultSize();
    previewSize.scale(1000, 1000, Qt::KeepAspectRatio);
    output.preview = QImage(previewSize, QImage::Format_ARGB32_Premultiplied);
    output.preview.fill(Qt::white);
    QPainter painter(&output.preview); renderer.render(&painter); painter.end();
    if (cancelled()) return output;
    output.elapsedMs = timer.nsecsElapsed() / 1000000.0;
    return output;
}

struct SaveResult { QString error; bool cancelled = false; bool saved = false; };

static SaveResult saveConverted(const QString &path, const QString &format, const QByteArray &svg,
                                const QByteArray &documentJson, const std::shared_ptr<Cancellation> &cancellation) {
    SaveResult result;
    auto cancelled = [&] { result.cancelled = cancellation->requested.load(); return result.cancelled; };
    if (cancelled()) return result;
    QByteArray content = svg;
    if (format != "svg") {
        if (!QStringList{"eps", "dxf", "json"}.contains(format) || documentJson.isEmpty()) {
            result.error = QStringLiteral("Unsupported export format or missing vector document."); return result;
        }
        QFile source(QStringLiteral(":/core.js"));
        if (!source.open(QIODevice::ReadOnly)) { result.error = QStringLiteral("Conversion engine is missing."); return result; }
        QJSEngine engine;
        RegisteredEngine registration(*cancellation, engine);
        QJSValue value = engine.evaluate(QString::fromUtf8(source.readAll()), QStringLiteral("core.js"));
        if (cancelled()) return result;
        if (value.isError()) { result.error = value.toString(); return result; }
        QJSValue fn = engine.globalObject().property("SvgxCore").property("serializeCached");
        value = fn.call({QString::fromUtf8(documentJson), format});
        if (cancelled()) return result;
        if (value.isError() || !value.isString()) { result.error = value.toString(); return result; }
        content = value.toString().toUtf8();
    }
    if (content.isEmpty() || content.size() > 25LL * 1024 * 1024) {
        result.error = QStringLiteral("Export is empty or exceeds the 25 MB limit."); return result;
    }
    QSaveFile file(path);
    if (!file.open(QIODevice::WriteOnly) || file.write(content) != content.size()) {
        result.error = file.errorString(); return result;
    }
    if (cancelled()) { file.cancelWriting(); return result; }
    if (!file.commit()) { result.error = file.errorString(); return result; }
    result.saved = true;
    return result;
}

struct BatchResult {
    int completed = 0;
    int failed = 0;
    int total = 0;
    bool cancelled = false;
    bool stoppedOnFailure = false;
    QStringList errors;
    QStringList warnings;
    QStringList completedNames;
    QStringList pendingNames;
    QMap<QString, QString> failedFiles;
};

static std::filesystem::path nativePath(const QString &value) {
#ifdef Q_OS_WIN
    return std::filesystem::path(value.toStdWString());
#else
    return std::filesystem::path(QFile::encodeName(value).constData());
#endif
}

static QString publishUnique(const QString &root, const QString &name, const QString &format,
                             const QByteArray &content, const std::shared_ptr<Cancellation> &cancellation,
                             QString *publishedName = nullptr) {
    if (content.size() > 25LL * 1024 * 1024) return QStringLiteral("Export exceeds the 25 MB limit.");
    QString base = name.toLower();
    base.replace(QRegularExpression(QStringLiteral("[^a-z0-9_-]+")), QStringLiteral("-"));
    base.remove(QRegularExpression(QStringLiteral("^-+|-+$")));
    base = base.left(200);
    if (base.isEmpty()) base = QStringLiteral("image");
    if (QRegularExpression(QStringLiteral("^(con|prn|aux|nul|com[1-9]|lpt[1-9])$")).match(base).hasMatch()) base.prepend("image-");
    QTemporaryFile staged(QDir(root).filePath(QStringLiteral(".svg-x-XXXXXX.tmp")));
    if (!staged.open() || staged.write(content) != content.size() || !staged.flush())
        return QStringLiteral("Could not stage output: ") + staged.errorString();
    staged.close();
    if (cancellation->requested.load()) return QStringLiteral("Cancelled");
    for (int suffix = 0; suffix < 100000; ++suffix) {
        const QString filename = base + (suffix ? QStringLiteral("-") + QString::number(suffix) : QString()) + "." + format;
        std::error_code error;
        // A hard link publishes the completed file without replacing a name
        // claimed by another process. On unsupported filesystems fail closed.
        std::filesystem::create_hard_link(nativePath(staged.fileName()), nativePath(QDir(root).filePath(filename)), error);
        if (!error) { if (publishedName) *publishedName = filename; return {}; }
        if (error != std::errc::file_exists) return QStringLiteral("Could not publish output: ") + QString::fromStdString(error.message());
        if (cancellation->requested.load()) return QStringLiteral("Cancelled");
    }
    return QStringLiteral("Could not find an unused output name.");
}

static BatchResult runBatch(const QString &input, const QString &output, const QString &mode,
                            const QString &format, const QVariantMap &settings,
                            const std::shared_ptr<Cancellation> &cancellation,
                            const QStringList &requested,
                            const std::function<void(int, int, const QString &)> &progress) {
    BatchResult batch;
    const QSet<QString> formats{"png", "jpg", "jpeg", "gif", "bmp", "webp", "avif", "heic", "heif", "tif", "tiff"};
    QFileInfoList files;
    const QSet<QString> selection(requested.cbegin(), requested.cend());
    QSet<QString> missing = selection;
    for (const auto &entry : QDir(input).entryInfoList(QDir::Files | QDir::NoSymLinks, QDir::Name | QDir::IgnoreCase)) {
        if (!formats.contains(entry.suffix().toLower()) || (!selection.isEmpty() && !selection.contains(entry.fileName()))) continue;
        files.append(entry);
        missing.remove(entry.fileName());
    }
    batch.total = files.size() + missing.size();
    // A previously queued file may have disappeared; report it instead of dropping it.
    for (const QString &name : requested) if (missing.remove(name)) {
        const QString message = QStringLiteral("Input is missing or no longer a regular file.");
        batch.failedFiles.insert(name, message);
        if (batch.errors.size() < 20) batch.errors.append(name + ": " + message);
        ++batch.failed;
    }
    std::vector<char> settled(files.size(), 0);
    if (batch.failed > 0 && !settings.value("_skipFailed", true).toBool()) {
        batch.stoppedOnFailure = true;
        cancellation->cancel();
    }
    std::atomic_int next{0};
    QMutex resultMutex;
    const auto worker = [&] {
        while (!cancellation->requested.load()) {
            const int index = next.fetch_add(1);
            if (index >= files.size()) return;
            const QFileInfo file = files.at(index);
            int completed;
            { QMutexLocker lock(&resultMutex); completed = batch.completed + batch.failed; }
            progress(completed, batch.total, file.fileName());
            const Result result = convertImage(file.absoluteFilePath(), mode, settings, cancellation, format);
            if (result.cancelled || cancellation->requested.load()) return;
            QString error = result.error;
            if (error.isEmpty()) error = publishUnique(output, file.completeBaseName(), format, result.selected, cancellation);
            if (error == "Cancelled") return;
            QMutexLocker lock(&resultMutex);
            settled[index] = 1;
            if (!result.warning.isEmpty() && batch.warnings.size() < 20)
                batch.warnings.append(file.fileName() + ": " + result.warning);
            if (error.isEmpty()) { ++batch.completed; batch.completedNames.append(file.fileName()); }
            else {
                ++batch.failed; batch.failedFiles.insert(file.fileName(), error);
                if (batch.errors.size() < 20) batch.errors.append(file.fileName() + ": " + error);
                if (!settings.value("_skipFailed", true).toBool()) {
                    batch.stoppedOnFailure = true;
                    cancellation->cancel();
                }
            }
        }
    };
    // A strict stop must not publish another file after the first failure.
    // Explicit large resizes also use one worker to limit simultaneous working sets.
    const bool largeResize = settings.value("_resizeEnabled").toBool() &&
        qint64(settings.value("_resizeWidth").toInt()) * settings.value("_resizeHeight").toInt() > 1000000;
    const bool serial = largeResize || settings.value("highestQuality").toBool() ||
        !settings.value("_skipFailed", true).toBool();
    const int workers = qMin(int(files.size()), serial ? 1 : 2);
    std::vector<std::thread> threads;
    for (int i = 0; i < workers; ++i) threads.emplace_back(worker);
    for (auto &thread : threads) thread.join();
    for (int i = 0; i < files.size(); ++i) if (!settled[i]) batch.pendingNames.append(files.at(i).fileName());
    batch.cancelled = cancellation->requested.load();
    return batch;
}

class LanServer : public QObject {
public:
    explicit LanServer(QObject *parent = nullptr) : QObject(parent) {
        connect(&m_server, &QTcpServer::newConnection, this, [this] {
            while (QTcpSocket *socket = m_server.nextPendingConnection()) {
                socket->setParent(this);
                // Bound slow clients and buffered request data when LAN sharing is enabled.
                if (m_connections.size() >= 64) { socket->abort(); socket->deleteLater(); continue; }
                m_connections.insert(socket);
                socket->setReadBufferSize(8193);
                connect(socket, &QTcpSocket::disconnected, this, [this, socket] {
                    m_connections.remove(socket); socket->deleteLater();
                });
                QTimer::singleShot(10000, socket, [socket] { socket->disconnectFromHost(); });
                connect(socket, &QTcpSocket::readyRead, this, [this, socket] {
                    QByteArray request = socket->property("request").toByteArray();
                    request += socket->readAll();
                    if (request.size() > 8192) { respond(socket, 431, "text/plain", "Request too large"); return; }
                    if (!request.contains("\r\n\r\n")) { socket->setProperty("request", request); return; }
                    disconnect(socket, &QTcpSocket::readyRead, this, nullptr);
                    const QList<QByteArray> parts = request.left(request.indexOf("\r\n")).split(' ');
                    if (parts.size() != 3 || (parts[0] != "GET" && parts[0] != "HEAD") || !parts[2].startsWith("HTTP/1.")) {
                        respond(socket, 400, "text/plain", "Bad request"); return;
                    }
                    const QUrl url = QUrl::fromEncoded(parts[1], QUrl::StrictMode);
                    const QString path = url.path(QUrl::FullyDecoded);
                    if (!url.isValid() || !url.isRelative() || !url.host().isEmpty() || !parts[1].startsWith('/') || parts[1].startsWith("//") || !path.startsWith('/') || path.contains('\\') || path.split('/').contains("..")) {
                        respond(socket, 400, "text/plain", "Bad path"); return;
                    }
                    QByteArray body, type;
                    if (path == "/api/health") {
                        type = "application/json"; body = "{\"ok\":true,\"lanEnabled\":true}";
                    } else if (path == "/api/network-info") {
                        QJsonArray addresses;
                        for (const QString &item : urls()) addresses.append(item);
                        body = QJsonDocument(QJsonObject{{"localUrl", QString("http://127.0.0.1:%1").arg(m_server.serverPort())}, {"lanEnabled", true}, {"networkUrls", addresses}}).toJson(QJsonDocument::Compact);
                        type = "application/json";
                    } else {
                        const QString name = path == "/" ? "/index.html" : path;
                        if (name != "/index.html" && !name.startsWith("/assets/")) { respond(socket, 404, "text/plain", "Not found"); return; }
                        QFile file(QStringLiteral(":/lan") + name);
                        if (!file.open(QIODevice::ReadOnly)) { respond(socket, 404, "text/plain", "Not found"); return; }
                        body = file.readAll();
                        const QString ext = QFileInfo(name).suffix().toLower();
                        type = ext == "html" ? "text/html; charset=utf-8" : ext == "js" ? "application/javascript; charset=utf-8" : ext == "css" ? "text/css; charset=utf-8" : ext == "svg" ? "image/svg+xml" : "application/octet-stream";
                    }
                    const qint64 length = body.size();
                    respond(socket, 200, type, parts[0] == "HEAD" ? QByteArray() : body, length);
                });
            }
        });
    }
    bool start(quint16 port, bool loopback = false) {
        m_dualStack = false;
        if (loopback) return m_server.listen(QHostAddress::LocalHost, port);
        if (m_server.listen(QHostAddress::Any, port)) {
            m_dualStack = m_server.serverAddress().protocol() != QAbstractSocket::IPv4Protocol;
            return true;
        }
        if (m_server.serverError() != QAbstractSocket::UnsupportedSocketOperationError &&
            m_server.serverError() != QAbstractSocket::SocketAddressNotAvailableError) return false;
        return m_server.listen(QHostAddress::AnyIPv4, port);
    }
    void stop() { m_server.close(); for (auto *socket : findChildren<QTcpSocket *>()) socket->disconnectFromHost(); }
    bool running() const { return m_server.isListening(); }
    quint16 port() const { return m_server.serverPort(); }
    QString error() const { return m_server.errorString(); }
    QStringList urls() const {
        QStringList list;
        for (const auto &interface : QNetworkInterface::allInterfaces()) {
            if (!(interface.flags() & QNetworkInterface::IsUp) || (interface.flags() & QNetworkInterface::IsLoopBack)) continue;
            for (const auto &entry : interface.addressEntries()) {
                if (entry.ip().protocol() == QAbstractSocket::IPv4Protocol && !entry.ip().isLoopback())
                    list << QString("http://%1:%2").arg(entry.ip().toString()).arg(m_server.serverPort());
                else if (m_dualStack && entry.ip().protocol() == QAbstractSocket::IPv6Protocol &&
                         !entry.ip().isLoopback() && !entry.ip().isLinkLocal() && entry.ip().scopeId().isEmpty())
                    list << QString("http://[%1]:%2").arg(entry.ip().toString()).arg(m_server.serverPort());
            }
        }
        list.removeDuplicates(); return list;
    }
private:
    void respond(QTcpSocket *socket, int status, const QByteArray &type, const QByteArray &body, qint64 contentLength = -1) {
        disconnect(socket, &QTcpSocket::readyRead, this, nullptr);
        if (contentLength < 0) contentLength = body.size();
        const QByteArray reason = status == 200 ? "OK" : status == 404 ? "Not Found" : status == 431 ? "Request Header Fields Too Large" : "Bad Request";
        const QByteArray headers = "HTTP/1.1 " + QByteArray::number(status) + " " + reason + "\r\nContent-Type: " + type + "\r\nContent-Length: " + QByteArray::number(contentLength) +
            "\r\nConnection: close\r\nX-Content-Type-Options: nosniff\r\nReferrer-Policy: no-referrer\r\nCross-Origin-Opener-Policy: same-origin\r\nCross-Origin-Resource-Policy: same-origin\r\nPermissions-Policy: camera=(), display-capture=(), geolocation=(), microphone=(), payment=(), usb=()\r\nContent-Security-Policy: default-src 'self'; base-uri 'self'; connect-src 'self' blob:; font-src 'self' data:; form-action 'none'; frame-ancestors 'none'; img-src 'self' blob: data:; object-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; worker-src 'self' blob:\r\n\r\n";
        socket->write(headers); socket->write(body); socket->disconnectFromHost();
    }
    QTcpServer m_server;
    QSet<QTcpSocket *> m_connections;
    bool m_dualStack = false;
};

class PreviewProvider : public QQuickImageProvider {
public:
    PreviewProvider() : QQuickImageProvider(QQuickImageProvider::Image) {}
    void setImages(const QImage &image, const QImage &source) { QMutexLocker lock(&mutex); preview = image; original = source; }
    QImage requestImage(const QString &id, QSize *size, const QSize &) override {
        QMutexLocker lock(&mutex);
        const QImage image = id.startsWith("source") ? original : preview;
        if (size) *size = image.size();
        return image;
    }
private:
    QMutex mutex;
    QImage preview, original;
};

class Backend : public QObject {
    Q_OBJECT
    Q_PROPERTY(QString status READ status NOTIFY changed)
    Q_PROPERTY(QString previewUrl READ previewUrl NOTIFY changed)
    Q_PROPERTY(QUrl sourceUrl READ sourceUrl NOTIFY changed)
    Q_PROPERTY(bool ready READ ready NOTIFY changed)
    Q_PROPERTY(bool hasPreview READ hasPreview NOTIFY changed)
    Q_PROPERTY(QString previewName READ previewName NOTIFY changed)
    Q_PROPERTY(bool busy READ busy NOTIFY changed)
    Q_PROPERTY(QVariantMap settings READ settings NOTIFY changed)
    Q_PROPERTY(bool lanEnabled READ lanEnabled NOTIFY changed)
    Q_PROPERTY(QString lanStatus READ lanStatus NOTIFY changed)
    Q_PROPERTY(bool canResumeBatch READ canResumeBatch NOTIFY changed)
    Q_PROPERTY(bool canRetryBatch READ canRetryBatch NOTIFY changed)
public:
    explicit Backend(PreviewProvider *provider) : m_provider(provider), m_settings(defaultSettings()) {
        QSettings store;
        const QVariantMap saved = store.value("tracing").toMap();
        if (!saved.isEmpty()) updateSettings(saved, false);
        connect(&m_watcher, &QFutureWatcher<Result>::finished, this, [this] {
            const Result result = m_watcher.result();
            m_busy = false;
            if (result.cancelled || (m_cancellation && m_cancellation->requested.load())) {
                m_status = tr("Conversion cancelled.");
            } else if (!result.error.isEmpty()) {
                m_status = tr("Could not convert %1. %2").arg(QFileInfo(m_pendingSource).fileName(), result.error);
            } else {
                m_source = m_pendingSource; m_mode = m_pendingMode;
                m_result = result;
                m_provider->setImages(result.preview, result.sourceImage);
                ++m_revision;
                m_status = tr("Conversion complete in %1 ms.").arg(qRound(result.elapsedMs));
                if (!result.warning.isEmpty()) m_status += " " + result.warning;
            }
            m_pendingSource.clear(); m_pendingMode.clear();
            m_cancellation.reset();
            emit changed();
        });
        connect(&m_batchWatcher, &QFutureWatcher<BatchResult>::finished, this, [this] {
            const BatchResult result = m_batchWatcher.result();
            m_busy = false;
            m_cancellation.reset();
            if (m_batchRetry) {
                for (auto it = result.failedFiles.cbegin(); it != result.failedFiles.cend(); ++it) m_batchFailures[it.key()] = it.value();
                for (const QString &name : result.pendingNames) m_batchFailures[name] = tr("Retry was cancelled.");
            } else {
                m_batchPending = result.pendingNames;
                for (auto it = result.failedFiles.cbegin(); it != result.failedFiles.cend(); ++it) m_batchFailures[it.key()] = it.value();
            }
            m_status = result.stoppedOnFailure ? tr("Batch stopped after an error: %1 completed, %2 failed, %3 total.").arg(result.completed).arg(result.failed).arg(result.total)
                : result.cancelled ? tr("Batch cancelled: %1 completed, %2 failed, %3 total.").arg(result.completed).arg(result.failed).arg(result.total)
                : tr("Batch finished: %1 completed, %2 failed, %3 total.").arg(result.completed).arg(result.failed).arg(result.total);
            if (!result.errors.isEmpty()) m_status += "\n" + result.errors.join("\n");
            if (!result.warnings.isEmpty()) m_status += "\n" + result.warnings.join("\n");
            emit changed();
        });
        connect(&m_saveWatcher, &QFutureWatcher<SaveResult>::finished, this, [this] {
            const SaveResult result = m_saveWatcher.result();
            m_busy = false;
            m_cancellation.reset();
            m_status = result.saved ? tr("File saved.") : result.cancelled ? tr("Export cancelled.") : tr("Could not save: %1").arg(result.error);
            emit changed();
        });
    }
    ~Backend() override {
        shutdown();
    }
    void shutdown() {
        if (m_cancellation) m_cancellation->cancel();
        m_watcher.waitForFinished();
        m_batchWatcher.waitForFinished();
        m_saveWatcher.waitForFinished();
    }
    QString status() const { return m_status; }
    QString previewUrl() const { return m_result.svg.isEmpty() ? QString() : QStringLiteral("image://preview/result?") + QString::number(m_revision); }
    QUrl sourceUrl() const { return m_result.sourceImage.isNull() ? QUrl() : QUrl(QStringLiteral("image://preview/source?") + QString::number(m_revision)); }
    Q_INVOKABLE QString svgSource() const {
        if (m_result.svg.size() > 25LL * 1024 * 1024) return tr("SVG source exceeds the 25 MB display limit.");
        return QString::fromUtf8(m_result.svg);
    }
    bool hasPreview() const { return !m_result.svg.isEmpty(); }
    QString previewName() const { return QFileInfo(m_source).fileName(); }
    bool ready() const { return !m_busy && hasPreview(); }
    bool busy() const { return m_busy; }
    bool canResumeBatch() const { return !m_busy && !m_batchPending.isEmpty(); }
    bool canRetryBatch() const { return !m_busy && !m_batchFailures.isEmpty(); }
    bool lanEnabled() const { return m_lanServer.running(); }
    QString lanStatus() const {
        if (!m_lanServer.running()) return m_lanError.isEmpty() ? tr("LAN sharing is off.") : m_lanError;
        const QStringList addresses = m_lanServer.urls();
        return addresses.isEmpty() ? tr("Sharing is on, but no LAN address was found.") : addresses.join("\n");
    }
    Q_INVOKABLE void setLanEnabled(bool enabled, int port) {
        if (!enabled) { m_lanServer.stop(); m_lanError.clear(); emit changed(); return; }
        if (m_lanServer.running()) return;
        if (port < 1 || port > 65535 || !m_lanServer.start(quint16(port)))
            m_lanError = tr("Could not start LAN sharing: %1").arg(m_lanServer.error());
        else m_lanError.clear();
        emit changed();
    }
    QVariantMap settings() const { return m_settings; }
    Q_INVOKABLE void updateSettings(const QVariantMap &values, bool rerun = true) {
        if (m_busy) return;
        QVariantMap next = defaultSettings();
        const auto number = [&](const char *key, double low, double high) {
            bool ok = false; const double value = values.value(key, next.value(key)).toDouble(&ok);
            if (ok && qIsFinite(value)) next[key] = qBound(low, value, high);
        };
        number("threshold", 0, 255); number("turdSize", 0, 10000); number("alphaMax", 0, 2);
        number("optTolerance", 0, 20); number("colorSteps", 2, 16); number("strokeWidth", 0.1, 100); number("maxPaths", 1, 100000);
        for (const char *key : {"threshold", "turdSize", "colorSteps", "maxPaths"}) next[key] = qRound(next[key].toDouble());
        for (const char *key : {"optCurve", "blackOnWhite", "invert", "normalizeScanLighting", "highestQuality", "colorCurveFit", "centerlineCurveFit", "optimizeSvg"})
            if (values.contains(key)) next[key] = values.value(key).toBool();
        const auto choice = [&](const char *key, const QStringList &allowed) {
            const QString value = values.value(key).toString(); if (allowed.contains(value)) next[key] = value;
        };
        choice("turnPolicy", {"black", "white", "left", "right", "minority", "majority"});
        choice("fillStrategy", {"dominant", "mean", "median", "spread"});
        const QRegularExpression paint(QStringLiteral("^(?:transparent|#[0-9a-fA-F]{3,8})$"));
        for (const char *key : {"foregroundColor", "backgroundColor"}) {
            const QString value = values.value(key).toString(); if (paint.match(value).hasMatch()) next[key] = value;
        }
        m_settings = next;
        QSettings().setValue("tracing", m_settings);
        emit changed();
        if (rerun && !m_source.isEmpty()) openImage(QUrl::fromLocalFile(m_source), m_mode);
    }
    Q_INVOKABLE void openImage(const QUrl &url, const QString &mode) {
        if (m_busy) return;
        if (!url.isLocalFile() || (mode != "bw" && mode != "color" && mode != "centerline")) {
            m_status = tr("Select a local image and a valid conversion mode."); emit changed(); return;
        }
        ++m_generation;
        m_pendingSource = url.toLocalFile(); m_pendingMode = mode; m_busy = true;
        m_cancellation = std::make_shared<Cancellation>();
        m_status = tr("Converting image…"); emit changed();
        m_watcher.setFuture(QtConcurrent::run(convertImage, m_pendingSource, mode, m_settings, m_cancellation, QString()));
    }
    Q_INVOKABLE void cancel() {
        if (m_cancellation && m_busy) {
            m_status = tr("Cancelling…");
            m_cancellation->cancel();
            emit changed();
        }
    }
    Q_INVOKABLE bool startBatch(const QUrl &inputUrl, const QUrl &outputUrl, const QString &mode, const QString &format, const QVariantMap &batchOptions = {}) {
        if (m_busy) return false;
        const QString input = QFileInfo(inputUrl.toLocalFile()).canonicalFilePath();
        const QString output = QFileInfo(outputUrl.toLocalFile()).canonicalFilePath();
        if (!inputUrl.isLocalFile() || !outputUrl.isLocalFile() || !QFileInfo(input).isDir() || !QFileInfo(output).isDir() ||
            !QStringList{"bw", "color", "centerline"}.contains(mode) || !QStringList{"svg", "eps", "dxf", "json"}.contains(format)) {
            m_status = tr("Choose valid input and output folders, a mode and a format."); emit changed(); return false;
        }
        QVariantMap settings = m_settings;
        settings["_skipFailed"] = batchOptions.value("skipFailed", true).toBool();
        settings["_resizeEnabled"] = batchOptions.value("resizeEnabled", false).toBool();
        settings["_resizeWidth"] = batchOptions.value("resizeWidth", 512).toInt();
        settings["_resizeHeight"] = batchOptions.value("resizeHeight", 512).toInt();
        settings["_resizeAspect"] = batchOptions.value("resizeAspect", true).toBool();
        if (settings.value("_resizeEnabled").toBool() &&
            (settings.value("_resizeWidth").toInt() < 1 || settings.value("_resizeWidth").toInt() > 8192 || settings.value("_resizeHeight").toInt() < 1 || settings.value("_resizeHeight").toInt() > 8192)) {
            m_status = tr("Resize dimensions must be between 1 and 8192."); emit changed(); return false;
        }
        m_batchInput = input; m_batchOutput = output; m_batchMode = mode; m_batchFormat = format;
        m_batchSettings = std::move(settings);
        m_batchPending.clear(); m_batchFailures.clear(); m_batchRetryCounts.clear();
        launchBatch({}, false);
        return true;
    }
    Q_INVOKABLE void resumeBatch() { if (canResumeBatch()) launchBatch(m_batchPending, false); }
    Q_INVOKABLE void retryBatch() {
        if (!canRetryBatch()) return;
        const QStringList names = m_batchFailures.keys();
        for (const QString &name : names) ++m_batchRetryCounts[name];
        m_batchFailures.clear();
        launchBatch(names, true);
    }
    Q_INVOKABLE void saveBatchReport() {
        if (m_busy || m_batchFailures.isEmpty()) return;
        QJsonArray failures;
        for (auto it = m_batchFailures.cbegin(); it != m_batchFailures.cend(); ++it)
            failures.append(QJsonObject{{"filename", it.key()}, {"error", it.value()}, {"retryCount", m_batchRetryCounts.value(it.key(), 0)}});
        const QByteArray report = QJsonDocument(QJsonObject{{"failures", failures}}).toJson(QJsonDocument::Indented);
        QString name;
        const QString error = publishUnique(m_batchOutput, "svg-x-batch-failures", "json", report, std::make_shared<Cancellation>(), &name);
        m_status = error.isEmpty() ? tr("Failure report saved as %1.").arg(name) : error;
        emit changed();
    }
    Q_INVOKABLE void changeMode(const QString &mode) {
        if (!m_busy && !m_source.isEmpty()) openImage(QUrl::fromLocalFile(m_source), mode);
    }
    Q_INVOKABLE void saveOutput(const QUrl &url, const QString &format) {
        if (!url.isLocalFile() || !ready()) return;
        const QFileInfo input(m_source), output(url.toLocalFile());
        if (!input.canonicalFilePath().isEmpty() && input.canonicalFilePath() == output.canonicalFilePath()) {
            m_status = tr("Choose a different file to protect the original image."); emit changed(); return;
        }
        if (!QStringList{"svg", "eps", "dxf", "json"}.contains(format)) { m_status = tr("Unsupported export format."); emit changed(); return; }
        ++m_generation;
        m_busy = true; m_cancellation = std::make_shared<Cancellation>();
        m_status = tr("Saving export…"); emit changed();
        m_saveWatcher.setFuture(QtConcurrent::run(saveConverted, url.toLocalFile(), format, m_result.svg, m_result.documentJson, m_cancellation));
    }
signals:
    void changed();
private:
    void launchBatch(const QStringList &files, bool retry) {
        m_batchRetry = retry;
        m_busy = true; m_cancellation = std::make_shared<Cancellation>();
        const quint64 generation = ++m_generation;
        m_lastBatchProgress = 0;
        m_status = tr("Starting batch…"); emit changed();
        const auto progress = [this, generation](int completed, int total, const QString &name) {
            QMetaObject::invokeMethod(this, [this, generation, completed, total, name] {
                if (!m_busy || m_generation != generation || m_cancellation->requested.load() ||
                    completed < m_lastBatchProgress) return;
                m_lastBatchProgress = completed;
                m_status = tr("%1 of %2 finished. Processing %3").arg(completed).arg(total).arg(name);
                emit changed();
            }, Qt::QueuedConnection);
        };
        m_batchWatcher.setFuture(QtConcurrent::run(runBatch, m_batchInput, m_batchOutput, m_batchMode, m_batchFormat, m_batchSettings, m_cancellation, files, std::function<void(int, int, const QString &)>(progress)));
    }
    PreviewProvider *m_provider;
    QFutureWatcher<Result> m_watcher;
    QFutureWatcher<BatchResult> m_batchWatcher;
    QFutureWatcher<SaveResult> m_saveWatcher;
    LanServer m_lanServer;
    QString m_lanError;
    std::shared_ptr<Cancellation> m_cancellation;
    Result m_result;
    QString m_source, m_pendingSource, m_pendingMode;
    QString m_mode = "bw";
    QVariantMap m_settings;
    QVariantMap m_batchSettings;
    QString m_batchInput, m_batchOutput, m_batchMode, m_batchFormat;
    QStringList m_batchPending;
    QMap<QString, QString> m_batchFailures;
    QMap<QString, int> m_batchRetryCounts;
    bool m_batchRetry = false;
    QString m_status = tr("Open an image to convert it.");
    int m_revision = 0;
    int m_lastBatchProgress = 0;
    quint64 m_generation = 0;
    bool m_busy = false;
};

int main(int argc, char **argv) {
    if (argc == 2 && QByteArray(argv[1]) == "--ui-test") {
        qputenv("QT_QPA_PLATFORM", qEnvironmentVariableIsEmpty("SVGX_TEST_PLATFORM") ? QByteArray("offscreen") : qgetenv("SVGX_TEST_PLATFORM"));
        qputenv("QSG_RHI_BACKEND", "software");
        QGuiApplication app(argc, argv);
        QTemporaryDir config;
        if (!config.isValid()) return 1;
        QSettings::setDefaultFormat(QSettings::IniFormat);
        QSettings::setPath(QSettings::IniFormat, QSettings::UserScope, config.path());
        app.setOrganizationName("SVG-X-Test"); app.setApplicationName("SVG-X-UI-Test");
        QQuickStyle::setStyle("Material");
        auto *preview = new PreviewProvider;
        Backend backend(preview);
        QQmlApplicationEngine engine;
        engine.addImageProvider("preview", preview); engine.rootContext()->setContextProperty("backend", &backend);
        engine.load(QUrl("qrc:/Main.qml"));
        if (engine.rootObjects().isEmpty()) return 1;
        QObject *root = engine.rootObjects().first();
        const auto settle = [] {
            QElapsedTimer timer; timer.start();
            while (timer.elapsed() < 350) { QCoreApplication::processEvents(); QThread::msleep(5); }
        };
        const auto capture = [&](const char *fileName) {
            const QString folder = qEnvironmentVariable("SVGX_UI_SCREENSHOT_DIR");
            if (folder.isEmpty()) return true;
            settle();
            auto *window = qobject_cast<QQuickWindow *>(root);
            return window && window->grabWindow().save(QDir(folder).filePath(QString::fromLatin1(fileName)));
        };
        QObject *dialog = root->findChild<QObject *>("settingsDialog");
        QObject *threshold = root->findChild<QObject *>("thresholdControl");
        if (!dialog || !threshold || !QMetaObject::invokeMethod(dialog, "open")) return 1;
        settle();
        if (threshold->property("value").toInt() != 128) return 1;
        if (!dialog->property("visible").toBool() || !threshold->setProperty("value", 77)) return 1;
        if (!QMetaObject::invokeMethod(dialog, "applied")) return 1;
        settle();
        if (backend.settings().value("threshold").toInt() != 77) return 1;
        QObject *batch = root->findChild<QObject *>("batchDialog");
        if (!batch || !QMetaObject::invokeMethod(batch, "open")) return 1;
        settle();
        if (!batch->property("visible").toBool()) return 1;
        if (!capture("02-batch-after.png")) return 1;
        if (!qEnvironmentVariableIsEmpty("SVGX_UI_SCREENSHOT")) {
            auto *window = qobject_cast<QQuickWindow *>(root);
            if (!window || !window->grabWindow().save(qEnvironmentVariable("SVGX_UI_SCREENSHOT"))) return 1;
        }
        if (!QMetaObject::invokeMethod(batch, "close")) return 1;
        const QString input = config.filePath("input"), output = config.filePath("output");
        if (!QDir().mkpath(input) || !QDir().mkpath(output)) return 1;
        QImage image(96, 96, QImage::Format_RGBA8888); image.fill(Qt::white);
        QPainter painter(&image);
        painter.setRenderHint(QPainter::Antialiasing);
        painter.setBrush(Qt::black);
        painter.drawEllipse(QRect(17, 17, 62, 62));
        painter.setBrush(Qt::white);
        painter.setPen(Qt::NoPen);
        painter.drawEllipse(QRect(35, 35, 26, 26));
        painter.end();
        if (!image.save(input + "/valid.png")) return 1;
        QFile broken(input + "/broken.png");
        if (!broken.open(QIODevice::WriteOnly) || broken.write("invalid") != 7) return 1;
        broken.close();
        const auto waitForWork = [&] {
            QElapsedTimer timeout; timeout.start();
            while (backend.busy() && timeout.elapsed() < 15000) { QCoreApplication::processEvents(); QThread::msleep(2); }
            QCoreApplication::processEvents(); return !backend.busy();
        };
        backend.openImage(QUrl::fromLocalFile(input + "/valid.png"), "bw");
        if (!waitForWork() || !backend.ready() || backend.previewUrl().isEmpty()) return 1;
        const QString previousPreview = backend.previewUrl();
        backend.openImage(QUrl::fromLocalFile(broken.fileName()), "color");
        if (!waitForWork() || !backend.ready() || backend.previewUrl() != previousPreview ||
            backend.previewName() != "valid.png") return 1;
        if (!capture("03-preview-after-bad-import.png")) return 1;
        backend.saveOutput(QUrl::fromLocalFile(input + "/valid.png"), "svg");
        if (backend.busy() || !backend.status().contains("protect")) return 1;
        for (const QString &format : {QStringLiteral("svg"), QStringLiteral("eps"), QStringLiteral("dxf"), QStringLiteral("json")}) {
            const QString path = output + "/single." + format;
            backend.saveOutput(QUrl::fromLocalFile(path), format);
            if (!waitForWork() || !QFile::exists(path)) return 1;
        }
        QObject *viewMode = root->findChild<QObject *>("viewMode");
        QObject *zoom = root->findChild<QObject *>("zoomControl");
        QObject *viewer = root->findChild<QObject *>("previewViewer");
        QObject *previewImage = root->findChild<QObject *>("previewImage");
        QObject *sourceDialog = root->findChild<QObject *>("sourceDialog");
        if (!viewMode || !zoom || !viewer || !previewImage || !sourceDialog || !backend.svgSource().contains("<svg")) return 1;
        viewMode->setProperty("currentIndex", 1);
        if (!QMetaObject::invokeMethod(viewMode, "activated", Q_ARG(int, 1))) return 1;
        zoom->setProperty("value", 2.0); settle();
        if (!root->property("showOriginal").toBool() || previewImage->property("width").toDouble() <= viewer->property("width").toDouble()) return 1;
        if (!QMetaObject::invokeMethod(sourceDialog, "open")) return 1;
        settle();
        if (!sourceDialog->property("visible").toBool()) return 1;
        QMetaObject::invokeMethod(sourceDialog, "close");
        if (!backend.startBatch(QUrl::fromLocalFile(input), QUrl::fromLocalFile(output), "bw", "svg")) return 1;
        if (!waitForWork() || !backend.canRetryBatch() || !QFile::exists(output + "/valid.svg")) return 1;
        if (!QMetaObject::invokeMethod(batch, "open") || !capture("04-batch-retry.png") ||
            !QMetaObject::invokeMethod(batch, "close")) return 1;
        const QString otherOutput = config.filePath("other-output");
        if (!QDir().mkpath(otherOutput)) return 1;
        if (backend.startBatch(QUrl::fromLocalFile(input), QUrl::fromLocalFile(otherOutput), "color", "dxf",
                               {{"resizeEnabled", true}, {"resizeWidth", 0}})) return 1;
        if (!backend.canRetryBatch()) return 1;
        backend.saveBatchReport();
        if (!QFile::exists(output + "/svg-x-batch-failures.json")) return 1;
        if (!QFile::remove(broken.fileName()) || !image.save(broken.fileName())) return 1;
        backend.retryBatch();
        if (!waitForWork() || backend.canRetryBatch() || !QFile::exists(output + "/broken.svg") ||
            !QDir(otherOutput).isEmpty()) return 1;
        QTextStream(stdout) << "Native settings, preview, batch, failure report and retry passed." << Qt::endl;
        return 0;
    }
    if (argc == 2 && (QByteArray(argv[1]) == "--serve-test" || QByteArray(argv[1]) == "--serve-dual-test")) {
        QCoreApplication app(argc, argv);
        LanServer server;
        if (!server.start(0, QByteArray(argv[1]) == "--serve-test")) { QTextStream(stderr) << server.error() << Qt::endl; return 1; }
        QTextStream(stdout) << server.port() << Qt::endl;
        return app.exec();
    }
    if (argc == 3 && QByteArray(argv[1]) == "--self-test") {
        qputenv("QT_QPA_PLATFORM", qEnvironmentVariableIsEmpty("SVGX_TEST_PLATFORM") ? QByteArray("offscreen") : qgetenv("SVGX_TEST_PLATFORM"));
        QGuiApplication app(argc, argv);
        QThreadPool::globalInstance()->setMaxThreadCount(qMax(2, QThreadPool::globalInstance()->maxThreadCount()));
        QTemporaryDir dir;
        if (!dir.isValid()) return 1;
        // Alternating labels produce a separate component at every pixel.
        // Reject that input before building an unbounded adjacency graph.
        QByteArray fragmented(1001 * 1001, Qt::Uninitialized);
        for (int y = 0; y < 1001; ++y)
            for (int x = 0; x < 1001; ++x) fragmented[y * 1001 + x] = char((x + y) & 1);
        NativeBridge complexityProbe(std::make_shared<Cancellation>());
        if (complexityProbe.components(fragmented, 1001, 1001, 2000, 1)) {
            QTextStream(stderr) << "Fragmented color image exceeded the component limit." << Qt::endl; return 1;
        }
        const QString sample = dir.filePath("sample.png");
        QImage image(16, 16, QImage::Format_RGBA8888);
        image.fill(QColor(100, 100, 100));
        if (!image.save(sample)) return 1;
        const QString discPath = dir.filePath("disc.png");
        QImage disc(128, 128, QImage::Format_RGBA8888);
        disc.fill(Qt::white);
        for (int y = 0; y < disc.height(); ++y) {
            for (int x = 0; x < disc.width(); ++x) {
                const double dx = x + 0.5 - 64, dy = y + 0.5 - 64;
                if (dx * dx + dy * dy <= 40 * 40)
                    disc.setPixelColor(x, y, QColor(220, 25, 40));
            }
        }
        if (!disc.save(discPath)) return 1;
        const Result circle = convertImage(discPath, "color", defaultSettings(), std::make_shared<Cancellation>(), QString());
        if (!circle.error.isEmpty() || !circle.svg.contains("<circle cx=\"64\" cy=\"64\"") || circle.preview.isNull()) {
            QTextStream(stderr) << "Native color conversion did not produce an editable circle and preview: " << circle.error << Qt::endl;
            return 1;
        }
        // Regression: loading SVGO into the tracing QJSEngine crashed Qt's GC.
        // Exercise real tracing followed by successful optimization, repeatedly.
        for (int attempt = 0; attempt < 2; ++attempt) {
            const Result optimized = convertImage(sample, "bw", defaultSettings(), std::make_shared<Cancellation>(), QString());
            if (!optimized.error.isEmpty() || !optimized.warning.isEmpty() || optimized.svg.isEmpty()) {
                QTextStream(stderr) << "Tracing and SVG optimization failed: " << optimized.error << " " << optimized.warning << Qt::endl;
                return 1;
            }
        }
        for (const QByteArray &format : {QByteArray("png"), QByteArray("bmp"), QByteArray("jpeg"), QByteArray("webp"), QByteArray("tiff")}) {
            const QString filename = dir.filePath(QStringLiteral("decoder.") + QString::fromLatin1(format));
            if (!image.save(filename, format.constData())) {
                QTextStream(stderr) << "Required image plugin could not write " << format << Qt::endl; return 1;
            }
            const Result decoded = convertImage(filename, "bw", defaultSettings(), std::make_shared<Cancellation>(), QString());
            if (!decoded.error.isEmpty() || decoded.svg.isEmpty()) {
                QTextStream(stderr) << "Image plugin failed to read " << format << ": " << decoded.error << Qt::endl; return 1;
            }
        }
        const QString gifPath = dir.filePath("decoder.gif");
        if (!QFile::copy(":/gif-test.gif", gifPath)) return 1;
        const Result gif = convertImage(gifPath, "bw", defaultSettings(), std::make_shared<Cancellation>(), QString());
        if (!gif.error.isEmpty() || gif.svg.isEmpty()) { QTextStream(stderr) << "GIF decoder failed: " << gif.error << Qt::endl; return 1; }
#ifdef SVGX_HAVE_LIBHEIF
        for (const QString &format : {QStringLiteral("avif"), QStringLiteral("heic")}) {
            const QString filename = dir.filePath("decoder." + format);
            if (!QFile::copy(":/" + format + "-test." + format, filename)) return 1;
            QVariantMap resizeSettings = defaultSettings();
            resizeSettings["_resizeEnabled"] = true; resizeSettings["_resizeWidth"] = 60;
            resizeSettings["_resizeHeight"] = 30; resizeSettings["_resizeAspect"] = true;
            const Result converted = convertImage(filename, "bw", resizeSettings, std::make_shared<Cancellation>(), QString());
            if (!converted.error.isEmpty() || !converted.svg.contains("viewBox=\"0 0 20 30\"")) {
                QTextStream(stderr) << "AVIF/HEIF decoder or resize failed for " << format << ": " << converted.error << Qt::endl; return 1;
            }
        }
        QFile avif(":/avif-test.avif");
        if (!avif.open(QIODevice::ReadOnly)) return 1;
        QString avifError;
        const QImage alphaImage = decodeHeif(avif.readAll(), avifError, std::make_shared<Cancellation>());
        if (!avifError.isEmpty() || alphaImage.isNull() || alphaImage.pixelColor(0, 0).alpha() < 110 || alphaImage.pixelColor(0, 0).alpha() > 145 || alphaImage.pixelColor(0, 0).red() < 180) {
            QTextStream(stderr) << "AVIF alpha or color decoding failed: " << avifError << Qt::endl; return 1;
        }
        const QString malformedPath = dir.filePath("malformed.avif");
        QFile malformed(malformedPath);
        if (!malformed.open(QIODevice::WriteOnly) || malformed.write(QByteArray::fromHex("0000001866747970617669660000000061766966")) != 20) return 1;
        malformed.close();
        const Result invalid = convertImage(malformedPath, "color", defaultSettings(), std::make_shared<Cancellation>(), QString());
        if (invalid.error.isEmpty()) { QTextStream(stderr) << "Malformed AVIF was accepted." << Qt::endl; return 1; }
#endif
#ifndef Q_OS_WIN
        const QString link = dir.filePath("link.png");
        if (::symlink(QFile::encodeName(sample).constData(), QFile::encodeName(link).constData()) != 0) return 1;
        QString readError;
        readInput(link, readError);
        if (readError.isEmpty()) { QTextStream(stderr) << "Symbolic link input was not rejected." << Qt::endl; return 1; }
#endif
        QVariantMap low = defaultSettings(), high = defaultSettings();
        const QString orientedPath = dir.filePath("oriented.jpg");
        if (!QFile::copy(":/orientation-test.jpg", orientedPath)) return 1;
        QVariantMap orientedSettings = defaultSettings();
        orientedSettings["_resizeEnabled"] = true; orientedSettings["_resizeWidth"] = 60;
        orientedSettings["_resizeHeight"] = 30; orientedSettings["_resizeAspect"] = true;
        const Result oriented = convertImage(orientedPath, "bw", orientedSettings, std::make_shared<Cancellation>(), QString());
        if (!oriented.error.isEmpty() || !oriented.svg.contains("viewBox=\"0 0 20 30\"")) {
            QTextStream(stderr) << "EXIF-oriented resize failed: " << oriented.error << " " << oriented.svg.left(160) << Qt::endl; return 1;
        }
        orientedSettings["_resizeAspect"] = false;
        const Result stretched = convertImage(orientedPath, "bw", orientedSettings, std::make_shared<Cancellation>(), QString());
        if (!stretched.error.isEmpty() || !stretched.svg.contains("viewBox=\"0 0 60 30\"")) {
            QTextStream(stderr) << "EXIF-oriented stretch failed: " << stretched.error << Qt::endl; return 1;
        }
        low["threshold"] = 40; high["threshold"] = 200;
        const Result first = convertImage(sample, "bw", low, std::make_shared<Cancellation>(), QString());
        const Result second = convertImage(sample, "bw", high, std::make_shared<Cancellation>(), QString());
        if (!first.error.isEmpty() || !second.error.isEmpty() || first.svg == second.svg) {
            QTextStream(stderr) << "Threshold settings did not change output." << Qt::endl; return 1;
        }
        QVariantMap eagerSettings = high; eagerSettings["_eagerExports"] = true;
        const Result eager = convertImage(sample, "bw", eagerSettings, std::make_shared<Cancellation>(), QString());
        for (const QString &format : {QStringLiteral("eps"), QStringLiteral("dxf"), QStringLiteral("json")}) {
            const QString destination = dir.filePath("lazy." + format);
            const SaveResult saved = saveConverted(destination, format, second.svg, second.documentJson, std::make_shared<Cancellation>());
            QFile file(destination);
            const QByteArray expected = format == "eps" ? eager.eps : format == "dxf" ? eager.dxf : eager.json;
            if (!saved.saved || !file.open(QIODevice::ReadOnly) || file.readAll() != expected) {
                QTextStream(stderr) << "On-demand " << format << " export differs from eager serialization." << Qt::endl; return 1;
            }
        }
        const QString protectedOutput = dir.filePath("protected.svg");
        QFile protectedFile(protectedOutput);
        if (!protectedFile.open(QIODevice::WriteOnly) || protectedFile.write("preserve") != 8) return 1;
        protectedFile.close();
        auto cancelledSave = std::make_shared<Cancellation>(); cancelledSave->cancel();
        const SaveResult stoppedSave = saveConverted(protectedOutput, "svg", second.svg, second.documentJson, cancelledSave);
        if (!stoppedSave.cancelled || !protectedFile.open(QIODevice::ReadOnly) || protectedFile.readAll() != "preserve") return 1;
        QImage varied(64, 64, QImage::Format_RGBA8888);
        for (int y = 0; y < varied.height(); ++y) for (int x = 0; x < varied.width(); ++x)
            varied.setPixelColor(x, y, QColor((x * 17 + y * 3) % 256, (x * 7 + y * 11) % 256, (x * 13 + y * 19) % 256, (x * 23 + y * 5) % 256));
        const QString variedPath = dir.filePath("varied.png");
        if (!varied.save(variedPath)) return 1;
        const QStringList policies{"minority", "left", "right", "majority", "black", "white"};
        for (int i = 0; i < 6; ++i) {
            QVariantMap fast = defaultSettings();
            fast["_eagerExports"] = true;
            fast["threshold"] = i * 50; fast["turnPolicy"] = policies[i];
            fast["invert"] = (i & 2) != 0; fast["blackOnWhite"] = (i & 4) == 0;
            QVariantMap reference = fast; reference["_referenceBw"] = true;
            const Result accelerated = convertImage(variedPath, "bw", fast, std::make_shared<Cancellation>(), QString());
            const Result original = convertImage(variedPath, "bw", reference, std::make_shared<Cancellation>(), QString());
            if (!accelerated.error.isEmpty() || !original.error.isEmpty() || accelerated.svg != original.svg || accelerated.eps != original.eps || accelerated.dxf != original.dxf || accelerated.json != original.json) {
                QTextStream(stderr) << "Native B&W preprocessing differs on test " << i << Qt::endl; return 1;
            }
        }
        for (int i = 0; i < 6; ++i) {
            QVariantMap fast = defaultSettings();
            fast["_eagerExports"] = true; fast["colorSteps"] = 3 + (i % 3) * 2;
            fast["fillStrategy"] = QStringList{"dominant", "mean", "spread", "median", "dominant", "spread"}[i];
            fast["colorCurveFit"] = (i % 2) != 0;
            fast["maxPaths"] = QList<int>{1, 7, 1000, 16, 256, 1000}[i];
            fast["turdSize"] = QList<int>{1, 3, 20, 1, 8, 1}[i];
            QVariantMap reference = fast; reference["_referenceColor"] = true;
            const Result accelerated = convertImage(variedPath, "color", fast, std::make_shared<Cancellation>(), QString());
            const Result original = convertImage(variedPath, "color", reference, std::make_shared<Cancellation>(), QString());
            if (!accelerated.error.isEmpty() || !original.error.isEmpty() || accelerated.svg != original.svg || accelerated.eps != original.eps || accelerated.dxf != original.dxf || accelerated.json != original.json) {
                QTextStream(stderr) << "Native color components differ on test " << i << ": " << accelerated.error << " / " << original.error << Qt::endl; return 1;
            }
        }
        QVariantMap fullFast = defaultSettings(); fullFast["optimizeSvg"] = false;
        QVariantMap fullReference = fullFast; fullReference["_referenceBw"] = true;
        const Result fullNative = convertImage(QString::fromLocal8Bit(argv[2]), "bw", fullFast, std::make_shared<Cancellation>(), "svg");
        const Result fullJs = convertImage(QString::fromLocal8Bit(argv[2]), "bw", fullReference, std::make_shared<Cancellation>(), "svg");
        if (!fullNative.error.isEmpty() || !fullJs.error.isEmpty() || fullNative.selected != fullJs.selected) {
            int difference = 0;
            while (difference < fullNative.selected.size() && difference < fullJs.selected.size() && fullNative.selected[difference] == fullJs.selected[difference]) ++difference;
            QTextStream(stderr) << "Native full-size B&W contour output differs from reference at " << difference << ": "
                << fullNative.error << " / " << fullJs.error << " native=" << fullNative.selected.mid(difference, 100)
                << " reference=" << fullJs.selected.mid(difference, 100) << Qt::endl; return 1;
        }
        fullFast["turnPolicy"] = "left"; fullReference["turnPolicy"] = "left";
        const Result fullNativeLeft = convertImage(QString::fromLocal8Bit(argv[2]), "bw", fullFast, std::make_shared<Cancellation>(), "svg");
        const Result fullJsLeft = convertImage(QString::fromLocal8Bit(argv[2]), "bw", fullReference, std::make_shared<Cancellation>(), "svg");
        if (!fullNativeLeft.error.isEmpty() || !fullJsLeft.error.isEmpty() || fullNativeLeft.selected != fullJsLeft.selected) {
            QTextStream(stderr) << "Native mirrored B&W contour output differs from reference." << Qt::endl; return 1;
        }
        QVariantMap colorFast = defaultSettings(), colorReference = colorFast;
        colorReference["_referenceColor"] = true;
        const Result fullColor = convertImage(QString::fromLocal8Bit(argv[2]), "color", colorFast, std::make_shared<Cancellation>(), "svg");
        const Result fullColorJs = convertImage(QString::fromLocal8Bit(argv[2]), "color", colorReference, std::make_shared<Cancellation>(), "svg");
        if (!fullColor.error.isEmpty() || !fullColorJs.error.isEmpty() || fullColor.selected != fullColorJs.selected) {
            QTextStream(stderr) << "Native full-size color components differ: " << fullColor.error << " / " << fullColorJs.error << Qt::endl; return 1;
        }
        auto state = std::make_shared<Cancellation>();
        auto future = QtConcurrent::run(convertImage, QString::fromLocal8Bit(argv[2]), QStringLiteral("color"), defaultSettings(), state, QString());
        QElapsedTimer wait; wait.start();
        bool registered = false;
        while (wait.elapsed() < 5000 && !future.isFinished()) {
            registered = state->tracing.load();
            if (registered) break;
            QThread::msleep(2);
        }
        if (!registered) { state->cancel(); future.waitForFinished(); QTextStream(stderr) << "Engine did not start before cancellation test." << Qt::endl; return 1; }
        state->cancel(); future.waitForFinished();
        if (!future.result().cancelled) { QTextStream(stderr) << "Cancellation did not stop conversion." << Qt::endl; return 1; }
        auto parallelState = std::make_shared<Cancellation>();
        auto firstWorker = QtConcurrent::run(convertImage, QString::fromLocal8Bit(argv[2]), QStringLiteral("color"), defaultSettings(), parallelState, QString());
        auto secondWorker = QtConcurrent::run(convertImage, QString::fromLocal8Bit(argv[2]), QStringLiteral("color"), defaultSettings(), parallelState, QString());
        QElapsedTimer parallelWait; parallelWait.start();
        bool bothRegistered = false;
        while (parallelWait.elapsed() < 10000 && !firstWorker.isFinished() && !secondWorker.isFinished()) {
            { QMutexLocker lock(&parallelState->mutex); bothRegistered = parallelState->engines.size() == 2; }
            if (bothRegistered) break;
            QThread::msleep(2);
        }
        parallelState->cancel(); firstWorker.waitForFinished(); secondWorker.waitForFinished();
        if (!bothRegistered || !firstWorker.result().cancelled || !secondWorker.result().cancelled) {
            QTextStream(stderr) << "Parallel engine cancellation failed." << Qt::endl; return 1;
        }
        const QString inputDir = dir.filePath("input"), outputDir = dir.filePath("output");
        if (!QDir().mkpath(inputDir) || !QDir().mkpath(outputDir) || !QFile::copy(sample, inputDir + "/sample.PNG") || !QFile::copy(sample, inputDir + "/other.png")) return 1;
        QFile existing(outputDir + "/sample.svg");
        if (!existing.open(QIODevice::WriteOnly) || existing.write("preserve") != 8) return 1;
        existing.close();
        const auto noProgress = [](int, int, const QString &) {};
        const BatchResult batch = runBatch(inputDir, outputDir, "bw", "svg", defaultSettings(), std::make_shared<Cancellation>(), {}, noProgress);
        if (batch.total != 2 || batch.completed != 2 || batch.failed || !QFile::exists(outputDir + "/sample-1.svg")) {
            QTextStream(stderr) << "Batch or collision test failed: " << batch.errors.join(", ") << Qt::endl; return 1;
        }
        if (!existing.open(QIODevice::ReadOnly) || existing.readAll() != "preserve") return 1;
        auto stopped = std::make_shared<Cancellation>(); stopped->cancel();
        const BatchResult cancelledBatch = runBatch(inputDir, outputDir, "bw", "svg", defaultSettings(), stopped, {}, noProgress);
        if (!cancelledBatch.cancelled || cancelledBatch.pendingNames.size() != 2) return 1;
        const BatchResult resumed = runBatch(inputDir, outputDir, "bw", "svg", defaultSettings(), std::make_shared<Cancellation>(), cancelledBatch.pendingNames, noProgress);
        if (resumed.completed != 2 || !resumed.pendingNames.isEmpty()) return 1;
        QFile broken(inputDir + "/broken.png");
        if (!broken.open(QIODevice::WriteOnly) || broken.write("broken") != 6) return 1;
        broken.close();
        const BatchResult failed = runBatch(inputDir, outputDir, "bw", "svg", defaultSettings(), std::make_shared<Cancellation>(), {"broken.png"}, noProgress);
        if (failed.failed != 1 || !failed.failedFiles.contains("broken.png")) return 1;
        if (!QFile::remove(broken.fileName()) || !QFile::copy(sample, broken.fileName())) return 1;
        const BatchResult retried = runBatch(inputDir, outputDir, "bw", "svg", defaultSettings(), std::make_shared<Cancellation>(), failed.failedFiles.keys(), noProgress);
        if (retried.completed != 1 || retried.failed != 0) return 1;
        QVariantMap resize = defaultSettings();
        resize["_resizeEnabled"] = true; resize["_resizeWidth"] = 8; resize["_resizeHeight"] = 8; resize["_resizeAspect"] = true;
        const Result resized = convertImage(sample, "bw", resize, std::make_shared<Cancellation>(), "svg");
        if (!resized.error.isEmpty() || !resized.selected.contains("width=\"8\"")) return 1;
        if (!QFile::remove(broken.fileName()) || !broken.open(QIODevice::WriteOnly) || broken.write("invalid") != 7) return 1;
        broken.close();
        QVariantMap stop = defaultSettings(); stop["_skipFailed"] = false;
        const BatchResult stoppedOnFailure = runBatch(inputDir, outputDir, "bw", "svg", stop, std::make_shared<Cancellation>(), {"broken.png", "sample.PNG"}, noProgress);
        if (!stoppedOnFailure.stoppedOnFailure || stoppedOnFailure.failed != 1 ||
            stoppedOnFailure.completed != 0 || stoppedOnFailure.pendingNames != QStringList{"sample.PNG"}) return 1;
        const BatchResult missingFirst = runBatch(inputDir, outputDir, "bw", "svg", stop, std::make_shared<Cancellation>(), {"missing.png", "sample.PNG"}, noProgress);
        if (!missingFirst.stoppedOnFailure || missingFirst.failed != 1 ||
            missingFirst.completed != 0 || missingFirst.pendingNames != QStringList{"sample.PNG"}) return 1;
        const QString stressInput = dir.filePath("stress-input"), stressOutput = dir.filePath("stress-output");
        if (!QDir().mkpath(stressInput) || !QDir().mkpath(stressOutput)) return 1;
        QStringList stressNames;
        for (int i = 0; i < 40; ++i) {
            QImage raster(96 + i, 80 + i, QImage::Format_RGBA8888);
            raster.fill(Qt::white);
            QPainter painter(&raster);
            painter.fillRect(8, 9, 12 + i, 25, Qt::black);
            painter.end();
            const QString name = QStringLiteral("image-%1.png").arg(i, 2, 10, QLatin1Char('0'));
            stressNames.append(name);
            if (!raster.save(QDir(stressInput).filePath(name))) return 1;
        }
        const auto stressState = std::make_shared<Cancellation>();
        const auto pauseAfterEight = [&](int finished, int, const QString &) {
            if (finished >= 8) stressState->cancel();
        };
        QElapsedTimer stressTimer; stressTimer.start();
        const BatchResult paused = runBatch(stressInput, stressOutput, "bw", "svg", defaultSettings(), stressState, {}, pauseAfterEight);
        if (!paused.cancelled || paused.failed || paused.completed < 8 || paused.pendingNames.isEmpty() ||
            paused.completed + paused.pendingNames.size() != stressNames.size()) return 1;
        const BatchResult continued = runBatch(stressInput, stressOutput, "bw", "svg", defaultSettings(), std::make_shared<Cancellation>(), paused.pendingNames, noProgress);
        if (continued.cancelled || continued.failed || continued.completed != paused.pendingNames.size() ||
            !continued.pendingNames.isEmpty() || QDir(stressOutput).entryList({"*.svg"}, QDir::Files).size() != stressNames.size()) return 1;
        for (const QString &name : stressNames) {
            if (!QFile::exists(QDir(stressOutput).filePath(QFileInfo(name).completeBaseName() + ".svg"))) return 1;
        }
        QTextStream(stdout) << "40-file batch cancel and resume passed in " << stressTimer.elapsed() << " ms." << Qt::endl;
        QTextStream(stdout) << "Settings, B&W mask parity, cancellation, batch collision safety, resume, retry, resize and stop-on-error passed." << Qt::endl; return 0;
    }
    if (argc >= 2 && QByteArray(argv[1]) == "--convert") {
        if (argc < 5 || argc > 6) {
            QTextStream(stderr) << "Usage: --convert input mode output [--reference|--color-curves]" << Qt::endl;
            return 1;
        }
#if !defined(Q_OS_WIN) && !defined(Q_OS_MACOS)
        if (qEnvironmentVariableIsEmpty("QT_QPA_PLATFORM")) qputenv("QT_QPA_PLATFORM", "offscreen");
#endif
        QGuiApplication app(argc, argv);
        const QString inputPath = QString::fromLocal8Bit(argv[2]);
        const QString outputPath = QString::fromLocal8Bit(argv[4]);
        const QString canonicalInput = QFileInfo(inputPath).canonicalFilePath();
        if (!canonicalInput.isEmpty() && canonicalInput == QFileInfo(outputPath).canonicalFilePath()) {
            QTextStream(stderr) << "Output would overwrite the input image." << Qt::endl; return 1;
        }
        const QString mode = QString::fromLocal8Bit(argv[3]);
        if (mode != "bw" && mode != "color" && mode != "centerline") {
            QTextStream(stderr) << "Invalid conversion mode." << Qt::endl; return 1;
        }
        QVariantMap conversionSettings = defaultSettings();
        if (argc == 6) {
            const QByteArray option(argv[5]);
            if (option == "--reference") {
                conversionSettings["_referenceBw"] = true;
                conversionSettings["_referenceColor"] = true;
            } else if (option == "--color-curves" && mode == "color") {
                conversionSettings["colorCurveFit"] = true;
            } else {
                QTextStream(stderr) << "Invalid conversion option for this mode." << Qt::endl;
                return 1;
            }
        }
        const Result result = convertImage(inputPath, mode, conversionSettings, std::make_shared<Cancellation>(), QString());
        if (!result.error.isEmpty()) { QTextStream(stderr) << result.error << Qt::endl; return 1; }
        if (result.svg.size() > 25LL * 1024 * 1024) { QTextStream(stderr) << "Export exceeds the 25 MB limit." << Qt::endl; return 1; }
        QSaveFile file(outputPath);
        if (!file.open(QIODevice::WriteOnly) || file.write(result.svg) != result.svg.size() || !file.commit()) { QTextStream(stderr) << file.errorString() << Qt::endl; return 1; }
        QTextStream(stdout) << QJsonDocument(QJsonObject{{"elapsed_ms", result.elapsedMs}, {"svg_bytes", double(result.svg.size())}, {"stages", QJsonObject::fromVariantMap(result.timings)}}).toJson(QJsonDocument::Compact) << Qt::endl;
        return 0;
    }
    QGuiApplication app(argc, argv);
    QQuickStyle::setStyle(QStringLiteral("Material"));
    app.setApplicationName(QStringLiteral("SVG-X Native Prototype"));
    app.setOrganizationName(QStringLiteral("SVG-X"));
    app.setDesktopFileName(QStringLiteral("svgx-native"));
    app.setWindowIcon(QIcon(QStringLiteral(":/icon.svg")));
    auto *preview = new PreviewProvider;
    Backend backend(preview);
    QQmlApplicationEngine engine;
    engine.addImageProvider(QStringLiteral("preview"), preview);
    engine.rootContext()->setContextProperty(QStringLiteral("backend"), &backend);
    engine.load(QUrl(QStringLiteral("qrc:/Main.qml")));
    if (engine.rootObjects().isEmpty()) return 1;
    const int exitCode = app.exec();
    backend.shutdown();
    return exitCode;
}
#include "main.moc"
