"""Verify actual archive contents, HTTP response, and offline installation with mock services."""
import hashlib,json,os,socket,subprocess,tarfile,tempfile
from pathlib import Path
v=Path('VERSION').read_text().strip()
def archive(label):
    return Path('dist',f'root-cockpit-{label}-{v}.tar.gz').resolve()
build=json.loads(Path('deploy/release.json').read_text())['build']
for label,variant in [('deploy','lite'),('full','full'),('tailscale-kit','tailscale-kit')]:
    with tempfile.TemporaryDirectory(dir='/tmp') as d:
        root=Path(d)
        with tarfile.open(archive(label)) as tf:
            tf.extractall(root,filter='data')
        tree=root/'deploy'
        m=json.loads((tree/'release.json').read_text())
        assert (m['build'],m['version'],m['variant'])==(build,v,variant)
        files={str(p.relative_to(tree)):p for p in tree.rglob('*') if p.is_file() and p.name!='release.json'}
        assert {k:hashlib.file_digest(p.open('rb'),'sha256').hexdigest() for k,p in files.items()}==m['files']
        assert {k:p.stat().st_mode&0o777 for k,p in files.items()}==m['modes']
        if variant!='tailscale-kit':
            subprocess.run(['node','tests/release-http.cjs',str(tree)],check=True)
        if variant!='lite':continue
        kit=tree/'tailscale-kit'
        script=(kit/'bin/install-kit.sh').read_text().replace('/home/tesla/tailscale-kit',str(kit))
        script=script.replace('/run/tailscale-kit/tailscale',str(root/'cli')).replace('space /run ','space "$dir" ')
        fake='flock(){ return 0; }\ntimeout(){ shift; "$@"; }\n'
        (kit/'bin/start-tailscaled.sh').write_text('exit 0\n')
        (root/'cli').write_text('#!/bin/sh\necho \'{"BackendState":"NeedsLogin"}\'\n')
        (root/'cli').chmod(0o755)
        (kit/'run').mkdir()
        def run(code):
            result=subprocess.run(['sh','-c',fake+code,'fixture','--offline',str(archive('tailscale-kit'))],capture_output=True,text=True)
            assert not (kit/'.install').exists()
            return result.returncode,(kit/'run/install.status').read_text().strip(),result.stderr
        rc,state,err=run(script.replace('space "$dir" 131072','fail full'))
        assert rc and state=='failed'
        rc,state,err=run(script)
        assert rc and state=='failed' and '套接字' in err,err
        with socket.socket(socket.AF_UNIX) as sock:
            sock.bind(str(kit/'run/tailscaled.sock'))
            rc,state,err=run(script)
            assert rc==0 and state=='login',(rc,state,err)
        print('PASS offline archive, disk pressure, missing readiness, pending login and cleanup')
print('PASS all three release manifests, versions, build IDs and permissions')
