# Read-only tri-state check. Unknown ownership must not trigger a second launch.
ssh_state() {
    _sf=/run/tailscale-kit/sshd2222.pid
    [ -e "$_sf" ] || { echo stopped; return; }
    _sp=$(cat "$_sf" 2>/dev/null) || { echo unknown; return; }
    case "$_sp" in ""|0*|*[!0-9]*) echo unknown; return ;; esac
    [ -d "/proc/$_sp" ] || { echo stopped; return; }
    _se=$(readlink "/proc/$_sp/exe" 2>/dev/null) || { echo unknown; return; }
    case "$_se" in
        /usr/sbin/sshd|"/usr/sbin/sshd (deleted)") echo running ;;
        *) echo stale ;;
    esac
}
