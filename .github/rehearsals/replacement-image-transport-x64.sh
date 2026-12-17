#!/usr/bin/env bash
set +x
set -euo pipefail
umask 077
test "${GITHUB_ACTIONS:-}" = true
test "${RUNNER_ENVIRONMENT:-}" = github-hosted
test "${GITHUB_REPOSITORY:-}" = TED-H-com/Control-AI-Chat
test "${GITHUB_REF:-}" = refs/heads/dot/replacement-image-transport-x64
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
probe_tag=
complete=0
phase=setup
cleanup() {
  status=$?
  trap - EXIT
  set +e
  failed=0
  if [ -n "$probe_tag" ] && docker image inspect "$probe_tag" >/dev/null 2>&1; then
    docker image rm "$probe_tag" >/dev/null 2>&1 || failed=1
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
    echo 'replacement-image-transport: PASS exact-id-and-platform; synthetic-image-only'
    exit 0
  fi
  printf 'replacement-image-transport: FAIL phase=%s status=%s cleanup=%s\n' "$phase" "$status" "$failed" >&2
  exit 1
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
cd "$run_dir"
phase=host-tools
echo "phase=$phase"
sudo -n apt-get -q update
sudo -n env DEBIAN_FRONTEND=noninteractive apt-get -q -y --no-install-recommends install qemu-system-x86 qemu-utils cloud-image-utils ubuntu-keyring acl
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
qemu-img resize guest.qcow2 24G >/dev/null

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
      apt-get -q -y --no-install-recommends install docker.io docker-compose-v2 openssh-server jq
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
phase=tiny-image-build
tag=control-transport-probe:$(openssl rand -hex 8)
if docker image inspect "$tag" >/dev/null 2>&1; then exit 1; fi
probe_tag=$tag
mkdir -m700 fixture
printf 'Control AI Chat synthetic image transport probe v1\n' > fixture/probe.txt
chmod 0644 fixture/probe.txt
touch -d @0 fixture/probe.txt
cat > fixture/Dockerfile <<'DOCKERFILE'
FROM scratch
COPY probe.txt /probe.txt
DOCKERFILE
docker buildx build --load --network none --provenance=false --sbom=false --platform linux/amd64 \
    --build-arg SOURCE_DATE_EPOCH=0 --tag "$tag" fixture >/dev/null 2>&1
identity=$(docker image inspect --format '{{.Id}} {{.Os}}/{{.Architecture}}' "$tag")
[[ $identity =~ ^(sha256:[0-9a-f]{64})\ linux/amd64$ ]]
image=${BASH_REMATCH[1]}
phase=tiny-image-archive
docker image save "$tag" > probe.tar
test "$(stat -c %s probe.tar)" -le 1048576
digest=$(sha256sum probe.tar | cut -d ' ' -f1)
[[ $digest =~ ^[0-9a-f]{64}$ ]]
ssh_guest 'umask 077; cat > probe/image.tar' < probe.tar
phase=tiny-image-verify
ssh_guest bash -se -- "$digest" "$tag" "$image" "$guest_boot" "$guest_daemon" "$expected" <<'GUEST'
set -euo pipefail
test "$(cat /proc/sys/kernel/random/boot_id)" = "$4"
test "$(docker info --format '{{.ID}}')" = "$5"
[[ $(bash probe/store-reader) == *" $6" ]]
if docker image inspect "$2" >/dev/null 2>&1 || docker image inspect "$3" >/dev/null 2>&1; then exit 1; fi
printf '%s  %s\n' "$1" probe/image.tar | sha256sum --strict -c - >/dev/null
docker image load -i probe/image.tar >/dev/null 2>&1
test "$(docker image inspect --format '{{.Id}} {{.Os}}/{{.Architecture}}' "$2")" = "$3 linux/amd64"
test "$(docker image inspect --format '{{.Id}}' "$3")" = "$3"
docker image rm "$2" >/dev/null 2>&1
if docker image inspect "$2" >/dev/null 2>&1 || docker image inspect "$3" >/dev/null 2>&1; then exit 1; fi
test "$HOME" = /home/recovery
rm -rf -- "$HOME/probe"
test ! -e "$HOME/probe"
GUEST
phase=source-image-cleanup
docker image rm "$probe_tag" >/dev/null 2>&1
if docker image inspect "$probe_tag" >/dev/null 2>&1; then exit 1; fi
probe_tag=
complete=1
