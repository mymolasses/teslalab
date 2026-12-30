"""Simulate only the optional kit file-copy block. No vehicle processes are started."""
from pathlib import Path
import tempfile, subprocess, tarfile, hashlib, json, os
v=Path('VERSION').read_text().strip()
def archive(label):
    return Path(f'dist/root-cockpit-{label}-{v}.tar.gz')
with tempfile.TemporaryDirectory() as d:
    root=Path(d)
    target=root/'home/tesla/tailscale-kit'
    def stage():
        src=(root/'deploy/install-cockpit.sh').read_text()
        chunk=src[src.index('if [ -d "${SCRIPT_DIR}/tailscale-kit/bin"'):src.index('if [ -f /home/tesla/apply_feature_config.sh ]')]
        chunk=chunk.replace('/home/tesla/',str(root)+'/home/tesla/')
        subprocess.run(['sh','-ec',chunk],env=dict(os.environ,SCRIPT_DIR=str(root/'deploy')),check=True,stdout=subprocess.DEVNULL)
    def unpack(label):
        with tarfile.open(archive(label)) as f:
            f.extractall(root,filter='data')
        m=json.loads((root/'deploy/release.json').read_bytes())
        assert m['version']==v
        assert m['files']=={str(f.relative_to(root/'deploy')):hashlib.sha256(f.read_bytes()).hexdigest() for f in (root/'deploy').rglob('*') if f.is_file() and f.name!='release.json'}
    unpack('lite')
    stage()
    assert not target.exists()
    (target/'state').mkdir(parents=True)
    old=target/'state/tailscaled.state'
    old.write_text('existing-state')
    config=target/'config.env'
    config.write_text('existing-config')
    stage()
    assert old.read_text()=='existing-state' and config.read_text()=='existing-config'
    assert not (target/'bin').exists()
    (target/'bin').mkdir()
    for name in ['tailscale','tailscaled']:
        f=target/'bin'/name
        f.write_bytes(b'previous')
        f.chmod(0o755)
    (target/'bin/start-tailscaled.sh').write_text('old')
    stage()
    assert (target/'bin/manager.version').read_text().strip()==v
    assert (target/'bin/start-tailscaled.sh').read_bytes()==Path('deploy/tailscale-kit/bin/start-tailscaled.sh').read_bytes()
    assert all((target/'bin'/name).read_bytes()==b'previous' for name in ('tailscale','tailscaled'))
    unpack('tailscale-kit')
    stage()
    daemon=target/'bin/tailscaled'
    assert daemon.stat().st_mode & 0o111
    inode=daemon.stat().st_ino
    stage()
    assert inode==daemon.stat().st_ino
    assert old.read_text()=='existing-state' and config.read_text()=='existing-config'
print('PASS light install, preservation of existing state, optional kit merge, unchanged daemon not replaced')
