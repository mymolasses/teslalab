import os,subprocess,tempfile,time,signal
from pathlib import Path
src=Path('src/components')
with tempfile.TemporaryDirectory() as tmp:
    d=Path(tmp)
    script=(src/'app-workers.sh').read_text().replace('sleep 3','sleep 0.1')
    for name in ('console','music','gemini'):
        s=(src/(name+'-worker.sh')).read_text()
        assert not any(k in s for k in ('iptables','mount ','sv restart','pkill'))
        script+=s.replace('/run/gemini-proxy',tmp).replace('/run/cockpit',tmp).replace('/tmp/gemini-proxy.out',tmp+'/voice.log')
    for f in ['root-cockpit.mjs','bridge.mjs','config.json','voice_mode']:
        (d/f).write_text('gemini')
    for name in ['node','gemini-proxy']:
        (d/name).write_text('#!/bin/sh\necho $$ > "$PID_FILE";exec sleep 90\n')
        (d/name).chmod(0o755)
    # Fake voice uses a shell script, so its executable changes to sleep after exec.
    script=script.replace('exe=$(readlink "/proc/$worker_pid/exe" 2>/dev/null)','exe=$proxy').replace('$(pidof gemini-proxy 2>/dev/null)','')
    procs={}
    try:
        for name in ('console','music','gemini'):
            env=dict(os.environ,PID_FILE=str(d/name),NODE_BIN=str(d/'node'),NODE=str(d/'node'),RUN_DIR=tmp,SCRIPT=str(d/'bridge.mjs'),LOG=str(d/'music.log'))
            procs[name]=subprocess.Popen(['sh','-c',script+'\nwatch_app '+name+'_tick & wait'],env=env,start_new_session=True)
        def pids(): return {n:int((d/n).read_text()) for n in procs}
        time.sleep(.5)
        for name in procs:
            before=pids()
            os.kill(before[name],signal.SIGTERM)
            time.sleep(.6)
            after=pids()
            assert [n for n in before if before[n]!=after[n]]==[name],(name,before,after)
            for pid in after.values():os.kill(pid,0)
        (d/'voice_mode').write_text('doubao')
        time.sleep(.5)
        try: os.kill(after['gemini'],0)
        except ProcessLookupError: pass
        else: raise AssertionError('voice still running')
    finally:
        for p in procs.values():
            if p.poll() is None:os.killpg(p.pid,signal.SIGTERM)
            p.wait()
print('PASS three isolated workers, targeted restart, voice disabled')
