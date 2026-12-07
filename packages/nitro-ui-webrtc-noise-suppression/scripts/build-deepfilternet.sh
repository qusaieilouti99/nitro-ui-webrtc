#!/usr/bin/env bash
# Reproducible helper for cross-compiling DeepFilterNet3's C FFI (`libdf`)
# for iOS (`DeepFilterNet.xcframework.zip`) and Android (`deepfilternet-android-libs.tar.gz`).
#
# Usage:
#   ./scripts/build-deepfilternet.sh [--platform ios|android|all] [--model default|ll] [out-dir]
#
# Requirements:
#   - Rust toolchain (`rustup`, `cargo`) + Python 3
#   - iOS targets (macOS host):
#       rustup target add aarch64-apple-ios aarch64-apple-ios-sim x86_64-apple-ios
#   - Android targets (with ANDROID_NDK_HOME):
#       rustup target add aarch64-linux-android armv7-linux-androideabi x86_64-linux-android

set -euo pipefail

PLATFORM="all"
DF_MODEL="${DF_MODEL:-default}" # `default` = DeepFilterNet3_onnx.tar.gz (~8 MB); `ll` = DeepFilterNet3_ll_onnx.tar.gz (~36 MB)
OUT_DIR=""

while [ $# -gt 0 ]; do
  case "$1" in
    --platform)
      PLATFORM="${2:?Missing value for --platform}"
      shift 2
      ;;
    --model)
      DF_MODEL="${2:?Missing value for --model}"
      shift 2
      ;;
    *)
      OUT_DIR="$1"
      shift
      ;;
  esac
done

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PATCH_SCRIPT="$SCRIPT_DIR/patch-deepfilternet-capi.py"
DF_REPO="${DF_REPO:-https://github.com/Rikorose/DeepFilterNet.git}"
# Pinned upstream Rikorose/DeepFilterNet commit for reproducible builds.
DF_REF="${DF_REF:-7b14b895fe7fc42cab72b4a4c1e49c982bd6404b}"
OUT_DIR="${OUT_DIR:-$(pwd)/out/deepfilternet}"
WORK_DIR="${WORK_DIR:-$(pwd)/.df-build}"

case "$DF_MODEL" in
  default)
    CARGO_FEATURE="capi"
    ;;
  ll)
    CARGO_FEATURE="capi-ll"
    ;;
  *)
    echo "Unsupported --model '$DF_MODEL' (expected 'default' or 'll')." >&2
    exit 1
    ;;
esac

mkdir -p "$WORK_DIR" "$OUT_DIR"
OUT_DIR="$(cd "$OUT_DIR" && pwd)"

DF_SRC="$WORK_DIR/DeepFilterNet"
if [ ! -d "$DF_SRC/.git" ]; then
  rm -rf "$DF_SRC"
  mkdir -p "$DF_SRC"
  git -C "$DF_SRC" init -q
  git -C "$DF_SRC" remote add origin "$DF_REPO"
fi
# Supports both pinned commit SHAs and branch/tag names cleanly.
git -C "$DF_SRC" fetch --depth=1 origin "$DF_REF"
git -C "$DF_SRC" checkout -f FETCH_HEAD

DF_COMMIT="$(git -C "$DF_SRC" rev-parse HEAD)"

echo "==> Patching DeepFilterNet C FFI (commit $DF_COMMIT, model=$DF_MODEL, feature=$CARGO_FEATURE)..."
python3 "$PATCH_SCRIPT" "$DF_SRC"

HEADERS_DIR="$WORK_DIR/headers"
rm -rf "$HEADERS_DIR"
mkdir -p "$HEADERS_DIR"
cat > "$HEADERS_DIR/deep_filter.h" <<'EOF'
#ifndef NITRO_DEEP_FILTER_H
#define NITRO_DEEP_FILTER_H

#include <stddef.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef struct DFState DFState;

DFState* df_create(const char* path, float atten_lim, const char* log_level);
size_t df_get_frame_length(DFState* st);
void df_set_atten_lim(DFState* st, float lim_db);
void df_set_post_filter_beta(DFState* st, float beta);
float df_process_frame(DFState* st, float* input, float* output);
void df_free(DFState* st);

#ifdef __cplusplus
}
#endif

