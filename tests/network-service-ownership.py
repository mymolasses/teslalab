"""Test independent service delegation without real runit, signals, or system paths."""
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory

kit = Path("deploy/tailscale-kit")
control = (kit / "bin/service-control.sh").read_text()
launch = (kit / "bin/start-tailscaled.sh").read_text()
supervisor = Path("deploy/cockpit-supervisor.sh").read_text()

with TemporaryDirectory() as directory:
    root = Path(directory)
    local_kit = root / "kit"
    service = root / "service"
    proc_runtime = root / "runtime"
    proc_runtime.mkdir()
    service.mkdir()
    for name in ("teslalab-tailscale", "teslalab-sshd"):
        reference = local_kit / "services" / name
        reference.mkdir(parents=True)
        (reference / "run").write_bytes((kit / "services" / name / "run").read_bytes())
        assert (kit / "services" / name / "down").is_file()

    def localize(text):
        return (text.replace("/home/tesla/tailscale-kit", str(local_kit))
                    .replace("/run/tailscale-kit", str(proc_runtime))
                    .replace("/run/tailscale", str(root / "run-tailscale"))
                    .replace("/service/", str(service) + "/"))

    mocks = """
sv() {
    if [ "$1" = status ]; then printf '%s\\n' "$MOCK_STATUS"; else printf '%s %s\\n' "$1" "$2"; fi
}
pidof() { printf '%s\\n' "$MOCK_PIDS"; }
kill() { [ "$1" = -0 ] && [ "$2" = "$LIVE_SSH" ]; }
"""

    def call(kind, action, *, status="down: fake: 1s", pids="", ssh=""):
        return subprocess.run(["sh", "-ec", mocks + localize(control), "service-control", kind, action],
                              env=dict(os.environ, MOCK_STATUS=status, MOCK_PIDS=pids, LIVE_SSH=ssh),
                              capture_output=True, text=True)

    assert call("tailscale", "mode").stdout.strip() == "legacy"
    assert call("tailscale", "start").returncode != 0
    ts_unit = service / "teslalab-tailscale"
    ts_unit.mkdir()
    (ts_unit / "run").write_text("foreign service")
    assert call("tailscale", "mode").stdout.strip() == "foreign"
    assert call("tailscale", "stop").returncode != 0
    (ts_unit / "run").write_bytes((local_kit / "services/teslalab-tailscale/run").read_bytes())
    assert call("tailscale", "mode").stdout.strip() == "independent"
    for verb in ("start", "stop", "restart"):
        result = call("tailscale", verb, status="run: fake: (pid 123) 1s", pids="123 456")
        assert result.returncode != 0
        assert not result.stdout, result.stdout
    assert call("tailscale", "start", pids="456").returncode != 0
    assert call("tailscale", "start").stdout.strip() == f"up {ts_unit}"
    assert call("tailscale", "restart", status="run: fake: (pid 123) 1s", pids="123").stdout.strip() == f"restart {ts_unit}"
    assert call("tailscale", "stop", status="run: fake: (pid 123) 1s", pids="123").stdout.strip() == f"down {ts_unit}"

    ssh_unit = service / "teslalab-sshd"
    ssh_unit.mkdir()
    (ssh_unit / "run").write_bytes((local_kit / "services/teslalab-sshd/run").read_bytes())
    ssh_pid = proc_runtime / "sshd2222.pid"
    ssh_pid.write_text("456")
    assert call("sshd", "start", ssh="456").returncode != 0
    assert call("sshd", "stop", ssh="456", status="run: fake: (pid 456) 1s").stdout.strip() == f"down {ssh_unit}"
    assert ssh_pid.read_text() == "456"

    # Replacing the old supervisor's starter with a service defers startup to runit.
    runner = subprocess.run(["sh", "-ec", "flock(){ :; }\n" + localize(launch), "legacy", "--foreground"],
                            capture_output=True, text=True)
    assert runner.returncode == 0, runner.stderr
    assert not (local_kit / "run/tailscaled.pid").exists()
    assert not (local_kit / "run/tailscaled.sock").exists()

    check_ssh = supervisor[supervisor.index("check_ssh() {"):supervisor.index("# 主保活循环")]
    runner = subprocess.run(["sh", "-ec",
                             "_ts_dir=" + str(local_kit) + "\nssh_state(){ exit 97; }\n" + localize(check_ssh) + "\ncheck_ssh"],
                            capture_output=True, text=True)
    assert runner.returncode == 0, runner.stderr

    # The runit entry keeps SSH in the foreground and does not spawn Tailscale.
    ssh_pid.unlink()
    (local_kit / "authorized_keys").write_text("fixture-key")
    (local_kit / "host_ed25519_key").write_text("fixture-host-key")
    (local_kit / "sshd_config").write_text("Port 2222")
    fake_sshd = root / "fake-sshd"
    fake_sshd.write_text("#!/bin/sh\nprintf '%s\\n' \"$@\"\n")
    fake_sshd.chmod(0o755)
    ssh_start = (kit / "bin/start-sshd.sh").read_text()
    ssh_start = localize(ssh_start).replace("/var/empty", str(root / "empty")).replace("/usr/sbin/sshd", str(fake_sshd))
    runner = subprocess.run(["sh", "-ec", ssh_start, "start-sshd", "--service"],
                            capture_output=True, text=True)
    assert runner.returncode == 0, runner.stderr
    assert runner.stdout.splitlines() == ["-D", "-e", "-f", str(local_kit / "sshd_config")]

print("PASS independent service ownership, external PID preservation, legacy delegation and foreground SSH")
