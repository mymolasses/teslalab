from pathlib import Path
import subprocess,tempfile
d=Path('deploy').resolve()
src=(d/'cockpit-supervisor.sh').read_text()
with tempfile.TemporaryDirectory() as tmp:
    root=Path(tmp)
    (root/'config.json').write_text('existing')
    block=src[src.index('stage_voice_files()'):src.index('\n}',src.index('stage_voice_files()')) + 2].replace('/run/gemini-proxy',tmp)
    assert '/sys/kernel/security/xpin/exceptions' not in block.lower()
    start = '# BEGIN gemini-worker\n'
    end = '# END gemini-worker'
    worker = src.split(start)[1].split(end)[0]
    assert worker == Path('src/components/gemini-worker.sh').read_text()
    assert 'xpin' not in worker.lower()
    install = (d/'install-cockpit.sh').read_text()
    assert 'xpin' not in install.split('=== [3/4]')[1].split('=== [4/4]')[0].lower()
    for _ in range(2):
        subprocess.run(['sh','-ec',f'SCRIPT_DIR="{d}"\n'+block+'\nstage_voice_files'],check=True)
        for name in ['gemini-proxy','libunbuf.so']:
            assert (d/'gemini-proxy'/name).read_bytes()==(root/name).read_bytes()
        assert (root/'config.json').read_text()=='existing'
print('PASS twice staging proxy, existing config preserved')
