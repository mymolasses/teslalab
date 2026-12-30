from pathlib import Path
import subprocess,tempfile
s=Path('deploy/scripts/patch_am_native.sh').read_text()
block=s[s.index('if [ "$MODE" = "--restore" ]; then'):s.index('if [ "$MODE" = "--apply" ]; then')]
with tempfile.TemporaryDirectory() as d:
    root=Path(d)
    # Only the restore branch runs. All mounts, resources and commands are simulated.
    block=block.replace('/run/cockpit',d)
    sub=root/'hook_disable_am_show_lyrics'
    sub.touch()
    for fail in [False,True]:
        prefix='''set -eu
MODE=--restore
DO_RESTART=0
GUI_ORIG=gui MED_ORIG=media MED_V2=med_copy UIML_CARD_ORIG=card UIML_BROWSE_ORIG=browse
UIML_CARD_RUN=card_copy UIML_BROWSE_RUN=browse_copy DAY_ORIG=day NIGHT_ORIG=night DAY_RUN=day_copy NIGHT_RUN=night_copy XPIN_ENFORCE=dummy PATCH_TSV=test.tsv
is_mounted(){ [ "$1" = media ]; }
umount(){ return %d; }
''' % int(fail)
        (root/'hook_disable_am').unlink(missing_ok=True)
        out=subprocess.run(['sh','-c',prefix+block],cwd=d,capture_output=True,text=True)
        assert (out.returncode!=0)==fail,out
        assert ('AM_NATIVE_RESTORED' in out.stdout)!=fail
        assert sub.exists() and (root/'hook_disable_am').exists()
        assert not (root/'hook_disable_am_send_lyrics').exists()
print('PASS simulated restore preserves preferences, reports mount failure')
