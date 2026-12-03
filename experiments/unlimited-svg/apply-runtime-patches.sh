#!/usr/bin/env bash
# Apply the publisher's pinned projector support, then local runtime fixes and diagnostics.
set -euo pipefail
if [ "$#" -ne 1 ]; then
  printf 'Usage: %s /path/to/llama.cpp\n' "$0" >&2
  exit 2
fi
source_dir=$(realpath "$1")
script_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
expected=ce94c097bc2e6d8023728ce9f85de8247264d8b7
if [ "$(git -C "$source_dir" rev-parse HEAD)" != "$expected" ]; then
  printf 'Expected llama.cpp commit %s\n' "$expected" >&2
  exit 1
fi
for patch in vendor-projector.patch gpu-allocation-check.patch cuda-pool-oom.patch generation-stop-reason.patch; do
  file="$script_dir/$patch"
  if git -C "$source_dir" apply --check "$file" 2>/dev/null; then
    git -C "$source_dir" apply "$file"
  elif git -C "$source_dir" apply --reverse --check "$file" 2>/dev/null; then
    printf '%s already applied\n' "$patch"
  else
    printf 'Cannot safely apply or recognize %s\n' "$patch" >&2
    exit 1
  fi
done
