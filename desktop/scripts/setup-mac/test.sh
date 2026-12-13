#!/bin/bash
# Headless. All apps below are inert synthetic fixtures. Never open them.
set -euo pipefail
here="$(cd -P "$(dirname "$0")" && pwd)"
scratch="$(mktemp -d "${TMPDIR:-/tmp}/loci-setup-test.XXXXXXXX")"
trap 'rm -rf -- "$scratch"' EXIT
cd -P "$scratch"
export TMPDIR="$PWD"

app="$PWD/Loci.app"
resources="$app/Contents/Resources"
mkdir -p "$app/Contents/MacOS" "$resources/loci-engine/_internal" "$resources/Versions/A"
printf '%s\n' 'int main(void) { return 77; }' > fixture.c
/usr/bin/clang -target arm64-apple-macos13.0 fixture.c -o "$app/Contents/MacOS/Loci"
cp "$app/Contents/MacOS/Loci" "$resources/loci-engine/loci-engine"
printf 'fixture' > "$resources/app.asar"
printf 'contents' > "$resources/Versions/A/data"
ln -s A "$resources/Versions/Current"
ln -s Versions/Current/data "$resources/data"
cat > "$app/Contents/Info.plist" <<'PLIST'
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>science.loci.desktop</string>
<key>CFBundleExecutable</key><string>Loci</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleVersion</key><string>1.0.0</string>
<key>CFBundleShortVersionString</key><string>0.0.1</string>
</dict></plist>
PLIST
/usr/bin/codesign --force --sign - "$app"
"$here/build.sh" --app "$app" --output "$PWD/first build"
"$here/build.sh" --app "$app" --output "$PWD/second build"
/usr/bin/swiftc -j 1 -target arm64-apple-macos13.0 "$here/Core.swift" "$here/Test.swift" -o check
./check
mkdir -p "$resources/loci-engine/_internal/torch"
printf 'full profile' > "$resources/loci-engine/_internal/torch/fixture"
/usr/bin/codesign --force --sign - "$app"
if "$here/build.sh" --app "$app" --output "$PWD/full" >output.log 2>&1; then
  echo "Unexpectedly wrapped the full profile" >&2
  exit 1
fi
grep -q 'worker contains Torch' output.log
[[ ! -e full ]]
echo "PASS refused full worker without creating output"
