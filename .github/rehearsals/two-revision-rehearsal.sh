#!/usr/bin/env bash
# Local draft, not an installer. Only for a fresh, verified GitHub-hosted x64 VM.
set +x
set -euo pipefail
shopt -s inherit_errexit
umask 077
die() { printf 'Upgrade rehearsal failed at %s: %s\n' "$phase" "$*" >&2; exit 1; }
phase=preflight
old=cf263403fba0d013fe62483eaf05c55ea5e151be
new=ee5c12eb092bd463475f4cccb2208acc12484835
owner=owner.upgrade@example.test
origin=https://localhost
[[ ${RUNNER_ENVIRONMENT:-} == github-hosted && ${GITHUB_ACTIONS:-} == true ]]
[[ ${GITHUB_REPOSITORY:-} == TED-H-com/Control-AI-Chat && "$(uname -m)" == x86_64 ]]
[[ ${GITHUB_REF:-} == refs/heads/dot/docker-upgrade-cf26340-ee5c12e-x64 ]]
[[ -z ${DOCKER_CONTEXT:-} && -z ${DOCKER_HOST:-} && -z ${DOCKER_TLS_VERIFY:-} ]]
test "$(docker context show)" = default
test "$(docker context inspect default --format '{{.Endpoints.docker.Host}}')" = unix:///var/run/docker.sock
test -z "$(docker ps -aq)"
test "$(timedatectl show --property=NTPSynchronized --value)" = yes
listeners=$(ss -H -tln)
if awk '$4 ~ /:18080$/ || $4 == "127.0.0.1:443" || $4 == "[::1]:443" || $4 == "0.0.0.0:443" || $4 == "[::]:443" || $4 == "*:443" {held=1} END {exit !held}' <<<"$listeners"; then
  die 'required local TCP listener is occupied'
fi
for command_name in git curl jq openssl sha256sum tar; do command -v "$command_name" >/dev/null; done
while IFS= read -r variable; do
  case "$variable" in COMPOSE_*) unset "$variable" ;; esac