#endif  // NITRO_DEEP_FILTER_H
EOF

copy_upstream_licenses() {
  local dest="$1"
  mkdir -p "$dest"
  for lic in LICENSE-MIT LICENSE-APACHE; do
    if [ -f "$DF_SRC/libDF/$lic" ]; then
      cp "$DF_SRC/libDF/$lic" "$dest/$lic"
    elif [ -f "$DF_SRC/$lic" ]; then
      cp "$DF_SRC/$lic" "$dest/$lic"
    fi
  done
}

build_ios() {
  local strict="${1:-0}"
  if [ "$(uname -s)" != "Darwin" ]; then
    if [ "$strict" = "1" ]; then
      echo "ERROR: --platform ios requires a macOS host with Xcode." >&2
      exit 1
    fi
    echo "Skipping iOS build on non-macOS host."
    return 0
  fi

  echo "==> Building DeepFilterNet3 staticlib for iOS (device arm64 + simulator arm64/x86_64)..."
  (
    cd "$DF_SRC"
    export IPHONEOS_DEPLOYMENT_TARGET="${IPHONEOS_DEPLOYMENT_TARGET:-16.0}"
    cargo build --release --manifest-path libDF/Cargo.toml --no-default-features --features "$CARGO_FEATURE" --target aarch64-apple-ios
    cargo build --release --manifest-path libDF/Cargo.toml --no-default-features --features "$CARGO_FEATURE" --target aarch64-apple-ios-sim
    cargo build --release --manifest-path libDF/Cargo.toml --no-default-features --features "$CARGO_FEATURE" --target x86_64-apple-ios
  )

  SIM_FAT_DIR="$WORK_DIR/ios-sim-fat"
  rm -rf "$SIM_FAT_DIR" "$OUT_DIR/DeepFilterNet.xcframework" "$OUT_DIR/DeepFilterNet.xcframework.zip"
  mkdir -p "$SIM_FAT_DIR"

  lipo -create \
    "$DF_SRC/target/aarch64-apple-ios-sim/release/libdf.a" \
    "$DF_SRC/target/x86_64-apple-ios/release/libdf.a" \
    -output "$SIM_FAT_DIR/libdf.a"

  xcodebuild -create-xcframework \
    -library "$DF_SRC/target/aarch64-apple-ios/release/libdf.a" \
    -headers "$HEADERS_DIR" \
    -library "$SIM_FAT_DIR/libdf.a" \
    -headers "$HEADERS_DIR" \
    -output "$OUT_DIR/DeepFilterNet.xcframework"

  copy_upstream_licenses "$OUT_DIR/DeepFilterNet.xcframework"

  (
    cd "$OUT_DIR"
    zip -r -y DeepFilterNet.xcframework.zip DeepFilterNet.xcframework
    shasum -a 256 DeepFilterNet.xcframework.zip > DeepFilterNet.xcframework.zip.sha256
  )
  echo "Created $OUT_DIR/DeepFilterNet.xcframework.zip"
  cat "$OUT_DIR/DeepFilterNet.xcframework.zip.sha256"
}

