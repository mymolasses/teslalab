# One child supervisor per app. Supervisors do not own networking or device policy.
watch_app() {
    worker_pid=''
    owner=$$
    finish_app() {
        if [ -n "$worker_pid" ]; then
            kill -TERM "$worker_pid" 2>/dev/null || :
            wait "$worker_pid" 2>/dev/null || :
        fi
        exit 0
    }
    trap finish_app TERM INT
    while kill -0 "$owner" 2>/dev/null; do
        if [ -n "$worker_pid" ] && ! kill -0 "$worker_pid" 2>/dev/null; then
            wait "$worker_pid" 2>/dev/null || :
            worker_pid=''
        fi
        "$1"
        sleep 3
    done
    finish_app
}
