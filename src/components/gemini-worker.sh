gemini_tick() {
    proxy=/run/gemini-proxy/gemini-proxy
    mode=$(cat /run/cockpit/voice_mode 2>/dev/null | tr -d '\r\n ')
    req=$(cat /run/cockpit/voice_request 2>/dev/null)
    case "$req" in ''|*[!0-9]*) req=0 ;; esac
    age=$(( $(date +%s) - req ))
    if [ "$age" -ge 0 ] && [ "$age" -lt 45 ]; then mode=gemini; fi
    if [ -z "$worker_pid" ]; then
        for existing in $(pidof gemini-proxy 2>/dev/null); do
            if [ "$(readlink "/proc/$existing/exe" 2>/dev/null)" = "$proxy" ]; then worker_pid=$existing; break; fi
        done
    fi
    if [ -n "$worker_pid" ]; then
        exe=$(readlink "/proc/$worker_pid/exe" 2>/dev/null)
        case "$exe" in
            "$proxy"|"$proxy (deleted)")
                if [ "$mode" != gemini ] || [ "$exe" != "$proxy" ]; then
                    kill -TERM "$worker_pid" 2>/dev/null || :
                fi ;;
            *) worker_pid='' ;;
        esac
    elif [ "$mode" = gemini ] && [ -x "$proxy" ] && [ -s /run/gemini-proxy/config.json ]; then
        if [ -f "${RUN_DIR}/scripts/xpin_register.sh" ]; then
            /bin/sh "${RUN_DIR}/scripts/xpin_register.sh" "$proxy" >/dev/null 2>&1 || :
        fi
        "$proxy" -config /run/gemini-proxy/config.json </dev/null >>/tmp/gemini-proxy.out 2>&1 &
        worker_pid=$!
    fi
}
