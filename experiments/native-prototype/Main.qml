import QtQuick
import QtQuick.Controls
import QtQuick.Controls.Material
import QtQuick.Layouts
import QtQuick.Dialogs

ApplicationWindow {
    width: 1100; height: 760; minimumWidth: 680; minimumHeight: 540; visible: true
    title: qsTr("SVG-X")
    Material.theme: Material.Light
    Material.accent: "#4254e8"
    color: "#f4f6fb"
    property string selectedMode: "bw"
    property string selectedFormat: "svg"
    property bool showOriginal: false
    ColumnLayout {
        anchors.fill: parent; anchors.margins: 32; spacing: 18
        RowLayout {
            Layout.fillWidth: true
            ColumnLayout {
                Label { text: qsTr("SVG-X"); font.pixelSize: 30; font.bold: true; color: "#3445df" }
            }
            Item { Layout.fillWidth: true }
            ComboBox {
                id: mode; enabled: !backend.busy; model: [qsTr("B&W"), qsTr("Color"), qsTr("Centerline")]
                onActivated: { selectedMode = ["bw", "color", "centerline"][currentIndex]; backend.changeMode(selectedMode) }
            }
        }
        Flow {
            Layout.fillWidth: true; Layout.preferredHeight: childrenRect.height; spacing: 8
            Button { text: qsTr("Open image"); enabled: !backend.busy; onClicked: openDialog.open() }
            Button { text: qsTr("Settings"); enabled: !backend.busy; onClicked: settingsDialog.open() }
            Button { text: qsTr("Batch"); enabled: !backend.busy; onClicked: batchDialog.open() }
            Button { text: qsTr("LAN sharing"); onClicked: lanDialog.open() }
            ComboBox { enabled: !backend.busy; model: ["SVG", "EPS", "DXF", "JSON"]; onCurrentIndexChanged: selectedFormat = ["svg", "eps", "dxf", "json"][currentIndex] }
            Button { text: qsTr("Save export"); enabled: backend.ready; onClicked: saveDialog.open() }
            Button { text: qsTr("View SVG source"); enabled: backend.ready; onClicked: { sourceText.text = backend.svgSource(); sourceDialog.open() } }
            BusyIndicator { running: backend.busy; visible: running; width: 36; height: 36 }
            Button { text: qsTr("Cancel"); visible: backend.busy; onClicked: backend.cancel() }
        }
        Label { text: backend.status; wrapMode: Text.Wrap; maximumLineCount: 3; elide: Text.ElideRight; Layout.fillWidth: true; color: "#34415a"; Accessible.role: Accessible.StaticText }
        RowLayout {
            enabled: backend.hasPreview
            ComboBox { objectName: "viewMode"; Layout.preferredWidth: 205; model: [qsTr("Vector preview"), qsTr("Working-size source")]; Accessible.name: qsTr("Preview image"); onActivated: showOriginal = currentIndex === 1 }
            Label { text: qsTr("Zoom") }
            Slider { id: zoom; objectName: "zoomControl"; from: 0.5; to: 4; value: 1; stepSize: 0.25; Layout.preferredWidth: 180 }
            Label { text: Math.round(zoom.value * 100) + "%" }
            Button { text: qsTr("Reset"); onClicked: zoom.value = 1 }
            Label { text: backend.previewName; elide: Text.ElideMiddle; Layout.fillWidth: true }
        }
        Rectangle {
            Layout.fillWidth: true; Layout.fillHeight: true; color: dropArea.containsDrag ? "#eef1ff" : "white"; radius: 8; border.color: dropArea.containsDrag ? "#4254e8" : "#d9dfec"
            Flickable {
                id: viewer; objectName: "previewViewer"; anchors.fill: parent; anchors.margins: 12; clip: true
                contentWidth: Math.max(width, artwork.width); contentHeight: Math.max(height, artwork.height)
                ScrollBar.horizontal: ScrollBar { policy: ScrollBar.AsNeeded }
                ScrollBar.vertical: ScrollBar { policy: ScrollBar.AsNeeded }
                Image {
                    id: artwork; objectName: "previewImage"; width: viewer.width * zoom.value; height: viewer.height * zoom.value
                    x: Math.max(0, (viewer.width - width) / 2); y: Math.max(0, (viewer.height - height) / 2)
                    fillMode: Image.PreserveAspectFit; cache: false; asynchronous: showOriginal
                    sourceSize.width: 2000; sourceSize.height: 2000
                    source: backend.hasPreview ? (showOriginal ? backend.sourceUrl : backend.previewUrl) : ""
                }
            }
            Label { anchors.centerIn: parent; visible: !backend.hasPreview && !backend.busy; text: qsTr("Drop an image here or choose Open image"); color: "#68768b" }
            DropArea {
                id: dropArea; anchors.fill: parent; enabled: !backend.busy
                onEntered: function(drag) { drag.accepted = drag.hasUrls }
                onDropped: function(drop) { if (drop.hasUrls && drop.urls.length > 0) { backend.openImage(drop.urls[0], selectedMode); drop.acceptProposedAction() } }
            }
        }
    }
    FileDialog {
        id: openDialog; title: qsTr("Open image"); fileMode: FileDialog.OpenFile
        nameFilters: [qsTr("Images (*.png *.jpg *.jpeg *.bmp *.webp *.gif *.tif *.tiff *.avif *.heic *.heif)"), qsTr("All files (*)")]
        onAccepted: backend.openImage(selectedFile, selectedMode)
    }
    Dialog {
        id: sourceDialog; objectName: "sourceDialog"; title: qsTr("SVG source"); modal: true
        anchors.centerIn: parent; width: Math.min(parent.width - 48, 850); height: Math.min(parent.height - 48, 650)
        background: Rectangle { implicitWidth: 850; implicitHeight: 650; color: "white"; radius: 12; border.color: "#d9dfec" }
        contentItem: ScrollView {
            clip: true
            TextArea { id: sourceText; readOnly: true; selectByMouse: true; wrapMode: TextEdit.NoWrap; font.family: "monospace" }
        }
        footer: DialogButtonBox {
            Button { text: qsTr("Copy"); DialogButtonBox.buttonRole: DialogButtonBox.ActionRole; onClicked: { sourceText.selectAll(); sourceText.copy(); sourceText.deselect() } }
            Button { text: qsTr("Close"); DialogButtonBox.buttonRole: DialogButtonBox.RejectRole }
        }
    }
    Dialog {
        id: lanDialog; title: qsTr("LAN sharing"); modal: true
        anchors.centerIn: parent; width: Math.min(parent.width - 48, 560)
        background: Rectangle { implicitWidth: 560; implicitHeight: 360; color: "white"; radius: 12; border.color: "#d9dfec" }
        contentItem: ColumnLayout {
            spacing: 10
            Label { text: qsTr("Anyone who can reach this address can use the browser client. Share only on a trusted network."); wrapMode: Text.Wrap; Layout.fillWidth: true }
            RowLayout {
                Label { text: qsTr("Port") }
                SpinBox { id: lanPort; from: 1; to: 65535; value: 3001; editable: true; enabled: !backend.lanEnabled }
            }
            Label { text: backend.lanStatus; wrapMode: Text.Wrap; Layout.fillWidth: true }
            RowLayout {
                Button { text: qsTr("Close"); onClicked: lanDialog.close() }
                Button { text: backend.lanEnabled ? qsTr("Stop sharing") : qsTr("Start sharing"); onClicked: backend.setLanEnabled(!backend.lanEnabled, lanPort.value) }
            }
        }
    }
    Dialog {
        id: batchDialog; objectName: "batchDialog"; title: qsTr("Batch conversion"); modal: true
        anchors.centerIn: parent; width: Math.min(parent.width - 48, 580); height: Math.min(parent.height - 48, 700)
        background: Rectangle { implicitWidth: 580; implicitHeight: 700; color: "white"; radius: 12; border.color: "#d9dfec" }
        property url inputFolder
        property url outputFolder
        property string validationError: ""
        onAboutToShow: {
            validationError = ""
            batchMode.currentIndex = ["bw", "color", "centerline"].indexOf(selectedMode)
            batchFormat.currentIndex = ["svg", "eps", "dxf", "json"].indexOf(selectedFormat)
        }
        contentItem: ScrollView {
          implicitWidth: 0; clip: true; contentWidth: availableWidth; ScrollBar.vertical.policy: ScrollBar.AsNeeded
          ColumnLayout {
            width: parent.width; spacing: 6
            Label { text: qsTr("Input folder"); font.bold: true }
            Label { text: batchDialog.inputFolder.toString() || qsTr("No folder selected"); elide: Text.ElideMiddle; Layout.fillWidth: true }
            Button { text: qsTr("Choose input folder"); onClicked: inputFolderDialog.open() }
            Label { text: qsTr("Output folder"); font.bold: true }
            Label { text: batchDialog.outputFolder.toString() || qsTr("No folder selected"); elide: Text.ElideMiddle; Layout.fillWidth: true }
            Button { text: qsTr("Choose output folder"); onClicked: outputFolderDialog.open() }
            RowLayout {
                Label { text: qsTr("Convert as") }
                ComboBox { id: batchMode; model: [qsTr("B&W"), qsTr("Color"), qsTr("Centerline")]; Accessible.name: qsTr("Batch conversion mode") }
                Label { text: qsTr("Format") }
                ComboBox { id: batchFormat; model: ["SVG", "EPS", "DXF", "JSON"]; Accessible.name: qsTr("Batch export format") }
            }
            CheckBox { id: skipFailed; text: qsTr("Continue after errors"); checked: true }
            CheckBox { id: resizeBatch; text: qsTr("Resize images before tracing") }
            RowLayout {
                visible: resizeBatch.checked
                Label { text: qsTr("Width") }
                SpinBox { id: batchWidth; from: 1; to: 8192; value: 512; editable: true }
                Label { text: qsTr("Height") }
                SpinBox { id: batchHeight; from: 1; to: 8192; value: 512; editable: true }
            }
            CheckBox { id: resizeAspect; text: qsTr("Keep aspect ratio"); checked: true; visible: resizeBatch.checked }
            Label { text: qsTr("Existing files are preserved. Resume and retry use the original batch settings."); wrapMode: Text.Wrap; Layout.fillWidth: true }
          }
        }
        footer: ColumnLayout {
            spacing: 0
            Label { text: batchDialog.validationError; visible: text !== ""; wrapMode: Text.Wrap; color: "#9b1c1c"; Layout.fillWidth: true; Layout.leftMargin: 24; Layout.rightMargin: 24 }
            RowLayout {
                Button { text: qsTr("Close"); onClicked: batchDialog.close() }
                Button {
                    text: qsTr("Start batch")
                    enabled: batchDialog.inputFolder.toString() !== "" && batchDialog.outputFolder.toString() !== ""
                    onClicked: {
                        const mode = ["bw", "color", "centerline"][batchMode.currentIndex]
                        const format = ["svg", "eps", "dxf", "json"][batchFormat.currentIndex]
                        if (backend.startBatch(batchDialog.inputFolder, batchDialog.outputFolder, mode, format, {
                            skipFailed: skipFailed.checked, resizeEnabled: resizeBatch.checked,
                            resizeWidth: batchWidth.value, resizeHeight: batchHeight.value, resizeAspect: resizeAspect.checked
                        })) batchDialog.close()
                        else batchDialog.validationError = backend.status
                    }
                }
            }
            RowLayout {
                Button { text: qsTr("Resume pending"); enabled: backend.canResumeBatch; onClicked: { backend.resumeBatch(); batchDialog.close() } }
                Button { text: qsTr("Retry failed"); enabled: backend.canRetryBatch; onClicked: { backend.retryBatch(); batchDialog.close() } }
                Button { text: qsTr("Save failure report"); enabled: backend.canRetryBatch; onClicked: { backend.saveBatchReport(); batchDialog.close() } }
            }
        }
    }
    FolderDialog { id: inputFolderDialog; title: qsTr("Choose input folder"); onAccepted: batchDialog.inputFolder = selectedFolder }
    FolderDialog { id: outputFolderDialog; title: qsTr("Choose output folder"); onAccepted: batchDialog.outputFolder = selectedFolder }
    Dialog {
        id: settingsDialog; objectName: "settingsDialog"; title: qsTr("Tracing settings"); modal: true
        anchors.centerIn: parent; width: Math.min(parent.width - 48, 560); height: Math.min(parent.height - 48, 700)
        background: Rectangle { implicitWidth: 560; implicitHeight: 700; color: "white"; radius: 12; border.color: "#d9dfec" }
        standardButtons: Dialog.Apply | Dialog.Cancel
        onAboutToShow: {
            const s = backend.settings
            threshold.value = s.threshold; speckles.value = s.turdSize; palette.value = s.colorSteps; paths.value = s.maxPaths
            alpha.text = String(s.alphaMax); tolerance.text = String(s.optTolerance); stroke.text = String(s.strokeWidth)
            foreground.text = s.foregroundColor; background.text = s.backgroundColor
            turning.currentIndex = Math.max(0, ["minority", "majority", "black", "white", "left", "right"].indexOf(s.turnPolicy))
            filling.currentIndex = Math.max(0, ["dominant", "mean", "median", "spread"].indexOf(s.fillStrategy))
            smooth.checked = s.optCurve; colorFit.checked = s.colorCurveFit; centerFit.checked = s.centerlineCurveFit
            invert.checked = s.invert; blackOnWhite.checked = s.blackOnWhite; quality.checked = s.highestQuality; recover.checked = s.normalizeScanLighting; optimize.checked = s.optimizeSvg
        }
        onApplied: {
            backend.updateSettings({ threshold: threshold.value, turdSize: speckles.value, colorSteps: palette.value, maxPaths: paths.value,
                alphaMax: Number(alpha.text), optTolerance: Number(tolerance.text), strokeWidth: Number(stroke.text),
                foregroundColor: foreground.text, backgroundColor: background.text,
                turnPolicy: ["minority", "majority", "black", "white", "left", "right"][turning.currentIndex],
                fillStrategy: ["dominant", "mean", "median", "spread"][filling.currentIndex],
                optCurve: smooth.checked, colorCurveFit: colorFit.checked, centerlineCurveFit: centerFit.checked,
                invert: invert.checked, blackOnWhite: blackOnWhite.checked, highestQuality: quality.checked, normalizeScanLighting: recover.checked, optimizeSvg: optimize.checked })
            close()
        }
        contentItem: ScrollView {
            implicitWidth: 0; clip: true; contentWidth: availableWidth; ScrollBar.vertical.policy: ScrollBar.AlwaysOn
            GridLayout {
                width: settingsDialog.availableWidth; columns: 2; columnSpacing: 18; rowSpacing: 4
                Label { text: qsTr("Threshold") }
                SpinBox { id: threshold; objectName: "thresholdControl"; from: 0; to: 255; editable: true }
                Label { text: qsTr("Speckle suppression") }
                SpinBox { id: speckles; from: 0; to: 10000; editable: true }
                Label { text: qsTr("Palette colors") }
                SpinBox { id: palette; from: 2; to: 16; editable: true }
                Label { text: qsTr("Path target") }
                SpinBox { id: paths; from: 1; to: 100000; editable: true }
                Label { text: qsTr("Corner threshold (0–2)") }
                TextField { id: alpha; validator: DoubleValidator { bottom: 0; top: 2 } Layout.fillWidth: true }
                Label { text: qsTr("Curve tolerance (0–20)") }
                TextField { id: tolerance; validator: DoubleValidator { bottom: 0; top: 20 } Layout.fillWidth: true }
                Label { text: qsTr("Stroke width (0.1–100)") }
                TextField { id: stroke; validator: DoubleValidator { bottom: 0.1; top: 100 } Layout.fillWidth: true }
                Label { text: qsTr("Foreground color") }
                TextField { id: foreground; placeholderText: "#000000"; Layout.fillWidth: true }
                Label { text: qsTr("Background color") }
                TextField { id: background; placeholderText: "transparent"; Layout.fillWidth: true }
                Label { text: qsTr("Turn policy") }
                ComboBox { id: turning; model: [qsTr("Minority"), qsTr("Majority"), qsTr("Black"), qsTr("White"), qsTr("Left"), qsTr("Right")] }
                Label { text: qsTr("Fill strategy") }
                ComboBox { id: filling; model: [qsTr("Dominant"), qsTr("Mean"), qsTr("Median"), qsTr("Spread")] }
                CheckBox { id: smooth; text: qsTr("Optimize B&W curves"); Layout.columnSpan: 2 }
                CheckBox { id: colorFit; text: qsTr("Fit color curves"); Layout.columnSpan: 2 }
                CheckBox { id: centerFit; text: qsTr("Fit centerline curves"); Layout.columnSpan: 2 }
                CheckBox { id: blackOnWhite; text: qsTr("Black on white"); Layout.columnSpan: 2 }
                CheckBox { id: invert; text: qsTr("Invert"); Layout.columnSpan: 2 }
                CheckBox { id: quality; text: qsTr("High quality (2000 pixels)"); Layout.columnSpan: 2 }
                CheckBox { id: recover; text: qsTr("Recover faded scan lines"); Layout.columnSpan: 2 }
                CheckBox { id: optimize; text: qsTr("Optimize SVG"); Layout.columnSpan: 2 }
            }
        }
    }
    FileDialog {
        id: saveDialog; title: qsTr("Save export"); fileMode: FileDialog.SaveFile
        nameFilters: [selectedFormat.toUpperCase() + " (*." + selectedFormat + ")"]
        defaultSuffix: selectedFormat
        onAccepted: backend.saveOutput(selectedFile, selectedFormat)
    }
}
