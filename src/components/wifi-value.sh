wifi_valid() {
    case "$1:$2" in
        wifiEnabled:*|sapEnabled:*|sapRecoveryInProgress:*)
            case "$2" in true|false|True|False|TRUE|FALSE|0|1) return 0;; esac ;;
        *)
            case "$2" in ''|0?*|*[!0-9]*|?????*) return 1;; esac
            [ "$2" -eq 0 ] && return 0
            if [ "$1" = wifiFrequency ]; then
                [ "$2" -eq 2484 ] || { [ "$2" -ge 2412 ] && [ "$2" -le 2472 ] && [ $(( ($2 - 2407) % 5 )) -eq 0 ]; } ||
                { [ "$2" -ge 5180 ] && [ "$2" -le 5885 ] && [ $(( $2 % 5 )) -eq 0 ]; }
                return $?
            fi
            [ "$2" -le 14 ] || { [ "$2" -ge 36 ] && [ "$2" -le 177 ]; }
            return $? ;;
    esac
    return 1
}
wifi_value() {
    val=
    if command -v timeout >/dev/null; then
        for _lv in /usr/bin/lv /usr/local/bin/lv; do
            [ -x "$_lv" ] || continue
            val=$(timeout 1 "$_lv" "LINK_$1" 2>/dev/null | head -n1 | tr -d '"\r ')
            if wifi_valid "$1" "$val"; then break; fi
        done
    fi
    if ! wifi_valid "$1" "$val"; then
        val=$(dbus-send --system --print-reply --reply-timeout=300 --dest=com.tesla.Debug /Debug com.tesla.Debug.get_data_value "string:LINK_$1" 2>/dev/null |
            awk -F'"' '/string /{print $2;exit}')
    fi
    if wifi_valid "$1" "$val"; then echo "$val" | tr A-Z a-z; fi
    return 0
}
