"""Run the packaged shell controller against three isolated file trees."""
from pathlib import Path
from tempfile import TemporaryDirectory
from subprocess import run
import json,hashlib,shutil
script=Path('deploy/tl-service').read_text()
script=script.replace('home=/home/tesla','home=$PWD').replace('run=/run/cockpit','run=$PWD/run').replace('live=/run/gemini-proxy/','live=$PWD/voice/')
script=script.replace('exec 8>',"""flock(){ :; }
curl(){ echo '{"active":0,"waiting":0}'; }
sha256sum(){ shasum -a 256 "$1"; }
exec 8>""")
script=script[:script.index('parked(){')]+"""parked(){ return 0; }
pid_of(){ echo 91; }
version(){ echo '3.3.2'; }
"""+script[script.index('swap(){'):]
script=script[:script.index('activate(){')]+"""activate(){ [ "$2" = "3.3.2" ] || [ ! -f fail ]; }
"""+script[script.index('old=$(pid_of)'):]
for name,f,runtime in [('console','root-cockpit.mjs','run/root-cockpit.mjs'),('music','am-lossless/bridge/am-lossless-bridge.mjs','am-lossless/am-lossless-bridge.mjs'),('gemini','gemini-proxy/gemini-proxy','voice/gemini-proxy')]:
    with TemporaryDirectory() as tmp:
        d=Path(tmp)
        (d/'run').mkdir()
        (d/'control').write_text(script)
        base=d/'root-cockpit'
        base.mkdir()
        (d/runtime).parent.mkdir(exist_ok=True)
        files=[d/runtime,base/f]+([base/'index.html'] if name=='console' else [])
        for p in files:
            p.parent.mkdir(exist_ok=True,parents=True)
            p.write_text('previous')
        (base/'release.json').write_text('{"version":"3.3.2","gemini_proxy":"3.3.2","files":{},"modes":{}}')
        (d/'fail').touch()
        cmd=['sh','control','upgrade',name,str(Path('deploy').resolve())]
        assert run(cmd,cwd=d).returncode!=0
        assert all(p.read_text()=='previous' for p in files)
        assert json.loads((base/'release.json').read_text())['version']=='3.3.2'
        (d/'fail').unlink()
        run(cmd,cwd=d,check=True)
        assert (d/runtime).read_bytes()==(base/f).read_bytes()==Path('deploy',f).read_bytes()
        m=json.loads((base/'release.json').read_text())
        assert m['components'][name]==Path('VERSION').read_text().strip()
        assert set(m['files'])==({f,'index.html'} if name=='console' else {f})
print('PASS independent updates and health failure rollback for all applications')
