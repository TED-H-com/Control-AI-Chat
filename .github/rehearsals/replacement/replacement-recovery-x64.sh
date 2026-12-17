#!/usr/bin/env bash
set +x
set -euo pipefail
kit=$(cd -- "$(dirname -- "$0")" && pwd -P)
checkout=$(git -C "$1" rev-parse --show-toplevel)
source_rev=ee5c12eb092bd463475f4cccb2208acc12484835
test "$(git -C "$checkout" rev-parse HEAD)" = "$source_rev"
test "$(git -C "$checkout" rev-parse --is-shallow-repository)" = false
test -z "$(git -C "$checkout" status --porcelain --untracked-files=all)"
caddy='caddy:2.11.4-alpine@sha256:5f5c8640aae01df9654968d946d8f1a56c497f1dd5c5cda4cf95ab7c14d58648'
umask 077
test "${GITHUB_ACTIONS:-}" = true
test "${RUNNER_ENVIRONMENT:-}" = github-hosted
test "${GITHUB_REPOSITORY:-}" = TED-H-com/Control-AI-Chat
test "${GITHUB_REF:-}" = refs/heads/dot/replacement-recovery-x64
test "$(uname -m)" = x86_64
test -z "${DOCKER_HOST:-}${DOCKER_CONTEXT:-}"
test "$(docker context show)" = default
test "$(docker context inspect default --format '{{.Endpoints.docker.Host}}')" = unix:///var/run/docker.sock
empty_docker() { local got; got=$(docker "$@"); test -z "$got"; }
empty_docker ps -aq
host_boot=$(cat /proc/sys/kernel/random/boot_id)
host_daemon=$(docker info --format '{{.ID}}')
test -n "$host_daemon"
docker_root=$(docker info --format '{{.DockerRootDir}}')
test -n "$docker_root"
free_at_least() { df -Pk "$1" | awk -v min="$2" 'NR == 2 {ok=($4 >= min)} END {exit !ok}'; }
free_at_least "$RUNNER_TEMP" 26214400
free_at_least "$docker_root" 10485760
test "$(nproc)" -ge 4
awk '/^MemAvailable:/ {ok=($2 >= 8388608)} END {exit !ok}' /proc/meminfo

run_dir=$(mktemp -d "$RUNNER_TEMP/control-guest.XXXXXXXX")
pid=
started=0
complete=0
phase=setup
cleanup() {
  status=$?
  trap - EXIT
  set +e
  failed=0
  if (( started )); then
    sudo -n systemctl stop docker.service docker.socket >/dev/null 2>&1 || failed=1
  fi
  if [ -n "$pid" ]; then
    if kill -0 "$pid" 2>/dev/null; then
      kill -TERM "$pid" || failed=1
      for _ in {1..10}; do kill -0 "$pid" 2>/dev/null || break; sleep 1; done
      if kill -0 "$pid" 2>/dev/null; then kill -KILL "$pid"; failed=1; fi
    fi
    wait "$pid" 2>/dev/null
  fi
  case "$run_dir" in "$RUNNER_TEMP"/control-guest.*) rm -rf -- "$run_dir" || failed=1;; *) failed=1;; esac
  if [ "$status" -eq 0 ] && [ "$failed" -eq 0 ] && [ "$complete" -eq 1 ]; then
    echo 'replacement-recovery: PASS userdata recovered; x64 isolated guest, synthetic fixtures only'
    exit 0
  fi
  printf 'replacement-recovery: FAIL phase=%s status=%s cleanup=%s\n' "$phase" "$status" "$failed" >&2
  exit 1
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
cd "$run_dir"
phase=host-tools
echo "phase=$phase"
sudo -n apt-get -q update
sudo -n env DEBIAN_FRONTEND=noninteractive apt-get -q -y --no-install-recommends install qemu-system-x86 qemu-utils cloud-image-utils ubuntu-keyring acl python3-cryptography
dpkg-query -W -f='${Package} ${Version}\n' qemu-system-x86 qemu-utils cloud-image-utils ubuntu-keyring
keyring=/usr/share/keyrings/ubuntu-cloudimage-keyring.gpg
test -s "$keyring"
if [ ! -r /dev/kvm ] || [ ! -w /dev/kvm ]; then sudo -n setfacl -m "u:$(id -un):rw" /dev/kvm; fi
test -r /dev/kvm
test -w /dev/kvm
free_at_least "$RUNNER_TEMP" 26214400
phase=verified-image
echo "phase=$phase"
base=https://cloud-images.ubuntu.com/releases/noble/release-20261213
image=ubuntu-24.04-server-cloudimg-amd64.img
sha=ce8aacfc51dca2628edf87901336f21d0443bb9961d8523e727f33d76c2c77e2
get() { curl --fail --silent --show-error --retry 2 --proto '=https' --max-time 240 "$base/$1" -o "$1"; }
get SHA256SUMS
get SHA256SUMS.gpg
mkdir -m 700 gnupg
gpgv --homedir "$PWD/gnupg" --keyring "$keyring" SHA256SUMS.gpg SHA256SUMS
awk -v img="*$image" -v sha="$sha" '$2==img {seen++; correct=($1==sha)} END {exit !(seen==1 && correct)}' SHA256SUMS
get "$image"
printf '%s  %s\n' "$sha" "$image" | sha256sum --strict -c -
printf 'verified_guest_image=%s sha256=%s\n' "$image" "$sha"
qemu-img create -f qcow2 -F qcow2 -b "$PWD/$image" guest.qcow2 >/dev/null
qemu-img resize guest.qcow2 32G >/dev/null

