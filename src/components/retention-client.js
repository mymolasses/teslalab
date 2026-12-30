  function rememberLocal(url) {
    var name=usbName(url), now=Date.now();
    if(!name || (lastPlayFile===name && now-lastPlayAt<60000))return;
    lastPlayFile=name;lastPlayAt=now;
    retentionRequest({played:name}).then(function(d){if(!d.ok)throw Error();}).catch(function(){
      if(lastPlayFile===name)lastPlayAt=now-50000;
    });
  }
  function protectLocalTracks(){
    // The USB handler already gives the last heartbeat a five-minute grace period.
    var active=Object.keys(decks).map(function(k){
      var d=decks[k];
      if(!d || d.ended || d.paused || d.error || (k!==state.activeDeck && !state.crossfading))return '';
      return usbName(d.currentSrc||d.src);
    }).filter(Boolean);
    if(state.currentSource==="offline-atmos" && window.__AM_JOC_PLAYER__ && window.__AM_JOC_PLAYER__.isPlaying()){
      active.push(usbName(atmosLocalUrl));
    }
    if(active.length)retentionRequest({active:active}).catch(function(){});
  }
