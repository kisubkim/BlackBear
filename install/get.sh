#!/bin/sh
# Copyright (c) 2026 Kisub Kim. All Rights Reserved.
# One-line installer for Linux (per user, no root):
#   curl -fsSL https://raw.githubusercontent.com/kisubkim/BlackBear/main/install/get.sh | sh
#   curl -fsSL https://files.corp.local/blackbear/get.sh | sh   (company mirror, see "npm run mirror")
# Downloads the release tarball, checks it against SHA256SUMS.txt, and runs its install.sh.
#
# Settings (environment variables, all optional):
#   BLACKBEAR_VERSION        e.g. 0.3.0 (default: newest release)
#   BLACKBEAR_DOWNLOAD_BASE  company mirror: a folder URL holding the release files,
#                            SHA256SUMS.txt and latest.txt (the newest version number).
#                            A copy made by "npm run mirror" already points at its mirror.
#   BLACKBEAR_INSTALL_DIR / BLACKBEAR_BIN_DIR   passed on to install.sh
set -eu

REPO=kisubkim/BlackBear
MIRROR=''
BASE=${BLACKBEAR_DOWNLOAD_BASE:-$MIRROR}
VERSION=${BLACKBEAR_VERSION:-}

fetch() { curl -fsSL "$1"; }
command -v curl > /dev/null || { echo "curl이 필요합니다." >&2; exit 1; }
command -v sha256sum > /dev/null || { echo "sha256sum이 필요합니다." >&2; exit 1; }

if [ -z "$VERSION" ]; then
  if [ -n "$BASE" ]; then
    VERSION=$(fetch "${BASE%/}/latest.txt" | tr -d '[:space:]')
  else
    # Releases may be marked pre-release, which /releases/latest skips.
    VERSION=$(fetch "https://api.github.com/repos/$REPO/releases?per_page=1" |
      sed -n 's/.*"tag_name": *"v\{0,1\}\([0-9][0-9.]*\)".*/\1/p' | head -n 1)
  fi
fi
case "$VERSION" in
  [0-9]*.[0-9]*.[0-9]*) ;;
  *) echo "버전을 알 수 없습니다: '$VERSION'" >&2; exit 1 ;;
esac
[ -n "$BASE" ] || BASE="https://github.com/$REPO/releases/download/v$VERSION"
BASE=${BASE%/}

NAME="Blackbear-$VERSION-linux-x64.tar.gz"
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
echo "Blackbear $VERSION 내려받는 중: $BASE/$NAME"
fetch "$BASE/$NAME" > "$WORK/$NAME"
fetch "$BASE/SHA256SUMS.txt" > "$WORK/SHA256SUMS.txt"
(cd "$WORK" && grep "  $NAME\$" SHA256SUMS.txt | sha256sum -c --status) ||
  { echo "체크섬이 맞지 않습니다. 내려받은 파일을 쓰지 않았습니다." >&2; exit 1; }
echo "체크섬 확인"
tar -xzf "$WORK/$NAME" -C "$WORK"
"$WORK/Blackbear-$VERSION-linux-x64/install.sh"
