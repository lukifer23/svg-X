#ifdef _WIN32
#include <winsock2.h>
#endif
#include "../../src/core/native/colorComponents.hpp"
#include "batch-store.hpp"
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
#include <QMetaObject>
#include <QSet>
#include <QTcpServer>
#include <QTcpSocket>
#include <QNetworkInterface>
#include <QTimer>
#include <QJsonArray>
#include <QStandardPaths>
#include <QUuid>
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
#include <sys/socket.h>
#include <sys/stat.h>
#include <unistd.h>
#endif

struct Result {
    QByteArray svg, selected, documentJson;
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

// Qt invokes the same kernel that the browser compiles to WebAssembly.
class NativeBridge : public QObject {
    Q_OBJECT
public:
    explicit NativeBridge(std::shared_ptr<Cancellation> cancellation) : m_cancellation(std::move(cancellation)) {}

    Q_INVOKABLE QByteArray merge(const QByteArray &labels, int width, int height,
                                 const QVariantList &differences, int paletteSize,
                                 int budget, int minimumArea) {
        if (width < 1 || height < 1 || qint64(width) * height != labels.size() ||
            paletteSize < 1 || paletteSize > 16 || differences.size() != paletteSize * paletteSize) return {};
        std::vector<double> scores;
        scores.reserve(differences.size());
        for (const auto &value : differences) scores.push_back(value.toDouble());
        QByteArray result = labels;
        svgx::ComponentCounts counts{};
        constexpr svgx::ComponentLimits limits{1000000, 16000000, 256ULL * 1024 * 1024};
        const auto cancelled = [&] { return m_cancellation->requested.load(); };
        if (!svgx::mergeColorComponents(reinterpret_cast<std::uint8_t *>(result.data()), width, height,
            scores.data(), paletteSize, budget, minimumArea, counts, limits, cancelled)) return {};
        QByteArray output;
        output.reserve(12 + result.size());
        QDataStream out(&output, QIODevice::WriteOnly);
        out.setByteOrder(QDataStream::LittleEndian);
        out << qint32(counts.initial) << qint32(counts.remaining) << qint32(counts.initial - counts.remaining);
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
        QJSValue fn = engine.globalObject().property("SvgxCore").property("convert");
        const QString inputType = nativeContours ? QStringLiteral("contours") : nativeMask ? QStringLiteral("mask") : QStringLiteral("rgba");
        cancellation->tracing.store(true);
        const QJSValue format = onlyFormat.isEmpty() ? QJSValue(QJSValue::UndefinedValue) : QJSValue(onlyFormat);
        const QJSValueList args{engine.toScriptValue(bytes), image.width(), image.height(), options, format, inputType};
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
            output.documentJson = result.property("documentJson").toString().toUtf8();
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
        optimizerEngine.installExtensions(QJSEngine::GarbageCollectionExtension);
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
    QString journalError;
    QStringList errors;
    QStringList warnings;
    QStringList pendingNames;
    QMap<QString, QString> failedFiles;
};

static QString publishUnique(const QString &root, const QString &name, const QString &format,
                             const QByteArray &content, const std::shared_ptr<Cancellation> &cancellation,
                             QString *publishedName = nullptr, BatchStore *store = nullptr,
                             const QString &input = {}, int retries = 0, const QString &priorError = {},
                             QString *journalError = nullptr) {
    if (content.isEmpty() || content.size() > 25LL * 1024 * 1024)
        return QStringLiteral("Export is empty or exceeds the 25 MB limit.");
    QString base = name.toLower();
    base.replace(QRegularExpression(QStringLiteral("[^a-z0-9_-]+")), QStringLiteral("-"));
    base.remove(QRegularExpression(QStringLiteral("^-+|-+$")));
    base = base.left(200);
    if (base.isEmpty()) base = QStringLiteral("image");
    if (QRegularExpression(QStringLiteral("^(con|prn|aux|nul|com[1-9]|lpt[1-9])$")).match(base).hasMatch()) base.prepend("image-");

    const QDir output(root);
    const QString stageName = store ? store->stageName(input) :
        QStringLiteral(".svg-x-") + QUuid::createUuid().toString(QUuid::WithoutBraces) + QStringLiteral(".tmp");
    const QString stagePath = output.filePath(stageName);
    if (store) {
        *journalError = store->checkFolders();
        if (journalError->isEmpty()) *journalError = store->stage(input, retries, priorError);
        if (!journalError->isEmpty()) return *journalError;
    }
    QFile staged(stagePath);
    if (!staged.open(QIODevice::WriteOnly | QIODevice::NewOnly)) {
        if (store) *journalError = QStringLiteral("Could not claim the batch staging file: ") + staged.errorString();
        return QStringLiteral("Could not stage output: ") + staged.errorString();
    }
    // Any failure after opening the stage leaves a recoverable checkpoint until cleanup is confirmed.
    const auto cleanup = [&](const QString &error) {
        if (store) {
            *journalError = store->checkFolders();
            if (journalError->isEmpty()) *journalError = store->stage(input, retries, priorError);
            if (!journalError->isEmpty()) return *journalError;
        }
        if (!staged.remove()) {
            if (store) *journalError = QStringLiteral("Could not remove the batch staging file.");
            return QStringLiteral("Could not remove the batch staging file.");
        }
        return error;
    };
    if (staged.write(content) != content.size() || !flushBatchOutput(staged)) {
        const QString error = QStringLiteral("Could not write the staged export: ") + staged.errorString();
        return cleanup(error);
    }
    staged.close();

    for (int suffix = 0; suffix < 100000; ++suffix) {
        if (cancellation->requested.load()) return cleanup(QStringLiteral("Cancelled"));
        const QString filename = base + (suffix ? QStringLiteral("-") + QString::number(suffix) : QString()) + "." + format;
        if (store) {
            *journalError = store->checkFolders();
            if (journalError->isEmpty()) *journalError = store->publishing(input, stageName, filename, content, retries, priorError);
            if (!journalError->isEmpty()) return *journalError;
        }
        QString error;
        const auto renamed = renameBatchOutput(stagePath, output.filePath(filename), error);
        if (renamed == BatchRename::Published) { if (publishedName) *publishedName = filename; return {}; }
        if (renamed == BatchRename::Failed) return cleanup(QStringLiteral("Could not publish output: ") + error);
    }
    return cleanup(QStringLiteral("Could not find an unused output name."));
}

static BatchResult runBatch(const QString &input, const QString &output, const QString &mode,
                            const QString &format, const QVariantMap &settings,
                            const std::shared_ptr<Cancellation> &cancellation,
                            const QStringList &requested,
                            const std::function<void(int, int, const QString &)> &progress,
                            BatchStore *store = nullptr, const BatchRecovery &recovery = {}) {
    BatchResult batch;
    QFileInfoList files;
    QSet<QString> missing(requested.cbegin(), requested.cend());
    for (const QString &name : BatchStore::listInputs(input)) {
        if (!requested.isEmpty() && !missing.remove(name)) continue;
        files.append(QFileInfo(QDir(input).filePath(name)));
    }
    batch.total = files.size() + missing.size();
    // A previously queued file may have disappeared; report it instead of dropping it.
    for (const QString &name : requested) if (missing.remove(name)) {
        const QString message = QStringLiteral("Input is missing or no longer a regular file.");
        if (store) {
            batch.journalError = store->finish(name, message, recovery.retries.value(name) + int(recovery.failures.contains(name)));
            if (!batch.journalError.isEmpty()) { cancellation->cancel(); return batch; }
        }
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
            const QString name = file.fileName();
            const QString priorError = recovery.failures.value(name);
            const int retries = recovery.retries.value(name) + int(!priorError.isEmpty());
            QString journalError = store ? store->checkFolders() : QString();
            const Result result = journalError.isEmpty() ?
                convertImage(file.absoluteFilePath(), mode, settings, cancellation, format) : Result{};
            if (result.cancelled || cancellation->requested.load()) return;
            QString error = result.error;
            if (journalError.isEmpty() && error.isEmpty())
                error = publishUnique(output, file.completeBaseName(), format, result.selected, cancellation,
                                      nullptr, store, name, retries, priorError, &journalError);
            if (error == "Cancelled") return;
            if (store && journalError.isEmpty()) journalError = store->finish(name, error, retries);
            QMutexLocker lock(&resultMutex);
            if (!journalError.isEmpty()) {
                batch.journalError = journalError;
                cancellation->cancel();
                return;
            }
            settled[index] = 1;
            if (!result.warning.isEmpty() && batch.warnings.size() < 20)
                batch.warnings.append(file.fileName() + ": " + result.warning);
            if (error.isEmpty()) ++batch.completed;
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
        for (const auto &networkInterface : QNetworkInterface::allInterfaces()) {
            if (!(networkInterface.flags() & QNetworkInterface::IsUp) || (networkInterface.flags() & QNetworkInterface::IsLoopBack)) continue;
            for (const auto &entry : networkInterface.addressEntries()) {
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
    static void closeOversizedRequest(QTcpSocket *socket) {
        // Send FIN after the response and drain a bounded amount of trailing request
        // data. Closing a socket with unread data can reset the peer before it sees 431.
        auto drain = [socket, remaining = qsizetype(64 * 1024)]() mutable {
            remaining -= socket->readAll().size();
            if (remaining <= 0) socket->disconnectFromHost();
        };
        drain();
        connect(socket, &QTcpSocket::readyRead, socket, std::move(drain));
        const auto finishWrite = [socket] {
            if (socket->bytesToWrite() || socket->state() != QAbstractSocket::ConnectedState) return;
#ifdef Q_OS_WIN
            const int result = ::shutdown(SOCKET(socket->socketDescriptor()), SD_SEND);
#else
            const int result = ::shutdown(int(socket->socketDescriptor()), SHUT_WR);
#endif
            if (result != 0) socket->disconnectFromHost();
        };
        connect(socket, &QTcpSocket::bytesWritten, socket, finishWrite);
        finishWrite();
        QTimer::singleShot(1000, socket, [socket] { socket->disconnectFromHost(); });
    }

    void respond(QTcpSocket *socket, int status, const QByteArray &type, const QByteArray &body, qint64 contentLength = -1) {
        disconnect(socket, &QTcpSocket::readyRead, this, nullptr);
        if (contentLength < 0) contentLength = body.size();
        const QByteArray reason = status == 200 ? "OK" : status == 404 ? "Not Found" : status == 431 ? "Request Header Fields Too Large" : "Bad Request";
        const QByteArray headers = "HTTP/1.1 " + QByteArray::number(status) + " " + reason + "\r\nContent-Type: " + type + "\r\nContent-Length: " + QByteArray::number(contentLength) +
            "\r\nConnection: close\r\nX-Content-Type-Options: nosniff\r\nReferrer-Policy: no-referrer\r\nCross-Origin-Opener-Policy: same-origin\r\nCross-Origin-Resource-Policy: same-origin\r\nPermissions-Policy: camera=(), display-capture=(), geolocation=(), microphone=(), payment=(), usb=()\r\nContent-Security-Policy: default-src 'self'; base-uri 'self'; connect-src 'self' blob:; font-src 'self' data:; form-action 'none'; frame-ancestors 'none'; img-src 'self' blob: data:; object-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; worker-src 'self' blob:\r\n\r\n";
        socket->write(headers);
        socket->write(body);
        if (status == 431) closeOversizedRequest(socket);
        else socket->disconnectFromHost();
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
    explicit Backend(PreviewProvider *provider, const QString &batchDirectory = {})
        : m_provider(provider), m_settings(defaultSettings()),
          m_batchStore(batchDirectory.isEmpty() ? QDir(QStandardPaths::writableLocation(QStandardPaths::AppLocalDataLocation)).filePath("batch") : batchDirectory) {
        refreshBatchRecovery();
        if (!m_batchRecoveryError.isEmpty()) m_status = m_batchRecoveryError;
        else if (canResumeBatch() || canRetryBatch()) m_status = tr("Saved batch available in Batch conversion.");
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
            refreshBatchRecovery();
            m_status = result.stoppedOnFailure ? tr("Batch stopped after an error: %1 completed, %2 failed, %3 total.").arg(result.completed).arg(result.failed).arg(result.total)
                : result.cancelled ? tr("Batch cancelled: %1 completed, %2 failed, %3 total.").arg(result.completed).arg(result.failed).arg(result.total)
                : tr("Batch finished: %1 completed, %2 failed, %3 total.").arg(result.completed).arg(result.failed).arg(result.total);
            if (!result.errors.isEmpty()) m_status += "\n" + result.errors.join("\n");
            if (!result.warnings.isEmpty()) m_status += "\n" + result.warnings.join("\n");
            if (!result.journalError.isEmpty()) m_status += "\n" + result.journalError;
            if (!m_batchRecoveryError.isEmpty() && m_batchRecoveryError != result.journalError)
                m_status += "\n" + m_batchRecoveryError;
            emit changed();
            emit batchFinished(result.failed == 0 && !result.cancelled && result.journalError.isEmpty() &&
                               m_batchRecoveryError.isEmpty());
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
    bool canResumeBatch() const { return !m_busy && (!m_batchRecovery.pending.isEmpty() || !m_batchRecoveryError.isEmpty()); }
    bool canRetryBatch() const { return !m_busy && m_batchRecoveryError.isEmpty() && !m_batchRecovery.failures.isEmpty(); }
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
        if (!refreshBatchRecovery()) return batchError(m_batchRecoveryError);
        const QStringList files = BatchStore::listInputs(input);
        if (files.isEmpty()) return batchError(tr("No supported images found in the input folder."));
        const QString error = m_batchStore.start({input, output, mode, format, settings, files});
        if (!error.isEmpty()) return batchError(error);
        m_batchRecovery = {files, {}, {}};
        launchBatch(files);
        return true;
    }
    Q_INVOKABLE void resumeBatch() { continueBatch(false); }
    Q_INVOKABLE void retryBatch() { continueBatch(true); }
    Q_INVOKABLE void saveBatchReport() {
        if (!canRetryBatch()) return;
        const QString folderError = m_batchStore.checkFolders();
        if (!folderError.isEmpty()) { batchError(folderError); return; }
        QJsonArray failures;
        for (auto it = m_batchRecovery.failures.cbegin(); it != m_batchRecovery.failures.cend(); ++it)
            failures.append(QJsonObject{{"filename", it.key()}, {"error", it.value()}, {"retryCount", m_batchRecovery.retries.value(it.key())}});
        const QByteArray report = QJsonDocument(QJsonObject{{"failures", failures}}).toJson(QJsonDocument::Indented);
        QString name;
        const QString error = publishUnique(m_batchStore.job().output, "svg-x-batch-failures", "json", report,
                                            std::make_shared<Cancellation>(), &name);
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
    void batchFinished(bool succeeded);
private:
    bool batchError(const QString &error) {
        m_status = error;
        emit changed();
        return false;
    }
    bool refreshBatchRecovery() {
        m_batchRecoveryError = m_batchStore.load();
        if (m_batchRecoveryError.isEmpty()) m_batchRecoveryError = m_batchStore.recover(m_batchRecovery);
        return m_batchRecoveryError.isEmpty();
    }
    void continueBatch(bool retry) {
        if (m_busy) return;
        if (!refreshBatchRecovery()) { batchError(m_batchRecoveryError); return; }
        const QStringList files = retry ? m_batchRecovery.failures.keys() : m_batchRecovery.pending;
        if (files.isEmpty()) { batchError(tr("No files are waiting for this batch action.")); return; }
        const QString error = m_batchStore.checkFolders();
        if (!error.isEmpty()) { batchError(error); return; }
        launchBatch(files);
    }
    void launchBatch(const QStringList &files) {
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
        const auto cancellation = m_cancellation;
        m_batchWatcher.setFuture(QtConcurrent::run([this, files, cancellation, progress] {
            const auto &job = m_batchStore.job();
            return runBatch(job.input, job.output, job.mode, job.format, job.settings, cancellation,
                            files, progress, &m_batchStore, m_batchRecovery);
        }));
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
    BatchStore m_batchStore;
    BatchRecovery m_batchRecovery;
    QString m_batchRecoveryError;
    QString m_status = tr("Open an image to convert it.");
    int m_revision = 0;
    int m_lastBatchProgress = 0;
    quint64 m_generation = 0;
    bool m_busy = false;
};

static bool testBatchCheckpoints(QDir root, const QByteArray &svg) {
    if (!root.mkdir("checkpoint-input") || !root.mkdir("checkpoint-output")) return false;
    const QString input = root.filePath("checkpoint-input"), output = root.filePath("checkpoint-output");
    const QString state = root.filePath("checkpoint-store");
    const QString committed = "committed.png", interrupted = "interrupted.png";
    const auto stageExport = [&](BatchStore &store, const QString &inputName, const QString &target) {
        const QString stage = store.stageName(inputName);
        if (!store.stage(inputName, 0, {}).isEmpty()) return QString();
        QFile file(QDir(output).filePath(stage));
        if (!file.open(QIODevice::WriteOnly | QIODevice::NewOnly) || file.write(svg) != svg.size() || !flushBatchOutput(file))
            return QString();
        file.close();
        if (!store.publishing(inputName, stage, target, svg, 0, {}).isEmpty()) return QString();
        return file.fileName();
    };
    {
        BatchStore store(state);
        if (!store.start({input, output, "color", "svg", defaultSettings(), {committed, interrupted}}).isEmpty()) return false;
        const QString publishedStage = stageExport(store, committed, "committed.svg");
        const QString interruptedStage = stageExport(store, interrupted, "interrupted.svg");
        QString error;
        if (publishedStage.isEmpty() || interruptedStage.isEmpty() ||
            renameBatchOutput(publishedStage, QDir(output).filePath("committed.svg"), error) != BatchRename::Published)
            return false;
        QFile existing(QDir(output).filePath("interrupted.svg"));
        if (!existing.open(QIODevice::WriteOnly | QIODevice::NewOnly) || existing.write(svg) != svg.size()) return false;
        existing.close();
        if (renameBatchOutput(interruptedStage, existing.fileName(), error) != BatchRename::Exists) return false;
    }
    BatchStore restarted(state);
    BatchRecovery recovery;
    if (!restarted.load().isEmpty()) return false;
    if (!root.rename("checkpoint-output", "checkpoint-disconnected") || !root.mkdir("checkpoint-output")) return false;
    if (restarted.recover(recovery).isEmpty()) return false;
    if (!root.rmdir("checkpoint-output") || !root.rename("checkpoint-disconnected", "checkpoint-output")) return false;
    if (!restarted.recover(recovery).isEmpty() || recovery.pending != QStringList{interrupted} ||
        !recovery.failures.isEmpty() || QFile::exists(QDir(output).filePath(restarted.stageName(interrupted))))
        return false;
    for (const QString &name : QStringList{"committed.svg", "interrupted.svg"}) {
        QFile file(QDir(output).filePath(name));
        if (!file.open(QIODevice::ReadOnly) || file.readAll() != svg) return false;
    }
    return true;
}

static int batchCommand(QCoreApplication &app, QStringList args) {
    const auto usage = [] {
        QTextStream(stderr) << "Usage: --batch input-directory output-directory bw|color|centerline svg|eps|dxf|json [width height]\n"
                              "       --resume-batch | --retry-batch\n"
                              "       Put --state-dir path directly after the batch command to use a separate queue." << Qt::endl;
        return 1;
    };
    const bool start = args.at(1) == "--batch";
    QString directory;
    if (args.size() >= 4 && args.at(2) == "--state-dir") {
        args.removeAt(2);
        directory = QFileInfo(args.takeAt(2)).absoluteFilePath();
    }
    if (start && args.size() != 6 && args.size() != 8) return usage();
    if (!start && args.size() != 2) return usage();
    Backend backend(nullptr, directory);
    QObject::connect(&backend, &Backend::batchFinished, &app, [&](bool succeeded) {
        QTextStream(succeeded ? stdout : stderr) << backend.status() << Qt::endl;
        app.exit(succeeded ? 0 : 1);
    });
    if (start) {
        QVariantMap options;
        if (args.size() == 8)
            options = {{"resizeEnabled", true}, {"resizeWidth", args.at(6).toInt()}, {"resizeHeight", args.at(7).toInt()}};
        backend.startBatch(QUrl::fromLocalFile(QFileInfo(args.at(2)).absoluteFilePath()),
                           QUrl::fromLocalFile(QFileInfo(args.at(3)).absoluteFilePath()),
                           args.at(4), args.at(5), options);
    } else if (args.at(1) == "--resume-batch") backend.resumeBatch();
    else backend.retryBatch();
    if (!backend.busy()) {
        QTextStream(stderr) << backend.status() << Qt::endl;
        return 1;
    }
    return app.exec();
}

static void setDesktopIdentity() {
    QCoreApplication::setApplicationName(QStringLiteral("SVG-X Native Prototype"));
    QCoreApplication::setOrganizationName(QStringLiteral("SVG-X"));
}

static void configureHeadlessPlatform(const QByteArray &platform) {
    qputenv("QT_QPA_PLATFORM", platform.isEmpty() ? QByteArray("offscreen") : platform);
    if (qgetenv("QT_QPA_PLATFORM") == "offscreen") qunsetenv("QT_QPA_PLATFORMTHEME");
}

int main(int argc, char **argv) {
    if (argc == 2 && QByteArray(argv[1]) == "--ui-test") {
        configureHeadlessPlatform(qgetenv("SVGX_TEST_PLATFORM"));
        qputenv("QT_QUICK_BACKEND", "software");
        QGuiApplication app(argc, argv);
        QTemporaryDir config;
        if (!config.isValid()) return 1;
        QSettings::setDefaultFormat(QSettings::IniFormat);
        QSettings::setPath(QSettings::IniFormat, QSettings::UserScope, config.path());
        app.setOrganizationName("SVG-X-Test"); app.setApplicationName("SVG-X-UI-Test");
        QQuickStyle::setStyle("Material");
        auto *preview = new PreviewProvider;
        Backend backend(preview, config.filePath("batch"));
        const auto failUi = [&](const char *step) {
            QTextStream(stderr) << "Native UI test failed at " << step
                                << ". Backend status: " << backend.status() << Qt::endl;
            return 1;
        };
        QQmlApplicationEngine engine;
        engine.addImageProvider("preview", preview); engine.rootContext()->setContextProperty("backend", &backend);
        engine.load(QUrl("qrc:/Main.qml"));
        if (engine.rootObjects().isEmpty()) return failUi("load the window");
        QObject *root = engine.rootObjects().first();
        auto *window = qobject_cast<QQuickWindow *>(root);
        QElapsedTimer exposure;
        exposure.start();
        while (window && !window->isExposed() && exposure.elapsed() < 5000) {
            QCoreApplication::processEvents();
            QThread::msleep(5);
        }
        if (!window || !window->isExposed()) return failUi("expose the window");
        const auto settle = [] {
            QElapsedTimer timer; timer.start();
            while (timer.elapsed() < 350) { QCoreApplication::processEvents(); QThread::msleep(5); }
        };
        const auto capture = [&](const char *fileName) {
            const QString folder = qEnvironmentVariable("SVGX_UI_SCREENSHOT_DIR");
            if (folder.isEmpty()) return true;
            settle();
            return window->grabWindow().save(QDir(folder).filePath(QString::fromLatin1(fileName)));
        };
        QObject *dialog = root->findChild<QObject *>("settingsDialog");
        QObject *threshold = root->findChild<QObject *>("thresholdControl");
        if (!dialog || !threshold || !QMetaObject::invokeMethod(dialog, "open")) return failUi("open settings");
        settle();
        if (threshold->property("value").toInt() != 128) {
            QTextStream(stderr) << "Threshold control: " << threshold->property("value").toInt()
                                << ". Backend threshold: " << backend.settings().value("threshold").toInt()
                                << ". Dialog visible: " << dialog->property("visible").toBool() << Qt::endl;
            return failUi("read default threshold");
        }
        if (!dialog->property("visible").toBool() || !threshold->setProperty("value", 77)) return failUi("edit settings");
        if (!QMetaObject::invokeMethod(dialog, "applied")) return failUi("apply settings");
        settle();
        if (backend.settings().value("threshold").toInt() != 77) return failUi("persist the threshold");
        QObject *batch = root->findChild<QObject *>("batchDialog");
        if (!batch || !QMetaObject::invokeMethod(batch, "open")) return failUi("open batch");
        settle();
        if (!batch->property("visible").toBool()) return failUi("show batch");
        if (!capture("02-batch-after.png")) return failUi("capture the batch dialog");
        if (!qEnvironmentVariableIsEmpty("SVGX_UI_SCREENSHOT")) {
            if (!window->grabWindow().save(qEnvironmentVariable("SVGX_UI_SCREENSHOT"))) return failUi("save the requested window screenshot");
        }
        if (!QMetaObject::invokeMethod(batch, "close")) return failUi("close batch");
        const QString input = config.filePath("input"), output = config.filePath("output");
        if (!QDir().mkpath(input) || !QDir().mkpath(output)) return failUi("create batch directories");
        QImage image(96, 96, QImage::Format_RGBA8888); image.fill(Qt::white);
        QPainter painter(&image);
        painter.setRenderHint(QPainter::Antialiasing);
        painter.setBrush(Qt::black);
        painter.drawEllipse(QRect(17, 17, 62, 62));
        painter.setBrush(Qt::white);
        painter.setPen(Qt::NoPen);
        painter.drawEllipse(QRect(35, 35, 26, 26));
        painter.end();
        if (!image.save(input + "/valid.png")) return failUi("save the input fixture");
        QFile broken(input + "/broken.png");
        if (!broken.open(QIODevice::WriteOnly) || broken.write("invalid") != 7) return failUi("write the broken input");
        broken.close();
        const auto waitForWork = [&] {
            QElapsedTimer timeout; timeout.start();
            while (backend.busy() && timeout.elapsed() < 15000) { QCoreApplication::processEvents(); QThread::msleep(2); }
            QCoreApplication::processEvents(); return !backend.busy();
        };
        backend.openImage(QUrl::fromLocalFile(input + "/valid.png"), "bw");
        if (!waitForWork() || !backend.ready() || backend.previewUrl().isEmpty()) return failUi("convert the first preview");
        const QString previousPreview = backend.previewUrl();
        backend.openImage(QUrl::fromLocalFile(broken.fileName()), "color");
        if (!waitForWork() || !backend.ready() || backend.previewUrl() != previousPreview ||
            backend.previewName() != "valid.png") return failUi("retain the preview after a failed import");
        if (!capture("03-preview-after-bad-import.png")) return failUi("capture the retained preview");
        backend.saveOutput(QUrl::fromLocalFile(input + "/valid.png"), "svg");
        if (backend.busy() || !backend.status().contains("protect")) return failUi("protect the source image");
        for (const QString &format : {QStringLiteral("svg"), QStringLiteral("eps"), QStringLiteral("dxf"), QStringLiteral("json")}) {
            const QString path = output + "/single." + format;
            backend.saveOutput(QUrl::fromLocalFile(path), format);
            if (!waitForWork() || !QFile::exists(path)) return failUi("save the selected export");
        }
        QObject *viewMode = root->findChild<QObject *>("viewMode");
        QObject *zoom = root->findChild<QObject *>("zoomControl");
        QObject *viewer = root->findChild<QObject *>("previewViewer");
        QObject *previewImage = root->findChild<QObject *>("previewImage");
        QObject *sourceDialog = root->findChild<QObject *>("sourceDialog");
        if (!viewMode || !zoom || !viewer || !previewImage || !sourceDialog || !backend.svgSource().contains("<svg")) return failUi("find preview controls and SVG source");
        viewMode->setProperty("currentIndex", 1);
        if (!QMetaObject::invokeMethod(viewMode, "activated", Q_ARG(int, 1))) return failUi("switch to the original preview");
        zoom->setProperty("value", 2.0); settle();
        if (!root->property("showOriginal").toBool() || previewImage->property("width").toDouble() <= viewer->property("width").toDouble()) return failUi("zoom the original preview");
        if (!QMetaObject::invokeMethod(sourceDialog, "open")) return failUi("open SVG source");
        settle();
        if (!sourceDialog->property("visible").toBool()) return failUi("show SVG source");
        QMetaObject::invokeMethod(sourceDialog, "close");
        if (!backend.startBatch(QUrl::fromLocalFile(input), QUrl::fromLocalFile(output), "bw", "svg")) return failUi("start batch conversion");
        if (!waitForWork() || !backend.canRetryBatch() || !QFile::exists(output + "/valid.svg")) return failUi("finish batch conversion with a recoverable failure");
        if (!QMetaObject::invokeMethod(batch, "open") || !capture("04-batch-retry.png") ||
            !QMetaObject::invokeMethod(batch, "close")) return failUi("open and close the batch recovery dialog");
        const QString otherOutput = config.filePath("other-output");
        if (!QDir().mkpath(otherOutput)) return failUi("create the alternative output directory");
        if (backend.startBatch(QUrl::fromLocalFile(input), QUrl::fromLocalFile(otherOutput), "color", "dxf",
                               {{"resizeEnabled", true}, {"resizeWidth", 0}})) return failUi("reject invalid batch settings");
        if (!backend.canRetryBatch()) return failUi("preserve the recovery queue");
        backend.saveBatchReport();
        if (!QFile::exists(output + "/svg-x-batch-failures.json")) return failUi("save the batch report");
        if (!QFile::remove(broken.fileName()) || !image.save(broken.fileName())) return failUi("repair the batch fixture");
        backend.retryBatch();
        if (!waitForWork() || backend.canRetryBatch() || !QFile::exists(output + "/broken.svg") ||
            !QDir(otherOutput).isEmpty()) return failUi("retry the failed image in the original directory");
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
        configureHeadlessPlatform(qgetenv("SVGX_TEST_PLATFORM"));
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
        if (!complexityProbe.merge(fragmented, 1001, 1001, {0, 1, 1, 0}, 2, 2000, 1).isEmpty()) {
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
        if (!circle.error.isEmpty() || circle.svg.isEmpty() || !testBatchCheckpoints(QDir(QFileInfo(dir.path()).canonicalFilePath()), circle.svg)) {
            QTextStream(stderr) << "Batch publication checkpoint recovery failed." << Qt::endl;
            return 1;
        }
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
        for (const QString &format : {QStringLiteral("eps"), QStringLiteral("dxf"), QStringLiteral("json")}) {
            const QString destination = dir.filePath("lazy." + format);
            const SaveResult saved = saveConverted(destination, format, second.svg, second.documentJson, std::make_shared<Cancellation>());
            QFile file(destination);
            const Result direct = convertImage(sample, "bw", high, std::make_shared<Cancellation>(), format);
            if (!direct.error.isEmpty() || !saved.saved || !file.open(QIODevice::ReadOnly) || file.readAll() != direct.selected) {
                QTextStream(stderr) << "On-demand " << format << " export differs from direct serialization." << Qt::endl; return 1;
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
            fast["threshold"] = i * 50; fast["turnPolicy"] = policies[i];
            fast["invert"] = (i & 2) != 0; fast["blackOnWhite"] = (i & 4) == 0;
            QVariantMap reference = fast; reference["_referenceBw"] = true;
            const Result accelerated = convertImage(variedPath, "bw", fast, std::make_shared<Cancellation>(), QString());
            const Result original = convertImage(variedPath, "bw", reference, std::make_shared<Cancellation>(), QString());
            if (!accelerated.error.isEmpty() || !original.error.isEmpty() || accelerated.svg != original.svg || accelerated.documentJson != original.documentJson) {
                QTextStream(stderr) << "Native B&W preprocessing differs on test " << i << Qt::endl; return 1;
            }
        }
        for (int i = 0; i < 6; ++i) {
            QVariantMap fast = defaultSettings();
            fast["colorSteps"] = 3 + (i % 3) * 2;
            fast["fillStrategy"] = QStringList{"dominant", "mean", "spread", "median", "dominant", "spread"}[i];
            fast["colorCurveFit"] = (i % 2) != 0;
            fast["maxPaths"] = QList<int>{1, 7, 1000, 16, 256, 1000}[i];
            fast["turdSize"] = QList<int>{1, 3, 20, 1, 8, 1}[i];
            QVariantMap reference = fast; reference["_referenceColor"] = true;
            const Result accelerated = convertImage(variedPath, "color", fast, std::make_shared<Cancellation>(), QString());
            const Result original = convertImage(variedPath, "color", reference, std::make_shared<Cancellation>(), QString());
            if (!accelerated.error.isEmpty() || !original.error.isEmpty() || accelerated.svg != original.svg || accelerated.documentJson != original.documentJson) {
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
        configureHeadlessPlatform(qgetenv("QT_QPA_PLATFORM"));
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
    const QByteArray option = argc > 1 ? QByteArray(argv[1]) : QByteArray();
    const bool batchCli = option == "--batch" || option == "--resume-batch" || option == "--retry-batch";
    if (batchCli) {
        QCoreApplication app(argc, argv);
        setDesktopIdentity();
        return batchCommand(app, app.arguments());
    }
    QGuiApplication app(argc, argv);
    QQuickStyle::setStyle(QStringLiteral("Material"));
    setDesktopIdentity();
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
