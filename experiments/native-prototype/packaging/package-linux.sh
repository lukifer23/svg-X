#!/bin/sh
set -eu
script_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
project_dir=$(CDPATH= cd -- "$script_dir/.." && pwd)
repo_dir=$(CDPATH= cd -- "$project_dir/../.." && pwd)
if ! ldd "$project_dir/build/svgx-native-prototype" | grep -q 'libheif\.so'; then
  printf '%s\n' 'The Linux package requires a build linked with libheif; install its development files and rebuild.' >&2
  exit 1
fi
out_dir=${1:-"$project_dir/build/package-linux"}
mkdir -p "$out_dir"
out_dir=$(CDPATH= cd -- "$out_dir" && pwd)
stage=$(mktemp -d "${TMPDIR:-/tmp}/svgx-stage.XXXXXXXX")
trap 'rm -rf "$stage"' EXIT HUP INT TERM
install -Dm755 "$project_dir/build/svgx-native-prototype" "$stage/usr/bin/svgx-native-prototype"
install -Dm644 "$script_dir/svgx-native.desktop" "$stage/usr/share/applications/svgx-native.desktop"
install -Dm644 "$repo_dir/icon.svg" "$stage/usr/share/icons/hicolor/scalable/apps/svgx-native.svg"
install -Dm644 "$repo_dir/LICENSE" "$stage/usr/share/licenses/svgx-native-dev/LICENSE"
tar -C "$stage" -czf "$out_dir/svgx-native-stage.tar.gz" usr
digest=$(sha256sum "$out_dir/svgx-native-stage.tar.gz")
digest=${digest%% *}
sed "s/@STAGE_SHA256@/$digest/" "$script_dir/PKGBUILD" > "$out_dir/PKGBUILD"
printf 'Staged Linux package files in %s\n' "$out_dir"
