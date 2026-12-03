QT += core gui qml quick quickcontrols2 concurrent svg
CONFIG += c++17 release
TEMPLATE = app
TARGET = svgx-native-prototype
SOURCES += main.cpp batch-store.cpp
HEADERS += batch-store.hpp
RESOURCES += resources.qrc build-core/lan.qrc
win32 {
    RC_ICONS = ../../src-tauri/icons/icon.ico
    DEFINES += NOMINMAX
    LIBS += -lws2_32
}
macx:ICON = ../../src-tauri/icons/icon.icns
macx:QMAKE_TARGET_BUNDLE_PREFIX = com.svg-x.native
unix:!macx:packagesExist(libheif) {
    CONFIG += link_pkgconfig
    PKGCONFIG += libheif
    DEFINES += SVGX_HAVE_LIBHEIF
}
