#include "batch-store.hpp"
#include <QCryptographicHash>
#include <QDir>
#include <QFile>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QLockFile>
#include <QRegularExpression>
#include <QSaveFile>
#include <QSet>
#include <QUuid>
#include <cerrno>
#include <cstdio>
#include <fcntl.h>
#include <system_error>
#ifdef Q_OS_WIN
#include <windows.h>
#include <io.h>
#else
#include <sys/stat.h>
#include <unistd.h>
#ifdef Q_OS_LINUX
#include <linux/fs.h>
#include <sys/syscall.h>
#endif
#endif

namespace {
const QSet<QString> imageFormats{"png", "jpg", "jpeg", "gif", "bmp", "webp", "avif", "heic", "heif", "tif", "tiff"};
constexpr qint64 maxExportBytes = 25LL * 1024 * 1024;

QString folderIdentity(const QString &path) {
    if (path.isEmpty() || QFileInfo(path).canonicalFilePath() != path) return {};
#ifdef Q_OS_WIN
    HANDLE handle = CreateFileW(reinterpret_cast<LPCWSTR>(path.utf16()), 0,
        FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, nullptr, OPEN_EXISTING,
        FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT, nullptr);
    if (handle == INVALID_HANDLE_VALUE) return {};
    BY_HANDLE_FILE_INFORMATION info{};
    const bool ok = GetFileInformationByHandle(handle, &info);
    CloseHandle(handle);
    if (!ok || !(info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) ||
        (info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT)) return {};
    return QStringLiteral("%1:%2:%3").arg(info.dwVolumeSerialNumber).arg(info.nFileIndexHigh).arg(info.nFileIndexLow);
#else
    struct stat info{};
    if (lstat(QFile::encodeName(path).constData(), &info) != 0 || !S_ISDIR(info.st_mode)) return {};
    return QStringLiteral("%1:%2").arg(qulonglong(info.st_dev)).arg(qulonglong(info.st_ino));
#endif
}

QString hashBytes(const QByteArray &bytes) {
    return QString::fromLatin1(QCryptographicHash::hash(bytes, QCryptographicHash::Sha256).toHex());
}

bool safeName(const QString &name) {
#ifdef Q_OS_WIN
    if (name.contains('\\') || name.contains(':')) return false;
#endif
    return !name.isEmpty() && name != "." && name != ".." &&
        !name.contains('/') && !name.contains(QChar::Null);
}

QString writeJson(const QString &path, const QJsonObject &object) {
    QSaveFile file(path);
    const QByteArray bytes = QJsonDocument(object).toJson(QJsonDocument::Compact);
    if (!file.open(QIODevice::WriteOnly) || file.write(bytes) != bytes.size() || !file.commit())
        return QStringLiteral("Could not save batch recovery data: ") + file.errorString();
    return {};
}

QString readJson(const QString &path, QJsonObject &object, bool &exists) {
    const QFileInfo info(path);
    exists = info.exists() || info.isSymLink();
    if (!exists) return {};
    QFile file(path);
    if (info.isSymLink() || !info.isFile() || !file.open(QIODevice::ReadOnly))
        return QStringLiteral("Could not open batch recovery data.");
    const auto document = QJsonDocument::fromJson(file.readAll());
    if (!document.isObject()) return QStringLiteral("Invalid batch recovery data.");
    object = document.object();
    return {};
}
}

BatchRename renameBatchOutput(const QString &stage, const QString &target, QString &error) {
#ifdef Q_OS_WIN
    auto extended = [](const QString &name) {
        const QString path = QDir::toNativeSeparators(name);
        return path.startsWith(QStringLiteral("\\\\")) ? QStringLiteral("\\\\?\\UNC\\") + path.mid(2)
                                                       : QStringLiteral("\\\\?\\") + path;
    };
    if (MoveFileExW(reinterpret_cast<LPCWSTR>(extended(stage).utf16()),
                    reinterpret_cast<LPCWSTR>(extended(target).utf16()), MOVEFILE_WRITE_THROUGH))
        return BatchRename::Published;
    const DWORD code = GetLastError();
    if (code == ERROR_FILE_EXISTS || code == ERROR_ALREADY_EXISTS) return BatchRename::Exists;
    error = QString::fromStdString(std::system_category().message(int(code)));
#else
    const QByteArray from = QFile::encodeName(stage), to = QFile::encodeName(target);
#ifdef Q_OS_MACOS
    if (renamex_np(from.constData(), to.constData(), RENAME_EXCL) == 0) return BatchRename::Published;
#else
    if (syscall(SYS_renameat2, AT_FDCWD, from.constData(), AT_FDCWD, to.constData(), RENAME_NOREPLACE) == 0)
        return BatchRename::Published;
#endif
    const int code = errno;
    if (code == EEXIST) return BatchRename::Exists;
    error = QString::fromStdString(std::generic_category().message(code));
#endif
    return BatchRename::Failed;
}