nonce=$(openssl rand -hex 16)
project=control-recovery-e2e-$(openssl rand -hex 4)
ssh-keygen -q -t ed25519 -N '' -f "$run_dir/rehearsal-key"
public_key=$(cat "$run_dir/rehearsal-key.pub")
[[ $public_key =~ ^ssh-ed25519\ [A-Za-z0-9+/=]+\  ]]
sshp=$(/usr/bin/python3 - <<'PYPORT'
import socket
with socket.socket() as s:
    s.bind(("127.0.0.1", 0))
    print(s.getsockname()[1])
PYPORT
)
printf 'instance-id: control-guest-%s\nlocal-hostname: control-recovery-guest\n' "$nonce" > meta-data
cat > user-data <<'CLOUD'
#cloud-config
ssh_pwauth: false
disable_root: true
growpart:
  mode: auto
  devices: ['/']
resize_rootfs: true
write_files:
  - path: /usr/local/sbin/control-guest-prepare
    permissions: '0700'
    content: |
      #!/usr/bin/env bash
      set +x
      set -euo pipefail
      nonce=$1
      phase=guest-init
      trap 'rc=$?; if [ "$rc" -ne 0 ]; then printf "CONTROL_GUEST_FAIL %s %s %s\n" "$nonce" "$phase" "$rc" > /dev/ttyS0; fi' EXIT
      unset DOCKER_HOST DOCKER_CONTEXT
      empty_docker() { local got; got=$(docker "$@"); test -z "$got"; }
      . /etc/os-release
      test "$ID" = ubuntu
      test "$VERSION_ID" = 24.04
      test "$(uname -m)" = x86_64
      phase=packages
      export DEBIAN_FRONTEND=noninteractive
      apt-get -q -o Acquire::Retries=2 update
      apt-get -q -y --no-install-recommends install docker.io docker-compose-v2 openssh-server jq curl git python3-cryptography
      phase=daemon
      systemctl start docker
      usermod -aG docker recovery
      systemctl start ssh
      test "$(docker context show)" = default
      test "$(docker context inspect default --format '{{.Endpoints.docker.Host}}')" = unix:///var/run/docker.sock
      systemctl is-active --quiet docker
      empty_docker ps -aq
      empty_docker image ls -aq
      empty_docker volume ls -q
      root=$(docker info --format '{{.DockerRootDir}}')
      test "$root" = /var/lib/docker
      test "$(findmnt -n -T / -o FSTYPE)" = ext4
      test "$(findmnt -n -T "$root" -o FSTYPE)" = ext4
      phase=minimums
      engine=$(docker version --format '{{.Server.Version}}')
      compose=$(docker compose version --short)
      dpkg --compare-versions "$engine" ge 28.0.0
      dpkg --compare-versions "${compose#v}" ge 2.24.4
      python3 --version >/dev/null
      phase=space
      root_free=$(df -Pk / | awk 'NR==2 {print $4}')
      docker_free=$(df -Pk "$root" | awk 'NR==2 {print $4}')
      test "$root_free" -ge 10485760
      test "$docker_free" -ge 10485760
      key=$(awk 'NR==1 && $1=="ssh-ed25519" {print $2}' /etc/ssh/ssh_host_ed25519_key.pub)
      [[ $key =~ ^[A-Za-z0-9+/=]+$ ]]
      printf 'CONTROL_GUEST_KEY %s %s\n' "$nonce" "$key" > /dev/ttyS0
      printf 'CONTROL_GUEST_PASS %s boot=%s daemon=%s engine=%s compose=%s checkout_kib=%s docker_kib=%s\n' "$nonce" "$(cat /proc/sys/kernel/random/boot_id)" "$(docker info --format '{{.ID}}')" "$engine" "$compose" "$root_free" "$docker_free" >/dev/ttyS0
