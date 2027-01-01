console_tick() {
    [ -z "$worker_pid" ] || return 0
    COCKPIT_PORT="$PORT" COCKPIT_EXEC_PORT="$EXEC_PORT" TESLA_HOME=/home/tesla COCKPIT_SCRIPTS="$SCRIPT_DIR/scripts" \
        "$NODE_BIN" --input-type=module <"$RUN_DIR/root-cockpit.mjs" >>"$RUN_DIR/cockpit.log" 2>&1 &
    worker_pid=$!
    echo "$worker_pid" >"$RUN_DIR/cockpit.pid"
}
