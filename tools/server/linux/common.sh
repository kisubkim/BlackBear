# Shared by the server scripts: settings, runtime lookup, server command.
# Sourced, not run. Settings may be overridden by BB_SETTINGS=/path/to/settings.sh.
HERE=$(cd "$(dirname "$0")" && pwd)
KIT=$(dirname "$HERE")
. "${BB_SETTINGS:-$HERE/settings.sh}"
# Every setting has a default, so a settings file with lines removed still works.
: "${BB_ROOT:=/srv/blackbear/www}"
: "${BB_PUBLIC_URL:=http://localhost:8080/blackbear}"
: "${BB_HOST:=0.0.0.0}"
: "${BB_PORT:=8080}"
: "${BB_PREFIX:=/blackbear}"
: "${BB_LOG=}"
: "${BB_CERT=}"
: "${BB_KEY=}"
: "${BB_RUNTIME=}"
: "${BB_NODE=}"
: "${BB_SERVICE:=blackbear-server}"
: "${BB_USER:=blackbear}"
: "${BB_CONSOLE_HOST:=0.0.0.0}"
: "${BB_CONSOLE_PORT:=8090}"
: "${BB_CONSOLE_DATA:=/var/lib/blackbear-console}"
: "${BB_CONSOLE_LOGS=}"
: "${BB_CONSOLE_AUTO_CERT:=1}"
: "${BB_CONSOLE_ALLOW_HTTP:=0}"
: "${BB_BLACKBEAR=}"
: "${BB_CONSOLE_SERVICE:=blackbear-console}"

fail() {
  printf '%s\n' "$*" >&2
  exit 1
}

find_node() {
  if [ -n "$BB_NODE" ] && [ -x "$BB_NODE" ]; then printf '%s\n' "$BB_NODE"; return 0; fi
  if command -v node >/dev/null 2>&1; then command -v node; return 0; fi
  for d in "$HOME/.local/share/blackbear" /opt/blackbear /usr/local/lib/blackbear; do
    if [ -x "$d/node/node" ]; then printf '%s\n' "$d/node/node"; return 0; fi
  done
  return 1
}

# Prints the runtime to use: "node <path>" or "python <path>".
find_runtime() {
  case "$BB_RUNTIME" in
    python)
      command -v python3 >/dev/null 2>&1 || fail 'python3이 없습니다. BB_RUNTIME=node 로 바꾸거나 python3을 설치하세요.'
      printf 'python %s\n' "$(command -v python3)"
      ;;
    node)
      n=$(find_node) || fail 'Node.js를 찾지 못했습니다. 흑곰을 설치하거나 settings.sh의 BB_NODE에 경로를 적으세요.'
      printf 'node %s\n' "$n"
      ;;
    '')
      if n=$(find_node); then printf 'node %s\n' "$n"
      elif command -v python3 >/dev/null 2>&1; then printf 'python %s\n' "$(command -v python3)"
      else fail 'Node.js도 python3도 없습니다. 흑곰을 설치하거나 python3을 설치하세요.'
      fi
      ;;
    *) fail "BB_RUNTIME은 node 또는 python입니다: $BB_RUNTIME" ;;
  esac
}

ensure_folders() {
  mkdir -p "$BB_ROOT/mirror" "$BB_ROOT/policy" || fail "폴더를 만들 수 없습니다: $BB_ROOT"
  if [ -n "$BB_LOG" ]; then mkdir -p "$(dirname "$BB_LOG")" 2>/dev/null || true; fi
}

# The server command line as one string for systemd and sh (paths without spaces expected).
server_command() {
  runtime=$(find_runtime) || exit 1
  # shellcheck disable=SC2086
  set -- $runtime
  kind=$1
  bin=$2
  if [ "$kind" = node ]; then script="$KIT/serve.mjs"; else script="$KIT/serve.py"; fi
  cmd="$bin $script --root $BB_ROOT --port $BB_PORT --host $BB_HOST --prefix $BB_PREFIX"
  if [ -n "$BB_LOG" ]; then cmd="$cmd --log $BB_LOG"; fi
  if [ -n "$BB_CERT" ] || [ -n "$BB_KEY" ]; then
    [ -r "$BB_CERT" ] || fail "인증서 파일을 읽을 수 없습니다: $BB_CERT"
    [ -r "$BB_KEY" ] || fail "키 파일을 읽을 수 없습니다: $BB_KEY"
    cmd="$cmd --cert $BB_CERT --key $BB_KEY"
  fi
  printf '%s\n' "$cmd"
}

# The console command line (Node.js only). Certificates are the server's.
console_command() {
  node=$(find_node) || fail '운영 콘솔에는 Node.js가 필요합니다(흑곰을 설치하면 함께 들어 있음).'
  cmd="$node $KIT/console/console.mjs --root $BB_ROOT --data $BB_CONSOLE_DATA --public-url $BB_PUBLIC_URL --port $BB_CONSOLE_PORT --host $BB_CONSOLE_HOST"
  logs=${BB_CONSOLE_LOGS:-$BB_LOG}
  for l in $logs; do cmd="$cmd --log $l"; done
  if [ -n "$BB_BLACKBEAR" ]; then cmd="$cmd --blackbear $BB_BLACKBEAR"; fi
  if [ -n "$BB_CERT" ] && [ -n "$BB_KEY" ]; then
    cmd="$cmd --cert $BB_CERT --key $BB_KEY"
  elif [ "$BB_CONSOLE_AUTO_CERT" = 1 ] && console_cert >&2; then
    cmd="$cmd --cert $BB_CONSOLE_DATA/https/console.crt --key $BB_CONSOLE_DATA/https/console.key"
  fi
  if [ "$BB_CONSOLE_ALLOW_HTTP" = 1 ]; then cmd="$cmd --allow-http-login"; fi
  if [ "${BB_CONSOLE_OTLP:-1}" = 0 ]; then
    cmd="$cmd --no-otlp"
  elif [ -n "${BB_CONSOLE_OTLP_DAYS:-}" ]; then
    cmd="$cmd --otlp-days $BB_CONSOLE_OTLP_DAYS"
  fi
  if [ -n "${BB_CONSOLE_OTLP_TOKEN_ENV:-}" ]; then
    cmd="$cmd --otlp-token-env $BB_CONSOLE_OTLP_TOKEN_ENV"
  fi
  printf '%s\n' "$cmd"
}

# A self-signed certificate for the console, made once in the console folder (openssl).
console_cert() {
  dir=$BB_CONSOLE_DATA/https
  [ -f "$dir/console.crt" ] && [ -f "$dir/console.key" ] && return 0
  command -v openssl > /dev/null 2>&1 || {
    echo "openssl이 없어 운영 콘솔을 http로 띄웁니다(관리자 로그인은 이 서버에서만)."
    return 1
  }
  name=$(hostname -f 2> /dev/null || hostname)
  mkdir -p "$dir"
  (umask 077 && openssl req -x509 -newkey rsa:2048 -sha256 -days 730 -nodes \
    -keyout "$dir/console.key" -out "$dir/console.crt" -subj "/CN=$name" \
    -addext "subjectAltName=DNS:$name,DNS:localhost" > /dev/null 2>&1) || {
    echo "자동 인증서를 만들지 못해 http로 띄웁니다."
    return 1
  }
  echo "운영 콘솔용 자체 서명 인증서를 만들었습니다: $dir/console.crt (관리자 PC가 믿게 하려면 이 파일을 신뢰 목록에)"
}
