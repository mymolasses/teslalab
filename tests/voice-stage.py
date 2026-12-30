from pathlib import Path
import subprocess,tempfile
d=Path('deploy').resolve()
src=(d/'cockpit-supervisor.sh').read_text()
with tempfile.TemporaryDirectory() as tmp:
    root=Path(tmp)
    (root/'config.json').write_text('existing')
    block=src[src.index('stage_voice_files()'):src.index('stage_voice_files ||')].replace('/run/gemini-proxy',tmp)
    block=block.split('    if [ -w /sys/')[0]+'}\n'
    for _ in range(2):
        subprocess.run(['sh','-ec',f'SCRIPT_DIR="{d}"\n'+block+'\nstage_voice_files'],check=True)
        for name in ['gemini-proxy','libunbuf.so']:
            assert (d/'gemini-proxy'/name).read_bytes()==(root/name).read_bytes()
        assert (root/'config.json').read_text()=='existing'
print('PASS twice staging proxy, existing config preserved')