done < <(compgen -e)
src=$(git -C "${1:?supply an exact full-history public checkout}" rev-parse --show-toplevel)
test "$(git -C "$src" rev-parse HEAD)" = "$new"
test -z "$(git -C "$src" status --porcelain --untracked-files=all)"
git -C "$src" merge-base --is-ancestor "$old" "$new"
git -C "$src" diff --exit-code "$old" "$new" -- VERSION server/src/lib/migrations
root=$(mktemp -d /tmp/control-upgrade-e2e.XXXXXXXX)
suffix=$(printf '%s' "${root##*.}" | tr '[:upper:]' '[:lower:]')
project=control-upgrade-e2e-$suffix
repo=$root/$project
proxy=$project-tls
[[ $root =~ ^/tmp/control-upgrade-e2e\.[A-Za-z0-9]{8}$ && $project =~ ^control-upgrade-e2e-[a-z0-9]{8}$ ]]
started=0 proxy_started=0 complete=0
compose() { (cd "$repo" && scripts/compose.sh "$@"); }
cleanup() {
  status=$?
  trap - EXIT
  set +e
  failed=0
  unset password install_output
  if [[ $root =~ ^/tmp/control-upgrade-e2e\.[A-Za-z0-9]{8}$ &&
        $project =~ ^control-upgrade-e2e-[a-z0-9]{8}$ && $repo == "$root/$project" ]]; then
    if (( proxy_started )); then docker rm -f "$proxy" >/dev/null 2>&1 || failed=1; fi
    if (( started )); then
      if grep -Fxq "COMPOSE_PROJECT_NAME=$project" "$repo/.env"; then
        compose down -v --remove-orphans >/dev/null 2>&1 || failed=1
      else
        # No broad cleanup on an unverified identity. The disposable VM is destroyed after this job.
        failed=1
      fi
    fi
    remaining=$(docker container ls -aq --filter "label=com.docker.compose.project=$project") || failed=1
    [ -z "$remaining" ] || failed=1
    for kind in volume network; do
      remaining=$(docker "$kind" ls -q --filter "label=com.docker.compose.project=$project") || failed=1
      [ -z "$remaining" ] || failed=1
    done
    for volume in data caddy_data caddy_config; do
      if docker volume inspect "${project}_$volume" >/dev/null 2>&1; then failed=1; fi
    done
    if docker network inspect "${project}_internal" >/dev/null 2>&1; then failed=1; fi
    if docker image inspect "$project-app:latest" >/dev/null 2>&1; then
      docker image rm "$project-app:latest" >/dev/null 2>&1 || failed=1
    fi
    rm -rf -- "$root" || failed=1
  else
    failed=1
  fi
  if [ "$status" -eq 0 ] && [ "$failed" -eq 0 ] && [ "$complete" -eq 1 ]; then
    printf 'docker-upgrade: PASS old=%s new=%s architecture=x86_64 profile=loopback-tunnel schema=same rollback=restored-pre-upgrade\n' "$old" "$new"
    exit 0
  fi
  printf 'docker-upgrade: FAILED phase=%s command_status=%s cleanup_status=%s\n' "$phase" "$status" "$failed" >&2
  exit 1
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
test -z "$(docker volume ls -q --filter "label=com.docker.compose.project=$project")"
test -z "$(docker network ls -q --filter "label=com.docker.compose.project=$project")"
for volume in data caddy_data caddy_config; do
  ! docker volume inspect "${project}_$volume" >/dev/null 2>&1 || die 'expected fixture volume already exists'
done
! docker network inspect "${project}_internal" >/dev/null 2>&1 || die 'expected fixture network already exists'
! docker image inspect "$project-app:latest" >/dev/null 2>&1 || die 'expected fixture image tag already exists'
git clone --quiet --no-hardlinks --no-checkout -- "$src" "$repo"
# Unnecessary to retain even a local origin in the disposable deployment.
git -C "$repo" remote remove origin
checkout() {
  # Git honors umask for tracked modes. Docker copies the package manifest to a non-root runtime.
  (umask 022; git -C "$repo" switch --quiet --detach "$1")
  test "$(stat -c %a "$repo")" = 700
  test "$(stat -c %a "$repo/server")" = 755
  test "$(stat -c %a "$repo/server/package.json")" = 644
  if [ -f "$repo/.env" ]; then test "$(stat -c %a "$repo/.env")" = 600; fi
  printf 'Checkout source verified: revision=%s fixture-root=0700 server-directory=0755 manifest=0644\n' "$1"
  test "$(git -C "$repo" rev-parse HEAD)" = "$1"
  test -z "$(git -C "$repo" status --porcelain --untracked-files=all)"
}
checkout "$old"

phase=install-old
started=1
if ! install_output=$(cd "$repo" && COMPOSE_PROJECT_NAME="$project" ./install.sh --cloudflare-tunnel --domain localhost --email acceptance@example.test --workspace-name 'Synthetic upgrade' --admin-email "$owner" --yes 2>&1); then
  printf '%s\n' "$install_output" | sed 's/^Password:.*/Password: [REDACTED]/' >&2
  die 'old installer failed'
fi
test "$(grep -c '^Password: ' <<<"$install_output")" = 1
password=$(sed -n 's/^Password: //p' <<<"$install_output")
test -n "$password"
unset install_output
grep -Fxq "COMPOSE_PROJECT_NAME=$project" "$repo/.env"
test "$(stat -c %a "$repo/.env")" = 600
cat > "$root/Caddyfile" <<'CADDY'
{
  admin off
}
https://localhost {
  bind 127.0.0.1 ::1
  tls internal
  reverse_proxy 127.0.0.1:18080 {
    header_up Host localhost
  }
}
CADDY
# This bind-mounted fixture contains no secrets and must be readable in the dropped-capability proxy.
chmod 0644 "$root/Caddyfile"
docker run -d --name "$proxy" --network host --read-only --cap-drop ALL --cap-add NET_BIND_SERVICE \
  --security-opt no-new-privileges:true --tmpfs /config --tmpfs /data \
  -v "$root/Caddyfile:/etc/caddy/Caddyfile:ro" \
  'caddy:2.11.4-alpine@sha256:5f5c8640aae01df9654968d946d8f1a56c497f1dd5c5cda4cf95ab7c14d58648' >/dev/null
