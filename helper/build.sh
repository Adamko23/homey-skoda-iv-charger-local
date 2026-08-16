#!/bin/sh
set -eu

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
APP_DIR=$(CDPATH= cd -- "$SCRIPT_DIR/.." && pwd)
OUTPUT_FILE="$APP_DIR/bin/eebus-helper-linux-arm64"
SOURCE_GOROOT=$(cd "$SCRIPT_DIR" && go env GOROOT)
BUILD_GOROOT=$(mktemp -d "/private/tmp/skoda-eebus-go.XXXXXX")
BUILD_GOCACHE="$BUILD_GOROOT/cache"
BUILD_TMP="$BUILD_GOROOT/tmp"

cleanup() {
  chmod -R u+w "$BUILD_GOROOT" 2>/dev/null || true
  rm -rf "$BUILD_GOROOT"
}
trap cleanup EXIT INT TERM

mkdir -p "$APP_DIR/bin"
cp -R "$SOURCE_GOROOT/." "$BUILD_GOROOT/"
mkdir -p "$BUILD_TMP"
chmod u+w "$BUILD_GOROOT/src/vendor/golang.org/x/crypto/cryptobyte"
chmod u+w "$BUILD_GOROOT/src/vendor/golang.org/x/crypto/cryptobyte/asn1.go"
TMPDIR="$BUILD_TMP" patch -N -s -d "$BUILD_GOROOT/src/vendor/golang.org/x/crypto/cryptobyte" \
  -i "$SCRIPT_DIR/patches/elli-asn1.diff"
grep -q "case 1, 0xff:" "$BUILD_GOROOT/src/vendor/golang.org/x/crypto/cryptobyte/asn1.go"

cd "$SCRIPT_DIR"
GOROOT="$BUILD_GOROOT" GOCACHE="$BUILD_GOCACHE" GOTOOLCHAIN=local TMPDIR="$BUILD_TMP" "$BUILD_GOROOT/bin/go" run -a ./cmd/certcheck
GOROOT="$BUILD_GOROOT" GOCACHE="$BUILD_GOCACHE" GOTOOLCHAIN=local TMPDIR="$BUILD_TMP" CGO_ENABLED=0 GOOS=linux GOARCH=arm64 "$BUILD_GOROOT/bin/go" build \
  -a \
  -trimpath \
  -ldflags="-s -w" \
  -o "$OUTPUT_FILE" \
  ./cmd/eebus-helper
chmod 0755 "$OUTPUT_FILE"
