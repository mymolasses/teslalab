music_tick() {
    [ -z "$worker_pid" ] && [ -x "$NODE" ] && [ -f "$SCRIPT" ] || return 0
    AM_DATA_DIR="$DATA" "$NODE" --input-type=module <"$SCRIPT" >>"$LOG" 2>&1 &
    worker_pid=$!
}
