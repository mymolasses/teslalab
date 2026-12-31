#!/bin/sh
# patch_dashcam_limit.sh — 扩展 Tesla 行车记录仪 RecentClips 循环上限（原厂硬限 24 小时 / 1440 分钟）
# 原理：在 /usr/bin/dashcamd 文件偏移 0x3fe49 将原厂 24h 钳位 (ba 18 00 00 00 48 39 d0 48 0f 47 c2)
#       替换为 mov eax, <hours>; 7x nop，同时 100% 保留后段基于剩余空间的自动防爆盘保护。
# 零只读分区改动：复制到 /run/dashcamd.v2 -> 补丁 -> XPin 白名单 -> mount --bind -> 保持 XPIN=1 -> 重启 dashcam。
# 用法:
#   sh patch_dashcam_limit.sh --apply [days]    # 默认 3 天 (72 小时 / 4320 分钟)
#   sh patch_dashcam_limit.sh --restore         # 恢复原厂 1440 分钟
#   sh patch_dashcam_limit.sh --resume          # 清理残留 pause 并恢复录制
#   sh patch_dashcam_limit.sh --status

set -e

BIN_ORIG="/usr/bin/dashcamd"
BIN_V2="/run/dashcamd.v2"
XPIN_ENFORCE="/sys/kernel/security/xpin/enforce"
XPIN_LEDGER="/run/.xpin_registered"
PATCH_OFF=261705   # 0x3fe49
ORIG_HEX="ba180000004839d0480f47c2"
XPIN_ADD_B64="f0VMRgIBAQAAAAAAAAAAAAIAPgABAAAAeABAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAEAAOAABAAAAAAAAAAEAAAAFAAAAAAAAAAAAAAAAAEAAAAAAAAAAQAAAAAAABAEAAAAAAAAEAQAAAAAAAAAQAAAAAAAASIPsELgCAAAASI09RgAAADH2MdIPBYXAeDOJBCS4AgAAAEiNPUEAAAC+AgAAADHSDwWFwHgXice4EAAAAL4BWARASIniDwWFwHkC99iJx7g8AAAADwUvcnVuL3hwaW5fbGlicy5saXN0AC9zeXMva2VybmVsL3NlY3VyaXR5L3hwaW4vY29udHJvbAA="

MODE="${1:---status}"

read_hex12() {
    dd if="$1" bs=1 skip="$PATCH_OFF" count=12 2>/dev/null | od -An -tx1 | tr -d ' \n'
}

is_mounted() {
    grep -q " ${BIN_ORIG} " /proc/mounts 2>/dev/null
}

decode_patched_hours() {
    _h=$(read_hex12 "$BIN_ORIG")
    case "$_h" in
        b8????????90909090909090)
            _b0=$(printf '%s' "$_h" | cut -c3-4)
            _b1=$(printf '%s' "$_h" | cut -c5-6)
            _b2=$(printf '%s' "$_h" | cut -c7-8)
            _b3=$(printf '%s' "$_h" | cut -c9-10)
            printf '%d' "0x${_b3}${_b2}${_b1}${_b0}"
            ;;
        "$ORIG_HEX")
            echo "24"
            ;;
        *)
            echo "0"
            ;;
    esac
}

register_xpin() {
    _target="$1"
    for _helper in /run/cockpit/scripts/xpin_register.sh /home/tesla/xpin_register.sh; do
        if [ -x "$_helper" ]; then
            /bin/sh "$_helper" "$_target" && echo "XPIN_REGISTER_RC=0" && return 0
        fi
    done
    (
        exec 8>/run/xpin.lock
        flock -w 15 8 || exit 1
        _ino=$(stat -c '%i' "$_target" 2>/dev/null || ls -i "$_target" 2>/dev/null | awk '{print $1}' || echo "0")
        if grep -qxF "${_target}:${_ino}" "$XPIN_LEDGER" 2>/dev/null; then
            exit 0
        fi
        _list="/run/xpin_libs.list"
        _bin="/run/xpin_add_dc.$$"
        printf '## XPin Exceptions List\n%s\n' "$_target" > "$_list"
        printf '%s' "$XPIN_ADD_B64" | base64 -d > "$_bin"
        chmod 0755 "$_bin"
        _old=$(cat "$XPIN_ENFORCE" 2>/dev/null || echo "1")
        echo 0 > "$XPIN_ENFORCE" 2>/dev/null || true
        "$_bin" || true
        _rc=$?
        echo "${_old:-1}" > "$XPIN_ENFORCE" 2>/dev/null || echo 1 > "$XPIN_ENFORCE" 2>/dev/null || true
        rm -f "$_bin" "$_list"
        echo "XPIN_REGISTER_RC=${_rc}"
    )
}

