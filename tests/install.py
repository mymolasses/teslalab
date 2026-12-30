"""Exercise the staging block only with simulated mount calls."""
from pathlib import Path
from tempfile import TemporaryDirectory
import subprocess,os
script=Path('deploy/install-cockpit.sh').read_text()
block=script[script.index('stage=$(mktemp'):script.index('echo "  -> mounted')]
for failure in ['no','switch','copy']:
    with TemporaryDirectory() as d:
        root=Path(d)
        (root/'old').mkdir()
        (root/'old'/'original').write_text('old')
        (root/'web').mkdir()
        (root/'web'/'original').write_text('new')
        (root/'mounts').write_text('x '+d+'/web x')
        env=dict(os.environ,RUN_DIR=d,MERGED_DIR=d+'/old',WEBAPPS_TARGET=d+'/web',SCRIPT_DIR=str(Path('deploy').resolve()) if failure!='copy' else d,FAIL=failure)
        code='''set -e
umount() { :; }
mount() {
 if [ "$FAIL" = switch ] && [ ! -f "$RUN_DIR/retry" ]; then touch "$RUN_DIR/retry"; return 1; fi
 cat "$2/original" > "$RUN_DIR/result"
}
'''+block.replace('/proc/mounts',d+'/mounts')
        r=subprocess.run(['sh','-c',code],env=env,capture_output=True)
        assert (r.returncode==0)==(failure=='no'),r.stderr
        assert (root/'result').read_text()==('new' if failure=='no' else 'old'),r.stderr
        print('PASS stage simulation:',failure)
with TemporaryDirectory() as d:
    s=Path('deploy/update-media-ui.sh').read_text().replace('/home/tesla/',d+'/')
    web=Path(d)/'media-webapp'
    (web/'_am_wasm/flac').mkdir(parents=True)
    files=['apple-lossless-ui.js','_am_wasm/am-wasm-player.js','_am_wasm/flac/transcode-worker.js']
    for f in files:(web/f).write_text('original')
    html='<script src="/apple-lossless-ui.js?v=patch112"></script>'
    (web/'index.html').write_text(html)
    def sync(mode):return subprocess.run(['sh','-c',s,'deploy/update-media-ui.sh',mode],capture_output=True)
    assert sync('--apply').returncode!=0
    (Path(d)/'am-lossless').mkdir()
    (Path(d)/'am-lossless/usb-http-handler.sh').write_text('__track_part/')
    r=sync('--apply')
    assert r.returncode==0,r.stderr
    assert ('tl-'+Path('VERSION').read_text().strip()) in (web/'index.html').read_text()
    for f in files:assert (web/f).read_bytes()==(Path('deploy/am-lossless/webapp')/f).read_bytes()
    assert sync('--apply').returncode!=0
    assert sync('--restore').returncode==0
    assert (web/'index.html').read_text()==html
    for f in files:assert (web/f).read_text()=='original'
    print('PASS media apply, backup protection, restore')
