const assert=require('node:assert/strict'),vm=require('node:vm');
const src=require('fs').readFileSync('deploy/am-lossless/webapp/apple-lossless-ui.js','utf8');
let t=0,n=0,count=0,timer;
const c={window:{MusicKit:{}},navigator:{onLine:true},playingOwner:'AppleMusic',state:{currentSource:'musickit'},Date:{now:()=>t},
clearTimeout(){timer=null},setTimeout(f){timer=f},refreshStatus(){count++},refreshOfflineList(){},processDownloadQueue(){},pushBadgeToFirmware(){},isSpotifyPlayingSource(){return false}};
vm.runInNewContext(src.slice(src.indexOf('  var networkEpoch='),src.indexOf('  function boot()')),c);
const mk={nowPlayingItem:{id:1},play(){n++}};
function step(name){mk.playbackState=name;c.checkAppleStall(mk);t+=13000}
step('waiting');step('paused');step('loading');assert.equal(n,0);
c.navigator.onLine=false;c.networkChanged();step('loading');assert.equal(n,0);assert(!timer);
c.navigator.onLine=true;c.networkChanged();let stale=timer;c.networkChanged();stale();timer();assert.equal(count,1);
step('waiting');step('waiting');step('waiting');assert.equal(n,1);
mk.nowPlayingItem.id=2;step('loading');assert.equal(n,1);step('loading');assert.equal(n,2);
c.playingOwner='Bluetooth';step('waiting');step('waiting');assert.equal(n,2);
console.log('PASS network & retry');
