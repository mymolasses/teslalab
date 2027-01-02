#!/bin/sh
# xpin_register.sh — 统一 XPin 白名单注册助手（本地 /run/.xpin_registered 记账，带 flock 互斥）
# 重要：绝不读取 /sys/kernel/security/xpin/exceptions（Tesla 5.4.302-INFOZ 内核存在 xpin_sb_collect_exceptions 栈溢出 Panic Bug）。
# 兼容：
#   - 优先保留并尊重外部已有 /run/xpin_libs.list（锁内临时备份，退出恢复）
#   - 支持可选 /home/tesla/xpin_preserve.list（每行一个绝对路径，# 为注释），提交时自动合并保留第三方路径
# 用法: sh xpin_register.sh <path1> [path2 ...]
set -e

XPIN_ENFORCE="/sys/kernel/security/xpin/enforce"
XPIN_LEDGER="/run/.xpin_registered"
XPIN_PRESERVE="/home/tesla/xpin_preserve.list"
[ -w "$XPIN_ENFORCE" ] || exit 0
[ "$#" -gt 0 ] || exit 0

XPIN_ADD_B64="f0VMRgIBAQAAAAAAAAAAAAIAPgABAAAAeABAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAEAAOAABAAAAAAAAAAEAAAAFAAAAAAAAAAAAAAAAAEAAAAAAAAAAQAAAAAAABAEAAAAAAAAEAQAAAAAAAAAQAAAAAAAASIPsELgCAAAASI09RgAAADH2MdIPBYXAeDOJBCS4AgAAAEiNPUEAAAC+AgAAADHSDwWFwHgXice4EAAAAL4BWARASIniDwWFwHkC99iJx7g8AAAADwUvcnVuL3hwaW5fbGlicy5saXN0AC9zeXMva2VybmVsL3NlY3VyaXR5L3hwaW4vY29udHJvbAA="

file_key() {
    _fp="$1"
    _ino=$(stat -c '%i' "$_fp" 2>/dev/null || ls -i "$_fp" 2>/dev/null | awk '{print $1}' || echo "0")
    printf '%s:%s' "$_fp" "$_ino"
}

# 先做无锁快检：若所有目标的 路径:inode 已记录在本地 /run/.xpin_registered，直接忽略
_pending=0
for _p in "$@"; do
    [ -f "$_p" ] || continue
    _k=$(file_key "$_p")
    if [ -r "$XPIN_LEDGER" ] && grep -qxF "$_k" "$XPIN_LEDGER" 2>/dev/null; then
        continue
    fi
    _pending=$((_pending + 1))
done
[ "$_pending" -gt 0 ] || exit 0

exec 8>/run/xpin.lock
flock -w 15 8 || { echo "xpin lock timeout" >&2; exit 1; }

_list="/run/xpin_libs.list"
_list_bak="/run/.xpin_libs.bak.$$"
_had_list=0
_bin="/run/.xpin_add.$$"
_old=$(cat "$XPIN_ENFORCE" 2>/dev/null || echo "1")
_added_keys=""

cleanup() {
    echo "${_old:-1}" > "$XPIN_ENFORCE" 2>/dev/null || true
    rm -f "$_bin"
    if [ "$_had_list" -eq 1 ] && [ -f "$_list_bak" ]; then
        mv -f "$_list_bak" "$_list" 2>/dev/null || true
    else
        rm -f "$_list" "$_list_bak"
    fi
}
trap cleanup EXIT INT TERM

_count=0
_new_paths=""
for _p in "$@"; do
    [ -f "$_p" ] || continue
    _k=$(file_key "$_p")
    if [ -r "$XPIN_LEDGER" ] && grep -qxF "$_k" "$XPIN_LEDGER" 2>/dev/null; then
        echo "SKIP (already registered) $_k"
        continue
    fi
    _new_paths="${_new_paths}${_p}
"
    _added_keys="${_added_keys}${_k}
"
    _count=$((_count + 1))
done
[ "$_count" -gt 0 ] || exit 0

# 若外部已存在 /run/xpin_libs.list，先备份避免覆盖第三方工具的状态
if [ -f "$_list" ]; then
    cp -pf "$_list" "$_list_bak" 2>/dev/null && _had_list=1 || true
fi

# 组装列表：header + 可选第三方保留清单（xpin_preserve.list）+ 本次新增路径（去重）
_tmp_list="/run/.xpin_libs.new.$$"
printf '## XPin Exceptions List\n' > "$_tmp_list"
if [ -r "$XPIN_PRESERVE" ]; then
    while IFS= read -r _pp || [ -n "$_pp" ]; do
        case "$_pp" in
            ""|\#*) continue ;;
        esac
        [ -f "$_pp" ] || continue
        grep -qxF "$_pp" "$_tmp_list" 2>/dev/null || printf '%s\n' "$_pp" >> "$_tmp_list"
    done < "$XPIN_PRESERVE"
fi
printf '%s' "$_new_paths" | while IFS= read -r _np; do
    [ -n "$_np" ] || continue
    grep -qxF "$_np" "$_tmp_list" 2>/dev/null || printf '%s\n' "$_np" >> "$_tmp_list"
done
mv -f "$_tmp_list" "$_list"

printf '%s' "$XPIN_ADD_B64" | base64 -d > "$_bin"
chmod 0755 "$_bin"
if [ "$_old" != "0" ]; then
    echo 0 > "$XPIN_ENFORCE" 2>/dev/null || true
fi
if "$_bin"; then
    touch "$XPIN_LEDGER"
    chmod 0644 "$XPIN_LEDGER" 2>/dev/null || true
    printf '%s' "$_added_keys" | while IFS= read -r _k; do
        [ -n "$_k" ] || continue
        grep -qxF "$_k" "$XPIN_LEDGER" 2>/dev/null || printf '%s\n' "$_k" >> "$XPIN_LEDGER"
    done
fi
