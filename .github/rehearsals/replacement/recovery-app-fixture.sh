#!/usr/bin/env bash
# Synthetic application fixture for the isolated replacement-host drill.
set +x
set -eu -o pipefail
shopt -s inherit_errexit
umask 077
action=$1
repo=$2
stage=$3
project=$4
source_rev=ee5c12eb092bd463475f4cccb2208acc12484835
owner=owner.recovery@example.test
origin=https://localhost
caddy='caddy:2.11.4-alpine@sha256:5f5c8640aae01df9654968d946d8f1a56c497f1dd5c5cda4cf95ab7c14d58648'
proxy=$project-tls
helper=$project-restore
phase=fixture-preflight
die() { printf 'fixture failure: phase=%s\n' "$phase" >&2; exit 1; }
trap die ERR
[[ $project =~ ^control-recovery-e2e-[a-z0-9]{8}$ && $repo == /*/"$project" && $stage == /* ]]
test "$(realpath "$repo")" = "$repo"
test "$(stat -c %a "$repo")" = 700
test "$(stat -c %a "$stage")" = 700
test "$(git -C "$repo" rev-parse HEAD)" = "$source_rev"
test -z "$(git -C "$repo" status --porcelain --untracked-files=all)"
test -z "$(env | grep -E '^(DOCKER|COMPOSE)_' || true)"
test "$(docker context show)" = default
test "$(docker context inspect default --format '{{.Endpoints.docker.Host}}')" = unix:///var/run/docker.sock
empty_docker() { local got; got=$(docker "$@"); test -z "$got"; }
compose() { (cd "$repo" && scripts/compose.sh "$@"); }
ready() {
    for _ in {1..90}; do
        if curl_local -f "$origin/api/health" 2>/dev/null | jq -e '.db=="ok"' >/dev/null; then return; fi
        sleep 1
    done
    die
}
curl_local() { curl -ksS --noproxy '*' --max-time 8 "$@"; }
login() {
    local code
    code=$(printf '%s\n%s\n' "$owner" "$password" | jq -Rs 'split("\n") | {email:.[0],password:.[1]}' |
        curl_local -o /dev/null -w '%{http_code}' -c "$stage/cookies" -H "Origin: $origin" \
            -H 'Content-Type: application/json' --data-binary @- "$origin/api/v1/auth/login")
    test "$code" = 200
}
api() { curl_local -fb "$stage/cookies" -H "Origin: $origin" "$@"; }
key() { openssl rand -hex 16; }
project_create() {
    jq -cn --arg name "$1" '{name:$name}' | api -H 'Content-Type: application/json' \
        -H "Idempotency-Key: $(key)" --data-binary @- "$origin/api/v1/projects" | jq -er '.id | strings'
}
integrity() { api "$origin/api/v1/audit/integrity" | jq -er 'select(.valid==true) | .checkedRows | numbers'; }
project_audit_id() {
    api "$origin/api/v1/audit/events?project=$1&action=chat.project_created" |
        jq -er '.items | select(length==1) | .[0] | select(.outcome=="success") | .id | strings'
}
fixture_attachment() { printf 'Synthetic upgrade attachment: venue and meeting notes.\n'; }
attachment_digest() { api "$origin/api/v1/files/$1/content" | sha256sum | cut -d' ' -f1; }
verify_install() {
    printf '%s\n' "$password" |
        (cd "$repo" && scripts/verify-install.sh --insecure --password-stdin "$origin" "$owner") >/dev/null
}
ledger() {
    compose exec -T app node -e '
    const crypto=require("node:crypto");
    const Database=require("better-sqlite3");
    const db=new Database(process.env.DB_PATH,{readonly:true,fileMustExist:true});
    if(db.pragma("quick_check",{simple:true})!=="ok") process.exit(1);
    const rows=db.prepare("SELECT version,name,checksum_sha256 FROM schema_version ORDER BY version").all();
    if(rows.length===0) process.exit(1);
    console.log(crypto.createHash("sha256").update(JSON.stringify(rows)).digest("hex"));
    db.close();
    '
}
image_used() {
    local id
    id=$(compose ps -aq app)
    [[ $id =~ ^[0-9a-f]{12,64}$ ]]
    test "$(docker inspect --format '{{.State.Running}}' "$id")" = true
    docker inspect --format '{{.Image}}' "$id"
}
start_tls() {
    cat > "$stage/Caddyfile" <<'CADDY'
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
    chmod 0644 "$stage/Caddyfile"
    docker run --pull never -d --name "$proxy" --network host --read-only --cap-drop ALL --cap-add NET_BIND_SERVICE \
        --security-opt no-new-privileges:true --tmpfs /config --tmpfs /data \
        --mount "type=bind,src=$stage/Caddyfile,dst=/etc/caddy/Caddyfile,readonly" "$caddy" >/dev/null
}
assert_stopped() {
    local id
    id=$(compose ps -aq app)
    [[ $id =~ ^[0-9a-f]{12,64}$ ]]
    test "$(docker inspect --format '{{.State.Running}}' "$id")" = false
}
assert_no_listener() {
    local listening
    listening=$(ss -H -tln)
    awk '$4 ~ /:(443|18080)$/ {seen=1} END {exit seen}' <<<"$listening"
}

# Return the shell used by the preflight-inspected, networkless restore helper.
# Exact ee5c12e creates empty node-owned /data/uploads; Compose can copy that
# skeleton into a brand-new volume before the app is first started.
pristine_mount_guard() {
    cat <<'PRISTINE'
owned_app_directory() {
    dir=$1
    expected=$2
    [ -d "$dir" ] && [ ! -L "$dir" ] &&
        [ "$(stat -c '%u:%g' -- "$dir")" = "$expected" ] &&
        [ -r "$dir" ] && [ -w "$dir" ] && [ -x "$dir" ]
}
check_mounted_data() {
    root_dir=$1
    app_owner=$2
    owned_app_directory "$root_dir" "$app_owner" || return 1
    extra=$(find "$root_dir" -mindepth 1 -maxdepth 1 ! -name uploads -print -quit) || return 1
    [ -z "$extra" ] || return 1
    uploads=$root_dir/uploads
    if [ -e "$uploads" ] || [ -L "$uploads" ]; then
        owned_app_directory "$uploads" "$app_owner" || return 1
        content=$(find "$uploads" -mindepth 1 -maxdepth 1 -print -quit) || return 1
        [ -z "$content" ] || return 1
    fi
}
# Guard before tar reads stdin or writes the isolated mount.
[ "$(id -un)" = node ]
check_mounted_data /data "$(id -u):$(id -g)"
exec tar -C /data -xzf -
PRISTINE
}

if [[ $action == capture ]]; then
    phase=source-install
    empty_docker ps -aq
    empty_docker volume ls -q
    assert_no_listener
    mkdir -m700 "$stage/payload"
    # Installer and verify output can contain synthetic credentials. Never dump on failure.
    if ! install_output=$(cd "$repo" && COMPOSE_PROJECT_NAME="$project" ./install.sh \
        --cloudflare-tunnel --domain localhost --email acceptance@example.test \
        --workspace-name 'Synthetic isolated recovery' --admin-email "$owner" --yes 2>&1); then die; fi
    test "$(grep -c '^Password: ' <<<"$install_output")" = 1
    password=$(sed -n 's/^Password: //p' <<<"$install_output")
    test -n "$password"
    unset install_output
    test "$(stat -c %a "$repo/.env")" = 600
    grep -Fxq "COMPOSE_PROJECT_NAME=$project" "$repo/.env"
    grep -Fxq 'COMPOSE_FILE=docker-compose.yml:docker-compose.cloudflare-tunnel.yml' "$repo/.env"
    start_tls
    ready
    verify_install
    login
    image=$(image_used)
    [[ $image =~ ^sha256:[a-f0-9]{64}$ ]]
    test "$(docker image inspect --format '{{.Os}}/{{.Architecture}}' "$image")" = linux/amd64
    test "$(docker image inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$image")" = "$source_rev"
    test "$(docker image inspect --format '{{.Id}}' "$project-app:latest")" = "$image"
    phase=source-seed
    original=$(project_create 'Synthetic project before snapshot')
    fixture_attachment > "$stage/attachment.txt"
    file_id=$(api -H "Idempotency-Key: $(key)" -F "projectId=$original" \
        -F "file=@$stage/attachment.txt;type=text/plain" "$origin/api/v1/files" | jq -er '.id | strings')
    attachment=$(sha256sum "$stage/attachment.txt" | cut -d' ' -f1)
    test "$(attachment_digest "$file_id")" = "$attachment"
    audit_count=$(integrity)
    test "$audit_count" -gt 0
    original_audit=$(project_audit_id "$original")
    baseline_ledger=$(ledger)
    [[ $baseline_ledger =~ ^[0-9a-f]{64}$ ]]
    phase=source-snapshot
    install -m600 "$repo/.env" "$stage/payload/deployment.env"
    compose stop app >/dev/null
    assert_stopped
    compose run --pull never --rm --no-deps -T --entrypoint tar app -C /data -czf - . > "$stage/payload/data.tar.gz"
    (cd "$stage/payload" && sha256sum deployment.env data.tar.gz > SHA256SUMS && sha256sum --strict -c SHA256SUMS >/dev/null)
    docker image save "$project-app:latest" > "$stage/payload/app-image.tar"
    phase=source-post-snapshot-positive
    compose up -d --no-build --pull never >/dev/null
    ready
    login
    post=$(project_create 'Synthetic project after snapshot')
    post_audit=$(project_audit_id "$post")
    test "$post" != "$original"
    test "$post_audit" != "$original_audit"
    test "$(api "$origin/api/v1/projects/$post" | jq -er '.id')" = "$post"
    test "$(image_used)" = "$image"
    # Password is supplied over stdin, not jq process arguments.
    printf '%s\n' "$password" | jq -Rs --arg original "$original" --arg original_audit "$original_audit" \
        --arg post "$post" --arg post_audit "$post_audit" --arg file "$file_id" --arg attachment "$attachment" \
        --arg ledger "$baseline_ledger" --argjson audit_count "$audit_count" \
        '{password:rtrimstr("\n"),$original,$original_audit,$post,$post_audit,$file,$attachment,$ledger,$audit_count}' \
        > "$stage/payload/fixture.json"
    printf '%s\n' "$image" > "$stage/source-image"
    phase=source-offline
    compose down >/dev/null
    docker rm -f "$proxy" >/dev/null
    empty_docker ps -aq
    assert_no_listener
    # Preserve snapshot evidence; orchestration stops the actual source daemon next.
    printf 'source fixture: PASS synthetic snapshot and post-snapshot difference, services offline\n'
elif [[ $action == restore ]]; then
    phase=target-preparation
    payload=$5
    image=$6
    kit=$7
    guest_boot=$8
    guest_daemon=$9
    source_boot=${10}
    source_daemon=${11}
    phase=target-image-pin-format
    [[ $image =~ ^sha256:[a-f0-9]{64}$ ]]
    phase=target-guest-attestation
    test "$(cat /proc/sys/kernel/random/boot_id)" = "$guest_boot"
    test "$guest_boot" != "$source_boot"
    actual_daemon=$(docker info --format '{{.ID}}' 2>/dev/null)
    test -n "$actual_daemon"
    test "$actual_daemon" = "$guest_daemon"
    test "$actual_daemon" != "$source_daemon"
    phase=target-empty-containers
    empty_docker ps -aq
    phase=target-empty-volumes
    empty_docker volume ls -q
    phase=target-prestaged-caddy
    docker image inspect "$caddy" >/dev/null 2>&1
    phase=target-original-image-absent
    if docker image inspect "$image" >/dev/null 2>&1; then die; fi
    phase=target-env-identical
    cmp -s "$repo/.env" "$payload/deployment.env"
    phase=target-image-load
    docker image load < "$payload/app-image.tar" >/dev/null 2>&1
    phase=target-image-tag-present
    loaded_id=$(docker image inspect --format '{{.Id}}' "$project-app:latest" 2>/dev/null)
    phase=target-image-tag-id
    if [ "$loaded_id" != "$image" ]; then
        if docker image inspect "$image" >/dev/null 2>&1; then
            printf 'target loaded image: source ID resolves, fixture tag has a different ID\n' >&2
        else
            printf 'target loaded image: fixture tag exists, source ID does not resolve\n' >&2
        fi
        die
    fi
    phase=target-compose-create
    compose create --no-build --pull never app >/dev/null 2>&1
    phase=target-resolved-mount-guard
    /usr/bin/python3 "$kit/verify-recovery-target.py" --repo "$repo" --project "$project" --source "$source_rev" \
        --image "$image" --guest-boot "$guest_boot" --guest-daemon "$guest_daemon" \
        --source-boot "$source_boot" --source-daemon "$source_daemon"
    phase=target-helper-actual-mount
    vol=$(docker volume inspect --format '{{.Mountpoint}}' "$project"_data)
    id=$(docker create -i --name "$helper" --network none --read-only --cap-drop ALL \
        --security-opt no-new-privileges:true --mount "type=volume,src=$project"_data",dst=/data,volume-nocopy" \
        --entrypoint /bin/sh "$image" -ec \
        "$(pristine_mount_guard)")
    docker container inspect "$id" | jq -e --arg image "$image" --arg volume "$project"_data --arg source "$vol" '
        length==1 and (.[0] | .State.Status=="created" and .State.Running==false and .Image==$image
          and .HostConfig.NetworkMode=="none" and (.Mounts|length)==1
          and (.Mounts[0] | .Source==$source and .Name==$volume and .Type=="volume" and .Destination=="/data" and .RW==true))' >/dev/null
    assert_stopped
    phase=target-pristine-and-restore
    docker start -ai "$id" < "$payload/data.tar.gz" >/dev/null
    test "$(docker container inspect --format '{{.State.ExitCode}}' "$id")" = 0
    docker rm "$id" >/dev/null
    phase=target-app-restoration-evidence
    compose up -d --no-build --pull never >/dev/null
    start_tls
    ready
    fixture=$payload/fixture.json
    password=$(jq -er '.password' "$fixture")
    original=$(jq -er '.original' "$fixture")
    original_audit=$(jq -er '.original_audit' "$fixture")
    post=$(jq -er '.post' "$fixture")
    post_audit=$(jq -er '.post_audit' "$fixture")
    file_id=$(jq -er '.file' "$fixture")
    verify_install
    login
    test "$(image_used)" = "$image"
    test "$(ledger)" = "$(jq -er '.ledger' "$fixture")"
    test "$(api "$origin/api/v1/projects/$original" | jq -er '.id')" = "$original"
    test "$(attachment_digest "$file_id")" = "$(jq -er '.attachment' "$fixture")"
    test "$(project_audit_id "$original")" = "$original_audit"
    test "$(integrity)" -ge "$(jq -er '.audit_count' "$fixture")"
    test "$(curl_local -b "$stage/cookies" -o /dev/null -w '%{http_code}' "$origin/api/v1/projects/$post")" = 404
    test "$(curl_local -b "$stage/cookies" -o /dev/null -w '%{http_code}' "$origin/api/v1/audit/events/$post_audit")" = 404
    phase=target-cleanup
    compose down -v >/dev/null
    docker rm -f "$proxy" >/dev/null
    empty_docker ps -aq
    empty_docker volume ls -q
    docker image rm "$project-app:latest" "$caddy" >/dev/null
    empty_docker image ls -aq
    assert_no_listener
    printf 'target fixture: PASS original image, migration ledger, attachment, audit event, absent later writes, cleanup\n'
else
    die
fi
