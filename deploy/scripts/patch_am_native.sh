#!/bin/sh
# patch_am_native.sh (v1.3.0) — Apple Music 无损 / 原生歌词 / 音质徽章 / UIML 顶栏导航统一热挂载
# 特点：
#   - 与 patch_region_unlock.sh 完全正交：若 libQtCarGUI.so.1.0.0 已挂载可写副本，原地追加 18 处补丁 (v14 安全返回)，绝不覆盖地区解锁补丁；
#   - 统一处理 libQtCarMediaV2.so.1.0.0 (1 处) + libQtCarGUI.so.1.0.0 (18 处) + XPin 白名单 (保持 XPIN=1)；
#   - 统一热挂载 media_card.uiml / media_browse.uiml / 10 枚日夜间音质徽章 PNG；
#   - 统一同步 apple-lossless-ui.js (tl-3.6.0-beta.3)、_am_wasm、Bridge 守护 (18765 网易云 yrc 逐字歌词 / USB 曲库) 与 9 个 HTML 注入。
# 用法:
#   sh patch_am_native.sh --apply [--restart]
#   sh patch_am_native.sh --restore [--restart]
#   sh patch_am_native.sh --status

set -e

WIDTH_FILE=/home/tesla/teslalab-card-width
card_width=${AM_CARD_WIDTH:-$(cat "$WIDTH_FILE" 2>/dev/null || echo 80)}
case "$card_width" in ''|*[!0-9]*) card_width=80 ;; esac
if [ "$card_width" -lt 70 ] || [ "$card_width" -gt 117 ]; then card_width=80; fi
BUNDLE_DIR="/home/tesla/root-cockpit/am-lossless"
[ -d "$BUNDLE_DIR" ] || BUNDLE_DIR="/run/cockpit/am-lossless"
PATCH_TSV="${BUNDLE_DIR}/am-native-patches.tsv"

LIB_DIR="/usr/tesla/UI/lib"
GUI_ORIG="${LIB_DIR}/libQtCarGUI.so.1.0.0"
MED_ORIG="${LIB_DIR}/libQtCarMediaV2.so.1.0.0"
GUI_V2="/run/libQtCarGUI.so.1.0.0.v2"
MED_V2="/run/libQtCarMediaV2.so.1.0.0.v2"

UIML_CARD_ORIG="/usr/tesla/UI/assets/uiml/media_card.uiml"
UIML_BROWSE_ORIG="/usr/tesla/UI/assets/uiml/media_browse.uiml"
UIML_CARD_RUN="/run/media_card.uiml"
UIML_BROWSE_RUN="/run/media_browse.uiml"

DAY_ORIG="/usr/tesla/UI/assets/day/media"
NIGHT_ORIG="/usr/tesla/UI/assets/night/media"
DAY_RUN="/run/media_assets_day"
NIGHT_RUN="/run/media_assets_night"

WEBAPP_DIR="/home/tesla/media-webapp"
BRIDGE_DIR="/home/tesla/am-lossless"

XPIN_ENFORCE="/sys/kernel/security/xpin/enforce"
XPIN_LEDGER="/run/.xpin_registered"
XPIN_ADD_B64="f0VMRgIBAQAAAAAAAAAAAAIAPgABAAAAeABAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAEAAOAABAAAAAAAAAAEAAAAFAAAAAAAAAAAAAAAAAEAAAAAAAAAAQAAAAAAABAEAAAAAAAAEAQAAAAAAAAAQAAAAAAAASIPsELgCAAAASI09RgAAADH2MdIPBYXAeDOJBCS4AgAAAEiNPUEAAAC+AgAAADHSDwWFwHgXice4EAAAAL4BWARASIniDwWFwHkC99iJx7g8AAAADwUvcnVuL3hwaW5fbGlicy5saXN0AC9zeXMva2VybmVsL3NlY3VyaXR5L3hwaW4vY29udHJvbAA="

MODE="${1:---status}"
DO_RESTART=0
[ "$2" = "--restart" ] && DO_RESTART=1

is_mounted() {
    grep -q " $1 " /proc/mounts 2>/dev/null
}

