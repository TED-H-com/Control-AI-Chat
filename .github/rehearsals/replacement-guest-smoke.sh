#!/usr/bin/env bash
set -euo pipefail
umask 077
test "${GITHUB_ACTIONS:-}" = true
test "${RUNNER_ENVIRONMENT:-}" = github-hosted
test "${GITHUB_REPOSITORY:-}" = TED-H-com/Control-AI-Chat
test "${GITHUB_REF:-}" = refs/heads/dot/replacement-guest-smoke-x64
test "$(uname -m)" = x86_64
test -z "${DOCKER_HOST:-}${DOCKER_CONTEXT:-}"
test "$(docker context show)" = default
test "$(docker context inspect default --format '{{.Endpoints.docker.Host}}')" = unix:///var/run/docker.sock
test -z "$(docker ps -aq)"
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
cleanup() {
  status=$?
  trap - EXIT
  set +e
  failed=0
  if [ -n "$pid" ]; then
    if kill -0 "$pid" 2>/dev/null; then
      kill -TERM "$pid" || failed=1
      for _ in {1..10}; do kill -0 "$pid" 2>/dev/null || break; sleep 1; done
      if kill -0 "$pid" 2>/dev/null; then kill -KILL "$pid"; failed=1; fi
    fi
    wait "$pid" 2>/dev/null
  fi
  case "$run_dir" in "$RUNNER_TEMP"/control-guest.*) rm -rf -- "$run_dir" || failed=1;; *) failed=1;; esac
  if [ "$status" -eq 0 ] && [ "$failed" -eq 0 ]; then echo 'replacement-guest-smoke: PASS boot-and-local-daemon-only'; exit 0; fi
  exit 1
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
cd "$run_dir"
echo 'phase=host-tools'
sudo -n apt-get -q update
sudo -n env DEBIAN_FRONTEND=noninteractive apt-get -q -y --no-install-recommends install qemu-system-x86 qemu-utils cloud-image-utils ubuntu-keyring acl
dpkg-query -W -f='${Package} ${Version}\n' qemu-system-x86 qemu-utils cloud-image-utils ubuntu-keyring
keyring=/usr/share/keyrings/ubuntu-cloudimage-keyring.gpg
test -s "$keyring"
if [ ! -r /dev/kvm ] || [ ! -w /dev/kvm ]; then sudo -n setfacl -m "u:$(id -un):rw" /dev/kvm; fi
test -r /dev/kvm && test -w /dev/kvm
free_at_least "$RUNNER_TEMP" 26214400
echo 'phase=verified-image'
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
  - path: /usr/local/sbin/control-guest-smoke
    permissions: '0700'
    content: |
      #!/usr/bin/env bash
      set -euo pipefail
      nonce=$1
      phase=guest-init
      trap 'rc=$?; if [ "$rc" -ne 0 ]; then printf "CONTROL_GUEST_FAIL %s %s %s\n" "$nonce" "$phase" "$rc" > /dev/ttyS0; fi' EXIT
      unset DOCKER_HOST DOCKER_CONTEXT
      . /etc/os-release
      test "$ID" = ubuntu && test "$VERSION_ID" = 24.04
      test "$(uname -m)" = x86_64
      phase=packages
      export DEBIAN_FRONTEND=noninteractive
      apt-get -q -o Acquire::Retries=2 update
      apt-get -q -y --no-install-recommends install docker.io docker-compose-v2
      phase=daemon
      systemctl start docker
      test "$(docker context show)" = default
      test "$(docker context inspect default --format '{{.Endpoints.docker.Host}}')" = unix:///var/run/docker.sock
      systemctl is-active --quiet docker
      test -z "$(docker ps -aq)"
      test -z "$(docker image ls -aq)"
      test -z "$(docker volume ls -q)"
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
      test "$root_free" -ge 10485760 && test "$docker_free" -ge 10485760
      printf 'CONTROL_GUEST_PASS %s boot=%s daemon=%s engine=%s compose=%s checkout_kib=%s docker_kib=%s\n' "$nonce" "$(cat /proc/sys/kernel/random/boot_id)" "$(docker info --format '{{.ID}}')" "$engine" "$compose" "$root_free" "$docker_free" >/dev/ttyS0
CLOUD
printf 'runcmd:\n  - [ /usr/local/sbin/control-guest-smoke, "%s" ]\n' "$nonce" >> user-data
cloud-localds -f iso9660 seed.iso user-data meta-data
echo 'phase=guest-boot'
qemu-system-x86_64 -machine q35,accel=kvm -cpu host -smp 2 -m 4096 \
  -display none -monitor none -serial "file:$PWD/serial.log" -no-reboot \
  -drive "file=$PWD/guest.qcow2,format=qcow2,if=virtio" -drive "file=$PWD/seed.iso,format=raw,media=cdrom,readonly=on" \
  -nic user,model=virtio-net-pci >qemu.log 2>&1 &
pid=$!
receipt=
for _ in {1..180}; do
  if [ -f serial.log ]; then
    receipt=$(tr -d '\r' < serial.log | grep -E "^CONTROL_GUEST_(PASS|FAIL) $nonce " | tail -n 1 || true)
    [ -z "$receipt" ] || break
  fi
  if ! kill -0 "$pid" 2>/dev/null; then cat qemu.log >&2; exit 1; fi
  sleep 5
done
if [[ "$receipt" == "CONTROL_GUEST_FAIL $nonce "* ]]; then printf '%s\n' "${receipt#CONTROL_GUEST_FAIL "$nonce" }" >&2; exit 1; fi
[[ "$receipt" =~ ^CONTROL_GUEST_PASS\ $nonce\ boot=([0-9a-f-]+)\ daemon=([a-zA-Z0-9:-]+)\ engine=([0-9.a-zA-Z+~-]+)\ compose=([0-9.a-zA-Z+~-]+)\ checkout_kib=([0-9]+)\ docker_kib=([0-9]+)$ ]]
test "${BASH_REMATCH[1]}" != "$host_boot"
test "${BASH_REMATCH[2]}" != "$host_daemon"
printf 'isolated_guest engine=%s compose=%s checkout_kib=%s docker_kib=%s\n' "${BASH_REMATCH[3]}" "${BASH_REMATCH[4]}" "${BASH_REMATCH[5]}" "${BASH_REMATCH[6]}"
free_at_least "$RUNNER_TEMP" 10485760
