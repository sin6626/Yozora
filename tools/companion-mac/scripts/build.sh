#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
INFO_PLIST="$ROOT_DIR/Info.plist"
APP_BUNDLE="$ROOT_DIR/dist/YozoraPulse.app"
CONTENTS_DIR="$APP_BUNDLE/Contents"
MACOS_DIR="$CONTENTS_DIR/MacOS"
APP_BIN="$MACOS_DIR/YozoraPulse"
BUNDLE_ID="me.sin6626.yozora-pulse"
INSTALL_PATH="/Applications/YozoraPulse.app"
ARCH="$(uname -m)"
TARGET="${ARCH}-apple-macosx14.0"
SIGN_ID="${CODESIGN_IDENTITY:--}"
DO_INSTALL=0

for arg in "$@"; do
	case "$arg" in
		--install)
			DO_INSTALL=1
			;;
		*)
			echo "Unknown argument: $arg" >&2
			echo "Usage: $0 [--install]" >&2
			exit 1
			;;
	esac
done

mkdir -p "$MACOS_DIR"

swiftc \
	-O \
	-swift-version 6 \
	-target "$TARGET" \
	-framework Foundation \
	-framework AppKit \
	-framework CoreGraphics \
	-framework Carbon \
	"$ROOT_DIR"/Sources/Core/*.swift \
	"$ROOT_DIR"/Sources/App/*.swift \
	-o "$APP_BIN"

cp -f "$INFO_PLIST" "$CONTENTS_DIR/Info.plist"
plutil -lint "$CONTENTS_DIR/Info.plist" >/dev/null

if [[ "$SIGN_ID" == "-" ]]; then
	codesign --force --sign - --identifier "$BUNDLE_ID" "$APP_BUNDLE"
else
	codesign --force --sign "$SIGN_ID" --identifier "$BUNDLE_ID" --options runtime "$APP_BUNDLE"
fi

codesign --verify --deep --strict "$APP_BUNDLE"
echo "Built and signed: $APP_BUNDLE (identity: $SIGN_ID)"

if [[ "$DO_INSTALL" -eq 1 ]]; then
	ditto "$APP_BUNDLE" "$INSTALL_PATH"
	codesign --verify --deep --strict "$INSTALL_PATH"
	echo "Installed to: $INSTALL_PATH"
	if [[ "$SIGN_ID" == "-" ]]; then
		cat <<EOF
Note (ad-hoc signature): rebuilding changes the binary CDHash, so macOS may invalidate existing Input Monitoring permission.
If the app reports missing permission after reinstalling, run:
  tccutil reset ListenEvent $BUNDLE_ID
Then remove any old entry in System Settings > Privacy & Security > Input Monitoring, add $INSTALL_PATH again, and relaunch.
To keep permission across rebuilds, create a self-signed Code Signing certificate in Keychain Access and run:
  CODESIGN_IDENTITY="<certificate-name>" bash tools/companion-mac/scripts/build.sh --install
EOF
	fi
fi