bool flushBatchOutput(QFile &file) {
    if (!file.flush()) return false;
#ifdef Q_OS_WIN
    return _commit(file.handle()) == 0;
#else
    return fsync(file.handle()) == 0;
#endif
}

BatchStore::BatchStore(const QString &directory) : m_directory(directory) {}
BatchStore::~BatchStore() = default;

QString BatchStore::ensureLock() {
    if (m_lock) return {};
    if (!QDir().mkpath(m_directory)) return QStringLiteral("Could not create the batch recovery directory.");
    auto lock = std::make_unique<QLockFile>(QDir(m_directory).filePath("queue.lock"));
    lock->setStaleLockTime(0);
    if (!lock->tryLock()) return QStringLiteral("Batch recovery is locked by another SVG-X instance or is not writable.");
    m_lock = std::move(lock);
    return {};
}

QStringList BatchStore::listInputs(const QString &directory) {
    QStringList names;
    for (const QFileInfo &entry : QDir(directory).entryInfoList(QDir::Files | QDir::NoSymLinks, QDir::Name | QDir::IgnoreCase))
        if (safeName(entry.fileName()) && imageFormats.contains(entry.suffix().toLower())) names.append(entry.fileName());
    return names;
}

QString BatchStore::load() {
    const QString lockError = ensureLock();
    if (!lockError.isEmpty()) return lockError;
    QJsonObject object;
    bool exists;
    const QString error = readJson(QDir(m_directory).filePath("queue.json"), object, exists);
    if (!error.isEmpty() || !exists) return error;
    BatchJob job{object.value("input").toString(), object.value("output").toString(),
                 object.value("mode").toString(), object.value("format").toString(),
                 object.value("settings").toObject().toVariantMap(), {}};
    const QString id = object.value("id").toString();
    const QString inputIdentity = object.value("inputIdentity").toString();
    const QString outputIdentity = object.value("outputIdentity").toString();
    if (object.value("version").toInt() != 1 || QUuid(id).isNull() ||
        !QDir::isAbsolutePath(job.input) || !QDir::isAbsolutePath(job.output) ||
        !QStringList{"bw", "color", "centerline"}.contains(job.mode) ||
        !QStringList{"svg", "eps", "dxf", "json"}.contains(job.format) ||
        !object.value("files").isArray() || !object.value("settings").isObject() ||
        inputIdentity.isEmpty() || outputIdentity.isEmpty())
        return QStringLiteral("Invalid batch recovery manifest.");
    QSet<QString> names;
    for (const auto &entry : object.value("files").toArray()) {
        const QString name = entry.toString();
        if (!safeName(name) || names.contains(name) || !imageFormats.contains(QFileInfo(name).suffix().toLower()))
            return QStringLiteral("Invalid file in the batch recovery manifest.");
        names.insert(name);
        job.files.append(name);
    }
    m_job = std::move(job);
    m_id = id;
    m_inputIdentity = inputIdentity;
    m_outputIdentity = outputIdentity;
    if (!QFileInfo(QDir(m_directory).filePath(m_id)).isDir())
        return QStringLiteral("Batch recovery records are missing.");
    return {};
}

QString BatchStore::start(BatchJob job) {
    const QString lockError = ensureLock();
    if (!lockError.isEmpty()) return lockError;
    const QString inputIdentity = folderIdentity(job.input), outputIdentity = folderIdentity(job.output);
    if (inputIdentity.isEmpty() || outputIdentity.isEmpty())
        return QStringLiteral("Could not verify the selected batch folders.");
    const QString id = QUuid::createUuid().toString(QUuid::WithoutBraces);
    QDir directory(m_directory);
    if (!directory.mkdir(id)) return QStringLiteral("Could not create batch recovery records.");
    const QString error = writeJson(directory.filePath("queue.json"), QJsonObject{
        {"version", 1}, {"id", id}, {"input", job.input}, {"output", job.output},
        {"inputIdentity", inputIdentity}, {"outputIdentity", outputIdentity},
        {"mode", job.mode}, {"format", job.format}, {"settings", QJsonObject::fromVariantMap(job.settings)},
        {"files", QJsonArray::fromStringList(job.files)}
    });
    if (!error.isEmpty()) { directory.rmdir(id); return error; }
    const QString previous = m_id;
    m_id = id;
    m_job = std::move(job);
    m_inputIdentity = inputIdentity;
    m_outputIdentity = outputIdentity;
    if (!previous.isEmpty()) QDir(directory.filePath(previous)).removeRecursively();
    return {};
}

