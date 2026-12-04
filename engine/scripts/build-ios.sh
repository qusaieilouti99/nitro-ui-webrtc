#!/usr/bin/env bash
set -euo pipefail

# Pure upstream Chromium WebRTC iOS XCFramework builder with optional ABI-stable E2EE hooks.
# Usage: ./engine/scripts/build-ios.sh <chromium-branch-head> [output-dir]
# Example: ./engine/scripts/build-ios.sh branch-heads/7871 ./out/ios

BRANCH="${1:?Usage: build-ios.sh <chromium-branch-head> [output-dir]}"
OUT_DIR="${2:-$(pwd)/out/ios}"
WORK_DIR="${WORK_DIR:-$(pwd)/.webrtc-build-ios}"
APPLY_E2EE_HOOKS="${APPLY_E2EE_HOOKS:-1}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"

mkdir -p "$WORK_DIR" "$OUT_DIR"

if [ ! -d "$WORK_DIR/depot_tools" ]; then
  git clone --depth=1 https://chromium.googlesource.com/chromium/tools/depot_tools.git "$WORK_DIR/depot_tools"
fi
export PATH="$WORK_DIR/depot_tools:$PATH"

cd "$WORK_DIR"
if [ ! -d "src" ]; then
  fetch --nohooks webrtc_ios
fi

cd src
git fetch origin "$BRANCH"
git checkout -f FETCH_HEAD
gclient sync --with_branch_heads --nohooks --jobs 8
gclient runhooks

if [ "$APPLY_E2EE_HOOKS" = "1" ]; then
  echo "Applying nitro-ui-webrtc iOS sdk/objc FrameCryptor hooks..."
  python3 "$REPO_ROOT/engine/patches/apply-ios-frame-cryptor-hooks.py" "$WORK_DIR/src"
fi

python3 tools_webrtc/ios/build_ios_libs.py \
  --build_config release \
  --arch device:arm64 simulator:arm64 simulator:x64 \
  --extra-gn-args 'rtc_include_tests=false rtc_build_examples=false rtc_enable_symbol_export=true enable_dsyms=false use_rtti=true'

rm -rf "$OUT_DIR/WebRTC.xcframework"
cp -R out_ios_libs/WebRTC.xcframework "$OUT_DIR/WebRTC.xcframework"

cd "$OUT_DIR"
zip -r -y WebRTC.xcframework.zip WebRTC.xcframework
shasum -a 256 WebRTC.xcframework.zip > WebRTC.xcframework.zip.sha256
echo "Built $OUT_DIR/WebRTC.xcframework.zip"
cat WebRTC.xcframework.zip.sha256
