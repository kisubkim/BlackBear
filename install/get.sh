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
#   BLACKBEAR_POLICY_BASE    policy server folder URL holding the signed policy.json and
#                            policy-signing.json. A copy made by the server kit's
#                            make-mirror already points at it. The policy applies to every
#                            user of the machine, so installing it needs root (sudo).
#   BLACKBEAR_POLICY_DIR     policy folder (default /etc/blackbear)
#   BLACKBEAR_NO_POLICY=1    install the program only
#   BLACKBEAR_POLICY_ONLY=1  install the policy only (an administrator setting up a machine)
set -eu

REPO=kisubkim/BlackBear
MIRROR=''
POLICY_BASE=''
BASE=${BLACKBEAR_DOWNLOAD_BASE:-$MIRROR}
VERSION=${BLACKBEAR_VERSION:-}
PBASE=${BLACKBEAR_POLICY_BASE:-$POLICY_BASE}
PDIR=${BLACKBEAR_POLICY_DIR:-/etc/blackbear}
[ "${BLACKBEAR_NO_POLICY:-}" != 1 ] || PBASE=''

# Downloads the company policy and installs it for all users with the package's
# install-policy.sh (root owned, 0644). Blackbear checks the signature itself on
# every start; this only makes sure the files are a signed policy and its keys.
install_policy() {
  pkg=$1
  pbase=${PBASE%/}
  if [ -f "$PDIR/policy.json" ] && [ "${BLACKBEAR_POLICY_ONLY:-}" != 1 ]; then
    echo "회사 정책이 이미 있습니다($PDIR/policy.json). 흑곰이 정책 서버에서 새 정책을 받아 쓰므로 그대로 둡니다."
    return 0
  fi
  case "$pbase" in http://*) echo "주의: 정책 서버가 http입니다. 사내 운영은 https를 쓰세요." >&2 ;; esac
  for name in policy.json policy-signing.json; do
    # Like Blackbear itself: redirects are not followed (no -L), only 200 counts.
    code=$(curl -sS -o "$WORK/$name" -w '%{http_code}' "$pbase/$name" 2> /dev/null) || code=000
    if [ "$code" != 200 ]; then
      echo "정책 서버에서 $name 을 받지 못했습니다($pbase/$name, HTTP $code)." >&2
      return 1
    fi
  done
  if ! grep -q '"protected"' "$WORK/policy.json" || ! grep -q '"signature"' "$WORK/policy.json"; then
    echo "정책 서버의 policy.json이 서명된 정책이 아닙니다. 설치하지 않았습니다." >&2
    return 1
  fi
  if ! grep -q '"publicKey"' "$WORK/policy-signing.json"; then
    echo "정책 서버의 policy-signing.json에 공개 키가 없습니다. 설치하지 않았습니다." >&2
    return 1
  fi
  # Optional (ADR 0027): the users' starting config.json, plain. Next to policy.json,
  # install-policy.sh places it too.
  code=$(curl -sS -o "$WORK/config.json" -w '%{http_code}' "$pbase/config.json" 2> /dev/null) || code=000
  if [ "$code" = 200 ] && grep -q '{' "$WORK/config.json"; then
    echo "정책 서버의 사용자 기본 설정(config.json)도 함께 설치합니다."
  else
    rm -f "$WORK/config.json"
  fi
  # Optional (ADR 0029): the company skills, one zip. Blackbear checks its contents itself.
  code=$(curl -sS -o "$WORK/skills.zip" -w '%{http_code}' "$pbase/skills.zip" 2> /dev/null) || code=000
  if [ "$code" = 200 ] && [ "$(head -c 2 "$WORK/skills.zip")" = PK ]; then
    echo "정책 서버의 회사 스킬(skills.zip)도 함께 설치합니다."
  else
    rm -f "$WORK/skills.zip"
  fi
  if [ "$(id -u)" -eq 0 ]; then
    BLACKBEAR_POLICY_DIR=$PDIR sh "$pkg/install-policy.sh" "$WORK/policy.json" "$WORK/policy-signing.json"
  elif command -v sudo > /dev/null 2>&1 && (: < /dev/tty) 2> /dev/null; then
    echo "회사 정책은 이 PC의 모든 사용자에게 적용되어 관리자 권한이 필요합니다(sudo 암호를 물을 수 있음)."
    sudo env BLACKBEAR_POLICY_DIR="$PDIR" sh "$pkg/install-policy.sh" \
      "$WORK/policy.json" "$WORK/policy-signing.json" < /dev/tty
  else
    echo "관리자 권한(root 또는 sudo)이 없어 회사 정책을 설치하지 못했습니다." >&2
    return 1
  fi
}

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
PKG="$WORK/Blackbear-$VERSION-linux-x64"
if [ "${BLACKBEAR_POLICY_ONLY:-}" = 1 ]; then
  [ -n "$PBASE" ] || { echo "정책 서버 주소가 없습니다(BLACKBEAR_POLICY_BASE)." >&2; exit 1; }
  install_policy "$PKG" || { echo "정책을 설치하지 못했습니다." >&2; exit 1; }
  exit 0
fi
# The policy first, so the program's install message sees it.
policy_ok=1
if [ -n "$PBASE" ]; then install_policy "$PKG" || policy_ok=0; fi
"$PKG/install.sh"
if [ "$policy_ok" = 0 ]; then
  if [ -n "$MIRROR" ] || [ -n "${BLACKBEAR_DOWNLOAD_BASE:-}" ]; then
    retry="$BASE/get.sh"
  else
    retry="https://raw.githubusercontent.com/$REPO/main/install/get.sh"
  fi
  echo "프로그램은 설치했지만 회사 정책은 아직 없습니다. 정책이 없으면 흑곰은 모든 기능을 막는 기본 거부로 동작합니다." >&2
  echo "관리자에게 요청하세요: curl -fsSL $retry | sudo env BLACKBEAR_POLICY_ONLY=1 sh" >&2
fi
