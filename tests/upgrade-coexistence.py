"""Exercise coexistence with isolated runtime files and fake service binaries."""
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory

deploy = Path("deploy")
stage_source = (deploy / "tailscale-kit/bin/stage-bins.sh").read_text()

with TemporaryDirectory() as directory:
    root = Path(directory)
    home = root / "home"
    runtime = root / "run"
    (home / "tailscale-kit/bin").mkdir(parents=True)
    (runtime / "tailscale-kit").mkdir(parents=True)
    marker = root / "foreign-executed"
    helper = home / "xpin_register.sh"
    helper.write_text(f"#!/bin/sh\ntouch '{marker}'\n")
    helper.chmod(0o755)
    foreign_list = runtime / "xpin_libs.list"
    foreign_list.write_text("third-party state\n")

    def binary(path, succeeds):
        path.write_text("#!/bin/sh\nexit " + ("0" if succeeds else "1") + "\n")
        path.chmod(0o755)

    def stage():
        source = stage_source.replace("/home/tesla", str(home)).replace("/run/", f"{runtime}/")
        return subprocess.run(["sh", "-c", "flock() { :; }\ntimeout() { shift; \"$@\" ; }\n" + source], capture_output=True)

    for name in ("tailscale", "tailscaled"):
        binary(home / f"tailscale-kit/bin/{name}", name == "tailscale")
    assert stage().returncode != 0, "a rejected candidate pair must fail"
    assert not any((runtime / f"tailscale-kit/{name}").exists() for name in ("tailscale", "tailscaled"))
    assert marker.exists()
    assert foreign_list.read_text() == "third-party state\n"

    marker.unlink()
    for name in ("tailscale", "tailscaled"):
        binary(runtime / f"tailscale-kit/{name}", True)
    old_inodes = [(runtime / f"tailscale-kit/{name}").stat().st_ino for name in ("tailscale", "tailscaled")]
    assert stage().returncode == 0
    assert old_inodes == [(runtime / f"tailscale-kit/{name}").stat().st_ino for name in ("tailscale", "tailscaled")]
    assert not marker.exists()

    for name in ("tailscale", "tailscaled"):
        (runtime / f"tailscale-kit/{name}").unlink()
        binary(home / f"tailscale-kit/bin/{name}", True)
    assert stage().returncode == 0
    assert all((runtime / f"tailscale-kit/{name}").is_file() for name in ("tailscale", "tailscaled"))
    assert marker.exists()
    assert foreign_list.read_text() == "third-party state\n"

print("PASS Tailscale candidate preflight, runtime inode preservation and foreign XPin state")

installer = (deploy / "install-cockpit.sh").read_text()
cleanup = installer[
    installer.index('if [ -f "${RUN_DIR}/supervisor.pid" ]'):
    installer.index('rm -f "${RUN_DIR}/supervisor.pid"')
]
with TemporaryDirectory() as directory:
    root = Path(directory)
    (root / "supervisor.pid").write_text("10\n")
    for pid in (10, 11, 12, 13, 14):
        (root / str(pid)).mkdir()
        (root / str(pid) / "cmdline").write_bytes((
            {10: "/bin/sh\0/home/tesla/root-cockpit/cockpit-supervisor.sh\0",
             13: "socat\0UNIX-LISTEN:/tmp/cockpit-bridge.sock,fork\0",
             14: "socat\0TCP-LISTEN:2200\0"}.get(pid, "foreign\0")
        ).encode())
    fake = '''
pgrep() { echo '11 12 13 14'; }
readlink() {
    case "$1" in
        */11/exe) echo /usr/sbin/sshd ;;
        */12/exe) echo /run/tailscale-kit/tailscaled ;;
        */13/exe|*/14/exe) echo /usr/bin/socat ;;
    esac
}
kill() { printf '%s %s\n' "$1" "$2"; }
'''
    trace = subprocess.check_output(
        ["sh", "-ec", f'RUN_DIR="{root}"\n' + fake + cleanup.replace("/proc/", f"{root}/")],
        text=True,
    )
    assert trace.splitlines() == ["-TERM 13", "-KILL 10"], trace

rtc = (deploy / "scripts/start_remote_screen.sh").read_text()
upgrade = rtc[rtc.index('stage=$(mktemp'):rtc.index('echo 850')]
with TemporaryDirectory() as directory:
    root = Path(directory)
    active = root / "remote-screen-rtc"
    source = root / "candidate"
    profile = root / "profile"
    active.write_text("old build")
    active.chmod(0o755)
    source.write_text("new build")
    profile.write_text("fast")
    original_inode = active.stat().st_ino
    fake = '''
rtc_pids() { echo 25; }
timeout() { return "${PROBE_RESULT:-0}"; }
stop_all() { echo stopping; }
start_rtc() {
    build=$(cat "$RTC_BIN")
    echo "start $build $1"
    [ "$build" = "old build" ]
}
'''
    setup = f'RTC_BIN="{active}"\nRTC_SRC="{source}"\nPROFILE_FILE="{profile}"\nPROFILE=balanced\n'
    for probe, trace in [
        (1, []),
        (0, ["stopping", "start new build balanced", "stopping", "start old build fast"]),
    ]:
        result = subprocess.run(
            ["sh", "-ec", f"PROBE_RESULT={probe}\n" + setup + fake + upgrade],
            text=True, capture_output=True,
        )
        assert result.returncode != 0
        assert result.stdout.splitlines() == trace, result
        assert active.read_text() == "old build" and active.stat().st_ino == original_inode
        assert not list(root.glob("*.stage.*"))

for path in [*deploy.rglob("*.sh"), deploy / "root-cockpit.mjs"]:
    script = path.read_text()
    assert "xpin exceptions add" not in script, path
    if path.name != "xpin_register.sh":
        assert 'echo 0 > "$XPIN_ENFORCE"' not in script, path
        assert "/sys/kernel/security/xpin/exceptions" not in script, path
print("PASS SSH and Tailscale process preservation; RTC preflight and inode-preserving rollback")

kit = (deploy / "tailscale-kit/bin/install-kit.sh").read_text()
restore = kit[kit.index("restore_payload()"):kit.index('\ntimeout 5 "$src/tailscale"')]
with TemporaryDirectory() as directory:
    root = Path(directory)
    for name in ("bin", "backup", "run"):
        (root / name).mkdir()
    previous = root / "backup/old-tailscaled"
    previous.write_text("old daemon")
    inode = previous.stat().st_ino
    for name in ("tailscale", "tailscaled"):
        (root / "bin" / name).write_text("new")
    setup = f'bin="{root}/bin"\nwork="{root}/backup"\nrun="{root}/run"\nflock() {{ :; }}\n'
    subprocess.run(["sh", "-ec", setup + restore + "\nrestore_payload"], check=True)
    assert not (root / "bin/tailscale").exists()
    assert (root / "bin/tailscaled").stat().st_ino == inode
    assert (root / "bin/tailscaled").read_text() == "old daemon"
print("PASS Tailscale offline installer rollback preserves previous inode")
