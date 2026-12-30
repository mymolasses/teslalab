from pathlib import Path
import subprocess,tempfile
s=Path('deploy/scripts/patch_am_native.sh').read_text()
block=s[s.index('card_tmp='):s.index('if is_mounted "$UIML_CARD_ORIG"')]
with tempfile.TemporaryDirectory() as d:
    for w in (72,80,117):
        subprocess.run(['sh','-ec',f'BUNDLE_DIR=deploy/am-lossless; UIML_CARD_RUN="{d}/test"; card_width={w}; '+block],check=True)
print('PASS card widths')
