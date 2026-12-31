"""Read-only compatibility checks for a locally extracted firmware tree."""
import hashlib, sys
from pathlib import Path
root = Path(sys.argv[1])
def contains(rel, *terms):
    data = (root / rel).read_bytes()
    for term in terms:
        if term.encode() not in data:
            raise ValueError(f'{rel} missing {term}')
    print('OK', rel)
model = 'opt/sensory/models/model.snsr'
contains(model, 'hey_grok', 'phrasespot')
assert hashlib.sha256((root / model).read_bytes()).hexdigest() == 'e4212f20e6f6f9d8b6d93e06137ca31f95ae5841048ba9cc1fbdf0d6510670b0'
contains('usr/bin/wake-word', '7.7.0','->audio-pcm','^result','/opt/sensory/models/model.snsr')
contains('usr/lib/libSnsrJNI.so', 'snsrNewIncludeOSS','snsrLoad','snsrPush','snsrRequire','snsrSetHandler','snsrCallback','snsrStreamFromFileName','snsrRelease')
contains('usr/bin/pw-cat','--target','--channels','--format','--rate')
contains('etc/pipewire/pipewire.conf.d/tesla-pipewire.conf','speechrec')
contains('usr/bin/car-assist', 'GrokModeEngaged','updateGrokResponse','/CarAssist','handleChatAction','micSessionStarted')
contains('usr/tesla/UI/lib/libQtCarGUI.so.1.0.0','GrokModeEngaged(QString)','grokResponseUpdated(QString,int,QString)')
for name in ['libdl.so.2','libc.so.6','libpthread.so.0']:
    assert (root/'lib'/name).is_file(),name
print('PASS firmware assets and service names only', (root/'etc/customer-version').read_text().strip())
