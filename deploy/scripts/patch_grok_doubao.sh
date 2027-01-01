#!/bin/sh
# patch_grok_doubao.sh — Grok 豆包桥接（保留原生 Grok 前端界面，后端桥接国区豆包语音内核）
# 原理：
#   1) 热挂载 /run/car-assist.vars -> /etc/car-assist.vars，将 ASS_TYPE="grok" 改为 ASS_TYPE="doubao"；
#   2) 复制 /usr/bin/car-assist -> /run/car-assist.v2，打 4 处精确补丁忽略前端覆写：
#      - 0x12208ec (19007724): GrokModeEngaged 跳过覆盖全局 assistant (488b8c24b8010000 -> e990000000909090)
#      - 0x1234e44 (19091012): 忽略 GUI_assistant 变更                (0f85df010000     -> e9e001000090)
#      - 0x1235072 (19091570): 忽略 GUI_assistantVoiceID 变更         (0f85f7320000     -> 909090909090)
#      - 0x12350a2 (19091618): 忽略 GUI_assistantPersonalityID 变更   (0f8504310000     -> 909090909090)
#   3) 通过 XPin 白名单注册 /run/car-assist.v2 并保持 XPIN=1，bind-mount 后仅重启 /service/car-assist（不重启 QtCar）。
# 用法:
#   sh patch_grok_doubao.sh --apply
#   sh patch_grok_doubao.sh --restore
#   sh patch_grok_doubao.sh --status

set -e

BIN_ORIG="/usr/bin/car-assist"
BIN_V2="/run/car-assist.v2"
VARS_ORIG="/etc/car-assist.vars"
VARS_V2="/run/car-assist.vars"
XPIN_ENFORCE="/sys/kernel/security/xpin/enforce"
XPIN_LEDGER="/run/.xpin_registered"

OFF1=19007724; LEN1=8; ORIG1="488b8c24b8010000"; NEW1="e990000000909090"
OFF2=19091012; LEN2=6; ORIG2="0f85df010000";     NEW2="e9e001000090"
OFF3=19091570; LEN3=6; ORIG3="0f85f7320000";     NEW3="909090909090"
OFF4=19091618; LEN4=6; ORIG4="0f8504310000";     NEW4="909090909090"

MODE="${1:---status}"

read_hex() {
    dd if="$1" bs=1 skip="$2" count="$3" 2>/dev/null | od -An -tx1 | tr -d ' \n'
}

is_bin_mounted() {
    grep -q " ${BIN_ORIG} " /proc/mounts 2>/dev/null
}

is_vars_mounted() {
    grep -q " ${VARS_ORIG} " /proc/mounts 2>/dev/null
}

count_patched() {
    _f="$1"
    _c=0
    [ "$(read_hex "$_f" "$OFF1" "$LEN1")" = "$NEW1" ] && _c=$((_c + 1))
    [ "$(read_hex "$_f" "$OFF2" "$LEN2")" = "$NEW2" ] && _c=$((_c + 1))
    [ "$(read_hex "$_f" "$OFF3" "$LEN3")" = "$NEW3" ] && _c=$((_c + 1))
    [ "$(read_hex "$_f" "$OFF4" "$LEN4")" = "$NEW4" ] && _c=$((_c + 1))
    echo "$_c"
}

register_xpin() {
    _target="$1"
    for _helper in /home/tesla/xpin_register.sh /run/cockpit/scripts/xpin_register.sh; do
        if [ -x "$_helper" ]; then
            /bin/sh "$_helper" "$_target" && echo "XPIN_REGISTER_RC=0" && return 0
            _rc=$?
            echo "XPIN_REGISTER_RC=${_rc}"
            return $_rc
        fi
    done
    echo "XPIN_REGISTER_RC=1 (missing xpin_register.sh)" >&2
    return 1
}

if [ "$MODE" = "--status" ]; then
    _bm=0; is_bin_mounted && _bm=1
    _vm=0; is_vars_mounted && _vm=1
    _pc=$(count_patched "$BIN_ORIG")
    _xp=$(cat "$XPIN_ENFORCE" 2>/dev/null || echo "-")
    _run=0
    sv status /service/car-assist 2>/dev/null | grep -q '^run:' && _run=1
    echo "mounted=${_bm}"
    echo "vars_mounted=${_vm}"
    echo "patched=${_pc}"
    echo "total=4"
    echo "running=${_run}"
    echo "xpin=${_xp}"
    exit 0
