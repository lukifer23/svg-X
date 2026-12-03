#pragma once

#include <QByteArray>
#include <QMap>
#include <QStringList>
#include <QVariantMap>
#include <memory>

class QLockFile;
class QJsonObject;

struct BatchJob {
    QString input, output, mode, format;
    QVariantMap settings;
    QStringList files;
};

struct BatchRecovery {
    QStringList pending;
    QMap<QString, QString> failures;
    QMap<QString, int> retries;
};

class BatchStore {
public:
    explicit BatchStore(const QString &directory);
    ~BatchStore();
    QString load();
    QString start(BatchJob job);
    QString recover(BatchRecovery &recovery) const;
    const BatchJob &job() const { return m_job; }

    QString checkFolders() const;
    QString stage(const QString &file, int retries, const QString &priorError) const;
    QString publishing(const QString &file, const QString &name, const QString &target,
                       const QByteArray &content, int retries, const QString &priorError) const;
    QString finish(const QString &file, const QString &error, int retries) const;
    QString stageName(const QString &file) const;
    static QStringList listInputs(const QString &directory);

private:
    QString ensureLock();
    QString recordPath(const QString &file) const;
    QString writeRecord(const QString &file, const QJsonObject &record) const;
    QString m_directory, m_id, m_inputIdentity, m_outputIdentity;
    BatchJob m_job;
    std::unique_ptr<QLockFile> m_lock;
};

enum class BatchRename { Published, Exists, Failed };
BatchRename renameBatchOutput(const QString &stage, const QString &target, QString &error);
bool flushBatchOutput(class QFile &file);
