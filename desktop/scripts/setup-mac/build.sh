#!/bin/bash
# Local qualification only. Supply an independently verified, idle core build.
set -euo pipefail
if [[ $# != 4 || $1 != --app || $3 != --output || -z $2 || -z $4 ]]; then
  echo "Usage: $0 --app /path/to/Loci.app --output /path/to/new-directory" >&2
  exit 2
fi
source_dir="$(cd -P "$(dirname "$0")" && pwd)"
scratch="$(mktemp -d "${TMPDIR:-/tmp}/loci-setup-build.XXXXXXXX")"
trap 'rm -rf -- "$scratch"' EXIT
/usr/bin/swiftc -j 1 -target arm64-apple-macos13.0 "$source_dir/Core.swift" "$source_dir/Build.swift" -o "$scratch/build"
"$scratch/build" "$source_dir" "$scratch" "$2" "$4"