fi

if [ "$MODE" = "--restore" ]; then
    sv stop /service/car-assist 2>&1 || true
    is_bin_mounted && umount -l "$BIN_ORIG" 2>/dev/null || true
    is_vars_mounted && umount -l "$VARS_ORIG" 2>/dev/null || true
    rm -f "$BIN_V2" "$VARS_V2"
    sdv GUI_assistantVoiceActive false 2>/dev/null || true
    sv start /service/car-assist 2>&1 || true
    sleep 1
    echo "GROK_DOUBAO_RESTORED XPIN=$(cat "$XPIN_ENFORCE" 2>/dev/null || echo -)"
    exit 0
fi

if [ "$MODE" = "--apply" ]; then
    sv stop /service/car-assist 2>&1 || true
    is_bin_mounted && umount -l "$BIN_ORIG" 2>/dev/null || true
    is_vars_mounted && umount -l "$VARS_ORIG" 2>/dev/null || true

    # 1. 热挂载 car-assist.vars，强制 ASS_TYPE=doubao
    cp -f "$VARS_ORIG" "$VARS_V2"
    sed -i 's/ASS_TYPE="grok"/ASS_TYPE="doubao"/' "$VARS_V2"
    chmod 0644 "$VARS_V2"
    mount --bind "$VARS_V2" "$VARS_ORIG"

    # 2. 复制并校验原厂二进制
    cp -f "$BIN_ORIG" "$BIN_V2"
    chmod 0755 "$BIN_V2"

    _h1=$(read_hex "$BIN_V2" "$OFF1" "$LEN1")
    _h2=$(read_hex "$BIN_V2" "$OFF2" "$LEN2")
    _h3=$(read_hex "$BIN_V2" "$OFF3" "$LEN3")
    _h4=$(read_hex "$BIN_V2" "$OFF4" "$LEN4")

    if [ "$_h1" != "$ORIG1" ] && [ "$_h1" != "$NEW1" ]; then echo "ERROR: OFF1 mismatch ($_h1)"; exit 1; fi
    if [ "$_h2" != "$ORIG2" ] && [ "$_h2" != "$NEW2" ]; then echo "ERROR: OFF2 mismatch ($_h2)"; exit 1; fi
    if [ "$_h3" != "$ORIG3" ] && [ "$_h3" != "$NEW3" ]; then echo "ERROR: OFF3 mismatch ($_h3)"; exit 1; fi
    if [ "$_h4" != "$ORIG4" ] && [ "$_h4" != "$NEW4" ]; then echo "ERROR: OFF4 mismatch ($_h4)"; exit 1; fi

    printf '\xe9\x90\x00\x00\x00\x90\x90\x90' | dd of="$BIN_V2" bs=1 seek="$OFF1" count="$LEN1" conv=notrunc 2>/dev/null
    printf '\xe9\xe0\x01\x00\x00\x90'         | dd of="$BIN_V2" bs=1 seek="$OFF2" count="$LEN2" conv=notrunc 2>/dev/null
    printf '\x90\x90\x90\x90\x90\x90'         | dd of="$BIN_V2" bs=1 seek="$OFF3" count="$LEN3" conv=notrunc 2>/dev/null
    printf '\x90\x90\x90\x90\x90\x90'         | dd of="$BIN_V2" bs=1 seek="$OFF4" count="$LEN4" conv=notrunc 2>/dev/null

    _pc=$(count_patched "$BIN_V2")
    if [ "$_pc" -ne 4 ]; then
        echo "ERROR: verify failed patched=${_pc}/4"
        exit 1
    fi

    # 3. 注册 XPin 白名单并挂载
    register_xpin "$BIN_V2"
    mount --bind "$BIN_V2" "$BIN_ORIG"
    rm -f /tmp/car-assist/force-na /tmp/car-assist/force-eu /tmp/car-assist/force-cn
    sdv GUI_assistantVoiceActive false 2>/dev/null || true
    sv start /service/car-assist 2>&1 || true
    sleep 2
    echo "GROK_DOUBAO_APPLIED patched=${_pc}/4 XPIN=$(cat "$XPIN_ENFORCE" 2>/dev/null || echo -)"
    exit 0
fi

echo "Usage: $0 [--apply|--restore|--status]" >&2
exit 1