if [ "$MODE" = "--status" ]; then
    _m=0; is_mounted && _m=1
    _hrs=$(decode_patched_hours)
    _days=$((_hrs / 24))
    _mins=$((_hrs * 60))
    _xp=$(cat "$XPIN_ENFORCE" 2>/dev/null || echo "-")
    _paused=0; [ -f /tmp/dashcam/pause ] && _paused=1
    echo "mounted=${_m}"
    echo "hours=${_hrs}"
    echo "days=${_days}"
    echo "max_mins=${_mins}"
    echo "pause_file=${_paused}"
    echo "xpin=${_xp}"
    exit 0
fi

if [ "$MODE" = "--resume" ]; then
    rm -f /tmp/dashcam/pause
    sv restart /service/dashcam 2>&1 || true
    sleep 1
    echo "DASHCAM_RESUMED"
    exit 0
fi

if [ "$MODE" = "--restore" ]; then
    sv stop /service/dashcam 2>/dev/null || true
    umount -l "$BIN_ORIG" 2>/dev/null || true
    rm -f "$BIN_V2" /tmp/dashcam/pause
    sv start /service/dashcam 2>&1 || true
    echo "DASHCAM_RESTORED (1440 mins / 1 day)"
    exit 0
fi

if [ "$MODE" = "--apply" ]; then
    DAYS="${2:-3}"
    case "$DAYS" in
        ''|*[!0-9]*) echo "invalid days: $DAYS"; exit 1 ;;
    esac
    if [ "$DAYS" -lt 1 ] || [ "$DAYS" -gt 30 ]; then
        echo "days must be between 1 and 30"; exit 1
    fi
    HOURS=$((DAYS * 24))
    MINS=$((HOURS * 60))

    # 校验当前文件偏移
    _cur=$(read_hex12 "$BIN_ORIG")
    case "$_cur" in
        "$ORIG_HEX"|b8????????90909090909090) ;;
        *) echo "ABORT dashcamd @ 0x3fe49 unexpected bytes: ${_cur}"; exit 1 ;;
    esac

    # 计算 little-endian 4 字节立即数
    _b0=$(( HOURS & 255 ))
    _b1=$(( (HOURS >> 8) & 255 ))
    _b2=$(( (HOURS >> 16) & 255 ))
    _b3=$(( (HOURS >> 24) & 255 ))
    _o0=$(printf '%03o' "$_b0")
    _o1=$(printf '%03o' "$_b1")
    _o2=$(printf '%03o' "$_b2")
    _o3=$(printf '%03o' "$_b3")

    sv stop /service/dashcam 2>/dev/null || true
    sleep 0.3

    NEED_MNT=0
    if is_mounted; then
        TGT="$BIN_ORIG"
    else
        cp -p "$BIN_ORIG" "$BIN_V2"
        chmod 0755 "$BIN_V2"
        TGT="$BIN_V2"
        NEED_MNT=1
    fi

    # 写入 b8 <le32(HOURS)> 90 90 90 90 90 90 90
    printf "\270\\${_o0}\\${_o1}\\${_o2}\\${_o3}\220\220\220\220\220\220\220" \
        | dd of="$TGT" bs=1 seek="$PATCH_OFF" count=12 conv=notrunc 2>/dev/null

    if [ "$NEED_MNT" -eq 1 ]; then
        register_xpin "$BIN_V2"
        mount --bind "$BIN_V2" "$BIN_ORIG"
    fi

    rm -f /tmp/dashcam/pause
    sv start /service/dashcam 2>&1 || true
    sleep 2
    _new_hrs=$(decode_patched_hours)
    echo "DASHCAM_LIMIT_APPLIED days=${DAYS} hours=${_new_hrs} max_mins=$((_new_hrs * 60)) XPIN=$(cat "$XPIN_ENFORCE" 2>/dev/null || echo '-')"
    exit 0
fi

echo "Usage: $0 {--apply [days]|--restore|--resume|--status}"
exit 1
