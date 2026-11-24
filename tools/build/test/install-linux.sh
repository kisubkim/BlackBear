#!/bin/sh
# Copyright (c) 2026 Kisub Kim. All Rights Reserved.
# Install scenario for the Linux package (ROADMAP Phase 8): install -> --version ->
# doctor -> chat (mock) -> "bb" conflict -> uninstall, all inside a temporary HOME.
# Usage: install-linux.sh <Blackbear-x.y.z-linux-x64.tar.gz>   (WSL or Linux)
set -eu

TARBALL=$1
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
export HOME="$WORK/home"
export BLACKBEAR_INSTALL_DIR="$WORK/apps/blackbear"
export BLACKBEAR_BIN_DIR="$WORK/bin"
export PATH="$BLACKBEAR_BIN_DIR:/usr/bin:/bin"
mkdir -p "$HOME"
fail() { echo "FAIL: $*" >&2; exit 1; }

tar -xzf "$TARBALL" -C "$WORK"
PKG=$(find "$WORK" -maxdepth 1 -type d -name 'Blackbear-*' | head -n 1)

# 1. Install: program, links, settings; bb registered when nothing else is called bb.
"$PKG/install.sh" > "$WORK/install.log"
[ -x "$BLACKBEAR_BIN_DIR/blackbear" ] || fail "blackbear link missing"
[ -L "$BLACKBEAR_BIN_DIR/bb" ] || fail "bb not registered without a conflict"
[ ! -f "$HOME/.blackbear/config.json" ] || fail "install created config.json"
[ -f "$BLACKBEAR_INSTALL_DIR/sbom.cdx.json" ] || fail "SBOM not installed"
[ -f "$BLACKBEAR_INSTALL_DIR/docs/USER_GUIDE.md" ] || fail "user guide not installed"
echo "ok install"

# 2. Run: version, doctor (no admin policy: default deny is reported, not a crash), mock chat.
VERSION=$(blackbear --version)
echo "ok version $VERSION"
blackbear doctor > "$WORK/doctor.log" 2>&1 || true
grep -q '관리자 정책' "$WORK/doctor.log" || fail "doctor output"
echo "ok doctor"
ANSWER=$(blackbear ask --mock '설치 확인')
[ "$ANSWER" = "(mock) 입력하신 내용: 설치 확인" ] || fail "mock chat: $ANSWER"
bb --version > /dev/null || fail "bb does not run"
echo "ok chat"

# 3. Another "bb" (e.g. babashka) on PATH: a second install leaves it alone.
mkdir -p "$WORK/other"
printf '#!/bin/sh\necho babashka\n' > "$WORK/other/bb"
chmod 755 "$WORK/other/bb"
rm -f "$BLACKBEAR_BIN_DIR/bb"
PATH="$WORK/other:$PATH" "$PKG/install.sh" > "$WORK/install2.log"
[ ! -e "$BLACKBEAR_BIN_DIR/bb" ] || fail "bb registered despite another bb"
grep -q '이미 다른 bb 명령이 있어' "$WORK/install2.log" || fail "no conflict notice"
[ "$(PATH="$WORK/other:$PATH" bb)" = "babashka" ] || fail "other bb shadowed"
echo "ok bb conflict"

# 4. Uninstall: program and links go, user data stays.
mkdir -p "$HOME/.blackbear" && echo '{}' > "$HOME/.blackbear/config.json"
"$BLACKBEAR_INSTALL_DIR/uninstall.sh" > /dev/null
[ ! -e "$BLACKBEAR_INSTALL_DIR" ] || fail "install dir left"
[ ! -e "$BLACKBEAR_BIN_DIR/blackbear" ] || fail "blackbear link left"
[ -f "$HOME/.blackbear/config.json" ] || fail "user data removed"
echo "ok uninstall"

# 5. Policy deployment (root only): root owned 0644 in a temporary policy folder.
if [ "$(id -u)" -eq 0 ]; then
  echo '{"schemaVersion":3}' > "$WORK/policy.json"
  BLACKBEAR_POLICY_DIR="$WORK/etc-blackbear" "$PKG/install-policy.sh" "$WORK/policy.json" > /dev/null
  [ "$(stat -c '%U %a' "$WORK/etc-blackbear/policy.json")" = "root 644" ] || fail "policy file mode"
  [ "$(stat -c '%U %a' "$WORK/etc-blackbear")" = "root 755" ] || fail "policy dir mode"
  echo "ok install-policy"
fi
echo "PASS"