register_xpin_exceptions() {
    for _helper in /run/cockpit/scripts/xpin_register.sh /home/tesla/xpin_register.sh; do
        if [ -x "$_helper" ]; then
            /bin/sh "$_helper" "$@" && echo "XPIN_REGISTER_RC=0" && return 0
        fi
    done
    (
        exec 8>/run/xpin.lock
        flock -w 15 8 || exit 1
        _need=0
        _list="/run/xpin_libs.list"
        printf '## XPin Exceptions List\n' > "$_list"
        for _p in "$@"; do
            _ino=$(stat -c '%i' "$_p" 2>/dev/null || ls -i "$_p" 2>/dev/null | awk '{print $1}' || echo "0")
            if ! grep -qxF "${_p}:${_ino}" "$XPIN_LEDGER" 2>/dev/null; then
                printf '%s\n' "$_p" >> "$_list"
                _need=1
            fi
        done
        if [ "$_need" -eq 0 ]; then
            rm -f "$_list"
            exit 0
        fi
        _bin="/run/xpin_add_am.$$"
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

read_hex_n() {
    dd if="$1" bs=1 skip="$2" count="$3" 2>/dev/null | od -v -An -tx1 | tr -d ' \n'
}

write_hex_n() {
    # $1=file $2=off_dec $3=len $4=hex
    _esc=$(printf '%s' "$4" | sed 's/../\\x&/g')
    printf "$_esc" | dd of="$1" bs=1 seek="$2" count="$3" conv=notrunc 2>/dev/null
}

sh_patch_op() {
    # $1=mode(status|apply|restore) $2=section(gui|media_v2) $3=target_file
    _mode="$1"; _sec="$2"; _file="$3"
    _ok=0; _tot=0; _wr=0; _sk=0
    while IFS='	' read -r s_sec s_name s_off s_len s_orig s_patch s_alt; do
        [ "$s_sec" = "$_sec" ] || continue
        _tot=$((_tot + 1))
        if [ ! -f "$_file" ]; then
            continue
        fi
        _cur=$(read_hex_n "$_file" "$s_off" "$s_len")
        if [ "$_mode" = status ] && [ "${#_cur}" -ne "$((2*s_len))" ]; then return 1; fi
        if [ "$_mode" = "status" ]; then
            [ "$_cur" = "$s_patch" ] && _ok=$((_ok + 1))
        elif [ "$_mode" = "apply" ]; then
            if [ "$_cur" = "$s_patch" ]; then
                _sk=$((_sk + 1))
                continue
            fi
            _allow=0
            [ "$_cur" = "$s_orig" ] && _allow=1
            [ -n "$s_alt" ] && [ "$_cur" = "$s_alt" ] && _allow=1
            # Allow upgrading from older v9/v11/v13 code cave stubs, trampolines or hooks
            if [ "$_allow" -eq 0 ]; then
                if [ "$s_off" -ge 76986496 ] && [ "$s_off" -le 76987904 ]; then
                    _allow=1
                else
                    case "$s_name:$_cur" in
                        hook_*:e9*|lyrics_trampoline:*) _allow=1 ;;
                    esac
                fi
            fi
            if [ "$_allow" -eq 0 ]; then
                echo "ABORT ${_sec}.${s_name} @ ${s_off}: unexpected bytes" >&2
                return 2
            fi
            write_hex_n "$_file" "$s_off" "$s_len" "$s_patch"
            _wr=$((_wr + 1))
        elif [ "$_mode" = "restore" ]; then
            if [ "$_cur" = "$s_orig" ]; then
                _sk=$((_sk + 1))
                continue
            fi
            write_hex_n "$_file" "$s_off" "$s_len" "$s_orig"
            _wr=$((_wr + 1))
        fi
    done < "$PATCH_TSV"
    if [ "$_mode" = "status" ]; then
        echo "${_ok}/${_tot}"
    else
        echo "OK ${_sec} ${_mode}: written=${_wr} already=${_sk} total=${_tot}"
    fi
}

if [ "$MODE" = "--status" ]; then
    _gp="?/?"; _mp="?/?"
    if [ -s "$PATCH_TSV" ]; then
        if [ -r "$GUI_ORIG" ]; then _gp=$(sh_patch_op status gui "$GUI_ORIG") || _gp="?/?"; fi
        if [ -r "$MED_ORIG" ]; then _mp=$(sh_patch_op status media_v2 "$MED_ORIG") || _mp="?/?"; fi
    fi
    # A library mapping is evidence of loading, not of a successful lyric callback.
    # libQtCarMediaV2.so.1.0.0 and libteslahook.so are loaded by the QtCar GUI process (not QtCarMediaServerV2).
    _loaded=unknown
    _pid=$(pidof QtCar 2>/dev/null | awk '{print $1}')
    if [ -n "$_pid" ] && [ -r "/proc/$_pid/maps" ]; then
        _ino=$(stat -c %i /run/libteslahook.so 2>/dev/null || true)
        if [ -n "$_ino" ]; then
            _loaded=$(awk -v ino="$_ino" '
                $5==ino && $6 ~ /\/(libteslahook|libsyslog-ratelimited)\.so$/ && $7!="(deleted)" {found=1}
                END {print NR ? (found ? "yes":"no") : "unknown"}' "/proc/$_pid/maps") || _loaded=unknown
        fi
    fi
    echo "media_runtime=$_loaded"
    _uiml=0; is_mounted "$UIML_CARD_ORIG" && is_mounted "$UIML_BROWSE_ORIG" && _uiml=1
    _bdg=0; is_mounted "$DAY_ORIG" && is_mounted "$NIGHT_ORIG" && _bdg=1
    _br=0; ss -tln 2>/dev/null | grep -q ':18765 ' && _br=1
    _usb=0; ss -tln 2>/dev/null | grep -q ':18766 ' && _usb=1
    _xp=$(cat "$XPIN_ENFORCE" 2>/dev/null || echo "-")
    echo "gui_patched=${_gp%/*}"
    echo "gui_total=${_gp#*/}"
    echo "media_patched=${_mp%/*}"
    echo "media_total=${_mp#*/}"
    echo "card_width=$card_width"
    echo "uiml_mounted=${_uiml}"
    echo "badges_mounted=${_bdg}"
    echo "bridge_up=${_br}"
    echo "usb_http_up=${_usb}"
    _version=$(sed -n 's/.*window\.__TESLALAB_MEDIA_VERSION__ = "\([A-Za-z0-9._-]*\)";.*/\1/p' "$WEBAPP_DIR/apple-lossless-ui.js" 2>/dev/null | head -1)
    echo "ui_version=${_version:-unknown}"
    echo "xpin=${_xp}"
    exit 0
fi

if [ "$MODE" = "--restore" ]; then
    # Disable the media group without changing the two user preferences.
    mkdir -p /run/cockpit
    : > /run/cockpit/hook_disable_am
    # 仅还原 libQtCarGUI 中 Apple Music 的 18 处字节，不破坏 region_unlock
    if is_mounted "$GUI_ORIG"; then
        [ -s "$PATCH_TSV" ] || { echo "缺少媒体清单，无法确认还原"; exit 1; }
        sh_patch_op restore gui "$GUI_ORIG" || exit 1
    fi
    if is_mounted "$MED_ORIG"; then umount -l "$MED_ORIG" || exit 1; fi
    rm -f "$MED_V2"
    if is_mounted "$UIML_CARD_ORIG"; then umount -l "$UIML_CARD_ORIG" || exit 1; fi
    if is_mounted "$UIML_BROWSE_ORIG"; then umount -l "$UIML_BROWSE_ORIG" || exit 1; fi
    rm -f "$UIML_CARD_RUN" "$UIML_BROWSE_RUN"
    if is_mounted "$DAY_ORIG"; then umount -l "$DAY_ORIG" || exit 1; fi
    if is_mounted "$NIGHT_ORIG"; then umount -l "$NIGHT_ORIG" || exit 1; fi
    rm -rf "$DAY_RUN" "$NIGHT_RUN"
    echo "AM_NATIVE_RESTORED XPIN=$(cat "$XPIN_ENFORCE" 2>/dev/null || echo -)"
    if [ "$DO_RESTART" -eq 1 ]; then
        sv restart media-webapp-server qtcar-mediaserver qtcar chromium-app 2>&1 || true
    fi
    exit 0
fi

if [ "$MODE" = "--apply" ]; then
    [ -f "$PATCH_TSV" ] || { echo "am-native-patches.tsv not found in ${BUNDLE_DIR}"; exit 1; }

    # 1. 统一 SO 补丁：libQtCarGUI 原地叠加（与 patch_region_unlock.sh 零冲突）
    GUI_NEW=0
    if is_mounted "$GUI_ORIG"; then
        GUI_TGT="$GUI_ORIG"
    else
        cp -p "$GUI_ORIG" "$GUI_V2"
        chmod 0755 "$GUI_V2"
        GUI_TGT="$GUI_V2"
        GUI_NEW=1
    fi

    MED_NEW=0
    if is_mounted "$MED_ORIG"; then
        MED_TGT="$MED_ORIG"
    else
        cp -p "$MED_ORIG" "$MED_V2"
        chmod 0755 "$MED_V2"
        MED_TGT="$MED_V2"
        MED_NEW=1
    fi

    sh_patch_op apply gui "$GUI_TGT"
    sh_patch_op apply media_v2 "$MED_TGT"

    # 启用 LD_PRELOAD 符号劫持库（接管 MediaV2 showLyrics / onSendLyrics）
    for _hs in /run/cockpit/scripts/install_teslahook.sh /home/tesla/root-cockpit/scripts/install_teslahook.sh /home/tesla/install_teslahook.sh; do
        if [ -f "$_hs" ]; then
            /bin/sh "$_hs" --apply
            break
        fi
    done

    if [ "$GUI_NEW" -eq 1 ] || [ "$MED_NEW" -eq 1 ]; then
        _reg=""
        [ "$GUI_NEW" -eq 1 ] && _reg="$_reg $GUI_V2"
        [ "$MED_NEW" -eq 1 ] && _reg="$_reg $MED_V2"
        # shellcheck disable=SC2086
        register_xpin_exceptions $_reg
        [ "$GUI_NEW" -eq 1 ] && mount --bind "$GUI_V2" "$GUI_ORIG"
        [ "$MED_NEW" -eq 1 ] && mount --bind "$MED_V2" "$MED_ORIG"
    fi

    # 2. 热挂载 UIML (media_card.uiml + media_browse.uiml)
    if [ -f "${BUNDLE_DIR}/uiml/media_card.uiml" ]; then
        card_tmp="$UIML_CARD_RUN.tmp.$$"
        sed -E "/name=\"(Lyrics|Shuffle|Repeat)\"/ {s/Width:[0-9]+;/Width:$card_width;/g;s/width=\"[0-9]+\"/width=\"$card_width\"/g;}" "${BUNDLE_DIR}/uiml/media_card.uiml" > "$card_tmp"
        test "$(grep -c "Width:$card_width;.*width=\"$card_width\"" "$card_tmp")" -eq 3
        if is_mounted "$UIML_CARD_ORIG"; then umount -l "$UIML_CARD_ORIG"; fi
        mv -f "$card_tmp" "$UIML_CARD_RUN"
        chmod 0644 "$UIML_CARD_RUN"
        mount --bind "$UIML_CARD_RUN" "$UIML_CARD_ORIG"
        echo "$card_width" > "$WIDTH_FILE.tmp.$$"
        mv -f "$WIDTH_FILE.tmp.$$" "$WIDTH_FILE"
        echo "OK mounted media_card.uiml"
    fi
    if [ -f "${BUNDLE_DIR}/uiml/media_browse.uiml" ]; then
        is_mounted "$UIML_BROWSE_ORIG" && umount -l "$UIML_BROWSE_ORIG" 2>/dev/null || true
        cp -f "${BUNDLE_DIR}/uiml/media_browse.uiml" "$UIML_BROWSE_RUN"
        chmod 0644 "$UIML_BROWSE_RUN"
        mount --bind "$UIML_BROWSE_RUN" "$UIML_BROWSE_ORIG"
        echo "OK mounted media_browse.uiml"
    fi

    # 3. 热挂载日/夜间音质徽章 PNG
    if [ -d "${BUNDLE_DIR}/badges/day" ] && [ -d "${BUNDLE_DIR}/badges/night" ]; then
        if ! is_mounted "$DAY_ORIG"; then
            rm -rf "$DAY_RUN" && mkdir -p "$DAY_RUN"
            cp -a "${DAY_ORIG}/." "$DAY_RUN/"
            mount --bind "$DAY_RUN" "$DAY_ORIG"
        fi
        if ! is_mounted "$NIGHT_ORIG"; then
            rm -rf "$NIGHT_RUN" && mkdir -p "$NIGHT_RUN"
            cp -a "${NIGHT_ORIG}/." "$NIGHT_RUN/"
            mount --bind "$NIGHT_RUN" "$NIGHT_ORIG"
        fi
        cp -f "${BUNDLE_DIR}/badges/day/"*.png "$DAY_ORIG/"
        cp -f "${BUNDLE_DIR}/badges/night/"*.png "$NIGHT_ORIG/"
        mkdir -p "${WEBAPP_DIR}/badges/day" "${WEBAPP_DIR}/badges/night"
        cp -f "${BUNDLE_DIR}/badges/day/"*.png "${WEBAPP_DIR}/badges/day/"
        cp -f "${BUNDLE_DIR}/badges/night/"*.png "${WEBAPP_DIR}/badges/night/"
        chown -R tesla:tesla "${WEBAPP_DIR}/badges" 2>/dev/null || true
        echo "OK mounted day/night badges"
    fi

    # 4. 同步前端 JS / WASM 与 HTML 注入
    if [ -d "${BUNDLE_DIR}/webapp" ] && [ -d "$WEBAPP_DIR" ]; then
        cp -f "${BUNDLE_DIR}/webapp/apple-lossless-ui.js" "${WEBAPP_DIR}/apple-lossless-ui.js"
        if [ -d "${BUNDLE_DIR}/webapp/_am_wasm" ]; then
            rm -rf "${WEBAPP_DIR}/_am_wasm"
            cp -a "${BUNDLE_DIR}/webapp/_am_wasm" "${WEBAPP_DIR}/_am_wasm"
        fi
        for hf in 200.html index.html apple.html apple/browse.html apple/library.html apple/listen_now.html apple/login.html apple/now_playing.html apple/radio.html; do
            hp="${WEBAPP_DIR}/${hf}"
            if [ -f "$hp" ]; then
                if grep -q 'apple-lossless-ui\.js' "$hp"; then
                    sed -i -E 's|/apple-lossless-ui\.js(\?v=[^"]*)?"|/apple-lossless-ui.js?v=tl-3.6.0-beta.3"|g' "$hp"
                else
                    sed -i 's|</body>|<script src="/apple-lossless-ui.js?v=tl-3.6.0-beta.3" defer></script></body>|' "$hp"
                fi
            fi
        done
        chown -R tesla:tesla "${WEBAPP_DIR}/apple-lossless-ui.js" "${WEBAPP_DIR}/_am_wasm" 2>/dev/null || true
        echo "OK synced media-webapp (tl-3.6.0-beta.3)"
    fi

    # 5. 同步 Bridge 与守护脚本并拉起服务
    if [ -d "${BUNDLE_DIR}/bridge" ]; then
        mkdir -p "${BRIDGE_DIR}/data"
        cp -f "${BUNDLE_DIR}/bridge/am-lossless-bridge.mjs" "${BRIDGE_DIR}/"
        cp -f "${BUNDLE_DIR}/bridge/usb-http-handler.sh" "${BRIDGE_DIR}/"
        cp -f "${BUNDLE_DIR}/bridge/am-supervisor.sh" "${BRIDGE_DIR}/"
        cp -f "${BUNDLE_DIR}/bridge/start-am-lossless.sh" "${BRIDGE_DIR}/"
        chmod 0755 "${BRIDGE_DIR}/usb-http-handler.sh" "${BRIDGE_DIR}/am-supervisor.sh" "${BRIDGE_DIR}/start-am-lossless.sh"
        chown -R tesla:tesla "${BRIDGE_DIR}" 2>/dev/null || true
        /bin/sh "${BRIDGE_DIR}/start-am-lossless.sh" || { echo "音乐桥启动失败"; exit 1; }
        echo "OK synced & started am-lossless bridge"
    fi

    rm -f /run/cockpit/hook_disable_am
    echo "AM_NATIVE_APPLIED gui=$(sh_patch_op status gui "$GUI_ORIG") media=$(sh_patch_op status media_v2 "$MED_ORIG") XPIN=$(cat "$XPIN_ENFORCE" 2>/dev/null || echo -)"
    if [ "$DO_RESTART" -eq 1 ]; then
        rm -rf /home/chromium-app/.cache/* 2>/dev/null || true
        sv restart media-webapp-server qtcar-mediaserver qtcar chromium-app 2>&1 || true
    fi
    exit 0
fi

echo "Usage: $0 {--apply [--restart]|--restore [--restart]|--status}"
exit 1