QString BatchStore::checkFolders() const {
    if (m_id.isEmpty() || folderIdentity(m_job.input) != m_inputIdentity ||
        folderIdentity(m_job.output) != m_outputIdentity)
        return QStringLiteral("Reconnect the original batch input and output folders to continue.");
    return {};
}

QString BatchStore::recordPath(const QString &file) const {
    return QDir(m_directory).filePath(m_id + "/" + hashBytes(file.toUtf8()) + ".json");
}

QString BatchStore::writeRecord(const QString &file, const QJsonObject &record) const {
    return writeJson(recordPath(file), record);
}

QString BatchStore::stageName(const QString &file) const {
    return QStringLiteral(".svg-x-") + m_id + "-" + hashBytes(file.toUtf8()) + QStringLiteral(".tmp");
}

QString BatchStore::stage(const QString &file, int retries, const QString &priorError) const {
    return writeRecord(file, QJsonObject{{"phase", "staging"}, {"retries", retries}, {"priorError", priorError}});
}

QString BatchStore::publishing(const QString &file, const QString &name, const QString &target,
                               const QByteArray &content, int retries, const QString &priorError) const {
    if (name != stageName(file) || !safeName(target) || content.isEmpty() || content.size() > maxExportBytes)
        return QStringLiteral("Invalid batch publication checkpoint.");
    return writeRecord(file, QJsonObject{{"phase", "publishing"}, {"target", target}, {"size", double(content.size())},
        {"sha256", hashBytes(content)}, {"retries", retries}, {"priorError", priorError}});
}

QString BatchStore::finish(const QString &file, const QString &error, int retries) const {
    return writeRecord(file, QJsonObject{{"phase", error.isEmpty() ? "complete" : "failed"},
        {"error", error}, {"retries", retries}});
}

QString BatchStore::recover(BatchRecovery &recovery) const {
    if (m_id.isEmpty()) return {};
    BatchRecovery next;
    for (const QString &name : m_job.files) {
        QJsonObject record;
        bool exists;
        const QString error = readJson(recordPath(name), record, exists);
        if (!error.isEmpty()) return error;
        if (!exists) { next.pending.append(name); continue; }
        const QString phase = record.value("phase").toString();
        const int retries = record.value("retries").toInt();
        if (phase == "complete") continue;
        if (phase == "failed") {
            next.failures.insert(name, record.value("error").toString());
            next.retries.insert(name, retries);
            continue;
        }
        if (phase != "staging" && phase != "publishing") return QStringLiteral("Invalid batch recovery checkpoint.");
        const QString directoryError = checkFolders();
        if (!directoryError.isEmpty()) return directoryError;
        const QDir output(m_job.output);
        const QFileInfo staged(output.filePath(stageName(name)));
        const bool stageExists = staged.exists() || staged.isSymLink();
        const QString priorError = record.value("priorError").toString();
        if (stageExists) {
            if (!staged.isFile() || staged.isSymLink())
                return QStringLiteral("An interrupted batch stage is no longer a regular file.");
            // After this checkpoint a second interruption can only return the file to the queue.
            const QString checkpointError = stage(name, retries, priorError);
            if (!checkpointError.isEmpty()) return checkpointError;
            if (!QFile::remove(staged.absoluteFilePath()))
                return QStringLiteral("Could not clean up an interrupted batch export.");
        }
        if (phase == "publishing" && !stageExists) {
            const QString target = record.value("target").toString();
            const qint64 size = record.value("size").toInteger(-1);
            const QString digest = record.value("sha256").toString();
            if (!safeName(target) || !target.endsWith("." + m_job.format) ||
                size < 1 || size > maxExportBytes || digest.size() != 64)
                return QStringLiteral("Invalid batch publication checkpoint.");
            const QFileInfo info(output.filePath(target));
            if (info.exists() || info.isSymLink()) {
                QFile published(info.absoluteFilePath());
                if (!info.isFile() || info.isSymLink() || info.size() != size ||
                    !published.open(QIODevice::ReadOnly) || hashBytes(published.read(size + 1)) != digest)
                    return QStringLiteral("An interrupted batch export changed before recovery: ") + target;
                const QString checkpointError = finish(name, {}, retries);
                if (!checkpointError.isEmpty()) return checkpointError;
                continue;
            }
        }
        if (!priorError.isEmpty()) {
            const QString checkpointError = finish(name, priorError, retries);
            if (!checkpointError.isEmpty()) return checkpointError;
            next.failures.insert(name, priorError);
            next.retries.insert(name, retries);
        } else {
            if (!QFile::remove(recordPath(name))) return QStringLiteral("Could not reset the interrupted batch file.");
            next.pending.append(name);
        }
    }
    recovery = std::move(next);
    return {};
}
