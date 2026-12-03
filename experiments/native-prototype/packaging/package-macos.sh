#!/bin/sh
set -eu
script_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
project_dir=$(CDPATH= cd -- "$script_dir/.." && pwd)
out_dir=${1:-"$project_dir/build/package-macos"}
mkdir -p "$out_dir"
out_dir=$(CDPATH= cd -- "$out_dir" && pwd)
app="$out_dir/SVG-X Native Development.app"
if [ -e "$app" ]; then
  printf '%s\n' "Package already exists: $app" >&2
  exit 1
fi
cp -R "$project_dir/build/svgx-native-prototype.app" "$app"
mkdir -p "$app/Contents/Resources"
cp "$project_dir/../../LICENSE" "$app/Contents/Resources/LICENSE"
macdeployqt "$app" -qmldir="$project_dir"
env -u QT_PLUGIN_PATH -u QML2_IMPORT_PATH -u QML_IMPORT_PATH -u DYLD_LIBRARY_PATH -u DYLD_FRAMEWORK_PATH SVGX_TEST_PLATFORM=cocoa "$app/Contents/MacOS/svgx-native-prototype" --ui-test
env -u QT_PLUGIN_PATH -u QML2_IMPORT_PATH -u QML_IMPORT_PATH -u DYLD_LIBRARY_PATH -u DYLD_FRAMEWORK_PATH SVGX_TEST_PLATFORM=cocoa "$app/Contents/MacOS/svgx-native-prototype" --self-test "$project_dir/../../tests/fixtures/review/color-bicycle.png"
ditto -c -k --sequesterRsrc --keepParent "$app" "$out_dir/svgx-native-macos-development.zip"
printf 'Created unsigned macOS development bundle in %s\n' "$out_dir"
