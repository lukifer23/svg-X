#include <QCoreApplication>
#include <QJSEngine>
#include <QFile>
#include <QTextStream>
#ifdef Q_OS_WIN
#include <fcntl.h>
#include <io.h>
#endif

int main(int argc, char **argv) {
#ifdef Q_OS_WIN
    // The comparison is byte-for-byte, including LF in EPS and DXF.
    if (_setmode(_fileno(stdout), _O_BINARY) == -1) return 1;
#endif
    QCoreApplication app(argc, argv);
    if (argc == 4 && QByteArray(argv[1]) == "--svgo") {
        QFile source(QString::fromLocal8Bit(argv[2])), svg(QString::fromLocal8Bit(argv[3]));
        if (!source.open(QIODevice::ReadOnly) || !svg.open(QIODevice::ReadOnly)) return 1;
        QJSEngine engine;
        engine.installExtensions(QJSEngine::GarbageCollectionExtension);
        QJSValue value = engine.evaluate(QString::fromUtf8(source.readAll()), "svgo.js");
        if (value.isError()) { QTextStream(stderr) << value.toString() << Qt::endl; return 2; }
        QJSValue fn = engine.globalObject().property("SvgxSvgo").property("run");
        value = fn.call({QString::fromUtf8(svg.readAll())});
        if (value.isError()) { QTextStream(stderr) << value.toString() << Qt::endl; return 3; }
        QTextStream(stdout) << value.toString();
        return 0;
    }
    if (argc != 7 && argc != 8) { QTextStream(stderr) << "Usage: core-probe BUNDLE PIXELS MODE FORMAT WIDTH HEIGHT [plain]\n"; return 1; }
    QFile source(QString::fromLocal8Bit(argv[1]));
    QFile pixels(QString::fromLocal8Bit(argv[2]));
    if (!source.open(QIODevice::ReadOnly) || !pixels.open(QIODevice::ReadOnly)) return 1;
    QJSEngine engine;
    QJSValue result = engine.evaluate(QString::fromUtf8(source.readAll()), QStringLiteral("core.js"));
    if (result.isError()) { QTextStream(stderr) << result.toString() << " at " << result.property("lineNumber").toInt() << Qt::endl; return 2; }
    const QJSValue options = engine.evaluate("({threshold:128,turdSize:0,turnPolicy:'minority',alphaMax:1,optCurve:true,optTolerance:0.2,blackOnWhite:true,invert:false,foregroundColor:'#000000',backgroundColor:'transparent',colorSteps:3,fillStrategy:'dominant',strokeWidth:2,maxPaths:2000})");
    QJSValue settings = options;
    settings.setProperty("mode", QString::fromLocal8Bit(argv[3]));
    if (argc == 8 && QByteArray(argv[7]) == "plain") settings.setProperty("optimizeSvg", false);
    QJSValue fn = engine.globalObject().property("SvgxCore").property("convert");
    result = fn.call({engine.toScriptValue(pixels.readAll()), QString::fromLocal8Bit(argv[5]).toInt(), QString::fromLocal8Bit(argv[6]).toInt(), settings, QString::fromLocal8Bit(argv[4])});
    if (result.isError()) { QTextStream(stderr) << result.toString() << " at " << result.property("lineNumber").toInt() << " " << result.property("stack").toString() << Qt::endl; return 3; }
    QTextStream(stdout) << result.toString();
    return 0;
}
