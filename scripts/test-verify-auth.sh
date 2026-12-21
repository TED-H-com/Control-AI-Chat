#!/usr/bin/env bash
# Exercise the actual authenticated tail without Docker, network, or credentials.
# Platform/ingress setup is covered separately; this is not a real MFA sign-in.
set -euo pipefail
repo_dir=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd -P)
verifier=$repo_dir/scripts/verify-install.sh
command -v node >/dev/null
bash -n "$verifier"
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT

cat > "$tmp/tail.sh" <<'TAIL'
set -euo pipefail
base=https://fixture.example.test
admin_email=owner@example.test
insecure=0
password_stdin=1
login_body=$FIX_DIR/login
me_body=$FIX_DIR/me
audit_body=$FIX_DIR/audit
cookie_jar=$FIX_DIR/cookies
die() { printf 'ERROR: %s\n' "$*" >&2; exit 1; }
pass() { printf 'PASS: %s\n' "$1"; }
docker() {
  [ "$1 $2 $3" = 'compose exec -T' ] || die 'Unexpected Docker invocation'
  shift 3
  local expected_email=${VERIFY_ADMIN_EMAIL-}
  if [ "$1" = '-e' ]; then [ "$2" = VERIFY_ADMIN_EMAIL ] || die 'Unexpected environment forwarding'; shift 2; fi
  [ "$1 $2" = 'app node' ] || die 'Unexpected Docker command'
  shift 2
  VERIFY_ADMIN_EMAIL=$expected_email node "$@"
}
curl() {
  local out='' url='' code=200 body=''
  while [ "$#" -gt 0 ]; do
    case "$1" in
      -o) out=$2; shift 2 ;;
      -H|-w|--max-time|-b|-c) shift 2 ;;
      --data-binary) cat >/dev/null; shift 2 ;;
      -sS) shift ;;
      https://fixture.example.test/*) url=$1; shift ;;
      *) die 'Unexpected curl argument' ;;
    esac
  done
  printf '%s\n' "${url##*/}" >> "$FIX_DIR/requests"
  case "$url" in
    */auth/login) body=$FIX_LOGIN; code=$FIX_LOGIN_CODE ;;
    */auth/me) body=$FIX_ME ;;
    */admin) code=$FIX_ADMIN_CODE ;;
    */audit/integrity) body=$FIX_AUDIT ;;
    *) die 'Unexpected verifier endpoint' ;;
  esac
  printf '%s' "$body" > "$out"
  printf '%s' "$code"
}
TAIL
# Fail closed on a moved/missing boundary, never silently test an empty fragment.
awk '
  /^# A human may invoke the verifier through / { matches++; emit=1 }
  emit { print }
  END { if (matches != 1) exit 1 }
' "$verifier" >> "$tmp/tail.sh"

owner='{"user":{"email":"owner@example.test"},"membership":{"roles":["owner"]}}'
password_login='{"user":{"email":"owner@example.test"},"mfaRequired":false}'
good_audit='{"valid":true,"checkedRows":1}'
run_case() {
  local name=$1 code=$2 login=$3 me=$4 admin=$5 audit=$6 result=$7 diagnostic=$8 requests=$9
  local dir="$tmp/$name" status=0
  mkdir "$dir"
  FIX_DIR=$dir FIX_LOGIN_CODE=$code FIX_LOGIN=$login FIX_ME=$me FIX_ADMIN_CODE=$admin \
    FIX_AUDIT=$audit bash -x "$tmp/tail.sh" > "$dir/stdout" 2> "$dir/stderr" \
      <<< 'fixture-password-never-print' || status=$?
  [ "$status" -eq "$result" ] || { printf 'Unexpected exit in %s: %s\n' "$name" "$status" >&2; exit 1; }
  [ "$(paste -sd, "$dir/requests")" = "$requests" ] || { printf 'Unexpected request sequence in %s\n' "$name" >&2; exit 1; }
  if [ "$result" -eq 0 ]; then
    grep -Fxq 'verify-install: all checks passed' "$dir/stdout"
  else
    grep -Fq "$diagnostic" "$dir/stderr" || { printf 'Unexpected diagnostic in %s\n' "$name" >&2; exit 1; }
    if grep -Fxq 'verify-install: all checks passed' "$dir/stdout"; then exit 1; fi
  fi
  if grep -Eq 'fixture-password-never-print|fixture-ticket-never-print' "$dir/stdout" "$dir/stderr"; then
    printf 'Fixture secret appeared in verifier output for %s\n' "$name" >&2
    exit 1
  fi
}

run_case owner 200 "$password_login" "$owner" 200 "$good_audit" 0 '' login,me,admin,integrity
run_case mfa 200 '{"user":{"email":"owner@example.test"},"mfaRequired":true,"mfaTicket":"fixture-ticket-never-print"}' "$owner" 200 "$good_audit" 1 'administrator MFA required; authenticated checks remain unverified' login
run_case absent_ticket 200 '{"user":{"email":"owner@example.test"},"mfaRequired":true}' "$owner" 200 "$good_audit" 1 'did not identify the expected administrator' login
run_case wrong_email 200 '{"user":{"email":"other@example.test"},"mfaRequired":true,"mfaTicket":"fixture-ticket-never-print"}' "$owner" 200 "$good_audit" 1 'did not identify the expected administrator' login
run_case malformed 200 '{fixture-ticket-never-print' "$owner" 200 "$good_audit" 1 'did not identify the expected administrator' login
run_case rejected 401 '{}' "$owner" 200 "$good_audit" 1 'administrator login failed with HTTP 401' login
run_case nonowner 200 "$password_login" '{"user":{"email":"owner@example.test"},"membership":{"roles":["admin"]}}' 200 "$good_audit" 1 'identity is not the expected owner' login,me
run_case admin_refused 200 "$password_login" "$owner" 403 "$good_audit" 1 'authenticated admin page failed with HTTP 403' login,me,admin
run_case empty_audit 200 "$password_login" "$owner" 200 '{"valid":true,"checkedRows":0}' 1 'audit chain is invalid' login,me,admin,integrity
printf '%s\n' 'verify-install auth contract: PASS (9 cases)'
