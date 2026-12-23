#!/usr/bin/env bash
# Build and boot the tracked working tree with the modes of a private checkout.
set -euo pipefail
set +x
umask 077

repo_dir=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd -P)
test_root=
started=0

die() { printf 'ERROR: %s\n' "$*" >&2; exit 1; }
pass() { printf 'PASS: %s\n' "$1"; }

image_compose() {
  (cd "$test_root/source" && docker compose -p "$compose_project" -f docker-compose.yml "$@")
}

# Check for name collisions even on volumes and networks without Compose labels.
project_resources() {
  docker ps -aq --filter "label=com.docker.compose.project=$compose_project" || return 1
  docker volume ls -q --filter "name=${compose_project}_" || return 1
  docker network ls -q --filter "name=${compose_project}_" || return 1
  docker image ls -q "$app_image"
}

cleanup() {
  status=$?
  trap - EXIT
  set +e
  cleanup_failed=0
  if [ "$started" -eq 1 ]; then
    if [[ "$compose_project" =~ ^gateway-image-umask-[a-z0-9]+$ ]]; then
      image_compose down -v >/dev/null 2>&1 || cleanup_failed=1
      image_id=$(docker image ls -q "$app_image") || cleanup_failed=1
      if [ -n "$image_id" ]; then
        docker image rm "$app_image" >/dev/null || cleanup_failed=1
      fi
      remaining=$(project_resources) || cleanup_failed=1
      [ -z "$remaining" ] || cleanup_failed=1
    else
      cleanup_failed=1
    fi
  fi
  case "$test_root" in
    /tmp/gateway-image-umask.*) rm -rf -- "$test_root" || cleanup_failed=1 ;;
    '') ;;
    *) cleanup_failed=1 ;;
  esac
  if [ "$cleanup_failed" -ne 0 ]; then
    die 'could not clean up the disposable image test'
  fi
  if [ "$status" -eq 0 ]; then pass 'removed the disposable project, image and temporary directory'; fi
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# Never let the caller select Compose files, a project, or deployment settings.
while IFS= read -r variable; do
  case "$variable" in COMPOSE_*) unset "$variable" ;; esac
done < <(compgen -e)
unset APP_DOMAIN APP_ORIGIN ACME_EMAIL JWT_SECRET AUDIT_KEY PROVIDER_CREDENTIAL_KEY
unset PROVIDER_CREDENTIAL_PREVIOUS_KEYS PROVIDER_CREDENTIAL_KEY_VERSION PROXY_SHARED_SECRET
unset RETENTION_ENFORCEMENT_ENABLED NODE_ENV APP_VERSION VCS_REF

for command_name in docker git openssl tar find; do
  command -v "$command_name" >/dev/null 2>&1 || die "$command_name is required"
done

test_root=$(mktemp -d /tmp/gateway-image-umask.XXXXXXXXXXXX)
suffix=${test_root##*.}
compose_project=gateway-image-umask-${suffix,,}
app_image=$compose_project-app:latest
mkdir "$test_root/source"

# Read the working files, skipping unstaged deletions. Give the owner normal
# checkout permissions and make tar honour the umask even when running as root.
git -C "$repo_dir" ls-files -z |
  while IFS= read -r -d '' path; do
    if [ -f "$repo_dir/$path" ] || [ -L "$repo_dir/$path" ]; then printf '%s\0' "$path"; fi
  done |
  tar -C "$repo_dir" --mode='u=rwX' --no-recursion --null -T - -cf - |
  tar -C "$test_root/source" --no-same-owner --no-same-permissions -xf -
bad_mode=$(find "$test_root/source" \( -type d ! -perm 0700 -o -type f ! -perm 0600 ! -perm 0700 \) -print -quit)
[ -z "$bad_mode" ] || die "unexpected checkout permissions on $bad_mode"
pass 'exported tracked working files under umask 077 (600 or 700, directories 700)'

version=$(tr -d '[:space:]' < "$test_root/source/VERSION")
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || die 'invalid VERSION'
docker info >/dev/null || die 'the Docker daemon is not reachable'
docker compose version >/dev/null || die 'the Docker Compose plugin is required'

# Compose interpolates the proxy settings even though only app will run.
export APP_DOMAIN=127.0.0.1 ACME_EMAIL=unused
{
  printf '%s\n' 'APP_ORIGIN=https://127.0.0.1'
  printf 'JWT_SECRET='
  openssl rand -hex 48
  for key in AUDIT_KEY PROVIDER_CREDENTIAL_KEY PROXY_SHARED_SECRET; do
    printf '%s=' "$key"
    openssl rand -hex 32
  done
} > "$test_root/source/.env"

[ "$(image_compose config --images app)" = "$compose_project-app" ] || die 'unexpected Compose app image'
existing=$(project_resources) || die 'could not inspect disposable project names'
[ -z "$existing" ] || die 'the disposable project already has Docker resources'
started=1
if ! image_compose build app > "$test_root/build.log" 2>&1; then
  cat "$test_root/build.log" >&2
  die 'could not build the app image'
fi
pass 'built the app image with Docker Compose'

if ! image_compose up -d --no-build --no-deps app > "$test_root/start.log" 2>&1; then
  cat "$test_root/start.log" >&2
  die 'could not start the app container'
fi

# Probe loopback inside the app container so the gate publishes no host ports.
healthy=0
for _ in {1..60}; do
  if image_compose exec -T app node -e '
    fetch("http://127.0.0.1:3010/api/health", {redirect: "manual", signal: AbortSignal.timeout(2000)})
      .then(r => r.status === 200 ? r.json() : null)
      .then(body => process.exit(body?.db === "ok" && body.version === process.argv[1] ? 0 : 1))
      .catch(() => process.exit(1))
  ' "$version" >/dev/null 2>&1; then
    healthy=1
    break
  fi
  sleep 1
done
if [ "$healthy" -ne 1 ]; then
  image_compose logs --tail 30 app >&2
  die "health did not report db ok and version $version"
fi
pass "/api/health reports db ok and version $version"

[ "$(image_compose exec -T app id -un)" = node ] || die 'the app must run as node'
problems=$(image_compose exec -T app find /app ! -type l \( ! -readable -o -type d ! -executable \) -print) ||
  die 'could not inspect /app as node'
[ -z "$problems" ] || die "node cannot read or traverse these paths: $problems"
pass 'node can read all files and traverse all directories under /app'

# A missing asset can fall back to the HTML shell with status 200.
image_compose exec -T app node --input-type=module - <<'JS'
for (const [path, type] of [['/login', 'text/html'], ['/favicon.svg', 'image/svg+xml']]) {
  const response = await fetch('http://127.0.0.1:3010' + path, {redirect: 'manual', signal: AbortSignal.timeout(5000)});
  const actual = response.headers.get('content-type')?.split(';')[0];
  if (response.status !== 200 || actual !== type || !(await response.arrayBuffer()).byteLength) {
    throw new Error(path + ' expected HTTP 200 and a nonempty ' + type + ' response, got ' + response.status + ' ' + actual);
  }
  console.log('PASS: ' + path + ' returned HTTP 200 (' + type + ')');
}
JS
