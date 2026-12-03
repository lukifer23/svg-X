#!/bin/sh
set -eu
project_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
repo_dir=$(CDPATH= cd -- "$project_dir/../.." && pwd)
cd "$repo_dir"
npm run build
npx vite build --config experiments/native-prototype/vite.core.config.mjs
node experiments/native-prototype/build-core.mjs
npx vite build --config experiments/native-prototype/vite.svgo.config.mjs
node experiments/native-prototype/build-svgo.mjs
node experiments/native-prototype/build-lan.mjs
mkdir -p "$project_dir/build"
cd "$project_dir/build"
if [ -n "${QMAKE:-}" ]; then
  qmake_command=$QMAKE
elif command -v qmake6 >/dev/null 2>&1; then
  qmake_command=qmake6
else
  qmake_command=qmake
fi
"$qmake_command" "$project_dir/native.pro"
make -j"${SVGX_BUILD_JOBS:-2}"
