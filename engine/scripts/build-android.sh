#!/usr/bin/env bash
set -euo pipefail

# Pure upstream Chromium WebRTC Android AAR builder (requires Linux x86_64 host).
# Usage: ./engine/scripts/build-android.sh <chromium-branch-head> [output-dir]
# Example: ./engine/scripts/build-android.sh branch-heads/7871 ./out/android

BRANCH="${1:?Usage: build-android.sh <branch-head> [output-dir]}"
OUT_DIR="${2:-$(pwd)/out/android}"
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PATCH_SCRIPT="$(cd "$SCRIPT_DIR/.." && pwd)/patches/apply-android-frame-cryptor-hooks.py"
WORK_DIR="${WORK_DIR:-$(pwd)/.webrtc-build-android}"
APPLY_E2EE_HOOKS="${APPLY_E2EE_HOOKS:-1}"

mkdir -p "$WORK_DIR" "$OUT_DIR"

if [ ! -d "$WORK_DIR/depot_tools" ]; then
  git clone --depth=1 https://chromium.googlesource.com/chromium/tools/depot_tools.git "$WORK_DIR/depot_tools"
fi
export PATH="$WORK_DIR/depot_tools:$PATH"

cd "$WORK_DIR"
if [ ! -d "src" ]; then
  fetch --nohooks webrtc_android
fi

cd src
git fetch origin "$BRANCH"
git checkout -f FETCH_HEAD
gclient sync --with_branch_heads --jobs 8

if [ "$APPLY_E2EE_HOOKS" = "1" ] && [ -f "$PATCH_SCRIPT" ]; then
  echo "Applying ABI-stable Android FrameCryptor hooks..."
  python3 "$PATCH_SCRIPT" "$WORK_DIR/src"
fi

python3 tools_webrtc/android/build_aar.py \
  --build-dir "$WORK_DIR/src/out_android" \
  --output "$OUT_DIR/libwebrtc.aar" \
  --arch arm64-v8a armeabi-v7a x86_64 \
  --extra-gn-args 'is_java_debug=false rtc_include_tests=false rtc_build_examples=false rtc_use_h264=true'

shasum -a 256 "$OUT_DIR/libwebrtc.aar" > "$OUT_DIR/libwebrtc.aar.sha256"
echo "Built $OUT_DIR/libwebrtc.aar"
cat "$OUT_DIR/libwebrtc.aar.sha256"
