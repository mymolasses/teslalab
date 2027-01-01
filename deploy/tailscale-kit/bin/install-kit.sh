#!/bin/sh
# Download or import an offline archive. Stage on persistent storage, not tmpfs.
set -eu
dir=/home/tesla/tailscale-kit
bin=$dir/bin
run=$dir/run
mkdir -p "$run" "$dir/state" "$dir/log"
exec 5>"$run/install.lock"
flock -n 5 || { echo busy; exit 2; }
phase() { printf '%s\n' "$1" > "$run/install.tmp"; mv -f "$run/install.tmp" "$run/install.status"; }
fail() { echo "$1" >&2; exit 1; }
work="$dir/.install"
done_ok=0
replaced=0
cleanup() {
    rc=$?
    trap - EXIT
    if [ "$done_ok" != 1 ] && [ "$replaced" = 1 ]; then
        if ! restore_payload; then
            echo "Tailscale 回退失败，旧文件保留在 $work" >&2
            phase failed
            exit 1
        fi
    fi
    rm -rf "$work"
    if [ "$done_ok" != 1 ]; then phase failed; fi
    exit "$rc"
}
trap cleanup EXIT
trap 'exit 1' INT TERM HUP
phase preparing
rm -rf "$work"
mkdir "$work"
for f in start-tailscaled.sh start-sshd.sh stage-bins.sh; do
    [ -x "$bin/$f" ] || fail "缺少管理脚本 $f"
done
space() {
    avail=$(df -Pk "$1" | awk 'END {print $4}')
    [ "${avail:-0}" -ge "$2" ] || fail "$1 可用空间不足"
}
space "$dir" 131072
space /run 86016
archive="$work/kit.tgz"
if [ "${1:-}" = --offline ]; then
    archive="${2:?missing archive}"
else
    url="${1:-}"
    if [ -z "$url" ] && [ -s "$dir/download.url" ]; then
        url=$(head -n 1 "$dir/download.url" | tr -d '\r\n ')
    fi
    url=${url:-https://github.com/mymolasses/teslalab/releases/download/tailscale-1.106.6/tailscale-kit-amd64-1.106.6.tar.gz}
    phase downloading
    if command -v curl >/dev/null 2>&1; then
        timeout 245 curl -fsSL --retry 2 --connect-timeout 15 --max-time 120 -o "$archive" "$url"
    else
        command -v wget >/dev/null 2>&1 || fail "缺少 curl 和 wget"
        timeout 245 wget -q --tries=2 --timeout=30 -O "$archive" "$url"
    fi
    phase checking
    if [ -z "${1:-}" ]; then
        echo "30a48129bf324bb4e33fab694cf4b8ef24efbc540764e31b09c78817e3a17ce9  $archive" | sha256sum -c -
    fi
fi
phase checking
prefix=''
tar -tzf "$archive" > "$work/files"
if grep -qx 'deploy/tailscale-kit/bin/tailscaled' "$work/files"; then prefix=deploy/tailscale-kit/bin/; fi
tar -xzf "$archive" -C "$work" "${prefix}tailscale" "${prefix}tailscaled"
rm -f "$work/kit.tgz"
src="$work/$prefix"
(cd "$src" && sha256sum -c "$bin/kit.sha256")
chmod 755 "$src/tailscale" "$src/tailscaled"
restore_payload() {
    exec 7>"$run/lifecycle.lock" || return 1
    flock -w 15 7 || return 1
    for name in tailscale tailscaled; do
        if [ -e "$work/old-$name" ]; then
            mv -f "$work/old-$name" "$bin/$name" || return 1
        else
            rm -f "$bin/$name" || return 1
        fi
    done
    exec 7>&-
}
timeout 5 "$src/tailscale" version >/dev/null || fail 'Tailscale 客户端无法执行'
timeout 5 "$src/tailscaled" --version >/dev/null || fail 'Tailscale 服务端无法执行'
phase installing
exec 7>"$run/lifecycle.lock"
flock -w 15 7 || fail 'Tailscale 正忙'
for f in tailscale tailscaled; do
    if [ -e "$bin/$f" ]; then ln "$bin/$f" "$work/old-$f"; fi
done
replaced=1
if ! mv -f "$src/tailscale" "$bin/tailscale" || ! mv -f "$src/tailscaled" "$bin/tailscaled"; then
    exec 7>&-
    fail '组件替换失败'
fi
exec 7>&-
phase starting
sh "$bin/start-tailscaled.sh" 5>&- || fail '启动失败'
# Runit can report an up service before tailscaled opens its local API socket.
attempt=0
while [ ! -S "$run/tailscaled.sock" ] && [ "$attempt" -lt 40 ]; do
    sleep 0.25
    attempt=$((attempt+1))
done
[ -S "$run/tailscaled.sock" ] || fail '服务套接字未就绪'
if [ -f "$dir/authorized_keys" ] && [ ! -e /service/teslalab-sshd ] && [ ! -L /service/teslalab-sshd ]; then
    pid=$(cat /run/tailscale-kit/sshd2222.pid 2>/dev/null || true)
    [ "$(readlink "/proc/$pid/exe" 2>/dev/null)" = /usr/sbin/sshd ] || fail 'SSH 未就绪'
fi
state=$(timeout 6 /run/tailscale-kit/tailscale --socket="$run/tailscaled.sock" status --json | sed -n 's/.*"BackendState":[ ]*"\([^"]*\)".*/\1/p' | head -1)
case "$state" in
    Running) result=connected ;;
    NeedsLogin|NeedsMachineAuth) result=login ;;
    Starting|Stopped|NoState) result=started ;;
    *) fail '无法确认 Tailscale 服务状态' ;;
esac
phase "$result"
echo "$result"
if ! cmp -s "$bin/tailscale" /run/tailscale-kit/tailscale ||
   ! cmp -s "$bin/tailscaled" /run/tailscale-kit/tailscaled; then
    echo "新组件已暂存，现有运行版本保留至下次车机启动"
fi
done_ok=1