proxy_started=1
curl_local() { curl -ksS --noproxy '*' --max-time 8 "$@"; }
ready() {
  for _ in {1..90}; do
    if curl_local -f "$origin/api/health" 2>/dev/null | jq -e '.db=="ok"' >/dev/null; then return; fi
    sleep 1
  done
  die 'app did not become healthy'
}
verify_install() { printf '%s\n' "$password" | (cd "$repo" && scripts/verify-install.sh --insecure --password-stdin "$origin" "$owner"); }
actual_image() {
  local container image label actual_volume actual_project
  container=$(compose ps -aq app)
  [[ $container =~ ^[a-f0-9]{12,64}$ ]] || die 'expected exactly one local app container'
  test "$(docker inspect --format '{{.State.Running}}' "$container")" = true
  actual_project=$(docker inspect --format '{{index .Config.Labels "com.docker.compose.project"}}' "$container")
  actual_volume=$(docker inspect --format '{{range .Mounts}}{{if and (eq .Destination "/data") (eq .Type "volume")}}{{println .Name}}{{end}}{{end}}' "$container")
  test "$actual_project" = "$project"
  test "$actual_volume" = "${project}_data"
  test "$(docker volume inspect --format '{{index .Labels "com.docker.compose.project"}}' "$actual_volume")" = "$project"
  image=$(docker inspect --format '{{.Image}}' "$container")
  label=$(docker image inspect --format '{{ index .Config.Labels "org.opencontainers.image.revision" }}' "$image")
  test "$label" = "$1"
  [[ $image =~ ^sha256:[a-f0-9]{64}$ ]]
  compose exec -T app node -e '
    const fs = require("node:fs");
    if (process.getuid() === 0) process.exit(1);
    const path = "/app/server/package.json";
    fs.accessSync(path, fs.constants.R_OK);
    const mode = fs.statSync(path).mode & 0o777;
    if (mode !== 0o644) process.exit(1);
    console.error("Runtime package is readable by the non-root service user at mode 0644");
  ' >&2
  printf '%s\n' "$image"
}
login() {
  local code
  code=$(printf '%s\n%s' "$owner" "$password" | jq -Rs 'split("\n") | {email:.[0],password:.[1]}' | \
    curl_local -o "$root/login.json" -w '%{http_code}' -c "$root/cookies" \
    -H "Origin: $origin" -H 'Content-Type: application/json' --data-binary @- "$origin/api/v1/auth/login")
  test "$code" = 200
}
api() { curl_local -fb "$root/cookies" -H "Origin: $origin" "$@"; }
key() { openssl rand -hex 16; }
project_create() {
  jq -cn --arg name "$1" '{name:$name}' | api -H 'Content-Type: application/json' -H "Idempotency-Key: $(key)" --data-binary @- "$origin/api/v1/projects" | jq -er '.id | strings'
}
integrity() { api "$origin/api/v1/audit/integrity" | jq -er 'select(.valid==true) | .checkedRows | numbers'; }
project_audit_id() {
  api "$origin/api/v1/audit/events?project=$1&action=chat.project_created" |
    jq -er '.items | select(length==1) | .[0] | select(.outcome=="success") | .id | strings'
}
attachment_recheck() {
  api "$origin/api/v1/files/$file_id/content" > "$root/recovered.txt"
  cmp -s "$root/attachment.txt" "$root/recovered.txt"
}

phase=old-verify-and-snapshot
ready
verify_install
old_image=$(actual_image "$old")
volume_created=$(docker volume inspect --format '{{.CreatedAt}}' "${project}_data")
login
project_id=$(project_create 'Synthetic pre-upgrade project')
printf 'Synthetic upgrade attachment: venue and meeting notes.\n' > "$root/attachment.txt"
file_id=$(api -H "Idempotency-Key: $(key)" -F "projectId=$project_id" \
  -F "file=@$root/attachment.txt;type=text/plain" "$origin/api/v1/files" | jq -er '.id | strings')
