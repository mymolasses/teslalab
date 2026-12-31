"""Use isolated temporary fixtures only. No actual network or service operations."""
from pathlib import Path
from tempfile import TemporaryDirectory
import subprocess, os, socket, hashlib, shutil
def part(name,start,end):
    return Path(name).read_text().split(start,1)[1].split(end,1)[0]
def shell(script,root):
    return subprocess.check_output(['sh','-ec',script],cwd=root,text=True)
with TemporaryDirectory() as d:
    root=Path(d)
    dpi=part('deploy/scripts/start_allplay.sh','# BEGIN dpi projection','# END dpi projection')
    dpi=dpi.replace('/home/tesla/teslalab-carplay-dpi','./saved').replace('/tmp/allplay-tesla/phone-state/display_dpi','./runtime').replace('chown tesla:tesla','true')
    for raw,expected in [('80',80),('132',132),('180',180),('181',180),('240',180),('0',132),('132bad',132),('1a80',132)]:
        (root/'saved').write_text(raw)
        shell(dpi,root)
        assert (root/'runtime').read_text().strip()==str(expected)
        assert (root/'saved').read_text()==raw
    (root/'saved').unlink()
    (root/'runtime').write_text('156')
    shell(dpi,root)
    assert (root/'runtime').read_text().strip()=='156'
    m=Path('deploy/root-cockpit.mjs').read_text()
    check=m[m.index('function parseCarplayDpi'):m.index('let carplayTransition')]
    subprocess.run(['node','-e',check+"""
const assert=require('node:assert/strict');
for(const bad of [null, false, [], '100x',80.5,'08',79,181,240,undefined])assert.equal(parseCarplayDpi(bad),null);
for(const n of [0,80,132,180])assert.equal(parseCarplayDpi(String(n)),n);
"""],check=True)
    log=Path('deploy/cockpit-supervisor.sh').read_text()
    trim=log[log.index('trim_log()'):log.index('cleanup()')]
    (root/'log').write_bytes(b'A'*2100000)
    shell('stat(){ echo 2100000; }\n'+trim+'trim_log log; echo new >>log',root)
    assert (root/'log').read_text()=='new\n' and (root/'log.1').stat().st_size==204800
    rtc=Path('deploy/scripts/start_remote_screen.sh').read_text()
    assert 'pkill' not in rtc
    owned=rtc[rtc.index('rtc_owned()'):rtc.index('stop_all()')]
    result=shell('RTC_BIN=/run/remote-screen-rtc\npidof(){ echo "11 22"; }\nreadlink(){ case "$1" in */11/*) echo "$RTC_BIN";; *) echo /other;; esac; }\n'+owned+'rtc_pids',root)
    assert result.strip()=='11'
    # AllPlay 2026.26.300.12 plugin profile: only three Build IDs differ.
    prof=part('deploy/scripts/start_allplay.sh','# BEGIN allplay-profile\n','# END allplay-profile\n')
    prof=prof.replace('/etc/customer-version','./ver')
    plugin=Path('deploy/allplay/apps/AllPlayView/libAllPlayView.so')
    orig_sha=hashlib.sha256(plugin.read_bytes()).hexdigest()
    patched_sha='9dafb74f098de8d2c0192803f24b361a1d2f8d7851c64f355d9147f452ed143f'
    shutil.copy(plugin, root/'plugin.so')
    setup=f'ALLPLAY_PLUGIN_ORIG_SHA={orig_sha}\nALLPLAY_PLUGIN_30012_SHA={patched_sha}\n'+prof
    (root/'ver').write_text('2026.26.200.11\n')
    shell(setup+'if allplay_plugin_patch plugin.so; then exit 9; fi',root)
    assert hashlib.sha256((root/'plugin.so').read_bytes()).hexdigest()==orig_sha
    (root/'ver').write_text('2026.26.300.12\n')
    shell(setup+'allplay_plugin_patch plugin.so',root)
    assert hashlib.sha256((root/'plugin.so').read_bytes()).hexdigest()==patched_sha
    shell(setup+'allplay_plugin_patch plugin.so',root)
    (root/'log').unlink()
    ts=Path('deploy/tailscale-kit/bin/start-tailscaled.sh').read_text()
    ts=ts[:ts.index('/bin/sh "$DIR/bin/stage-bins.sh"')].replace('/home/tesla/tailscale-kit','.').replace('/run/tailscale-kit','./tmp-kit').replace(' /run/tailscale ', ' ./tmp ').replace('/proc/','./proc/')
    (root/'run').mkdir()
    (root/'run/tailscaled.pid').write_text('99')
    (root/'proc/99').mkdir(parents=True)
    os.symlink('./tmp-kit/tailscaled', root/'proc/99/exe')
    with socket.socket(socket.AF_UNIX) as sock:
        # macOS has short socket paths.
        old=os.getcwd()
        try:
            os.chdir(d)
            sock.bind('run/tailscaled.sock')
            assert 'already running' in shell('flock(){ return 0; }\n'+ts+'exit 2',root)
        finally:
            os.chdir(old)
    # Simulate a restart inside a single lock. No signal reaches the host.
    local=ts.replace('/run/tailscale/tailscaled.sock','./tmp/tailscaled.sock')
    fake="""set -- --restart
flock(){ echo lock; }
kill(){ echo "$1"; rm -f ./proc/99/exe; }
sleep(){ :; }
pidof(){ return 1; }
"""
    trace=shell(fake+local+'echo ready-to-start',root)
    assert trace.splitlines()==['lock','-TERM','tailscaled stopped','ready-to-start'],trace
    assert not (root/'run/tailscaled.pid').exists()
    marker=root/'run/manual_stop'
    shell('set -- --stop\nflock(){ :; }\n'+local,root)
    assert marker.exists()
    shell('set -- --foreground\nflock(){ :; }\n'+local+'exit 9',root)
    assert marker.exists()
    shell('set --\nflock(){ :; }\n'+local+'exit 0',root)
    assert not marker.exists()
    supervisor=Path('deploy/cockpit-supervisor.sh').read_text()
    for forbidden in ('tidk.vars','COCKPIT_BG_TICKS','force-stop chromium','sv status chromium','is_cockpit_chromium_pid'):
        assert forbidden not in supervisor
    probe=Path('src/components/ssh-state.sh').read_text()
    for f in ('deploy/cockpit-supervisor.sh','deploy/tailscale-kit/bin/start-sshd.sh','deploy/root-cockpit.mjs'):
        assert probe in Path(f).read_text()
    read=probe.replace('/run/tailscale-kit/','./run/').replace('/proc/','./proc/')+'ssh_state'
    assert shell(read,root).strip()=='stopped'
    (root/'run/sshd2222.pid').write_text('99')
    assert shell(read,root).strip()=='unknown'
    os.symlink('/other/sshd-helper',root/'proc/99/exe')
    assert shell(read,root).strip()=='stale'
    (root/'proc/99/exe').unlink()
    os.symlink('/usr/sbin/sshd',root/'proc/99/exe')
    assert shell(read,root).strip()=='running'
    assert 'kill -KILL' in ts and '--restart)' in ts
    assert '--stop' in Path('deploy/tailscale-kit/bin/stop-tailscaled.sh').read_text()
    assert 'LockOSThread' in Path('remote-screen-rtc/main.go').read_text()
    assert 'start-tailscaled.sh' not in Path('deploy/restore-all.sh').read_text()
print('PASS DPI projection/validation, log rotation, RTC ownership/LockOSThread and Tailscale lifecycle')