CLOUD
cat >> user-data <<CLOUD_USER
users:
  - name: recovery
    lock_passwd: true
    sudo: ['ALL=(ALL) NOPASSWD:ALL']
    shell: /bin/bash
    ssh_authorized_keys:
      - "$public_key"
runcmd:
  - [ /usr/local/sbin/control-guest-prepare, "$nonce" ]
CLOUD_USER
cloud-localds -f iso9660 seed.iso user-data meta-data
phase=guest-boot
echo "phase=$phase"
qemu-system-x86_64 -machine q35,accel=kvm -cpu host -smp 2 -m 4096 \
  -display none -monitor none -serial "file:$PWD/serial.log" -no-reboot \
  -drive "file=$PWD/guest.qcow2,format=qcow2,if=virtio" -drive "file=$PWD/seed.iso,format=raw,media=cdrom,readonly=on" \
  -nic "user,model=virtio-net-pci,ipv6=off,hostfwd=tcp:127.0.0.1:$sshp-:22" >qemu.log 2>&1 &
pid=$!
receipt=
for _ in {1..180}; do
  if [ -f serial.log ]; then
    receipt=$(tr -d '\r' < serial.log | grep -E "^CONTROL_GUEST_(PASS|FAIL) $nonce " | tail -n 1 || true)
    [ -z "$receipt" ] || break
  fi
  if ! kill -0 "$pid" 2>/dev/null; then echo "QEMU exited before attestation" >&2; exit 1; fi
  sleep 5
done
if [[ "$receipt" == "CONTROL_GUEST_FAIL $nonce "* ]]; then printf '%s\n' "${receipt#CONTROL_GUEST_FAIL "$nonce" }" >&2; exit 1; fi
[[ "$receipt" =~ ^CONTROL_GUEST_PASS\ $nonce\ boot=([0-9a-f-]+)\ daemon=([a-zA-Z0-9:-]+)\ engine=([0-9.a-zA-Z+~-]+)\ compose=([0-9.a-zA-Z+~-]+)\ checkout_kib=([0-9]+)\ docker_kib=([0-9]+)$ ]]
guest_boot="${BASH_REMATCH[1]}"
guest_daemon="${BASH_REMATCH[2]}"
test "$guest_boot" != "$host_boot"
test "$guest_daemon" != "$host_daemon"
printf 'isolated_guest engine=%s compose=%s checkout_kib=%s docker_kib=%s\n' "${BASH_REMATCH[3]}" "${BASH_REMATCH[4]}" "${BASH_REMATCH[5]}" "${BASH_REMATCH[6]}"
free_at_least "$RUNNER_TEMP" 10485760

phase=guest-transport
key_line=$(tr -d '\r' < serial.log | grep -E "^CONTROL_GUEST_KEY $nonce [A-Za-z0-9+/=]+$")
[[ $key_line =~ ^CONTROL_GUEST_KEY\ $nonce\ ([A-Za-z0-9+/=]+)$ ]]
printf '[127.0.0.1]:%s ssh-ed25519 %s\n' "$sshp" "${BASH_REMATCH[1]}" > known_hosts
ssh_guest() {
    ssh -F /dev/null -T -p "$sshp" -i "$run_dir/rehearsal-key" \
        -o BatchMode=yes -o ConnectTimeout=10 -o IdentitiesOnly=yes -o IdentityAgent=none \
        -o StrictHostKeyChecking=yes -o UserKnownHostsFile="$run_dir/known_hosts" \
        -o GlobalKnownHostsFile=/dev/null -o HostKeyAlgorithms=ssh-ed25519 \
        -o ForwardAgent=no -o ClearAllForwardings=yes recovery@127.0.0.1 "$@"
}
cat > "$run_dir/store-reader" <<'STORE'
set -euo pipefail
version=$(docker version --format '{{.Server.Version}} {{.Server.APIVersion}}')
[[ $version =~ ^[0-9]+[.][0-9]+[.][0-9]+[\ +a-zA-Z0-9.~:-]*\ [0-9]+[.][0-9]+$ ]]
read -r server api <<<"$version"
[[ $server =~ ^[0-9a-zA-Z.+~:-]+$ && $api =~ ^[0-9]+\.[0-9]+$ ]]
driver=$(docker info --format '{{.Driver}}')
marker=$(docker info --format '{{json .DriverStatus}}' | jq -er '
  [(. // [])[] | select(.[0]=="driver-type") | .[1]]
  | if . == [] then "none" elif .==["io.containerd.snapshotter.v1"] then "containerd-snapshotter" else error("unsupported marker") end')
case "$driver:$marker" in
  overlay2:none) store=classic;;
  overlayfs:containerd-snapshotter) store=containerd;;
  *) exit 1;;
