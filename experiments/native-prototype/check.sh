#!/bin/sh
set -eu
project_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
repo_dir=$(CDPATH= cd -- "$project_dir/../.." && pwd)
cd "$repo_dir"
npx tsc --ignoreConfig --noEmit --skipLibCheck --module ESNext --moduleResolution bundler --target ES2022 --lib es2023,dom,webworker "$project_dir/core.ts" "$project_dir/svgo.ts"
"$project_dir/build.sh"
mkdir -p "$project_dir/build-probe"
if [ -n "${QMAKE:-}" ]; then
  qmake_command=$QMAKE
elif command -v qmake6 >/dev/null 2>&1; then
  qmake_command=qmake6
else
  qmake_command=qmake
fi
(cd "$project_dir/build-probe" && "$qmake_command" "$project_dir/core-probe.pro" && make -j"${SVGX_BUILD_JOBS:-2}")
node "$project_dir/check-core-parity.mjs" "$project_dir/build-probe/core-probe" "$project_dir/build-core/core.js"
node "$project_dir/check-svgo.mjs" "$project_dir/build-probe/core-probe" "$project_dir/build-core/core.js" "$project_dir/build-core/svgo/svgo.js"
executable="$project_dir/build/svgx-native-prototype"
if [ "$(uname -s)" = Darwin ]; then
  executable="$project_dir/build/svgx-native-prototype.app/Contents/MacOS/svgx-native-prototype"
fi
"$executable" --ui-test
"$executable" --self-test tests/fixtures/review/color-bicycle.png
export SVGX_NATIVE_EXECUTABLE="$executable"
python3 "$project_dir/test-lan.py"
