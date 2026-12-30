from pathlib import Path
from tempfile import TemporaryDirectory
import subprocess,sys,json
source=Path('deploy/am-lossless/bridge/usb-http-handler.sh').read_text()
with TemporaryDirectory() as d:
    s=source.replace('/mnt/usb',d)
    if sys.platform=='darwin':s=s.replace('stat -c "%s"','stat -f "%z"')
    for url,file in [('__save_track/test.bin','test.bin'),('__lyric_cache/123.ttml','.lyrics_cache/123.ttml')]:
        def request(n,raw):
            req=('POST /'+url+' HTTP/1.1\r\nContent-Length: '+str(n)+'\r\n\r\n').encode()+raw
            r=subprocess.run(['/bin/sh','-c',s],input=req,capture_output=True,check=True,timeout=5)
            head,body=r.stdout.split(b'\r\n\r\n',1)
            assert int(head.split(b'Content-Length: ')[1])==len(body)
            return json.loads(body)['ok']
        assert request(4096,b'A'*4096)
        assert not request(4096,b'B'*1536)
        assert (Path(d)/'Music'/file).read_bytes()==b'A'*4096
        assert not request(0,b'')
        print(file,'complete / truncated / invalid length OK')