esac
printf '%s %s %s %s %s\n' "$server" "$api" "$driver" "$marker" "$store"
STORE
phase=source-store
source_profile=$(bash "$run_dir/store-reader")
read -r server api driver marker expected <<<"$source_profile"
test "$expected" = classic
printf 'source Docker server=%s api=%s driver=%s storage-marker=%s\n' "$server" "$api" "$driver" "$marker"
test "$host_boot" != "$guest_boot"
test "$host_daemon" != "$guest_daemon"
phase=guest-store-selection
ssh_guest 'umask 077; mkdir -m700 probe; cat > probe/store-reader' < "$run_dir/store-reader"
guest_profile=$(ssh_guest bash -se -- "$guest_boot" "$guest_daemon" "$expected" <<'GUEST'
set -euo pipefail
test "$(cat /proc/sys/kernel/random/boot_id)" = "$1"
test "$(docker info --format '{{.ID}}')" = "$2"
images=$(docker image ls -aq); test -z "$images"
containers=$(docker ps -aq); test -z "$containers"
volumes=$(docker volume ls -q); test -z "$volumes"
before=$(bash probe/store-reader)
if [[ $before != *" $3" ]]; then
    case "$3" in classic) value=false;; containerd) value=true;; *) exit 1;; esac
    sudo -n bash -s -- "$value" <<'SET_STORE'
set -euo pipefail
umask 077
cfg=/etc/docker/daemon.json
test ! -L "$cfg"
temp=$(mktemp /etc/docker/.probe-config.XXXXXXXX)
trap 'rm -f -- "$temp"' EXIT
if [ -f "$cfg" ]; then input=$cfg; else input=/dev/stdin; fi
printf '{}\n' | jq --argjson use "$1" '.features["containerd-snapshotter"]=$use' "$input" > "$temp"
dockerd --validate --config-file "$temp" >/dev/null 2>&1
mv -- "$temp" "$cfg"
systemctl restart docker
SET_STORE
fi
after=$(bash probe/store-reader)
[[ $after == *" $3" ]]
test "$(cat /proc/sys/kernel/random/boot_id)" = "$1"
test "$(docker info --format '{{.ID}}')" = "$2"
printf '%s\n' "$after"
GUEST
)
read -r server api driver marker measured <<<"$guest_profile"
test "$expected" = "$measured"
printf 'guest Docker server=%s api=%s driver=%s storage-marker=%s\n' "$server" "$api" "$driver" "$marker"

