#!/bin/sh
# xpin_register.sh — 统一 XPin 白名单注册助手（带 flock 互斥，严格保持 XPIN=1）
# 用法: sh xpin_register.sh <path1> [path2 ...]
set -e

XPIN_ENFORCE="/sys/kernel/security/xpin/enforce"
XPIN_EXCEPT="/sys/kernel/security/xpin/exceptions"
[ -w "$XPIN_ENFORCE" ] || exit 0
[ "$#" -gt 0 ] || exit 0

XPIN_ADD_B64="f0VMRgIBAQAAAAAAAAAAAAIAPgABAAAAeABAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAEAAOAABAAAAAAAAAAEAAAAFAAAAAAAAAAAAAAAAAEAAAAAAAAAAQAAAAAAABAEAAAAAAAAEAQAAAAAAAAAQAAAAAAAASIPsELgCAAAASI09RgAAADH2MdIPBYXAeDOJBCS4AgAAAEiNPUEAAAC+AgAAADHSDwWFwHgXice4EAAAAL4BWARASIniDwWFwHkC99iJx7g8AAAADwUvcnVuL3hwaW5fbGlicy5saXN0AC9zeXMva2VybmVsL3NlY3VyaXR5L3hwaW4vY29udHJvbAA="

# 先做无锁快检：若传入的目标文件全部已在 XPin 白名单中，则直接忽略，避免反复开关 XPIN
_pending=0
for _p in "$@"; do
    [ -f "$_p" ] || continue
    _bn=$(basename "$_p")
    if [ -r "$XPIN_EXCEPT" ] && { grep -qxF "$_p" "$XPIN_EXCEPT" 2>/dev/null || grep -qF "$_bn" "$XPIN_EXCEPT" 2>/dev/null; }; then
        continue
    fi
    _pending=$((_pending + 1))
done
[ "$_pending" -gt 0 ] || exit 0

exec 8>/run/xpin.lock
flock -w 15 8 || { echo "xpin lock timeout" >&2; exit 1; }

_list="/run/xpin_libs.list"
_bin="/run/.xpin_add.$$"
_old=$(cat "$XPIN_ENFORCE" 2>/dev/null || echo "1")

cleanup() {
    echo "${_old:-1}" > "$XPIN_ENFORCE" 2>/dev/null || echo 1 > "$XPIN_ENFORCE" 2>/dev/null || true
    rm -f "$_bin" "$_list"
}
trap cleanup EXIT INT TERM

_count=0
printf '## XPin Exceptions List\n' > "$_list"
for _p in "$@"; do
    [ -f "$_p" ] || continue
    _bn=$(basename "$_p")
    if [ -r "$XPIN_EXCEPT" ] && { grep -qxF "$_p" "$XPIN_EXCEPT" 2>/dev/null || grep -qF "$_bn" "$XPIN_EXCEPT" 2>/dev/null; }; then
        echo "SKIP (already registered) $_p"
        continue
    fi
    printf '%s\n' "$_p" >> "$_list"
    _count=$((_count + 1))
done
[ "$_count" -gt 0 ] || exit 0

printf '%s' "$XPIN_ADD_B64" | base64 -d > "$_bin"
chmod 0755 "$_bin"
echo 0 > "$XPIN_ENFORCE" 2>/dev/null || true
"$_bin" || true