build_android() {
  local strict="${1:-0}"
  NDK="${ANDROID_NDK_HOME:-${ANDROID_NDK_ROOT:-}}"
  if [ -z "$NDK" ] || [ ! -d "$NDK" ]; then
    if [ "$strict" = "1" ]; then
      echo "ERROR: --platform android requires ANDROID_NDK_HOME to point to a valid Android NDK." >&2
      exit 1
    fi
    echo "Skipping Android build: ANDROID_NDK_HOME is not set."
    return 0
  fi

  HOST_TAG="linux-x86_64"
  if [ "$(uname -s)" = "Darwin" ]; then
    HOST_TAG="darwin-x86_64"
  fi
  TOOLCHAIN="$NDK/toolchains/llvm/prebuilt/$HOST_TAG/bin"
  API="${ANDROID_API_LEVEL:-26}"

  if [ ! -d "$TOOLCHAIN" ]; then
    echo "Android NDK LLVM toolchain not found at $TOOLCHAIN" >&2
    exit 1
  fi

  echo "==> Building DeepFilterNet3 staticlib (libdf.a) for Android (arm64-v8a, armeabi-v7a, x86_64)..."
  (
    cd "$DF_SRC"
    export AR="$TOOLCHAIN/llvm-ar"
    export RANLIB="$TOOLCHAIN/llvm-ranlib"

    export CC_aarch64_linux_android="$TOOLCHAIN/aarch64-linux-android${API}-clang"
    export CARGO_TARGET_AARCH64_LINUX_ANDROID_LINKER="$TOOLCHAIN/aarch64-linux-android${API}-clang"
    export CARGO_TARGET_AARCH64_LINUX_ANDROID_AR="$TOOLCHAIN/llvm-ar"
    cargo build --release --manifest-path libDF/Cargo.toml --no-default-features --features "$CARGO_FEATURE" --target aarch64-linux-android

    export CC_armv7_linux_androideabi="$TOOLCHAIN/armv7a-linux-androideabi${API}-clang"
    export CARGO_TARGET_ARMV7_LINUX_ANDROIDEABI_LINKER="$TOOLCHAIN/armv7a-linux-androideabi${API}-clang"
    export CARGO_TARGET_ARMV7_LINUX_ANDROIDEABI_AR="$TOOLCHAIN/llvm-ar"
    cargo build --release --manifest-path libDF/Cargo.toml --no-default-features --features "$CARGO_FEATURE" --target armv7-linux-androideabi

    export CC_x86_64_linux_android="$TOOLCHAIN/x86_64-linux-android${API}-clang"
    export CARGO_TARGET_X86_64_LINUX_ANDROID_LINKER="$TOOLCHAIN/x86_64-linux-android${API}-clang"
    export CARGO_TARGET_X86_64_LINUX_ANDROID_AR="$TOOLCHAIN/llvm-ar"
    cargo build --release --manifest-path libDF/Cargo.toml --no-default-features --features "$CARGO_FEATURE" --target x86_64-linux-android
  )

  ANDROID_STAGE="$OUT_DIR/android-libs"
  rm -rf "$ANDROID_STAGE" "$OUT_DIR/deepfilternet-android-libs.tar.gz"
  mkdir -p "$ANDROID_STAGE/arm64-v8a" "$ANDROID_STAGE/armeabi-v7a" "$ANDROID_STAGE/x86_64" "$ANDROID_STAGE/include"

  cp "$DF_SRC/target/aarch64-linux-android/release/libdf.a" "$ANDROID_STAGE/arm64-v8a/libdf.a"
  cp "$DF_SRC/target/armv7-linux-androideabi/release/libdf.a" "$ANDROID_STAGE/armeabi-v7a/libdf.a"
  cp "$DF_SRC/target/x86_64-linux-android/release/libdf.a" "$ANDROID_STAGE/x86_64/libdf.a"
  cp "$HEADERS_DIR/deep_filter.h" "$ANDROID_STAGE/include/deep_filter.h"
  copy_upstream_licenses "$ANDROID_STAGE"

  (
    cd "$ANDROID_STAGE"
    tar -czf "$OUT_DIR/deepfilternet-android-libs.tar.gz" .
    cd "$OUT_DIR"
    shasum -a 256 deepfilternet-android-libs.tar.gz > deepfilternet-android-libs.tar.gz.sha256
  )
  echo "Created $OUT_DIR/deepfilternet-android-libs.tar.gz"
  cat "$OUT_DIR/deepfilternet-android-libs.tar.gz.sha256"
}

case "$PLATFORM" in
  ios)
    build_ios 1
    ;;
  android)
    build_android 1
    ;;
  all)
    build_ios 0
    build_android 0
    ;;
  *)
    echo "Unsupported --platform '$PLATFORM' (expected ios, android, or all)." >&2
    exit 1
    ;;
esac

CARGO_LOCK_SHA="$(shasum -a 256 "$DF_SRC/Cargo.lock" | awk '{print $1}')"
cat > "$OUT_DIR/BUILD_INFO.txt" <<EOF
upstream_repo=${DF_REPO}
upstream_ref=${DF_REF}
upstream_commit=${DF_COMMIT}
cargo_lock_sha256=${CARGO_LOCK_SHA}
model=${DF_MODEL}
cargo_feature=${CARGO_FEATURE}
platform=${PLATFORM}
built_at_utc=$(date -u +"%Y-%m-%dT%H:%M:%SZ")
EOF