phase=guest-caddy-prestage
ssh_guest bash -se -- "$guest_boot" "$guest_daemon" "$caddy" "$expected" <<'GUEST'
umask 077
empty_docker() { local got; got=$(docker "$@"); test -z "$got"; }
test "$(cat /proc/sys/kernel/random/boot_id)" = "$1"
test "$(docker info --format '{{.ID}}')" = "$2"
empty_docker ps -aq
empty_docker volume ls -q
[[ $(bash probe/store-reader) == *" $4" ]]
docker pull "$3" >/dev/null 2>&1
test "$(docker image inspect --format '{{.Os}}/{{.Architecture}}' "$3")" = linux/amd64
ref_digest=${3##*@}
docker image inspect --format '{{json .RepoDigests}}' "$3" |
    jq -e --arg digest "$ref_digest" 'any(.[]; endswith("@" + $digest))' >/dev/null
/usr/bin/python3 -c 'import cryptography'
mkdir -m700 recovery recovery/kit recovery/runtime
# Deny new guest host and forwarded container egress over the QEMU uplink,
# retaining established return traffic for the already authenticated SSH transport.
uplink=$(ip -4 route show default | awk 'NR==1 && $1=="default" && $4=="dev" {print $5}')
[[ $uplink =~ ^[a-z0-9]+$ ]]
sudo -n iptables -I OUTPUT 1 -o "$uplink" -m conntrack ! --ctstate ESTABLISHED,RELATED -j REJECT
sudo -n iptables -I DOCKER-USER 1 -o "$uplink" -m conntrack ! --ctstate ESTABLISHED,RELATED -j REJECT
sudo -n iptables -C OUTPUT -o "$uplink" -m conntrack ! --ctstate ESTABLISHED,RELATED -j REJECT
sudo -n iptables -C DOCKER-USER -o "$uplink" -m conntrack ! --ctstate ESTABLISHED,RELATED -j REJECT
test -z "$(ip -6 route show default)"
GUEST
for name in recovery-app-fixture.sh recovery-envelope.py verify-recovery-target.py; do
    ssh_guest "umask 077; cat > recovery/kit/$name" < "$kit/$name"
done

phase=source-store-recheck
[[ $(bash "$run_dir/store-reader") == "$source_profile" ]]
phase=source-checkout-fixture
test "$(timedatectl show --property=NTPSynchronized --value)" = yes
repo=$run_dir/$project
(umask 022; git clone --quiet --no-hardlinks --no-checkout -- "$checkout" "$repo")
chmod 0700 "$repo"
git -C "$repo" remote remove origin
(umask 022; git -C "$repo" switch --quiet --detach "$source_rev")
test "$(stat -c %a "$repo/server")" = 755
test "$(stat -c %a "$repo/server/package.json")" = 644
git -C "$repo" bundle create "$run_dir/source.bundle" HEAD
mkdir -m700 "$run_dir/source-stage"
started=1
bash "$kit/recovery-app-fixture.sh" capture "$repo" "$run_dir/source-stage" "$project"
image_id=$(<"$run_dir/source-stage/source-image")
[[ $image_id =~ ^sha256:[0-9a-f]{64}$ ]]
empty_docker ps -aq

phase=source-cutoff
sudo -n systemctl stop docker.socket docker.service
if systemctl is-active --quiet docker.socket || systemctl is-active --quiet docker.service; then exit 1; fi
if docker info >/dev/null 2>&1; then exit 1; fi
echo 'source local Docker daemon and socket: inactive'

phase=protected-local-handoff
free_at_least "$run_dir" 8388608
# The key travels only through an encrypted SSH stdin stream to AES-GCM's stdin;
# it never becomes a remote argument, file, or logged command.
key=$(openssl rand -hex 32)
enonce=$(openssl rand -hex 16)
seal_args=(--source "$source_rev" --image "$image_id" --project "$project" --nonce "$enonce")
printf '%s\n' "$key" | /usr/bin/python3 "$kit/recovery-envelope.py" seal "${seal_args[@]}" \
    "$run_dir/source-stage/payload" "$run_dir/replacement.enc"
ssh_guest 'umask 077; cat > recovery/replacement.enc' < "$run_dir/replacement.enc"
ssh_guest 'umask 077; cat > recovery/source.bundle' < "$run_dir/source.bundle"
printf '%s\n' "$key" | ssh_guest "/usr/bin/python3 recovery/kit/recovery-envelope.py open \
    --source $source_rev --image $image_id --project $project --nonce $enonce \
    \"\$HOME/recovery/payload\" \"\$HOME/recovery/replacement.enc\""
unset key

phase=target-prep-and-restore
ssh_guest bash -se -- "$project" "$source_rev" "$image_id" "$guest_boot" "$guest_daemon" "$host_boot" "$host_daemon" <<'GUEST'
umask 077
project=$1
source_rev=$2
image=$3
target_boot=$4
target_daemon=$5
original_boot=$6
original_daemon=$7
[[ $(bash probe/store-reader) == *" classic" ]]
test "$(cat /proc/sys/kernel/random/boot_id)" = "$target_boot"
test "$(docker info --format '{{.ID}}')" = "$target_daemon"
root=$HOME/recovery
target=$root/$project
(umask 022; git clone --quiet --no-checkout -- "$root/source.bundle" "$target")
chmod 0700 "$target"
git -C "$target" remote remove origin
(umask 022; git -C "$target" switch --quiet --detach "$source_rev")
test "$(stat -c %a "$target/server")" = 755
test "$(stat -c %a "$target/server/package.json")" = 644
# A conservative minimum after transfer also accounts for the loaded image and fixtures.
df -Pk "$target" /var/lib/docker | awk 'NR>1 && $4<10485760 {bad=1} END {exit bad}'
install -m600 "$root/payload/deployment.env" "$target/.env"
bash "$root/kit/recovery-app-fixture.sh" restore "$target" "$root/runtime" "$project" \
    "$root/payload" "$image" "$root/kit" "$target_boot" "$target_daemon" "$original_boot" "$original_daemon"
test "$root" = /home/recovery/recovery
rm -rf -- "$root" "$HOME/probe"
test ! -e "$root"
test ! -e "$HOME/probe"
GUEST
if systemctl is-active --quiet docker.socket || systemctl is-active --quiet docker.service; then exit 1; fi
if docker info >/dev/null 2>&1; then exit 1; fi
complete=1