attachment_recheck
pre_audit=$(integrity)
test "$pre_audit" -gt 0
pre_event=$(project_audit_id "$project_id")
install -m600 "$repo/.env" "$root/deployment.env"
test "$(stat -c %a "$root/deployment.env")" = 600
compose stop app
compose run --rm --no-deps -T --entrypoint tar app -C /data -czf - . > "$root/data.tar.gz"
(cd "$root" && sha256sum deployment.env data.tar.gz > SHA256SUMS && sha256sum -c SHA256SUMS)
printf 'Baseline active image: %s\n' "$old_image"

phase=upgrade-with-same-volume
checkout "$new"
cmp -s "$repo/.env" "$root/deployment.env"
compose build
compose up -d --no-build
ready
verify_install
new_image=$(actual_image "$new")
test "$new_image" != "$old_image"
test "$(docker volume inspect --format '{{.CreatedAt}}' "${project}_data")" = "$volume_created"
cmp -s "$repo/.env" "$root/deployment.env"
login
attachment_recheck
test "$(integrity)" -ge "$pre_audit"
test "$(project_audit_id "$project_id")" = "$pre_event"
post_id=$(project_create 'Synthetic post-upgrade project')
test "$post_id" != "$project_id"
test "$(api "$origin/api/v1/projects/$post_id" | jq -er '.id')" = "$post_id"
post_event=$(project_audit_id "$post_id")
test "$post_event" != "$pre_event"
printf 'Upgraded active image: %s\n' "$new_image"

phase=restore-pre-upgrade-snapshot
(cd "$root" && sha256sum -c SHA256SUMS)
test "$(actual_image "$new")" = "$new_image"
test "$(docker volume inspect --format '{{.CreatedAt}}' "${project}_data")" = "$volume_created"
compose run --rm --no-deps -T --entrypoint tar app -tzf - < "$root/data.tar.gz" >/dev/null
compose stop app
# Recheck the target of the one-off restore container too, without logging interpolated secrets.
compose config --format json | jq -e --arg expected "${project}_data" '
    (.services.app.volumes | map(select(.target=="/data")) | length==1) and
    (.services.app.volumes | any(.target=="/data" and .source=="data" and .type=="volume")) and
    (.volumes.data.name==$expected) and ((.volumes.data.external // false)==false)
  ' >/dev/null
# Restore only into the exact generated fixture volume verified immediately above.
compose run --rm --no-deps -T --entrypoint node app -e \
  'const fs=require("node:fs");for(const name of fs.readdirSync("/data"))fs.rmSync("/data/"+name,{recursive:true,force:true})'
compose run --rm --no-deps -T --entrypoint tar app -C /data -xzf - < "$root/data.tar.gz"
install -m600 "$root/deployment.env" "$repo/.env"
checkout "$old"
docker image tag "$old_image" "$project-app:latest"
compose up -d --no-build
ready
verify_install
test "$(actual_image "$old")" = "$old_image"
test "$(docker volume inspect --format '{{.CreatedAt}}' "${project}_data")" = "$volume_created"
login
attachment_recheck
test "$(api "$origin/api/v1/projects/$project_id" | jq -er '.id')" = "$project_id"
test "$(curl_local -b "$root/cookies" -o "$root/rollback-missing.json" -w '%{http_code}' "$origin/api/v1/projects/$post_id")" = 404
test "$(curl_local -b "$root/cookies" -o "$root/rollback-audit-missing.json" -w '%{http_code}' "$origin/api/v1/audit/events/$post_event")" = 404
test "$(integrity)" -ge "$pre_audit"
test "$(project_audit_id "$project_id")" = "$pre_event"
printf 'Restored original app and attachment; synthetic post-upgrade project is absent as expected.\n'
phase=cleanup
complete=1
