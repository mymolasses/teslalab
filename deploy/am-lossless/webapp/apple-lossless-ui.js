/*
 * apple-lossless-ui.js — Tesla Apple Music 原生风格无损增强 / 顶部设置 TAB / U盘离线 / AutoMix
 * 严格遵循车机 /styles/colors.css、/styles/fonts.css、Tabs-0cf59a27.css 原生视觉规范，
 * 自动适配车机 .day / .night / .darkday 主题。
 */
(function () {
  "use strict";
  if (window.__AM_LOSSLESS_UI_LOADED__) return;
  window.__AM_LOSSLESS_UI_LOADED__ = true;
  window.__TESLALAB_MEDIA_VERSION__ = "tl-3.5.1";

  // 修复国行车机 Spotify API 请求携带 country=CN 导致首页 /views/personalized-recommendations 报 400
  (function patchSpotifyCountry() {
    function rewriteSpotifyUrl(u) {
      if (typeof u !== "string" || u.indexOf("api.spotify.com/") === -1) return u;
      return u
        .replace(/([?&])country=CN(?=&|$)/gi, "$1country=US")
        .replace(/([?&])market=CN(?=&|$)/gi, "$1market=from_token");
    }
    try {
      if (typeof window.fetch === "function") {
        var origFetch = window.fetch.bind(window);
        window.fetch = function (input, init) {
          if (typeof input === "string") {
            input = rewriteSpotifyUrl(input);
          } else if (input && typeof input.url === "string" && input.url.indexOf("api.spotify.com/") !== -1) {
            var nextUrl = rewriteSpotifyUrl(input.url);
            if (nextUrl !== input.url) {
              input = new Request(nextUrl, input);
            }
          }
          return origFetch(input, init);
        };
      }
    } catch (_e) {}
    try {
      if (window.XMLHttpRequest && XMLHttpRequest.prototype && XMLHttpRequest.prototype.open) {
        var origOpen = XMLHttpRequest.prototype.open;
        XMLHttpRequest.prototype.open = function (method, url) {
          if (typeof url === "string") arguments[1] = rewriteSpotifyUrl(url);
          return origOpen.apply(this, arguments);
        };
      }
    } catch (_e) {}
  })();

  var BRIDGE = localStorage.getItem("am_bridge_url") || "http://127.0.0.1:18765";
  var LS_KEY = "am_lossless_settings_v1";
  var LS_DL_KEY = "am_download_history_v1";
  var LS_FLOAT_POS_KEY = "am_float_bar_pos_v1";
  var LS_LYR_META_KEY = "am_lyric_meta_v1";

  function loadLyricMetaMap() {
    try {
      var raw = localStorage.getItem(LS_LYR_META_KEY);
      var obj = raw ? JSON.parse(raw) : null;
      return (obj && typeof obj === "object") ? obj : {};
    } catch (_e) {
      return {};
    }
  }

  function rememberLyricMeta(key, track) {
    if (!key || !track || (!track.title && !track.artist)) return;
    try {
      var map = loadLyricMetaMap();
      map[String(key)] = { title: track.title || "", artist: track.artist || "" };
      localStorage.setItem(LS_LYR_META_KEY, JSON.stringify(map));
    } catch (_e) {}
  }

  function resolveLyricDisplayMeta(fileName) {
    var key = String(fileName || "").replace(/\.ttml$/i, "");
    var map = loadLyricMetaMap();
    if (map[key] && (map[key].title || map[key].artist)) return map[key];
    var hist = state.downloadHistory || [];
    for (var i = 0; i < hist.length; i++) {
      if (hist[i] && String(hist[i].adamId || "") === key && (hist[i].title || hist[i].artist)) {
        return { title: hist[i].title || "", artist: hist[i].artist || "" };
      }
    }
    var offs = state.offlineTracks || [];
    for (var j = 0; j < offs.length; j++) {
      if (offs[j] && String(offs[j].adamId || "") === key && (offs[j].title || offs[j].artist)) {
        return { title: offs[j].title || "", artist: offs[j].artist || "" };
      }
    }
    if (state.currentTrack && lyricCacheKey(state.currentTrack) === key) {
      return { title: state.currentTrack.title || "", artist: state.currentTrack.artist || "" };
    }
    return null;
  }

  var WRAPPER_PRESETS = [
    { id: "wol", label: "wm.wol.moe (多区)", url: "https://wm.wol.moe" },
    { id: "littlepond", label: "wrapper.example.invalid", url: "https://wrapper.example.invalid" },
    { id: "custom", label: "自定义", url: "" },
  ];

  var DEFAULT_SETTINGS = {
    enabled: true,
    qualityMode: "auto",       // auto | alac | flac | musickit
    maxSampleRate: 192000,     // 192000 | 96000 | 48000 | 44100
    wrapperUrl: "https://wm.wol.moe",
    wrapperToken: "",
    wrapperRegion: "in",       // in | us | cn | jp | gb | sg | auto
    proxyUrl: "",
    preferOffline: true,
    onlineTakeover: false,     // 默认关闭在线实时流接管，稳播原生 AAC + 后台自动下载离线无损/杜比
    preferDolby: false,
    autoDownloadOnPlay: true,
    switchAfterDownload: false, // 默认下载完不打断当前曲目（0 顿挫，下次播放直接走 U 盘）
    usbMountPath: "/mnt/usb",
    downloadDir: "/mnt/usb/Music",
    downloadFormat: "flac",    // flac | alac
    lyricsEnabled: true,
    lyricsShowTranslation: true,
    lyricsPushFirmware: true,
    nativeAudioBadge: true,
    lyricsUseLrclib: true,
    lyricsActiveSize: 68,
    showFloatingTab: true,
  };

  function loadDownloadHistory() {
    try {
      var raw = localStorage.getItem(LS_DL_KEY);
      if (!raw) return [];
      var arr = JSON.parse(raw);
      if (!Array.isArray(arr)) return [];
      // 浏览器重启后，未完成的下载任务标记为已中断，方便用户一键重试
      return arr.map(function (it) {
        if(it && it.status==="failed" && /未包含 ALAC 无损音轨/.test(it.statusText || ""))return Object.assign({},it,{status:"skipped",noAlac:true});
        if (it && (it.status === "downloading" || it.status === "queued")) {
          return Object.assign({}, it, { status: "interrupted", statusText: "重启中断（可重试）" });
        }
        return it;
      });
    } catch (_e) {
      return [];
    }
  }

  function saveDownloadHistory(list) {
    try {
      localStorage.setItem(LS_DL_KEY, JSON.stringify((list || []).slice(0, 120)));
    } catch (_e) {}
  }

  function loadLocalSettings() {
    try {
      var raw = localStorage.getItem(LS_KEY);
      if (!raw) return Object.assign({}, DEFAULT_SETTINGS);
      var parsed = Object.assign({}, DEFAULT_SETTINGS, JSON.parse(raw));
      parsed.preferDolby = false;
      var isPresetNode = parsed.wrapperUrl === "https://wm.wol.moe" || parsed.wrapperUrl === "https://wrapper.example.invalid";
      if (!parsed.wrapperToken && isPresetNode) parsed.wrapperToken = DEFAULT_SETTINGS.wrapperToken;
      if (!parsed.wrapperRegion) parsed.wrapperRegion = DEFAULT_SETTINGS.wrapperRegion;
      return parsed;
    } catch (_e) {
      return Object.assign({}, DEFAULT_SETTINGS);
    }
  }

  function saveLocalSettings(s) {
    try {
      localStorage.setItem(LS_KEY, JSON.stringify(s));
    } catch (_e) {}
  }

  var state = {
    settings: loadLocalSettings(),
    status: null,
    offlineTracks: [],
    offlineLyrics: [],
    downloadHistory: loadDownloadHistory(),
    dlFilter: "all",          // active | done | all
    dlKind: "song",           // song | lyric
    wrapperPingResults: {},   // { [url]: { ok, latencyMs, regions, error, testing } }
    wrapperTesting: false,
    downloads: [],
    panelOpen: false,
    lyricsOpen: false,
    activeSection: "quality", // quality | lyrics | usb | downloads | wrapper | diag
    currentTrack: null,       // { adamId, title, artist, album }
    currentSource: "musickit",
    currentMatched: null,
    audioMeta: null,          // { codec, bitrateKbps, sampleRate, bitDepth, channels, sizeBytes, region }
    lyricsLines: [],          // [{ startSec, endSec, text, trans, words }]
    lyricsSource: "",         // "U 盘离线 TTML" | "wrapper-lite TTML" | ""
    lyricsActiveIdx: -1,
    lyricsLoading: false,
    lastReason: "",
    activeDeck: "a",
    crossfading: false,
    canPlayALAC: false,
    canPlayFLAC: false,
    mkHooked: false,
  };

  (function detectCodecs() {
    var probe = document.createElement("audio");
    state.canPlayALAC = Boolean(
      probe.canPlayType('audio/mp4; codecs="alac"') ||
      probe.canPlayType("audio/x-m4a") === "probably"
    );
    state.canPlayFLAC = Boolean(
      probe.canPlayType("audio/flac") ||
      probe.canPlayType('audio/mp4; codecs="flac"')
    );
  })();

  function resolveStreamUrl(u) {
    if (!u) return "";
    if (/^https?:\/\//i.test(u)) return u;
    if (u.indexOf("/_usb_music/") === 0) return u;
    return BRIDGE + u;
  }

  // Playback may continue on detail pages. Button ownership is separate from playback.
  function mediaPath() {
    return location.pathname.replace(/\/+$/, "").replace(/\.html$/, "");
  }
  function isAppleRoute() { return /^\/apple(?:\/|$)/.test(mediaPath()); }
  function isSpotifyRoute() { return /^\/spotify(?:\/|$)/.test(mediaPath()); }

  // Tabs-48ccb620 omits .container-nav in the native vehicle browser.
  var nativeVehicle = navigator.userAgent.includes("Tesla") && !navigator.userAgent.includes("TeslaMusic/TEST");
  var firmwareSource = null, boundSource = false, binding = false;
  var lastOwner = "";
  function bindVehicleSource() {
    if (!nativeVehicle || boundSource || binding) return;
    var bundle = "/_app/immutable/chunks/app-9bf1e40f.js";
    if (!performance.getEntriesByName(location.origin + bundle).length &&
        !document.querySelector('script[src*="start-0a7d6c7d.js"]')) return;
    binding = true;
    import(bundle).then(function (app) {
      if (!app.ga || typeof app.ga.getFirmwareBrowsingSource !== "function") return;
      firmwareSource = app.ga;
      spotifyRegistry=app.aV;
      if (app.Z && app.Z.subscribe) app.Z.subscribe(function(src) {
        storeSource = src || "";
        syncPlayingOwner();
      });
      boundSource = true;
      if (app._ && app._.subscribe) app._.subscribe(updateVisibility);
      updateVisibility();
    }).catch(function () { /* Unknown firmware: leave buttons hidden. */ });
  }

  function headerOwner() {
    var path = mediaPath();
    // Keep artist, playlist, album and shelf routes. Exclude non-content screens.
    if (/^\/(?:apple|spotify)\/(?:login|account|tc|auth|logout|settings)(?:\/|$)/.test(path)) return "";
    var apple = /^\/apple(\/|$)/.test(path);
    var spotify = /^\/spotify(\/|$)/.test(path);
    // Native queue overlays can also keep the previous tab URL.
    var queue = /^\/(?:apple\/|spotify\/)?(?:now_playing|queue|playlist)(\/|$)/.test(path);
    if (!apple && !spotify && !queue) return "";
    var owner;
    if (nativeVehicle) {
      if (!firmwareSource) return "";
      owner = firmwareSource.getFirmwareBrowsingSource();
      if (owner === undefined && !queue && firmwareSource.getBrowsingSource)
        owner = firmwareSource.getBrowsingSource();
    } else {
      var nav = document.querySelector(".container-nav");
      if (!nav || !nav.getClientRects().length || getComputedStyle(nav).visibility !== "visible") return "";
      var icon = nav.querySelector(".source-icon img");
      var match = icon && /\/images\/sources\/(AppleMusic|Spotify)\.png$/.exec(icon.src);
      owner = match && match[1];
    }
    if (owner !== "AppleMusic" && owner !== "Spotify") return "";
    if (!queue && owner !== (apple ? "AppleMusic" : "Spotify")) return "";
    return owner;
  }

  function parseTimeStr(txt) {
    var m = String(txt || "").trim().match(/^(\d+):(\d{1,2})$/);
    if (!m) return -1;
    return parseInt(m[1], 10) * 60 + parseInt(m[2], 10);
  }

  var latestSpotifyTrack = null;
  var lastActiveSource = "";
  var wsNowPlayingHooked = false;

  function readSpotifyTrackFromDom() {
    if (latestSpotifyTrack && latestSpotifyTrack.title) {
      return latestSpotifyTrack;
    }
    try {
      var titleEl =
        document.querySelector('[data-testid="context-item-info-title"]') ||
        document.querySelector('[data-testid="nowplaying-track-link"]') ||
        document.querySelector(".now-playing .title") ||
        document.querySelector(".mini-player .title");
      var artistEl =
        document.querySelector('[data-testid="context-item-info-subtitles"]') ||
        document.querySelector('[data-testid="context-item-info-artist"]') ||
        document.querySelector(".now-playing .subtitle") ||
        document.querySelector(".now-playing .artist") ||
        document.querySelector(".mini-player .subtitle");
      var title = titleEl ? String(titleEl.textContent || "").trim() : "";
      var artist = artistEl ? String(artistEl.textContent || "").trim() : "";
      if (!title && navigator.mediaSession && navigator.mediaSession.metadata) {
        var md = navigator.mediaSession.metadata;
        title = String(md.title || "").trim();
        artist = String(md.artist || "").trim();
      }
      if (!title) {
        var dt = String(document.title || "").trim();
        if (dt && dt.indexOf("•") !== -1) {
          var parts = dt.split("•");
          title = (parts[0] || "").trim();
          artist = (parts[1] || "").trim();
        }
      }
      if (!title) return null;
      return {
        adamId: "",
        source: "Spotify",
        title: title,
        artist: artist,
        album: "",
      };
    } catch (_e) {
      return null;
    }
  }

  var storeSource = "", playingOwner = "";
  var spotifyPending = false, stallSeconds = 0, stallPosition = -1;
  function firmwareOwner() {
    try {
      return firmwareSource && firmwareSource.getFirmwarePlayingSource &&
        firmwareSource.getFirmwarePlayingSource();
    } catch (_) { return null; }
  }
  function syncPlayingOwner(hint) {
    var fw = firmwareOwner();
    // Native Bluetooth has no WebApp metadata and can leave the last track in the store.
    var owner = nativeVehicle && firmwareSource ? (fw || "None") :
      (fw || hint || storeSource || playingOwner);
    if (!owner || owner === playingOwner) return;
    var previous=playingOwner;
    playingOwner=owner;
    ++lyricsReqSeq;
    if(previous==="Spotify" && owner!=="Spotify") cachedSpotifyMetadata=null;
    appleStall=null; appleRetryTrack=null;
    if (previous || (lastActiveSource && lastActiveSource!==owner) ||
        (owner!=="AppleMusic" && owner!=="Spotify")) {
      ++playReqSeq; ++spotifyTrackChangeSeq;
      spotifyLosslessActive=false; spotifyPending=false; 
      latestSpotifyTrack=null; lastSpotifyTrackKey=""; latestSpotifyPlaying=null;
      lastMetadataKey=""; latestSpotifyProgressSec=0; latestSpotifyDurationSec=0;
      stopLosslessDecks(); setSpotifyAudioMuted(false);
      state.currentSource="musickit"; state.currentMatched=null;
      state.currentTrack=null; state.lyricsLines=[]; state.audioMeta=null;
    }
    lastActiveSource=owner;
    pushBadgeToFirmware(true);
    if(owner==="Spotify" && cachedSpotifyMetadata) consumeSpotifyMetadata(cachedSpotifyMetadata);
  }
  function releaseSpotify(reason) {
    ++playReqSeq;
     spotifyPending=false; spotifyLosslessActive=false;
    stopLosslessDecks(); setSpotifyAudioMuted(false);
    state.currentSource="musickit"; state.currentMatched=null;
    resetSmoothClock();stallSeconds=0;
    console.info("[AM_LOSSLESS] SPOTIFY_RETURN "+reason);
    state.lastReason=reason; updateBadge();
  }
  var spotifyLosslessActive = false;
  var spotifyTrackChangeSeq = 0;
  // On Tesla the playbackStore deliberately skips time/duration. Use the live Shaka element.
  var spotifyRegistry=null, spotifyMuted=new Set();
  function spotifyMedia() {
    try {
      var player=spotifyRegistry && spotifyRegistry.Spotify && spotifyRegistry.Spotify();
      var el=player && (typeof player.media==="function" ? player.media() :
        player.player && player.player.getMediaElement && player.player.getMediaElement());
      if(el && el!==decks.a && el!==decks.b)return el;
    }catch(_){}
    return null;
  }
  function muteSpotifyElement(el){
    if(!el || el===decks.a || el===decks.b)return;
    rememberMedia(el);spotifyMuted.add(el);el.muted=true;
  }
  var trackedForeignAudios = [];

  function registerForeignAudio(el) {
    if (!el || (el.tagName !== "AUDIO" && el.tagName !== "VIDEO")) return;
    if (el.id === "am-lossless-deck-a" || el.id === "am-lossless-deck-b") return;
    if (trackedForeignAudios.indexOf(el) === -1) {
      trackedForeignAudios.push(el);
      if (trackedForeignAudios.length > 16) trackedForeignAudios.shift();
      if (!el.__amSyncBound) {
        el.__amSyncBound = true;
        function nativeEvent(ev){
          if(!isSpotifyPlayingSource())return;
          var live=spotifyMedia();
          if(live ? live!==el : getSpotifyAudioEls().indexOf(el)<0)return;
          if(ev.type==="seeked"){
            resetSmoothClock();stallSeconds=0;stallPosition=-1;
            if(spotifyLosslessActive && Number.isFinite(el.currentTime))syncLocalPlayerSeek(el.currentTime);
          }
          if(spotifyLosslessActive)syncSpotifyLosslessState();
        }
        ["seeked","playing","pause"].forEach(function(k){el.addEventListener(k,nativeEvent);});
      }
    }
    if (spotifyLosslessActive && isSpotifyPlayingSource() && getSpotifyAudioEls().indexOf(el)>=0) muteSpotifyElement(el);
  }

  (function installAudioTrackerHooks() {
    try {
      var origPlay = HTMLMediaElement.prototype.play;
      if (origPlay && !origPlay.__amTracked) {
        HTMLMediaElement.prototype.play = function () {
          registerForeignAudio(this);
          return origPlay.apply(this, arguments);
        };
        HTMLMediaElement.prototype.play.__amTracked = true;
      }
      var origLoad = HTMLMediaElement.prototype.load;
      if (origLoad && !origLoad.__amTracked) {
        HTMLMediaElement.prototype.load = function () {
          registerForeignAudio(this);
          return origLoad.apply(this, arguments);
        };
        HTMLMediaElement.prototype.load.__amTracked = true;
      }
      var origCreate = document.createElement;
      if (origCreate && !origCreate.__amTracked) {
        document.createElement = function (tag) {
          var el = origCreate.apply(this, arguments);
          if (tag && /^(audio|video)$/i.test(String(tag))) {
            setTimeout(function () { registerForeignAudio(el); }, 0);
          }
          return el;
        };
        document.createElement.__amTracked = true;
      }
    } catch (_e) {}
  })();

  function getSpotifyAudioEls() {
    var live=spotifyMedia();
    if(live)return [live];
    var out = [];
    var mk = null;
    try { mk = window.MusicKit && window.MusicKit.getInstance && window.MusicKit.getInstance(); } catch (_e) {}
    function addIfSpotify(el) {
      if (!el || (el.tagName !== "AUDIO" && el.tagName !== "VIDEO")) return;
      if (el.id === "am-lossless-deck-a" || el.id === "am-lossless-deck-b") return;
      if (isMusicKitAudioEl(el, mk)) return;
      if (out.indexOf(el) === -1) out.push(el);
    }
    try {
      var els = document.querySelectorAll("audio, video");
      for (var i = 0; i < els.length; i++) addIfSpotify(els[i]);
      for (var j = 0; j < trackedForeignAudios.length; j++) addIfSpotify(trackedForeignAudios[j]);
    } catch (_e) {}
    return out;
  }

  function setSpotifyAudioMuted(muted) {
    if(!muted){spotifyMuted.forEach(restoreMedia);spotifyMuted.clear();return;}
    var els=getSpotifyAudioEls();
    spotifyMuted.forEach(function(el){
      if(els.indexOf(el)<0){restoreMedia(el);spotifyMuted.delete(el);}
    });
    els.forEach(muteSpotifyElement);
  }

  function playSpotifyOfflineLossless(tr, hit, startSec) {
    if (!tr || !hit || !hit.streamUrl) return;
    if (!state.settings.enabled || !state.settings.preferOffline || state.settings.qualityMode === "musickit") return;
    if (spotifyPending || spotifyLosslessActive || !isSpotifyPlayingSource() || state.currentTrack!==tr) return;
    spotifyPending=true;
    var reqSeq = ++playReqSeq;
    var url = resolveStreamUrl(hit.streamUrl);
    var isAtmos = isAtmosFile(hit);
    var tag = isAtmos ? "offline-atmos" : (String(hit.format).toLowerCase() === "flac" ? "offline-flac" : "offline-alac");
    var seekPos = (isFinite(startSec) && startSec > 0.3) ? startSec : 0;
    stopLosslessDecks();
    trackStartedAt = Date.now();
    stallSeconds=0; stallPosition=-1;
    state.lastReason="正在准备 Spotify 高音质音轨";
    if (isAtmos) {
      if(isSpotifyExplicitlyPaused()){releaseSpotify("已暂停");return;}
      playOfflineAtmosTrack(url, hit, { reqSeq: reqSeq, startSec: seekPos, fadeInMs: 80 }).then(function (t) {
        if (t === "superseded" || reqSeq !== playReqSeq || !isSpotifyPlayingSource()) return;
        spotifyPending=false; spotifyLosslessActive = true; state.currentMatched=hit;
        setSpotifyAudioMuted(true);
        state.currentSource = t;
        try { console.log("[AM_LOSSLESS] SPOTIFY_OFFLINE_PLAY source=" + t + " title=" + (tr.title || "") + " start=" + seekPos.toFixed(1)); } catch (_e) {}
        updateBadge();
        if (state.panelOpen) renderPanel();
      }).catch(function () {
        if (reqSeq !== playReqSeq) return;
        releaseSpotify("本地播放失败，已恢复 Spotify");
      });
      return;
    }
    ensureDecks();
    var d = decks[state.activeDeck];
    d.muted = true;
    d.volume = 0;
    var start=Date.now(),deadline=start+1500;
    function current(){
      return reqSeq===playReqSeq && isSpotifyPlayingSource() && tr===state.currentTrack;
    }
    function align(){
      if(!current())return;
      if(Date.now()>=deadline || d.error || d.ended){releaseSpotify("本地音轨未及时就绪");return;}
      var live=spotifyMedia();
      if(!live){
        var candidates=getSpotifyAudioEls().filter(function(el){return !el.paused && !el.ended && el.readyState>=2;});
        if(candidates.length===1)live=candidates[0];
      }
      // The old element can still report the previous track's position at metadata change.
      if(!live || live.paused || live.ended || live.seeking || live.readyState<2 ||
         !Number.isFinite(live.currentTime) || live.currentTime>1.6 ||
         d.seeking || d.paused || d.readyState<3 || !Number.isFinite(d.currentTime)){
        setTimeout(align,25);return;
      }
      if(Number.isFinite(live.duration) && Number.isFinite(d.duration) &&
         live.duration>5 && d.duration>5 && Math.abs(live.duration-d.duration)>4){
        releaseSpotify("本地版本时长不一致");return;
      }
      if(Math.abs(d.currentTime-live.currentTime)>0.09){
        if(seeks>=2){releaseSpotify("本地音轨未能对齐");return;}
        seeks++;
        try{d.currentTime=live.currentTime+0.025;}catch(_){releaseSpotify("本地定位失败");return;}
        setTimeout(align,30);return;
      }
      // Keep the decoder muted until both clocks have advanced.
      if(!sample || sample.el!==live || sample.at>Date.now()-20){
        if(!sample || sample.el!==live)sample={el:live,n:live.currentTime,d:d.currentTime,at:Date.now()};
        setTimeout(align,25);return;
      }
      if(live.currentTime<=sample.n || d.currentTime<=sample.d){setTimeout(align,25);return;}
      var initialVolume=live.volume;
      if(live.muted || !(initialVolume>0)){releaseSpotify("原声已静音");return;}
      rememberMedia(live);spotifyMuted.add(live);
      var fadeStart=Date.now();
      d.muted=false;
      function fade(){
        if(!current())return;
        var source=spotifyMedia();
        if((source && source!==live) || live.paused || live.seeking || live.ended ||
           d.error || d.ended || d.paused || d.seeking || d.readyState<3 || Math.abs(d.currentTime-live.currentTime)>0.18){
          releaseSpotify("切换中止");return;
        }
        var k=Math.min(1,Math.max(0,(Date.now()-fadeStart)/90));
        try{
          live.volume=initialVolume*(1-k);
          d.volume=initialVolume*k;
          if(k<1){setTimeout(fade,12);return;}
          live.muted=true;live.volume=initialVolume;
        }catch(_){releaseSpotify("音量切换失败");return;}
        spotifyPending=false;spotifyLosslessActive=true;state.currentMatched=hit;
        state.currentSource=tag;stallSeconds=0;stallPosition=-1;resetSmoothClock();
        updateBadge();
        console.info("[AM_LOSSLESS] SPOTIFY_OFFLINE_PLAY source="+tag+" readyMs="+(Date.now()-start));
        probeOfflineFlacMeta(url,hit.sizeBytes||0,d);
        if(state.panelOpen)renderPanel();
      }
      fade();
    }
    var sample=null,seeks=0;
    tryPlayUrlFast(d,url,tag,1500,true).then(align).catch(function(){
      if(current())releaseSpotify("本地播放失败");
    });
  }

  var ARTIST_ALIAS_GROUPS = [
    ["宇多田光", "宇多田ヒカル", "hikaru utada", "utada hikaru", "utada"],
    ["米津玄师", "米津玄師", "kenshi yonezu", "yonezu kenshi"],
    ["鱼韵", "魚韻", "サカナクション", "sakanaction"],
    ["椎名林檎", "sheena ringo", "ringo sheena"],
    ["藤井风", "藤井風", "fujii kaze", "kaze fujii"],
    ["爱缪", "愛繆", "あいみょん", "aimyon"],
    ["夜游", "yoasobi"],
  ];
  var ARTIST_ALIAS_MAP = {};
  var ARTIST_SEARCH_ALIASES = {};
  (function buildArtistAliasMap() {
    for (var i = 0; i < ARTIST_ALIAS_GROUPS.length; i++) {
      var g = ARTIST_ALIAS_GROUPS[i];
      var canon = "alias_grp_" + i;
      for (var j = 0; j < g.length; j++) {
        var nk = normalizeText(g[j]);
        if (nk) {
          ARTIST_ALIAS_MAP[nk] = canon;
          ARTIST_SEARCH_ALIASES[nk] = g;
        }
      }
    }
  })();

  function splitArtistTokens(s) {
    if (!s) return [];
    var parts = String(s).split(/\s*(?:,|&|、|\/|×|feat\.?|ft\.?|with)\s*/i);
    var out = [];
    for (var i = 0; i < parts.length; i++) {
      var nk = normalizeText(parts[i]);
      if (!nk) continue;
      var c = ARTIST_ALIAS_MAP[nk] || nk;
      if (out.indexOf(c) === -1) out.push(c);
    }
    out.sort();
    return out;
  }

  function artistsMatch(a, b) {
    var na = normalizeText(a), nb = normalizeText(b);
    if (!na || !nb) return false;
    if (na === nb) return true;
    var ca = ARTIST_ALIAS_MAP[na], cb = ARTIST_ALIAS_MAP[nb];
    if (ca && cb && ca === cb) return true;
    var ta = splitArtistTokens(a), tb = splitArtistTokens(b);
    if (ta.length && ta.length === tb.length) {
      var allEq = true;
      for (var i = 0; i < ta.length; i++) {
        if (ta[i] !== tb[i]) { allEq = false; break; }
      }
      if (allEq) return true;
    }
    // 兼容 Spotify 多歌手 "Doja Cat, SZA" vs 文件 "Doja Cat - Kiss Me More (feat. SZA).flac"
    if (ta.length && tb.length && (ta.length === 1 || tb.length === 1)) {
      var single = ta.length === 1 ? ta[0] : tb[0];
      var multi = ta.length === 1 ? tb : ta;
      if (multi.indexOf(single) !== -1) return true;
    }
    return false;
  }

  function stripTitleEdition(s) {
    return normalizeText(
      String(s || "")
        .replace(/\s*[\(\[（【][^()\[\]（）【】]*(?:remaster(?:ed)?|anniversary|deluxe|version|ver\.?|edit|mix|single|album|live|mono|stereo|\d{4})[^()\[\]（）【】]*[\)\]）】]/gi, "")
    );
  }

  function titlesMatch(a, b) {
    var na = normalizeText(a), nb = normalizeText(b);
    if (!na || !nb) return false;
    if (na === nb) return true;
    var sa = stripTitleEdition(a), sb = stripTitleEdition(b);
    return !!(sa && sb && sa === sb);
  }

  var spotifyCatalogCache = {};
  // Only receiveTrack may choose the source. Refreshes only prepare the next song.
  function spotifyStartHit(tr,tracks){
    var cached=spotifyCatalogCache[lastSpotifyTrackKey];
    if(cached)tr.catalogMatch=cached;
    if(!state.settings.enabled || !state.settings.preferOffline || state.settings.qualityMode==="musickit")return null;
    return spotifyMatch(tracks,tr);
  }

  function unavailableAlac(t){
    return (state.downloadHistory||[]).some(function(x){
      if(!x || !(x.noAlac || /未包含 ALAC 无损音轨/.test(x.statusText||"")))return false;
      if(t.adamId && x.adamId)return String(t.adamId)===String(x.adamId);
      return t.title && t.artist && normalizeText(t.title)===normalizeText(x.title) && normalizeText(t.artist)===normalizeText(x.artist);
    });
  }
  function localDolby(list,t){
    if(!t || !t.artist || !t.title || !unavailableAlac(t))return null;
    return (list||[]).find(function(x){
      if(!x || !isAtmosFile(x) || !x.streamUrl)return false;
      if(t.durationSec && x.durationSec && Math.abs(t.durationSec-x.durationSec)>4)return false;
      if(t.adamId && x.adamId)return String(t.adamId)===String(x.adamId);
      return normalizeText(t.artist)===normalizeText(x.artist) && normalizeText(t.title)===normalizeText(x.title);
    }) || null;
  }
  function spotifyMatch(list,tr) {
    var title=normalizeText(tr.title),artist=normalizeText(tr.artist);
    var alias=tr.catalogMatch;
    if(!title || !artist)return null;
    var best=null;
    for(var i=0;i<list.length;i++) {
      var x=list[i];
      if(!x || !x.streamUrl || !/^(flac|alac)$/i.test(x.format) || isAtmosFile(x))continue;
      var same=titlesMatch(x.title, tr.title) && artistsMatch(x.artist, tr.artist);
      var linked=alias && ((x.adamId && String(x.adamId)===alias.id) ||
        (titlesMatch(x.title, alias.title) && artistsMatch(x.artist, alias.artist)));
      if(!same && !linked)continue;
      if(x.durationSec && tr.durationSec && Math.abs(x.durationSec-tr.durationSec)>4)continue;
      if(String(x.format).toLowerCase()==="flac")return x;
      best=x;
    }
    return best || localDolby(list,tr);
  }

  function isSpotifyExplicitlyPaused() {
    var live=spotifyMedia();
    if(live && live.readyState>=2)return live.paused || live.ended;
    if (latestSpotifyPlaying === false) return true;
    var els = getSpotifyAudioEls();
    var hasReady = false;
    for (var i = 0; i < els.length; i++) {
      if (els[i].readyState >= 2) {
        hasReady = true;
        if (!els[i].paused && !els[i].ended) return false;
      }
    }
    return hasReady;
  }

  function syncSpotifyLosslessState() {
    if (!spotifyLosslessActive) return;
    if (!isSpotifyPlayingSource()) {
      spotifyLosslessActive = false;
      setSpotifyAudioMuted(false);
      return;
    }
    setSpotifyAudioMuted(true);
    // 仅在明确暂停时暂停无损音轨；刚开机状态未知(null)时绝不误暂停
    var spPaused = isSpotifyExplicitlyPaused();
    var spT = readSpotifyTimeSec();
    if (isJocActiveSource()) {
      try {
        var jp = window.__AM_JOC_PLAYER__;
        if (jp) {
          if (spPaused && jp.isPlaying()) jp.pause();
          else if (!spPaused && !jp.isPlaying()) jp.resume();
          if (spT > 0.5 && Math.abs(jp.getCurrentTime() - spT) > 1.8) jp.seek(spT);
        }
      } catch (_e) {}
    } else {
      var el = activeEl();
      if (el && el.src) {
        try {
          if (spPaused && !el.paused) el.pause();
          else if (!spPaused && el.paused && !el.ended) {
            var resumeSeq=playReqSeq;
            el.play().catch(function(){if(resumeSeq===playReqSeq && spotifyLosslessActive)releaseSpotify("无损恢复失败");});
          }
          if ((spT > 0.5 || (spotifyMedia() && spotifyMedia().readyState>=2)) && !el.seeking && isFinite(el.currentTime) && Math.abs(el.currentTime - spT) > 1.8) {
            el.currentTime = isFinite(el.duration) && el.duration > 1 ? Math.min(el.duration - 0.3, spT) : spT;
          }
        } catch (_e) {}
      }
    }
  }

  function readSpotifyTimeSec() {
    var live=spotifyMedia();
    if(live && Number.isFinite(live.currentTime))return live.currentTime;
    try {
      var posEl = document.querySelector('[data-testid="playback-position"]');
      if (posEl) {
        var t = parseTimeStr(posEl.textContent);
        if (t >= 0) return t;
      }
      var slider = document.querySelector('[data-testid="playback-progressbar"] input[type="range"]');
      if (slider) {
        var v = parseFloat(slider.value);
        if (isFinite(v) && v >= 0) return v > 10000 ? v / 1000 : v;
      }
      var els = getSpotifyAudioEls();
      for (var i = 0; i < els.length; i++) {
        var el = els[i];
        if (!el.paused && isFinite(el.currentTime) && el.currentTime >= 0) return el.currentTime;
      }
      for (var j = 0; j < els.length; j++) {
        var el2 = els[j];
        if (isFinite(el2.currentTime) && el2.currentTime > 0) return el2.currentTime;
      }
    } catch (_e) {}
    return 0;
  }

  var lastSpotifyTrackKey = "";
  function syncSpotifyTrackIfChanged(force) {
    if (!isSpotifyRoute() || !isSpotifyPlayingSource() || latestSpotifyTrack) return;
    var tr = readSpotifyTrackFromDom();
    if (!tr || !tr.title) return;
    var key = normalizeText(tr.artist) + "::" + normalizeText(tr.title);
    if (!force && key === lastSpotifyTrackKey && state.lyricsLines.length) return;
    if (key !== lastSpotifyTrackKey || force) {
      lastSpotifyTrackKey = key;
      state.currentTrack = tr;
      resetSmoothClock();
      loadLyricsForTrack(tr, null);
    }
  }

  function fmtBytes(bytes) {
    if (!bytes || bytes <= 0) return "0 B";
    var u = ["B", "KB", "MB", "GB", "TB"];
    var i = 0;
    var v = bytes;
    while (v >= 1024 && i < u.length - 1) {
      v /= 1024;
      i++;
    }
    return (i >= 3 ? v.toFixed(1) : Math.round(v)) + " " + u[i];
  }

  function sourceLabel(src) {
    switch (src) {
      case "offline-atmos": return "离线杜比";
      case "offline-flac": return "离线 FLAC";
      case "offline-alac": return "离线 ALAC";
      case "wrapper-atmos": return "在线杜比";
      case "wrapper-alac": return "在线 ALAC";
      case "wrapper-flac": return "在线 FLAC";
      default: return "MusicKit";
    }
  }

  function fetchJSON(path, opts) {
    return timedJSON(BRIDGE+path,opts||{},18000);
  }

  function normalizeText(s) {
    return String(s || "")
      .toLowerCase()
      .trim()
      .replace(/[\s_\-—()（）[\].,'"`!?:;]+/g, "")
      .replace(/&/g, "and");
  }

  function isAtmosFile(it) {
    if (!it) return false;
    if (it.format === "atmos") return true;
    return /\.atmos\.m4a$/i.test(String(it.fileName || it.streamUrl || ""));
  }

  var manualOfflinePick = null;

  function findAdamIdForOffline(fileName, title, artist) {
    var list = state.downloadHistory || [];
    var nt = normalizeText(title);
    var na = normalizeText(artist);
    for (var i = 0; i < list.length; i++) {
      var it = list[i];
      if (!it || !it.adamId || !/^\d+$/.test(String(it.adamId))) continue;
      if (fileName && it.fileName && it.fileName === fileName) return String(it.adamId);
      if (nt && normalizeText(it.title) === nt && (!na || !it.artist || normalizeText(it.artist).indexOf(na) !== -1 || na.indexOf(normalizeText(it.artist)) !== -1)) {
        return String(it.adamId);
      }
    }
    return "";
  }

  function matchFromLocalList(list, adamId, title, artist, formatFilter) {
    if (!formatFilter && manualOfflinePick && Date.now() < manualOfflinePick.expiresAt) {
      var mp = manualOfflinePick;
      var sameByTitle = normalizeText(title) && normalizeText(title) === normalizeText(mp.title);
      var sameById = adamId && mp.adamId && String(adamId) === String(mp.adamId);
      if (sameByTitle || sameById) {
        manualOfflinePick = null;
        return {
          adamId: mp.adamId || adamId || "",
          title: mp.title,
          artist: mp.artist,
          fileName: mp.fileName,
          format: mp.format,
          streamUrl: mp.streamUrl,
          sizeBytes: mp.sizeBytes || 0,
        };
      }
    }
    if (!Array.isArray(list) || !list.length) return null;
    function isPlayableOffline(it) {
      if (!it) return false;
      if (isAtmosFile(it)) return false;
      return true;
    }
    var hits = [];
    if (adamId) {
      for (var i = 0; i < list.length; i++) {
        if (isPlayableOffline(list[i]) && list[i].adamId && String(list[i].adamId) === String(adamId)) {
          hits.push(list[i]);
        }
      }
    }
    if (!hits.length) {
      var nt = normalizeText(title);
      var na = normalizeText(artist);
      if (!nt) return null;
      for (var j = 0; j < list.length; j++) {
        if (!isPlayableOffline(list[j])) continue;
        var tt = normalizeText(String(list[j].title || "").replace(/\.atmos$/i, ""));
        var ta = normalizeText(list[j].artist);
        if (tt === nt && (!na || !ta || ta.indexOf(na) !== -1 || na.indexOf(ta) !== -1)) {
          hits.push(list[j]);
        }
      }
    }
    if (!hits.length) return null;
    return hits[0];
  }

  function refreshStatus() {
    return fetchJSON("/api/status")
      .then(function (d) {
        if (d && d.ok) {
          state.status = d;
        }
        updateBadge();
        if (state.panelOpen) renderPanel();
      })
      .catch(function () {
        return fetch("/_am_status.json?_=" + Date.now())
          .then(function (r) { return r.ok ? r.json() : null; })
          .then(function (d) {
            if (d && d.ok) {
              if (!d.offlineCount && Array.isArray(state.offlineTracks)) {
                d.offlineCount = state.offlineTracks.length;
              }
              state.status = d;
            } else {
              state.status = { ok: false, offline: true, usbMounted: Array.isArray(state.offlineTracks) && state.offlineTracks.length > 0 };
            }
            updateBadge();
            if (state.panelOpen) renderPanel();
          })
          .catch(function () {
            state.status = { ok: false, offline: true, usbMounted: Array.isArray(state.offlineTracks) && state.offlineTracks.length > 0 };
            updateBadge();
            if (state.panelOpen) renderPanel();
          });
      });
  }

  function refreshLyricsCacheList() {
    return fetch("http://127.0.0.1:18766/__lyric_cache_index.json?_=" + Date.now())
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (d) {
        if (d && Array.isArray(d.lyrics)) {
          state.offlineLyrics = d.lyrics;
          if (state.panelOpen && state.activeSection === "downloads") renderPanel();
          return d.lyrics;
        }
        return state.offlineLyrics;
      })
      .catch(function () { return state.offlineLyrics; });
  }

  async function timedJSON(url, options, limit) {
    var ctrl=new AbortController(), timer=setTimeout(function(){ctrl.abort();},limit);
    try {
      var response=await fetch(url,Object.assign({},options,{signal:ctrl.signal}));
      if(!response.ok)throw Error("HTTP "+response.status);
      return await response.json();
    } finally {clearTimeout(timer);}
  }
  function fetchWithTimeout(url, fetchOpts, ms) {
    var timer = null;
    var ctrl = typeof AbortController === "function" ? new AbortController() : null;
    var merged = Object.assign({}, fetchOpts || {});
    if (ctrl) merged.signal = ctrl.signal;
    return Promise.race([
      fetch(url, merged),
      new Promise(function (_, reject) {
        timer = setTimeout(function () {
          if (ctrl) try { ctrl.abort(); } catch (_e) {}
          reject(new Error("timeout"));
        }, ms);
      }),
    ]).then(function (r) {
      if (timer) clearTimeout(timer);
      return r;
    }, function (err) {
      if (timer) clearTimeout(timer);
      throw err;
    });
  }

  var atmosLocalUrl="", lastPlayFile="",lastPlayAt=0;
  function usbName(url) {
    try {
      var u=new URL(url,location.href);
      if(u.port==="18766")return decodeURIComponent(u.pathname.slice(1));
    }catch(_){}
    return "";
  }
  var retentionDays=30;
  function retentionRequest(data){
    var op=data.played?"played":data.active?"active":data.days!=null?"days":"status";
    var body=data.played || (data.active?data.active.filter(Boolean).join("\n"):data.days!=null?String(data.days):"");
    return timedJSON("http://127.0.0.1:18766/__retention/"+op,{method:"POST",body:body},30000).then(function(d){
      if(!d.ok || !Number.isInteger(d.days))throw Error("USB retention unavailable");
      retentionDays=d.days;
      return d;
    });
  }
  var cardWidthValue=80, cardWidthMounted=false, cardWidthPendingRestart=false, cardWidthBusy=false;
  function fetchCardWidth(){
    return timedJSON("http://127.0.0.1:18766/__card_width",{method:"GET"},6000).then(function(d){
      if(d && d.ok && Number.isInteger(d.width)){
        cardWidthValue=Math.max(70,Math.min(117,d.width));
        cardWidthMounted=!!d.mounted;
      }
      return d;
    });
  }
  function saveCardWidth(w, restart){
    var val=Math.max(70,Math.min(117,Math.round(Number(w)||80)));
    cardWidthBusy=true;
    return timedJSON("http://127.0.0.1:18766/__card_width",{
      method:"POST",
      headers:{"Content-Type":"application/json"},
      body:JSON.stringify({width:val, restart:!!restart})
    },12000).then(function(d){
      cardWidthBusy=false;
      if(!d || !d.ok) throw Error((d && d.error) || "保存失败");
      cardWidthValue=val;
      cardWidthMounted=true;
      cardWidthPendingRestart=!restart;
      return d;
    }, function(e){
      cardWidthBusy=false;
      throw e;
    });
  }
  function restartQtCarFromUI(){
    return timedJSON("http://127.0.0.1:18766/__restart_qtcar",{method:"POST"},6000).then(function(d){
      if(!d || !d.ok) throw Error("重启请求失败");
      cardWidthPendingRestart=false;
      return d;
    });
  }
// BEGIN retention-client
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
// END retention-client
  var offlinePending;
  function refreshOfflineList() {
    if (!offlinePending) offlinePending = readOfflineList().finally(function(){offlinePending=null;});
    return offlinePending;
  }

  function readOfflineList() {
    // 1. 优先查 18766 实时热插拔索引接口（插拔 U 盘即时生效）
    return timedJSON("http://127.0.0.1:18766/__index.json?_=" + Date.now(), {}, 30000)
      .then(function (d) {
        if (d && Array.isArray(d.tracks)) {
          state.offlineTracks = d.tracks;
          if (state.status && typeof d.usbMounted==="boolean") state.status.usbMounted = d.usbMounted;
          updateBadge();
          if (state.panelOpen) renderPanel();
          return d.tracks;
        }
        throw new Error("live index empty");
      })
      .catch(function () {
        return timedJSON("/_usb_music_index.json?_=" + Date.now(), {}, 8000).catch(function(){return [];})
          .then(function (arr) {
            if (Array.isArray(arr) && arr.length) {
              state.offlineTracks = arr;
              updateBadge();
              if (state.panelOpen) renderPanel();
              return arr;
            }
            return fetchJSON("/api/offline/list").then(function (d) {
              if (d && d.ok && Array.isArray(d.tracks)) state.offlineTracks = d.tracks;
              updateBadge();
              if (state.panelOpen) renderPanel();
              return state.offlineTracks;
            });
          })
          .catch(function () {});
      });
  }

  function refreshDownloads() {
    return fetchJSON("/api/downloads")
      .then(function (d) {
        if (d && d.ok && Array.isArray(d.tasks)) {
          state.downloads = d.tasks;
        }
        if (state.panelOpen) renderPanel();
      })
      .catch(function () {});
  }

  function saveSettings(patch) {
    var next = Object.assign({}, state.settings, patch);
    state.settings = next;
    saveLocalSettings(next);
    return fetchJSON("/api/settings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(next),
    })
      .then(function (d) {
        if (d && d.ok && d.settings) {
          state.settings = Object.assign({}, DEFAULT_SETTINGS, d.settings);
          saveLocalSettings(state.settings);
        }
        toast("设置已保存");
        refreshStatus();
      })
      .catch(function () {
        toast("设置已保存到本机");
        if (state.panelOpen) renderPanel();
      });
  }

  // ---------- Dual Audio Decks (ALAC/FLAC + AutoMix equal-power crossfade) ----------
  var decks = { a: null, b: null };
  var crossfadeTimer = null;
  var foreignMuteTimer = null;
  var wasmStopHandle = null;
  var wasmPlayerPromise = null;

  function loadWasmPlayer() {
    if (window.AmWasmPlayer) return Promise.resolve(window.AmWasmPlayer);
    if (!wasmPlayerPromise) {
      wasmPlayerPromise = new Promise(function (resolve, reject) {
        var sc = document.createElement("script");
        sc.src = "/_am_wasm/am-wasm-player.js?v=tl-3.5.1";
        sc.onload = function () {
          if (window.AmWasmPlayer) resolve(window.AmWasmPlayer);
          else reject(new Error("AmWasmPlayer 未加载"));
        };
        sc.onerror = function () {
          wasmPlayerPromise = null;
          reject(new Error("加载 /_am_wasm/am-wasm-player.js 失败"));
        };
        document.head.appendChild(sc);
      });
    }
    return wasmPlayerPromise;
  }

  var activeWasmAbort = null;

  var jocPlayerPromise = null;
  function loadJocPlayer() {
    if (window.__AM_JOC_PLAYER__) return Promise.resolve(window.__AM_JOC_PLAYER__);
    if (!jocPlayerPromise) {
      jocPlayerPromise = new Promise(function (resolve, reject) {
        var sc = document.createElement("script");
        sc.src = "/_am_wasm/joc/joc-player.js?v=1";
        sc.async = true;
        sc.onload = function () {
          if (window.__AM_JOC_PLAYER__) resolve(window.__AM_JOC_PLAYER__);
          else reject(new Error("__AM_JOC_PLAYER__ 未加载"));
        };
        sc.onerror = function () {
          jocPlayerPromise = null;
          reject(new Error("加载 /_am_wasm/joc/joc-player.js 失败"));
        };
        document.head.appendChild(sc);
      });
    }
    return jocPlayerPromise;
  }

  function isJocActiveSource() {
    return Boolean(
      (state.currentSource === "offline-atmos" || state.currentSource === "wrapper-atmos") &&
      window.__AM_JOC_PLAYER__ &&
      window.__AM_JOC_PLAYER__.isActive()
    );
  }

  function stopJocAtmos() {
    if (window.__AM_JOC_PLAYER__) {
      try { window.__AM_JOC_PLAYER__.stop(); } catch (_e) {}
    }
  }

  function stopActiveWasm() {
    if (activeWasmAbort) {
      try { activeWasmAbort.abort(); } catch (_e) {}
      activeWasmAbort = null;
    }
    if (wasmStopHandle) {
      try { wasmStopHandle(); } catch (_e) {}
      wasmStopHandle = null;
    }
    stopJocAtmos();
  }

  function ensureDecks() {
    if (decks.a && decks.b) return;
    ["a", "b"].forEach(function (k) {
      var el = document.getElementById("am-lossless-deck-" + k);
      if (!el) {
        el = document.createElement("audio");
        el.id = "am-lossless-deck-" + k;
        el.preload = "auto";
        el.hidden = true;
        document.body.appendChild(el);
      }
      el.addEventListener("timeupdate", function () {
        if (state.activeDeck === k) {
          if (!el.paused && !el.muted && el.currentTime>0 && state.currentSource.indexOf("offline-")===0) rememberLocal(el.currentSrc||el.src);
          onDeckTimeUpdate(el);
        }
      });
      el.addEventListener("ended", function () {
        if (state.activeDeck === k) onDeckEnded();
      });
      el.addEventListener("error",function(){
        if(k===state.activeDeck && spotifyLosslessActive && el.error)releaseSpotify("读取失败，已恢复 Spotify");
      });
      decks[k] = el;
    });
  }

  function activeEl() {
    ensureDecks();
    return decks[state.activeDeck];
  }

  function standbyKey() {
    return state.activeDeck === "a" ? "b" : "a";
  }

  function isMusicKitAudioEl(el, mk) {
    if (!el) return false;
    if (el.id === "am-lossless-deck-a" || el.id === "am-lossless-deck-b") return false;
    if (mk && mk.audioElement && el === mk.audioElement) return true;
    var id = String(el.id || "").toLowerCase();
    if (id === "apple-music-player" || id.indexOf("musickit") !== -1 || id.indexOf("apple-music") !== -1) return true;
    var cls = String(el.className || "").toLowerCase();
    if (cls.indexOf("musickit") !== -1 || cls.indexOf("apple-music") !== -1) return true;
    return false;
  }

  function isMusicKitActiveState(mk) {
    if (!mk) return false;
    if (mk.isPlaying === true) return true;
    var st = mk.playbackState;
    return st === 1 || st === 2 || st === 6 || st === 8;
  }

  // Only restore media we changed, including its pre-fade volume.
  var audioState = new Map();
  function rememberMedia(el) {
    if (!el || audioState.has(el)) return;
    if (audioState.size >= 32) restoreMedia(audioState.keys().next().value);
    var savedVol = (typeof el.volume === "number" && el.volume > 0.01) ? el.volume : 1;
    audioState.set(el, { muted: false, volume: savedVol });
  }
  function restoreMedia(el) {
    var previous = audioState.get(el);
    if (!previous) return;
    audioState.delete(el);
    try {
      if (typeof previous.volume === "number" && previous.volume > 0.01) el.volume = previous.volume;
      else el.volume = 1;
      el.muted = false;
    } catch (_e) {}
  }
  function setMusicKitMuted(muted) {
    if (!muted) {
      if (mkFadeRaf) { cancelAnimationFrame(mkFadeRaf); mkFadeRaf = 0; }
      if (foreignMuteTimer) { clearInterval(foreignMuteTimer); foreignMuteTimer = null; }
      Array.from(audioState.keys()).forEach(restoreMedia);
      // 兜底：若切歌重建了新 <audio> 或此前误停在 0/静音态，仅在静音或音量接近 0 时恢复
      try {
        var rmk = window.MusicKit && window.MusicKit.getInstance && window.MusicKit.getInstance();
        if (rmk) {
          if (typeof rmk.volume === "number" && rmk.volume <= 0.01) rmk.volume = 1;
          if (rmk.audioElement && (rmk.audioElement.muted || rmk.audioElement.volume <= 0.01)) {
            rmk.audioElement.muted = false;
            if (rmk.audioElement.volume <= 0.01) rmk.audioElement.volume = 1;
          }
        }
        var rels = document.querySelectorAll("audio, video");
        for (var r = 0; r < rels.length; r++) {
          var rel = rels[r];
          if (isMusicKitAudioEl(rel, rmk) && (rel.muted || rel.volume <= 0.01)) {
            rel.muted = false;
            if (rel.volume <= 0.01) rel.volume = 1;
          }
        }
      } catch (_e) {}
      return;
    }
    var mk = null;
    try {
      mk = window.MusicKit && window.MusicKit.getInstance && window.MusicKit.getInstance();
      if (mk) {
        rememberMedia(mk);
        rememberMedia(mk.audioElement);
        mk.volume = muted ? 0 : 1;
        if (mk.audioElement) {
          mk.audioElement.muted = muted;
          mk.audioElement.volume = muted ? 0 : 1;
        }
      }
    } catch (_e) {}
    try {
      var els = document.querySelectorAll("audio, video");
      {
        var matchedAny = false;
        for (var j = 0; j < els.length; j++) {
          var mel = els[j];
          if (isMusicKitAudioEl(mel, mk)) {
            rememberMedia(mel); mel.muted = true;
            mel.volume = 0;
            matchedAny = true;
          }
        }
        // 仅当未识别到明确 MusicKit 节点、且当前处于 Apple 路由且 MusicKit 正在播时，才兜底静音无标识音频节点
        if (!matchedAny && isAppleRoute() && isMusicKitActiveState(mk)) {
          for (var k = 0; k < els.length; k++) {
            var fel = els[k];
            if (fel.id === "am-lossless-deck-a" || fel.id === "am-lossless-deck-b") continue;
            var fid = String(fel.id || "").toLowerCase();
            if (fid.indexOf("spotify") !== -1 || fid.indexOf("qq") !== -1 || fid.indexOf("netease") !== -1) continue;
            rememberMedia(fel); fel.muted = true;
            fel.volume = 0;
          }
        }
      }
    } catch (_e) {}
    if (muted) {
      if (!foreignMuteTimer) {
        foreignMuteTimer = setInterval(function () {
          var curMk = null;
          try {
            curMk = window.MusicKit && window.MusicKit.getInstance && window.MusicKit.getInstance();
          } catch (_e) {}
          var srcNow = String(state.currentSource || "");
          var losslessActive = srcNow.indexOf("offline") === 0 || srcNow.indexOf("wrapper") === 0;
          if (!losslessActive || !isMusicKitActiveState(curMk)) {
            if (!losslessActive) {
              clearInterval(foreignMuteTimer);
              foreignMuteTimer = null;
            }
            return;
          }
          try {
            if (curMk) {
              rememberMedia(curMk);
              rememberMedia(curMk.audioElement);
              if (curMk.volume !== 0) curMk.volume = 0;
              if (curMk.audioElement && (!curMk.audioElement.muted || curMk.audioElement.volume !== 0)) {
                rememberMedia(curMk.audioElement); curMk.audioElement.muted = true;
                curMk.audioElement.volume = 0;
              }
            }
            var els = document.querySelectorAll("audio, video");
            for (var i = 0; i < els.length; i++) {
              var el = els[i];
              if (!isMusicKitAudioEl(el, curMk)) continue;
              if (!el.muted || el.volume !== 0) {
                rememberMedia(el); el.muted = true;
                el.volume = 0;
              }
            }
          } catch (_e) {}
        }, 200);
      }
    } else if (foreignMuteTimer) {
      clearInterval(foreignMuteTimer);
      foreignMuteTimer = null;
    }
  }

  function stopLosslessDecks() {
    stopActiveWasm();
    if (crossfadeTimer) {
      clearInterval(crossfadeTimer);
      crossfadeTimer = null;
    }
    state.crossfading = false;
    ["a", "b"].forEach(function (k) {
      if (decks[k]) {
        try {
          decks[k].pause();
          decks[k].removeAttribute("src");
          decks[k].load();
          decks[k].volume = 1; decks[k].muted=false;
        } catch (_e) {}
      }
    });
    setMusicKitMuted(false);
  }

  function getRealMusicKitTime() {
    var wall = trackStartedAt ? Math.max(0, (Date.now() - trackStartedAt) / 1000) : 0;
    // 防止切歌瞬间读到上一首歌残余进度 (如 80s / 226s)：只信任与墙钟误差合理的播放时间
    var maxReasonable = wall + 2.5;
    try {
      var mk = window.MusicKit && window.MusicKit.getInstance && window.MusicKit.getInstance();
      if (mk && typeof mk.currentPlaybackTime === "number" && mk.currentPlaybackTime > 0 && mk.currentPlaybackTime <= maxReasonable) {
        return mk.currentPlaybackTime;
      }
    } catch (_e) {}
    try {
      var els = document.querySelectorAll("audio, video");
      for (var i = 0; i < els.length; i++) {
        var el = els[i];
        if (el.id === "am-lossless-deck-a" || el.id === "am-lossless-deck-b") continue;
        if (el.readyState >= 1 && isFinite(el.currentTime) && el.currentTime > 0.1 && el.currentTime <= maxReasonable) {
          return el.currentTime;
        }
      }
    } catch (_e) {}
    return wall;
  }

  function tryPlayUrlFast(deck, url, srcTag, timeoutMs, spotify) {
    // 离线无损零等待起播：直接设 src 并立刻调 play()，不等 canplay 才起播，消除 1~2s 切歌卡顿
    return new Promise(function (resolve, reject) {
      var settled = false;
      var timer = setTimeout(function () {
        if (settled) return;
        settled = true;
        cleanup();
        reject(new Error("timeout"));
      }, timeoutMs || 6500);

      function cleanup() {
        clearTimeout(timer);
        deck.removeEventListener("error", onErr);
        deck.removeEventListener("playing", onPlaying);
      }
      function onPlaying() {
        if (settled) return;
        settled = true;
        cleanup();
        if(!spotify) setMusicKitMuted(true);
        resolve(srcTag);
      }
      function onErr() {
        if (settled) return;
        settled = true;
        cleanup();
        reject(new Error("decode error"));
      }
      deck.addEventListener("error", onErr);
      deck.addEventListener("playing", onPlaying);
      deck.src = url;
      var p = deck.play();
      if (p && typeof p.then === "function") {
        p.then(function () {
          if (settled) return;
          settled = true;
          cleanup();
          if(!spotify) setMusicKitMuted(true);
          resolve(srcTag);
        }).catch(function () {
          if(spotify)onErr();
        });
      }
    });
  }

  function setMusicKitVolumeRaw(vol) {
    var v = Math.max(0, Math.min(1, Number(vol)));
    if (!isFinite(v)) v = 0;
    try {
      var mk = window.MusicKit && window.MusicKit.getInstance && window.MusicKit.getInstance();
      if (mk) {
        rememberMedia(mk);
        rememberMedia(mk.audioElement);
        mk.volume = v;
        if (mk.audioElement) {
          mk.audioElement.muted = false;
          mk.audioElement.volume = v;
        }
      }
    } catch (_e) {}
    try {
      var els = document.querySelectorAll("audio, video");
      for (var i = 0; i < els.length; i++) {
        var el = els[i];
        if (el.id === "am-lossless-deck-a" || el.id === "am-lossless-deck-b") continue;
        if (!isMusicKitAudioEl(el, mk)) continue;
        rememberMedia(el);
        el.muted = false;
        el.volume = v;
      }
    } catch (_e) {}
  }

  var mkFadeRaf = 0;
  function smoothCrossfadeFromMusicKit(deck, durationMs) {
    if (mkFadeRaf) {
      try { cancelAnimationFrame(mkFadeRaf); } catch (_e) {}
      mkFadeRaf = 0;
    }
    var dur = Math.max(120, Number(durationMs) || 240);
    var startMs = (window.performance && window.performance.now) ? window.performance.now() : Date.now();
    function step() {
      var now = (window.performance && window.performance.now) ? window.performance.now() : Date.now();
      var p = Math.min(1, (now - startMs) / dur);
      // 等功率交叉淡变 (cos / sin)，消除阶跃爆音 (zi 声)
      var mkVol = Math.cos(p * Math.PI * 0.5);
      var newVol = Math.sin(p * Math.PI * 0.5);
      setMusicKitVolumeRaw(mkVol);
      if (deck) {
        try { deck.volume = newVol; } catch (_e) {}
      }
      if (p < 1) {
        mkFadeRaf = requestAnimationFrame(step);
      } else {
        mkFadeRaf = 0;
        if (deck) {
          try { deck.volume = 1; } catch (_e) {}
        }
        setMusicKitMuted(true);
      }
    }
    mkFadeRaf = requestAnimationFrame(step);
  }

  function tryPlayUrl(deck, url, srcTag, timeoutMs, skipSyncSeek, deferMute, explicitStartSec) {
    if (String(srcTag || "").indexOf("offline-") === 0 && skipSyncSeek) {
      return tryPlayUrlFast(deck, url, srcTag, timeoutMs);
    }
    return new Promise(function (resolve, reject) {
      var settled = false;
      var timer = setTimeout(function () {
        if (settled) return;
        settled = true;
        cleanup();
        reject(new Error("timeout"));
      }, timeoutMs || 6000);

      function cleanup() {
        clearTimeout(timer);
        deck.removeEventListener("canplay", onReady);
        deck.removeEventListener("error", onErr);
      }
      function onReady() {
        if (settled) return;
        settled = true;
        cleanup();
        var startPlay = function () {
          deck.play().then(function () {
            if (!deferMute) setMusicKitMuted(true);
            resolve(srcTag);
          }).catch(reject);
        };
        if (!skipSyncSeek) {
          try {
            var hasExplicit = typeof explicitStartSec === "number" && isFinite(explicitStartSec) && explicitStartSec >= 0;
            var off = hasExplicit ? explicitStartSec : getRealMusicKitTime();
            var threshold = hasExplicit ? 0.4 : 1.8;
            if (off > threshold && isFinite(deck.duration) && off < deck.duration - 1) {
              var seekDone = false;
              var onSeeked = function () {
                if (seekDone) return;
                seekDone = true;
                deck.removeEventListener("seeked", onSeeked);
                startPlay();
              };
              deck.addEventListener("seeked", onSeeked);
              setTimeout(onSeeked, 400);
              deck.currentTime = Math.min(deck.duration - 0.5, off + (hasExplicit ? 0.05 : 0.08));
              return;
            }
          } catch (_e) {}
        }
        startPlay();
      }
      function onErr() {
        if (settled) return;
        settled = true;
        cleanup();
        reject(new Error("decode error"));
      }
      deck.addEventListener("canplay", onReady);
      deck.addEventListener("error", onErr);
      deck.src = url;
      deck.load();
    });
  }

  function buildCandidateChain(track) {
    var s = state.settings;
    var chain = [];
    if (!s.enabled || s.qualityMode === "musickit") return chain;
    var q = "id=" + encodeURIComponent(track.adamId || "") +
      "&title=" + encodeURIComponent(track.title || "") +
      "&artist=" + encodeURIComponent(track.artist || "") +
      "&region=" + encodeURIComponent(s.wrapperRegion || "in") +
      "&maxRate=" + encodeURIComponent(String(s.maxSampleRate || 192000));

    if (s.qualityMode === "auto") {
      if (state.canPlayALAC) chain.push({ url: BRIDGE + "/api/stream?" + q + "&prefer=alac", source: "wrapper-alac" });
      if (state.canPlayFLAC) chain.push({ url: BRIDGE + "/api/stream?" + q + "&prefer=flac", source: "wrapper-flac" });
    } else if (s.qualityMode === "alac") {
      chain.push({ url: BRIDGE + "/api/stream?" + q + "&prefer=alac", source: "wrapper-alac" });
    } else if (s.qualityMode === "flac") {
      chain.push({ url: BRIDGE + "/api/stream?" + q + "&prefer=flac", source: "wrapper-flac" });
    }
    return chain;
  }

  function parseTimeSec(raw) {
    if (!raw) return 0;
    var s = String(raw).trim();
    if (/^\d+(\.\d+)?s$/i.test(s)) return parseFloat(s);
    var parts = s.split(":");
    if (parts.length === 3) return parseFloat(parts[0]) * 3600 + parseFloat(parts[1]) * 60 + parseFloat(parts[2]);
    if (parts.length === 2) return parseFloat(parts[0]) * 60 + parseFloat(parts[1]);
    return parseFloat(s) || 0;
  }

  function formatTsBody(sec) {
    var totalCs = Math.round(Math.max(0, sec || 0) * 100);
    var m = Math.min(59, Math.floor(totalCs / 6000));
    var s = Math.floor((totalCs % 6000) / 100);
    var cs = totalCs % 100;
    return String(m).padStart(2, "0") + ":" + String(s).padStart(2, "0") + "." + String(cs).padStart(2, "0");
  }

  function formatLrcTs(sec) {
    return "[" + formatTsBody(sec) + "]";
  }

  function formatWordTs(sec) {
    return "<" + formatTsBody(sec) + ">";
  }

  function parseLrcText(raw) {
    var out = [];
    String(raw || "").split(/\r?\n/).forEach(function (line) {
      var m = line.match(/^\[(\d+):(\d+(?:\.\d+)?)\](.*)$/);
      if (!m) return;
      var sec = parseInt(m[1], 10) * 60 + parseFloat(m[2]);
      var text = m[3].trim();
      if (text) out.push({ startSec: sec, endSec: sec + 4, text: text, trans: "", words: null });
    });
    out.sort(function (a, b) { return a.startSec - b.startSec; });
    for (var i = 0; i < out.length - 1; i++) {
      var nextStart = out[i + 1].startSec;
      if (nextStart > out[i].startSec) {
        out[i].endSec = Math.min(nextStart, out[i].startSec + 10);
      }
    }
    return out;
  }

  function xmlEsc(s) {
    return String(s || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }

  function fmtTtmlSec(sec) {
    var s = Math.max(0, Number(sec) || 0);
    var m = Math.floor(s / 60);
    var rem = (s - m * 60).toFixed(3);
    return (m > 0 ? (m + ":" + (rem.length < 6 ? "0" : "") + rem) : rem);
  }

  // 将网易云 YRC 逐字歌词 + 中文翻译合并为标准 Word-level TTML
  function yrcPairToTtml(yrcText, tlyricText) {
    if (!yrcText) return "";
    var rawLines = String(yrcText).split(/\r?\n/);
    var parsed = [];
    for (var i = 0; i < rawLines.length; i++) {
      var line = rawLines[i].trim();
      if (!line || line.charAt(0) === "{") continue;
      var lm = /^\[(\d+),(\d+)\](.*)$/.exec(line);
      if (!lm) continue;
      var lineStartMs = parseInt(lm[1], 10);
      var lineDurMs = parseInt(lm[2], 10);
      if (!isFinite(lineStartMs) || !isFinite(lineDurMs)) continue;
      // 跳过 [0,0] 的作词/作曲/制作人信息行
      if (lineStartMs === 0 && lineDurMs === 0) continue;
      var body = lm[3] || "";
      var words = [];
      var fullText = "";
      var wRe = /\((\d+),(\d+),\d+\)([^(]*)/g;
      var wm;
      while ((wm = wRe.exec(body)) !== null) {
        var wsMs = parseInt(wm[1], 10);
        var wdMs = parseInt(wm[2], 10);
        var wRaw = wm[3] || "";
        if (!wRaw) continue;
        fullText += wRaw;
        var wTrim = wRaw.replace(/\s+$/g, "");
        var leadWs = /^\s+/.exec(wRaw);
        var trailWs = /\s+$/.exec(wRaw);
        var core = wTrim.replace(/^\s+/g, "");
        if (!core) continue;
        words.push({
          startSec: wsMs / 1000,
          endSec: (wsMs + Math.max(20, wdMs)) / 1000,
          lead: leadWs ? leadWs[0] : "",
          text: core,
          trail: trailWs ? trailWs[0] : "",
        });
      }
      var cleanFull = fullText.trim();
      if (!cleanFull || !words.length) continue;
      if (/^(?:作词|作曲|编曲|制作人|混音|母带|录音|和声)\s*[:：]/.test(cleanFull)) continue;
      parsed.push({
        startSec: lineStartMs / 1000,
        endSec: (lineStartMs + Math.max(200, lineDurMs)) / 1000,
        text: cleanFull,
        words: words,
      });
    }
    if (!parsed.length) return "";
    var transLines = tlyricText ? parseLrcText(tlyricText) : [];
    var transXml = "";
    var pXml = "";
    for (var pi = 0; pi < parsed.length; pi++) {
      var cur = parsed[pi];
      var key = "L" + (pi + 1);
      var bStr = fmtTtmlSec(cur.startSec);
      var eStr = fmtTtmlSec(cur.endSec > cur.startSec ? cur.endSec : (cur.startSec + 4));
      var inner = "";
      for (var wi = 0; wi < cur.words.length; wi++) {
        var wd = cur.words[wi];
        inner += xmlEsc(wd.lead) + '<span begin="' + fmtTtmlSec(wd.startSec) + '" end="' + fmtTtmlSec(wd.endSec) + '">' + xmlEsc(wd.text) + "</span>" + xmlEsc(wd.trail);
      }
      pXml += '<p begin="' + bStr + '" end="' + eStr + '" itunes:key="' + key + '">' + inner + "</p>";
      if (transLines.length) {
        var bestTr = "";
        var bestDiff = 0.5;
        for (var j = 0; j < transLines.length; j++) {
          var diff = Math.abs(transLines[j].startSec - cur.startSec);
          if (diff < bestDiff) {
            var trTxt = String(transLines[j].text || "").trim();
            if (trTxt && !/^\[?by:/i.test(trTxt)) {
              bestDiff = diff;
              bestTr = trTxt;
            }
          }
        }
        if (bestTr && bestTr.toLowerCase() !== cur.text.toLowerCase()) {
          transXml += '<text for="' + key + '">' + xmlEsc(bestTr) + "</text>";
        }
      }
    }
    var headMeta = transXml
      ? '<head><metadata><iTunesMetadata xmlns="http://music.apple.com/lyric-ttml-internal"><translations><translation type="subtitle" xml:lang="zh-Hans">' + transXml + "</translation></translations></iTunesMetadata></metadata></head>"
      : "";
    return '<tt xmlns="http://www.w3.org/ns/ttml" xmlns:itunes="http://music.apple.com/lyric-ttml-internal" itunes:timing="Word">' +
      headMeta + '<body><div>' + pXml + "</div></body></tt>";
  }

  // 将网易云 LRC + 中文翻译 tlyric 合并为标准 TTML，便于统一缓存至 U 盘并复用逐行/双语进度渲染
  function lrcPairToTtml(lrcText, tlyricText) {
    var mainLines = parseLrcText(lrcText || "");
    if (!mainLines.length) return "";
    var transLines = tlyricText ? parseLrcText(tlyricText) : [];
    var filtered = mainLines.filter(function (l) {
      var t = String(l.text || "").trim();
      if (!t) return false;
      if (/^\[?by:/i.test(t)) return false;
      return true;
    });
    if (!filtered.length) return "";
    var transXml = "";
    var pXml = "";
    for (var i = 0; i < filtered.length; i++) {
      var cur = filtered[i];
      var key = "L" + (i + 1);
      var bStr = fmtTtmlSec(cur.startSec);
      var eStr = fmtTtmlSec(cur.endSec > cur.startSec ? cur.endSec : (cur.startSec + 4));
      pXml += '<p begin="' + bStr + '" end="' + eStr + '" itunes:key="' + key + '">' + xmlEsc(cur.text) + "</p>";
      if (transLines.length) {
        var bestTr = "";
        var bestDiff = 0.25;
        for (var j = 0; j < transLines.length; j++) {
          var diff = Math.abs(transLines[j].startSec - cur.startSec);
          if (diff < bestDiff) {
            var trTxt = String(transLines[j].text || "").trim();
            if (trTxt && !/^\[?by:/i.test(trTxt)) {
              bestDiff = diff;
              bestTr = trTxt;
            }
          }
        }
        if (bestTr && bestTr.toLowerCase() !== String(cur.text || "").trim().toLowerCase()) {
          transXml += '<text for="' + key + '">' + xmlEsc(bestTr) + "</text>";
        }
      }
    }
    var headMeta = transXml
      ? '<head><metadata><iTunesMetadata xmlns="http://music.apple.com/lyric-ttml-internal"><translations><translation type="subtitle" xml:lang="zh-Hans">' + transXml + "</translation></translations></iTunesMetadata></metadata></head>"
      : "";
    return '<tt xmlns="http://www.w3.org/ns/ttml" xmlns:itunes="http://music.apple.com/lyric-ttml-internal" itunes:timing="Line">' +
      headMeta + '<body><div>' + pXml + "</div></body></tt>";
  }

  function parseTtmlLyrics(xmlText) {
    if (!xmlText || xmlText.indexOf("<") === -1) return parseLrcText(xmlText);
    try {
      var doc = new DOMParser().parseFromString(xmlText, "application/xml");
      var transMap = {};
      var transNodes = doc.getElementsByTagName("text");
      for (var ti = 0; ti < transNodes.length; ti++) {
        var tn = transNodes[ti];
        var key = tn.getAttribute("for");
        var txtVal = (tn.textContent || "").trim();
        if (!key || !txtVal) continue;
        var parentLang = "";
        try {
          var pn = tn.parentNode;
          if (pn && pn.getAttribute) {
            parentLang = (pn.getAttribute("xml:lang") || pn.getAttribute("lang") || "").toLowerCase();
          }
        } catch (_e) {}
        var isZh = parentLang.indexOf("zh") !== -1 || /[\u4e00-\u9fff]/.test(txtVal);
        if (!transMap[key] || (isZh && !/[\u4e00-\u9fff]/.test(transMap[key]))) {
          transMap[key] = txtVal;
        }
      }
      var ps = doc.getElementsByTagName("p");
      var lines = [];
      for (var i = 0; i < ps.length; i++) {
        var p = ps[i];
        var begin = parseTimeSec(p.getAttribute("begin"));
        var end = parseTimeSec(p.getAttribute("end")) || (begin + 4);
        var keyAttr = p.getAttribute("itunes:key") || p.getAttribute("key") || "";

        // 提取逐字时间戳 <span>（保留词间空格文本节点），同时兼容行内 x-translation 翻译
        var words = [];
        var inlineTrans = "";
        var hasTimedSpan = false;
        var childNodes = p.childNodes;
        for (var ci = 0; ci < childNodes.length; ci++) {
          var cn = childNodes[ci];
          if (cn.nodeType === 1 && cn.tagName && cn.tagName.toLowerCase().indexOf("span") !== -1) {
            var role = (cn.getAttribute("ttm:role") || cn.getAttribute("role") || "").toLowerCase();
            if (role === "x-translation") {
              var trTxt = (cn.textContent || "").trim();
              if (trTxt && (!inlineTrans || /[\u4e00-\u9fff]/.test(trTxt))) inlineTrans = trTxt;
              continue;
            }
            if (role === "x-roman") continue;
            var wTxt = cn.textContent || "";
            if (!wTxt) continue;
            var wb = cn.getAttribute("begin");
            var we = cn.getAttribute("end");
            if (wb !== null && wb !== "") {
              hasTimedSpan = true;
              var ws = parseTimeSec(wb);
              var wend = (we !== null && we !== "") ? parseTimeSec(we) : (ws + 0.35);
              if (wend <= ws) wend = ws + 0.15;
              words.push({ startSec: ws, endSec: wend, text: wTxt });
            } else {
              words.push({ startSec: begin, endSec: end, text: wTxt, plain: true });
            }
          } else if (cn.nodeType === 3) {
            var rawT = cn.nodeValue || "";
            if (rawT && words.length > 0) {
              var prev = words[words.length - 1];
              if (/^\s+$/.test(rawT)) {
                prev.text += " ";
              } else if (rawT.trim()) {
                words.push({ startSec: prev.endSec || begin, endSec: end, text: rawT, plain: true });
              }
            }
          }
        }

        var text = hasTimedSpan
          ? words.map(function (w) { return w.text; }).join("").replace(/\s+/g, " ").trim()
          : (p.textContent || "").replace(/\s+/g, " ").trim();
        if (!text) continue;
        var trans = transMap[keyAttr] || inlineTrans || "";
        // 过滤与原文完全相同的重复副行（例如英文歌的 x-roman）
        if (trans && trans.replace(/\s+/g, " ").trim().toLowerCase() === text.toLowerCase()) {
          trans = "";
        }
        lines.push({
          startSec: begin,
          endSec: end > begin ? end : (begin + 4),
          text: text,
          trans: trans,
          words: hasTimedSpan ? words : null,
        });
      }
      lines.sort(function (a, b) { return a.startSec - b.startSec; });
      return lines;
    } catch (_e) {
      return [];
    }
  }

  var firmwareWsRxPromise = null;
  var lastTearGestureState = null;

  function getFirmwareWsRx() {
    if (!firmwareWsRxPromise) {
      firmwareWsRxPromise = import("/_app/immutable/chunks/app-9bf1e40f.js")
        .then(function (m) { return m && m.w ? m.w : null; })
        .catch(function () { return null; });
    }
    return firmwareWsRxPromise;
  }

  function setTearGesture(enable) {
    var next = !!enable;
    if (lastTearGestureState === next) return;
    lastTearGestureState = next;
    try {
      getFirmwareWsRx().then(function (wsRx) {
        if (wsRx && typeof wsRx.EnableTearGesture === "function") {
          wsRx.EnableTearGesture(next);
        }
      });
    } catch (_e) {}
  }

  function syncTearGestureForEl(el) {
    if (!el) return;
    setTearGesture((el.scrollTop || 0) <= 2);
  }

  function probeOfflineFlacMeta(url, sizeBytes, deck) {
    var meta = {
      codec: /\.m4a$|\.alac$/i.test(url) ? "ALAC" : "FLAC",
      bitrateKbps: 0,
      sampleRate: 0,
      bitDepth: 0,
      channels: 0,
      sizeBytes: sizeBytes || 0,
      region: "USB",
    };
    if (sizeBytes && deck && isFinite(deck.duration) && deck.duration > 1) {
      meta.bitrateKbps = Math.round((sizeBytes * 8) / deck.duration / 1000);
    }
    state.audioMeta = meta;
    if (meta.codec !== "FLAC") return;
    try {
      fetch(url, { headers: { Range: "bytes=0-63" } })
        .then(function (r) { if(!r.ok)throw Error("metadata unavailable");
          if(!r.body || !r.body.getReader){
            if(r.status!==206 || !r.headers.get("Content-Length") || !(Number(r.headers.get("Content-Length"))<=64))throw Error("range unsupported");
            return r.arrayBuffer();
          }
          var reader=r.body.getReader(), head=new Uint8Array(64), count=0;
          async function readHeader(){
            try{
              while(count<64){
                var chunk=await reader.read();if(chunk.done)break;
                var part=chunk.value.subarray(0,64-count);head.set(part,count);count+=part.length;
              }
              return head.buffer.slice(0,count);
            } finally {reader.cancel().catch(function(){});}
          }
          return readHeader(); })
        .then(function (ab) {
          var b = new Uint8Array(ab);
          if (b.length >= 26 && b[0] === 0x66 && b[1] === 0x4c && b[2] === 0x61 && b[3] === 0x43) {
            var sr = (b[18] << 12) | (b[19] << 4) | (b[20] >> 4);
            var ch = ((b[20] >> 1) & 0x07) + 1;
            var bps = (((b[20] & 0x01) << 4) | (b[21] >> 4)) + 1;
            if (sr > 0) meta.sampleRate = sr;
            if (ch > 0) meta.channels = ch;
            if (bps > 0) meta.bitDepth = bps;
            if (!meta.bitrateKbps && sizeBytes && deck && isFinite(deck.duration) && deck.duration > 1) {
              meta.bitrateKbps = Math.round((sizeBytes * 8) / deck.duration / 1000);
            }
            if (state.panelOpen && state.activeSection === "diag") renderPanel();
          }
        })
        .catch(function () {});
    } catch (_e) {}
  }

  function formatAudioMetaSummary() {
    if (state.currentSource === "musickit") {
      return {
        badge: isSpotifyPlayingSource()?"OGG":"AAC ~256 kbps",
        detail: isSpotifyPlayingSource()?"Spotify 原声":"原生 MusicKit 流 · 256 kbps · 44.1 kHz · 2ch (AAC-LC)",
      };
    }
    var m = state.audioMeta || {};
    var parts = [];
    if (m.codec) parts.push(m.codec);
    if (m.bitDepth && m.sampleRate) {
      parts.push(m.bitDepth + "-bit / " + (m.sampleRate / 1000) + " kHz");
    } else if (m.sampleRate) {
      parts.push((m.sampleRate / 1000) + " kHz");
    }
    if (m.channels) parts.push(m.channels + "ch");
    var kbps = m.bitrateKbps || 0;
    if (!kbps && m.sizeBytes) {
      var dur = 0;
      if (isJocActiveSource() && window.__AM_JOC_PLAYER__) {
        dur = window.__AM_JOC_PLAYER__.getDuration();
      } else {
        var el = activeEl();
        if (el && isFinite(el.duration)) dur = el.duration;
      }
      if (dur > 1) {
        kbps = Math.round((m.sizeBytes * 8) / dur / 1000);
      }
    }
    if (kbps > 0) parts.push(kbps + " kbps");
    if (m.sizeBytes > 0) parts.push((m.sizeBytes / 1048576).toFixed(1) + " MB");
    if (m.region) parts.push("[" + m.region + "]");
    return {
      badge: kbps > 0 ? (kbps + " kbps") : (m.codec || "无损"),
      detail: parts.length ? parts.join(" · ") : "正在探测码率...",
    };
  }

  var lyricsReqSeq = 0;

  var lastFwProgressMs = 0;
  var lastFwProgressSec = -1;
  var latestSpotifyProgressSec = -1;
  var latestSpotifyProgressAt = 0;
  var latestSpotifyDurationSec = 0;
  var loggedSpotifyMdKeys = false;
  function extractArtistFromMeta(md) {
    if (md) {
      if (typeof md.artistName === "string" && md.artistName.trim()) return md.artistName.trim();
      if (typeof md.artist === "string" && md.artist.trim()) return md.artist.trim();
      if (Array.isArray(md.artists) && md.artists.length) {
        var names = md.artists.map(function (a) { return typeof a === "string" ? a : (a && a.name ? a.name : ""); }).filter(Boolean);
        if (names.length) return names.join(", ");
      }
      if (typeof md.subtitle === "string" && md.subtitle.trim()) return md.subtitle.trim();
      if (typeof md.secondary === "string" && md.secondary.trim()) return md.secondary.trim();
    }
    try {
      if (navigator.mediaSession && navigator.mediaSession.metadata && navigator.mediaSession.metadata.artist) {
        return String(navigator.mediaSession.metadata.artist).trim();
      }
    } catch (_e) {}
    return "";
  }
  function isSpotifyPlayingSource() {
    if(playingOwner)return playingOwner==="Spotify";
    if (state.currentTrack && state.currentTrack.source === "AppleMusic") return false;
    if (state.currentTrack && state.currentTrack.source === "Spotify") return true;
    if (lastActiveSource === "AppleMusic") return false;
    if (lastActiveSource === "Spotify") return true;

    return false;
  }

  var cachedFwWsRx = null;

  function shouldPushFirmwareProgress() {
    if(playingOwner && playingOwner!=="Spotify" && playingOwner!=="AppleMusic")return false;
    if (!state.lyricsLines.length) return false;
    if (isSpotifyPlayingSource() || isAppleRoute() || isSpotifyRoute()) return true;
    var s = String(lastActiveSource || "").toLowerCase();
    return s.indexOf("apple") !== -1 || s.indexOf("spotify") !== -1 || Boolean(state.currentTrack);
  }

  function pushProgressToFirmware(sec, force) {
    if (!state.settings.lyricsPushFirmware) return;
    if (!shouldPushFirmwareProgress()) return;
    if (!isFinite(sec) || sec < 0) return;
    var now = Date.now();
    if (!force && now - lastFwProgressMs < 28) return;
    if (!force && Math.abs(sec - lastFwProgressSec) < 0.015 && now - lastFwProgressMs < 1000) return;
    lastFwProgressMs = now;
    lastFwProgressSec = sec;
    try {
      if (cachedFwWsRx && typeof cachedFwWsRx.PlaybackTimeDidChangeHighFrequency === "function") {
        cachedFwWsRx.PlaybackTimeDidChangeHighFrequency(sec);
        return;
      }
      getFirmwareWsRx().then(function (wsRx) {
        if (!wsRx) return;
        cachedFwWsRx = wsRx;
        if (typeof wsRx.PlaybackTimeDidChangeHighFrequency === "function") {
          wsRx.PlaybackTimeDidChangeHighFrequency(sec);
        }
      });
    } catch (_e) {}
  }

  var latestSpotifyPlaying = null;
  var latestAllowedControls = null;
  var lastSpDomVal = -1;
  var lastSpDomChangeAt = 0;

  var cachedSpotifyMetadata=null,consumeSpotifyMetadata=function(){},lastMetadataKey="";
  function hookFirmwareNowPlaying() {
    if (wsNowPlayingHooked) return;
    wsNowPlayingHooked = true;
    // 只读监听：通过只读 subscribe 订阅 playbackStore，不修改 wsRx Proxy，彻底杜绝递归栈溢出
    try {
      import("/_app/immutable/chunks/playbackStore-b1b02990.js").then(function (mod) {
        if (!mod) return;
        if (mod.nowPlayingControls && typeof mod.nowPlayingControls.subscribe === "function") {
          mod.nowPlayingControls.subscribe(function (ctrl) {
            if (ctrl && typeof ctrl === "object") latestAllowedControls = ctrl;
          });
        }
        if (mod.nowPlayingState && typeof mod.nowPlayingState.subscribe === "function") {
          mod.nowPlayingState.subscribe(function (st) {
            if (st === null || st === undefined) return;
            var rawSt = (typeof st === "object" && st !== null && "state" in st) ? st.state : st;
            var rawSrc = (typeof st === "object" && st !== null && st.source) ? String(st.source) : "";
            if (rawSrc && rawSrc !== "Spotify" && rawSrc !== "spotify") return;
            var s = String(rawSt).toLowerCase();
            if (rawSt === true || s === "playing" || s === "play") {
              latestSpotifyPlaying = true;
            } else if (rawSt === false || s === "paused" || s === "pause" || s === "stopped" || s === "stop" || s === "idle") {
              latestSpotifyPlaying = false;
            }
          });
        }
        if (mod.nowPlayingDuration && typeof mod.nowPlayingDuration.subscribe === "function") {
          mod.nowPlayingDuration.subscribe(function (dur) {
            var d = Number(dur);
            if (isFinite(d) && d > 0) latestSpotifyDurationSec = d;
          });
        }
        if (mod.nowPlayingProgress && typeof mod.nowPlayingProgress.subscribe === "function") {
          mod.nowPlayingProgress.subscribe(function (prog) {
            var p = Number(prog);
            if (isFinite(p) && p >= 0) {
              latestSpotifyProgressSec = p;
              latestSpotifyProgressAt = Date.now();
            }
          });
        }
        if (!mod.nowPlayingMetadata || typeof mod.nowPlayingMetadata.subscribe !== "function") return;
        mod.nowPlayingMetadata.subscribe(function(md) {
          if(!md)return;
          var src=String(md.source||"");
          var sp=src==="Spotify" || String(md.id||"").indexOf("spotify:")===0;
          cachedSpotifyMetadata=sp ? md : null;
          syncPlayingOwner(src || (sp?"Spotify":""));
          if(sp && isSpotifyPlayingSource())consumeSpotifyMetadata(md);
        });
        function receiveTrack(md) {
          if(!md || !isSpotifyPlayingSource())return;
          if (!loggedSpotifyMdKeys) {
            loggedSpotifyMdKeys = true;
            try { console.log("[AM_LOSSLESS] SPOTIFY_MD_KEYS=" + Object.keys(md).join(",")); } catch (_e) {}
          }
          var song = String(md.songName || md.song || md.title || md.name || "").trim();
          var artist = extractArtistFromMeta(md);
          var album = String(md.albumName || md.album || "").trim();
          if (!song) return;
          lastActiveSource = "Spotify";
          var key = normalizeText(artist) + "::" + normalizeText(song);
          var metaKey=String(md.id||"")+"::"+key;
          // A delayed artist/ID field is not a new playback.
          var previousTrack=latestSpotifyTrack, id=String(md.id||"");
          if(previousTrack && normalizeText(previousTrack.title)===normalizeText(song) &&
              ((id && previousTrack.spotifyId===id) ||
               ((!id || !previousTrack.spotifyId) && (!artist || !previousTrack.artist || artistsMatch(previousTrack.artist,artist))))){
            if(!previousTrack.spotifyId)previousTrack.spotifyId=id;
            if(!previousTrack.artist && artist){
              previousTrack.artist=artist;lastSpotifyTrackKey=key;
              if(previousTrack.started)loadLyricsForTrack(previousTrack,state.currentMatched);
            }
            lastMetadataKey=metaKey;
            return;
          }
          if (metaKey !== lastMetadataKey) {
            var tracksAtStart=(state.offlineTracks||[]).slice();
            var startedAt=Date.now();
            ++lyricsReqSeq;
            state.lyricsLines=[];state.lyricsSource="";state.lyricsActiveIdx=-1;
            state.lyricsLoading=!!state.settings.lyricsEnabled;
            lyrUserScrollUntil=0;invalidateLyricsDomCache();
            lastMetadataKey=metaKey; spotifyPending=false; ++playReqSeq;
            var tr = {
              adamId: "",
              source: "Spotify",
              title: song,
              artist: artist,
              album: album,
              durationSec: latestSpotifyDurationSec || 0,
            };
            tr.spotifyId=id;
            latestSpotifyTrack = tr;
            lastSpotifyTrackKey = key;
            state.currentTrack = tr;
            if(state.lyricsOpen)renderLyricsPage();
            spotifyLyricStatus("正在获取歌词…");
            latestSpotifyProgressSec = 0;
            latestSpotifyProgressAt = Date.now();
            lastFwProgressMs = 0;
            lastFwProgressSec = -1;
            resetSmoothClock();
            spotifyLosslessActive = false;
            var mySpSeq = ++spotifyTrackChangeSeq;
            stopLosslessDecks();
            setSpotifyAudioMuted(false);
            state.currentSource = "musickit";
            state.currentMatched = null;
            pushBadgeToFirmware(true);
            try { console.log("[AM_LOSSLESS] SPOTIFY_TRACK_CHANGE title=" + song + " artist=" + artist + " dur=" + Math.round(latestSpotifyDurationSec || 0)); } catch (_e) {}
            var runSpotifyTakeover = function () {
              if (mySpSeq !== spotifyTrackChangeSeq || !isSpotifyPlayingSource()) return;
              if (!tr.artist) {
                var lateArtist = extractArtistFromMeta(md);
                if (lateArtist) {
                  tr.artist = lateArtist;
                  lastSpotifyTrackKey = normalizeText(lateArtist) + "::" + normalizeText(song);
                }
              }
              tr.started=true;
              var hit=spotifyStartHit(tr,tracksAtStart);
              tracksAtStart=null;
              if(hit && Date.now()-startedAt<1500)playSpotifyOfflineLossless(tr,hit,0);
              else console.info("[AM_LOSSLESS] SPOTIFY_NATIVE_START cache="+!!hit);
              loadLyricsForTrack(tr,hit);
              if(!hit)scheduleSpotifyAutoDownload(tr);
            };
            if (tr.artist) {
              // 已有歌手名时 0ms 立即预加载 FLAC，与 Spotify OGG 起播并行，显著减少需要 seek 的概率
              runSpotifyTakeover();
            } else {
              // 仅在 Spotify 晚一帧更新 mediaSession artist 时延迟 180ms 补抓
              setTimeout(runSpotifyTakeover, 180);
            }
          }
        }
        consumeSpotifyMetadata=receiveTrack;
        if(cachedSpotifyMetadata)receiveTrack(cachedSpotifyMetadata);
      }).catch(function () {wsNowPlayingHooked=false;});
    } catch (_e) {}
  }

  function spotifyLyricStatus(text){
    if(state.settings.lyricsPushFirmware && state.settings.lyricsEnabled)
      sendLyricsToFirmwareRaw("[00:00.00] "+text,"[00:00.00] ",true);
    else sendLyricsToFirmwareRaw("","");
  }
  function sendLyricsToFirmwareRaw(mainLrc, transLrc, enableBtn) {
    var request=lyricsReqSeq;
    try {
      var srcName = isSpotifyPlayingSource() ? "Spotify" : "AppleMusic";
      getFirmwareWsRx().then(function (wsRx) {
        if (!wsRx || request!==lyricsReqSeq) return;
        if (typeof wsRx.SendLyrics === "function") {
          wsRx.SendLyrics(srcName, mainLrc || "", transLrc || "");
        }
        if (enableBtn && typeof wsRx.UpdateAllowedPlayerControls === "function") {
          var c = latestAllowedControls;
          if (c) {
            wsRx.UpdateAllowedPlayerControls(
              c.next !== false,
              c.prev !== false,
              c.seek !== false,
              !!c.shuffle,
              !!c.repeat,
              !!c.vocals,
              true
            );
          } else {
            wsRx.UpdateAllowedPlayerControls(true, true, true, false, false, false, true);
          }
        }
      });
    } catch (_e) {}
  }

  function sanitizeFirmwareLyricText(str) {
    var s = String(str || "");
    if (!s) return "";
    // 1) 移除零宽字符、方向控制符、BOM 及控制字符
    s = s.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g, "");
    // 2) 移除 emoji 代理对及常见音符/图形符号（防止 Qt LyricsTableModel inFontUcs4 校验整首丢弃）
    s = s.replace(/[\uD800-\uDFFF]/g, "");
    s = s.replace(/[\u2600-\u27BF\u2B00-\u2BFF]/g, "");
    // 3) 兼容全角/异体空格
    s = s.replace(/[\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]/g, " ");
    return s;
  }

  function pushLyricsToFirmware(lines) {
    if (!state.settings.lyricsPushFirmware || !Array.isArray(lines) || !lines.length) {
      sendLyricsToFirmwareRaw("", "", false);
      return;
    }
    var wordLineCount = 0;
    var synthLineCount = 0;
    var mainLrc = lines.map(function (l, idx) {
      var lineTs = formatLrcTs(l.startSec);
      var lineStart = Math.max(0, Number(l.startSec) || 0);
      var nextLineStart = (idx + 1 < lines.length && isFinite(lines[idx + 1].startSec))
        ? lines[idx + 1].startSec
        : (isFinite(l.endSec) ? l.endSec : (lineStart + 4));
      if (l.words && l.words.length) {
        var hasTimed = false;
        var parts = [];
        for (var wi = 0; wi < l.words.length; wi++) {
          var w = l.words[wi];
          var wt = w ? sanitizeFirmwareLyricText(w.text) : "";
          if (!wt) continue;
          if (!w.plain && isFinite(w.startSec)) {
            hasTimed = true;
            parts.push(formatWordTs(w.startSec) + wt);
          } else {
            parts.push(wt);
          }
        }
        if (hasTimed && parts.length) {
          wordLineCount++;
          return lineTs + parts.join("").trim();
        }
      }
      // 无真实逐字时间戳（如网易云双语歌词）：按词/汉字插值生成 Enhanced LRC <mm:ss.xx>，激活车机原生逐字扫光
      var txt = sanitizeFirmwareLyricText(l.text).trim();
      var tokens = txt.match(/[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]|[^\s\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]+\s*/g);
      if (tokens && tokens.length >= 2) {
        var rawDur = Math.max(0.6, (nextLineStart > lineStart ? (nextLineStart - lineStart) : 3.5));
        var effDur = Math.min(rawDur * 0.92, Math.max(1.2, Math.min(9.0, txt.length * 0.28)));
        var weights = tokens.map(function (tk) { return Math.max(1, tk.trim().length); });
        var totalW = weights.reduce(function (a, b) { return a + b; }, 0) || 1;
        var accW = 0;
        var synthParts = [];
        for (var ti = 0; ti < tokens.length; ti++) {
          var tSec = lineStart + effDur * (accW / totalW);
          synthParts.push(formatWordTs(tSec) + tokens[ti]);
          accW += weights[ti];
        }
        synthLineCount++;
        return lineTs + synthParts.join("").trim();
      }
      return lineTs + txt;
    }).join("\n");
    try { console.log("[AM_LOSSLESS] FW_LYRICS_PUSH lines=" + lines.length + " wordLines=" + wordLineCount + " synthLines=" + synthLineCount); } catch (_e) {}
    var transLrc = state.settings.lyricsShowTranslation
      ? lines.filter(function (l) { return l.trans && sanitizeFirmwareLyricText(l.trans).trim(); }).map(function (l) { return formatLrcTs(l.startSec) + sanitizeFirmwareLyricText(l.trans).trim(); }).join("\n")
      : "";
    // 车机原生 handleGenericMessage 单参分支(无翻译)默认跳过未重写基类；传普通空格占位确保统一走双参分支且不被 inFontUcs4 拒绝
    if (!transLrc) transLrc = "[00:00.00] ";
    sendLyricsToFirmwareRaw(mainLrc, transLrc, true);
    lastFwProgressMs = 0;
    lastFwProgressSec = -1;
    setTimeout(function () {
      try {
        if (state.lyricsLines.length) pushProgressToFirmware(getCurrentPlaybackTimeSec(), true);
      } catch (_e) {}
    }, 120);
  }

  function lyricCacheKey(track) {
    if (!track) return "";
    if (track.adamId && /^\d+$/.test(String(track.adamId))) {
      return String(track.adamId);
    }
    var raw = normalizeText(track.artist) + "_" + normalizeText(track.title);
    if (!raw || raw === "_") return "";
    // FNV-1a 32-bit hash 生成安全 ASCII 文件名，兼容资料库 i.xxx 曲目
    var h = 2166136261;
    for (var i = 0; i < raw.length; i++) {
      h ^= raw.charCodeAt(i);
      h = (h + (h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24)) >>> 0;
    }
    return "t_" + h.toString(16);
  }

  function saveLyricsToUsbCache(track, rawXml, seq) {
    // 防污染：Spotify 曲目若未获取到准确歌手名，只做当前播放展示，不写入 U 盘缓存
    if (track && track.source === "Spotify" && !String(track.artist || "").trim()) return;
    var key = lyricCacheKey(track);
    if (!key || !rawXml || rawXml.indexOf("<") === -1) return;
    rememberLyricMeta(key, track);
    try {
      fetch("http://127.0.0.1:18766/__lyric_cache/" + encodeURIComponent(key) + ".ttml", {
        method: "POST",
        headers: { "Content-Type": "application/xml; charset=utf-8" },
        body: rawXml,
      })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (j) {
          if (j && j.ok) {
            refreshLyricsCacheList();
            if (seq != null && seq === lyricsReqSeq) {
              state.lyricsSource = "U 盘原生歌词缓存";
              if (state.lyricsOpen) renderLyricsPage();
            }
          }
        })
        .catch(function () {});
    } catch (_e) {}
  }

  function spotifyCatalog(tr){
    if(tr._catalogPromise)return tr._catalogPromise;
    var artists = [];
    var rawArtist = String(tr.artist || "").trim();
    if (rawArtist) artists.push(rawArtist);
    // 为中日英别名歌手（如 宇多田光 -> Hikaru Utada / 宇多田ヒカル / Utada）追加检索候选
    var nk = normalizeText(rawArtist);
    var group = ARTIST_SEARCH_ALIASES[nk];
    if (group) {
      for (var i = 0; i < group.length; i++) {
        if (artists.indexOf(group[i]) === -1) artists.push(group[i]);
      }
    } else if (/[&,、]/.test(rawArtist)) {
      // 多歌手组合：将其中已知中文别名替换为英文/日文名重试一次
      var replaced = rawArtist
        .replace(/宇多田光/g, "Hikaru Utada")
        .replace(/米津玄师/g, "Kenshi Yonezu")
        .replace(/魚韻|鱼韵/g, "Sakanaction");
      if (replaced !== rawArtist) artists.push(replaced);
    }
    if (!artists.length) artists.push("");

    function tryIdx(idx) {
      var art = artists[idx];
      var qs = "title=" + encodeURIComponent(tr.title) + "&artist=" + encodeURIComponent(art) +
        "&duration=" + Math.round(tr.durationSec || 0);
      return fetchJSON("/api/apple-search?" + qs).then(function (r) {
        if (r && r.ok && r.adamId) return r;
        if (idx + 1 < artists.length) return tryIdx(idx + 1);
        return r;
      });
    }

    tr._catalogPromise = tryIdx(0).then(function(r){
      if(!r || !r.ok || !r.adamId)delete tr._catalogPromise;
      return r;
    },function(err){delete tr._catalogPromise;throw err;});
    return tr._catalogPromise;
  }
  function loadLyricsForTrack(track, offlineHit, opts) {
    var opt = opts || {};
    var forceWrapperOnly = !!opt.forceWrapperOnly;
    var skipCache = !!opt.skipCache;
    var seq = ++lyricsReqSeq;
    if (!forceWrapperOnly) {
      state.lyricsLines = [];
      state.lyricsSource = "";
      state.lyricsActiveIdx = -1;
      if(track && track.source==="Spotify")spotifyLyricStatus("正在获取歌词…");
      else sendLyricsToFirmwareRaw("", "");
    }
    state.lyricsLoading = !!state.settings.lyricsEnabled;
    if (state.lyricsOpen) renderLyricsPage();
    if (!state.settings.lyricsEnabled) return;

    var wantBilingual = !!state.settings.lyricsShowTranslation;
    var originalTrack=track;
    var spotify=track && track.source==="Spotify";
    if(spotify)track=Object.assign({},track);
    var currentPriority = 0;
    if(spotify && !track.adamId){
      var map=loadLyricMetaMap();
      var ids=Object.keys(map).filter(function(id){
        var x=map[id];
        return /^\d+$/.test(id) && x && track.artist && normalizeText(x.artist)===normalizeText(track.artist)
          && normalizeText(x.title)===normalizeText(track.title);
      });
      if(ids.length===1)track.adamId=ids[0];
    }
    var hasSyncedLyrics = false;
    var hasWordSyncLyrics = false;
    function applyLyrics(rawText, srcLabel, priority, saveCache) {
      if (seq !== lyricsReqSeq) return false;
      var parsed = parseTtmlLyrics(rawText);
      if (!parsed.length) return false;
      var hasTiming = parsed.some(function (l) { return l && l.startSec > 0.01; });
      var transCount = parsed.filter(function (l) { return !!l.trans; }).length;
      var hasTrans = transCount > 0;
      var basePrio = priority || 1;
      var incomingWordSync = parsed.some(function (l) { return l.words && l.words.length > 0; });
      // 逐字优先、AM 优先；根据「双语开关」决定是否计入翻译权重
      // 开启双语: U盘逐字双语(4.0) > AM逐字双语(3.9) > 网易云逐字双语(3.7) > AM逐字单语(3.5) > 网易云逐字单语(3.3) > AM双语(2.9) > 网易云双语(2.7) > AM单语(2.5) > 网易云单语(2.3) > LRCLIB(1.0) > 静态(0.5)
      // 关闭双语: U盘逐字(4.0) > AM逐字(3.9) > 网易云逐字(3.7) > AM行级(2.9) > 网易云行级(2.7) > LRCLIB(1.0) > 静态(0.5)
      var prio = 0.5;
      if (hasTiming) {
        if (basePrio >= 4) {
          if (wantBilingual) {
            prio = incomingWordSync ? (hasTrans ? 4.0 : 3.5) : (hasTrans ? 2.7 : 2.3);
          } else {
            prio = incomingWordSync ? 4.0 : 2.7;
          }
        } else if (basePrio === 2) {
          if (wantBilingual) {
            prio = incomingWordSync ? (hasTrans ? 3.9 : 3.5) : (hasTrans ? 2.9 : 2.5);
          } else {
            prio = incomingWordSync ? 3.9 : 2.9;
          }
        } else if (basePrio === 3) {
          if (wantBilingual) {
            prio = incomingWordSync ? (hasTrans ? 3.7 : 3.3) : (hasTrans ? 2.7 : 2.3);
          } else {
            prio = incomingWordSync ? 3.7 : 2.7;
          }
        } else {
          prio = basePrio;
        }
      }
      if (hasTiming) {
        // Apple Music & Spotify 统一规则：开启翻译时，同步双语 > 逐字单语 > 逐行单语 > 兜底
        prio = basePrio === 1 ? 1 : 2 + (wantBilingual && hasTrans ? 4 : 0) + (incomingWordSync ? 2 : 0) +
          (basePrio === 2 ? 0.3 : basePrio === 4 ? 0.2 : 0.1);
      }
      // 低优先级或同优先级源不得覆盖已拿到的高优先级源
      if (state.lyricsLines.length && prio <= currentPriority) return true;
      currentPriority = prio;
      if (hasTiming) hasSyncedLyrics = true;
      if (incomingWordSync) hasWordSyncLyrics = true;
      state.lyricsLines = parsed;
      state.lyricsSource = srcLabel;
      state.lyricsActiveIdx = -1;
      state.lyricsLoading = false;
      try { console.log("[AM_LOSSLESS] LYRICS OK src=" + srcLabel + " prio=" + prio + " lines=" + parsed.length + " synced=" + hasTiming + " wordSync=" + incomingWordSync + " trans=" + transCount + " title=" + (track && track.title || "")); } catch (_e) {}
      if (saveCache && track) {
        // Keep Spotify fallback results separate from Apple catalog cache entries.
        var cacheTrack=spotify && basePrio===3 ? Object.assign({},track,{adamId:""}) : track;
        saveLyricsToUsbCache(cacheTrack, rawText, seq);
      }
      pushLyricsToFirmware(parsed);
      if (state.lyricsOpen) {
        renderLyricsPage();
        syncLyricsHighlight();
      }
      return true;
    }

    function finishLoading() {
      if (seq !== lyricsReqSeq) return;
      if (state.lyricsLoading) {
        state.lyricsLoading = false;
        if(track.source==="Spotify" && !state.lyricsLines.length)spotifyLyricStatus("暂无歌词");
        if (state.lyricsOpen) renderLyricsPage();
      }
    }

    // 1. 优先读取 U 盘原生歌词缓存 (.lyrics_cache/<key>.ttml)，其次才读 U 盘同名 .ttml/.lrc
    var tryOffline = Promise.resolve(false);
    if (!forceWrapperOnly && !skipCache) {
      var cacheKey = lyricCacheKey(track);
      var tryUsbCache = cacheKey
        ? fetchWithTimeout("http://127.0.0.1:18766/__lyric_cache/" + encodeURIComponent(cacheKey) + ".ttml", null, 2000)
            .then(function (r) { return r.ok ? r.text() : ""; })
            .then(function (txt) {
              if (!txt) return false;
              rememberLyricMeta(cacheKey, track);
              return applyLyrics(txt, "U 盘原生歌词缓存", 4, false);
            })
            .catch(function () { return false; })
        : Promise.resolve(false);

      tryOffline = tryUsbCache.then(function (hit) {
        if (hit || seq !== lyricsReqSeq) return hit;
        var lyrUrl = offlineHit && offlineHit.lyricUrl;
        if (!lyrUrl && offlineHit && offlineHit.streamUrl) {
          lyrUrl = offlineHit.streamUrl.replace(/\.(atmos\.m4a|flac|m4a|alac)$/i, ".ttml");
        }
        if (!lyrUrl) return false;
        return fetchWithTimeout(resolveStreamUrl(lyrUrl), null, 3000)
          .then(function (r) { return r.ok ? r.text() : ""; })
          .then(function (txt) { return txt ? applyLyrics(txt, "U 盘离线歌词", 3, false) : false; })
          .catch(function () { return false; });
      });
    }

    // 2. 离线未命中，或命中的是无时间轴静态歌词 / 旧版非逐字缓存：
    // 在线拉取优先级：Apple Music 双语逐字(3.8) > AM 双语(3.6) > 网易云双语(3.4) > AM 逐字单语(3.1) > AM 单语(2.6) > 网易云单语(2.4) > LRCLIB(1.0)
    tryOffline.then(function (ok) {
      var hasNumericAdamId = !!(track && track.adamId && /^\d+$/.test(String(track.adamId)));
      var needTranslation = wantBilingual && !state.lyricsLines.some(function(l){return l.trans;});
      var needUpgradeCache = ok && ((!hasWordSyncLyrics && hasNumericAdamId) || needTranslation || !hasSyncedLyrics);
      if ((ok && hasSyncedLyrics && !needUpgradeCache) || seq !== lyricsReqSeq) { finishLoading(); return; }
      var tasks = [];

      // 2.1 Apple Music 原生歌词（优先；命中旧版非逐字缓存时也会静默检查是否可升级为 AM 逐字双语）
      var canWrapper = (skipCache || !ok || needUpgradeCache) && hasNumericAdamId;
      function appleLyrics() {
        if(seq!==lyricsReqSeq)return false;
        var prefReg = state.settings.wrapperRegion || "in";
        var qsPref = "adamId=" + encodeURIComponent(track.adamId) + "&region=" + encodeURIComponent(prefReg);
        var wrapperTask = fetchWithTimeout(BRIDGE + "/api/wrapper/lyrics?" + qsPref, null, 15000)
          .then(function (r) { if (!r.ok) throw new Error("http " + r.status); return r.json(); })
          .then(function (j) {
            if (j && j.code === 0 && j.data && j.data.lyrics) {
              return applyLyrics(j.data.lyrics, "Apple Music 原生歌词 (" + (j.data.region || prefReg) + ")", 2, true);
            }
            throw new Error("empty");
          })
          .catch(function () {
            var base = String(state.settings.wrapperUrl || "https://wm.wol.moe").replace(/\/+$/, "");
            var headers = state.settings.wrapperToken ? { Authorization: "Bearer " + state.settings.wrapperToken } : {};
            var regs = prefReg === "cn" ? ["cn", "us"] : [prefReg, "cn"];
            return Promise.all(regs.map(function (reg) {
              return fetchWithTimeout(base + "/lyrics?adamId=" + encodeURIComponent(track.adamId) + "&region=" + encodeURIComponent(reg) + "&syllable=1&language=zh-Hans-CN", { headers: headers }, 12000)
                .then(function (r) { return r.json(); })
                .then(function (j) {
                  if (j && j.code === 0 && j.data && j.data.lyrics) {
                    return applyLyrics(j.data.lyrics, "Apple Music 原生歌词 (" + reg + ")", 2, true);
                  }
                  return false;
                })
                .catch(function () { return false; });
            })).then(function (arr) { return arr.some(Boolean); });
          })
          .then(function (got) {
            if (forceWrapperOnly && seq === lyricsReqSeq) {
              toast(got ? "已刷新 Apple Music 原生歌词并缓存至 U 盘" : "Apple Music 原生歌词暂未返回，请稍后重试");
            }
            return got;
          });
        return wrapperTask;
      }
      if(canWrapper)tasks.push(appleLyrics());
      else if(spotify && !hasNumericAdamId && track.artist){
        tasks.push(spotifyCatalog(originalTrack).then(function(r){
          if(seq!==lyricsReqSeq || !r || !r.ok || !/^\d+$/.test(String(r.adamId)))return false;
          track.adamId=String(r.adamId);
          if(skipCache)return appleLyrics();
          return fetchWithTimeout("http://127.0.0.1:18766/__lyric_cache/"+track.adamId+".ttml",null,2000)
            .then(function(resp){return resp.ok?resp.text():"";}).catch(function(){return "";})
            .then(function(txt){
              if(seq!==lyricsReqSeq)return false;
              if(txt){
                var cached=parseTtmlLyrics(txt);
                applyLyrics(txt,"Apple Music 本地缓存",4,false);
                if(cached.some(function(l){return l.startSec>0.01;}) &&
                   (!wantBilingual || cached.some(function(l){return l.trans;})))return true;
              }
              return appleLyrics();
            });
        }).catch(function(){return false;}));
      } else if (forceWrapperOnly) {
        toast("当前曲目无数字 catalogId，无法拉取 Apple Music 原生歌词");
      }

      // Run independently of catalog lookup, including timed caches without translation.
      if (!forceWrapperOnly && (!ok || !hasSyncedLyrics || needTranslation) && track && track.title) {
        var neQs = "title=" + encodeURIComponent(track.title) + "&artist=" + encodeURIComponent(track.artist || "");
        if (track.durationSec && track.durationSec > 10) neQs += "&duration=" + encodeURIComponent(Math.round(track.durationSec));
        var neTask = timedJSON(BRIDGE + "/api/netease-lyrics?" + neQs, {}, 10000)
          .then(function (j) {
            if(seq!==lyricsReqSeq)return false;
            if (j && j.ok && (j.yrc || j.lrc)) {
              var trTxt = j.ytlrc || j.tlyric || "";
              var ttml = j.yrc ? yrcPairToTtml(j.yrc, trTxt) : "";
              var usedYrc = !!ttml;
              if (wantBilingual && ttml && j.lrc && j.tlyric && !parseTtmlLyrics(ttml).some(function(l){return l.trans;})){
                var paired=lrcPairToTtml(j.lrc,j.tlyric);
                if(paired && parseTtmlLyrics(paired).some(function(l){return l.trans;})){ttml=paired;usedYrc=false;}
              }
              if (!ttml && j.lrc) ttml = lrcPairToTtml(j.lrc, j.tlyric || "");
              if (ttml) {
                var lbl = usedYrc
                  ? (trTxt ? "网易云逐字双语歌词" : "网易云逐字歌词")
                  : (j.tlyric ? "网易云双语歌词" : (j.synced ? "网易云同步歌词" : "网易云纯文本歌词"));
                return applyLyrics(ttml, lbl, 3, !!(j.synced || usedYrc));
              }
            }
            return false;
          })
          .catch(function () { return false; }).then(function(hit){
            if(spotify && seq===lyricsReqSeq)console.info("[AM_LOSSLESS] NETEASE_LYRICS "+(hit?"matched":"unavailable"));
            return hit;
          });
        tasks.push(neTask);
      }

      // 2.3 兜底：LRCLIB（网易云与 Apple Music 均未命中带时间戳歌词时触发，优先级 1）
      if (!forceWrapperOnly && !(ok && hasSyncedLyrics) && state.settings.lyricsUseLrclib && track && track.title) {
        var delayMs = (canWrapper || tasks.length) ? 1500 : 0;
        var lrcTask = new Promise(function (resolve) {
          setTimeout(function () {
            if (seq !== lyricsReqSeq || currentPriority >= 2) { resolve(false); return; }
            var lqs = "title=" + encodeURIComponent(track.title) + "&artist=" + encodeURIComponent(track.artist || "");
            fetchWithTimeout(BRIDGE + "/api/lrclib?" + lqs, null, 6000)
              .then(function (r) { if (!r.ok) throw new Error("http " + r.status); return r.json(); })
              .then(function (j) {
                if (j && j.ok && j.lyrics) {
                  resolve(applyLyrics(j.lyrics, j.synced ? "LRCLIB 同步歌词" : "LRCLIB 纯文本歌词", 1, false));
                  return;
                }
                resolve(false);
              })
              .catch(function () {
                var directQs = "track_name=" + encodeURIComponent(track.title) + "&artist_name=" + encodeURIComponent(track.artist || "");
                fetchWithTimeout("https://lrclib.net/api/get?" + directQs, null, 7000)
                  .then(function (r) { return r.ok ? r.json() : null; })
                  .then(function (j) {
                    var lrc = j && (j.syncedLyrics || j.plainLyrics);
                    resolve(lrc ? applyLyrics(lrc, j.syncedLyrics ? "LRCLIB 同步歌词" : "LRCLIB 纯文本歌词", 1, false) : false);
                  })
                  .catch(function () { resolve(false); });
              });
          }, delayMs);
        });
        tasks.push(lrcTask);
      }

      if (!tasks.length) { finishLoading(); return; }
      Promise.all(tasks).then(finishLoading, finishLoading);
    });
  }

  function getCurrentPlaybackTimeSec() {
    if (spotifyLosslessActive && isSpotifyPlayingSource()) {
      if (isJocActiveSource()) return window.__AM_JOC_PLAYER__.getCurrentTime();
      var spEl = activeEl();
      if (spEl && isFinite(spEl.currentTime)) return spEl.currentTime;
    }
    if (isSpotifyPlayingSource()) {
      var domT = readSpotifyTimeSec();
      if (domT > 0.05 || spotifyMedia()) {
        if (Math.abs(domT - lastSpDomVal) > 0.005) {
          lastSpDomVal = domT;
          lastSpDomChangeAt = Date.now();
        }
        return domT;
      }
      if (latestSpotifyProgressAt > 0 && latestSpotifyProgressSec > 0.05) {
        return latestSpotifyProgressSec;
      }
      return domT;
    }
    if (isJocActiveSource()) {
      return window.__AM_JOC_PLAYER__.getCurrentTime();
    }
    if (state.currentSource !== "musickit") {
      var el = activeEl();
      if (el && isFinite(el.currentTime)) return el.currentTime;
    }
    try {
      var mk = window.MusicKit && window.MusicKit.getInstance && window.MusicKit.getInstance();
      if (mk && typeof mk.currentPlaybackTime === "number") {
        var mkT = mk.currentPlaybackTime;
        // 切歌前 3.5 秒内，过滤原生 MusicKit 残留的上一首歌大时间戳，防止歌词瞬间跳到底部
        if (trackStartedAt) {
          var wall = Math.max(0, (Date.now() - trackStartedAt) / 1000);
          if (wall < 3.5 && mkT > wall + 3.0) return 0;
        }
        return mkT;
      }
    } catch (_e) {}
    return 0;
  }

  var smoothClock = { raw: -1, anchorTime: 0, anchorMs: 0, lastSmooth: 0, rawChangeMs: 0 };

  function resetSmoothClock() {
    smoothClock.raw = -1;
    smoothClock.anchorTime = 0;
    smoothClock.anchorMs = 0;
    smoothClock.lastSmooth = 0;
    smoothClock.rawChangeMs = 0;
  }

  function isPlaybackRunning() {
    if (spotifyLosslessActive && isSpotifyPlayingSource()) {
      if (isJocActiveSource()) return window.__AM_JOC_PLAYER__.isPlaying();
      var spDeck = activeEl();
      if (spDeck && spDeck.src) return !spDeck.paused && !spDeck.ended;
    }
    if (isSpotifyPlayingSource()) {
      var live=spotifyMedia();
      if(live && live.readyState>=2)return !live.paused && !live.ended;
      if (latestSpotifyPlaying !== null) return latestSpotifyPlaying;
      var domAge = lastSpDomChangeAt ? (Date.now() - lastSpDomChangeAt) : 99999;
      if (domAge < 4000) return true;
      var spAge = latestSpotifyProgressAt ? (Date.now() - latestSpotifyProgressAt) : 99999;
      return spAge < 4000;
    }
    if (isJocActiveSource()) {
      return window.__AM_JOC_PLAYER__.isPlaying();
    }
    if (state.currentSource !== "musickit") {
      var el = activeEl();
      if (el) return !el.paused && !el.ended;
    }
    try {
      var mk = window.MusicKit && window.MusicKit.getInstance && window.MusicKit.getInstance();
      if (mk) {
        if (typeof mk.isPlaying === "boolean") return mk.isPlaying;
        if (typeof mk.playbackState === "number") return mk.playbackState === 2;
      }
    } catch (_e) {}
    return true;
  }

  function getSmoothPlaybackTimeSec() {
    var raw = getCurrentPlaybackTimeSec();
    var now = (window.performance && window.performance.now) ? window.performance.now() : Date.now();
    var playing = isPlaybackRunning();
    if (!playing || smoothClock.raw < 0) {
      smoothClock.raw = raw;
      smoothClock.anchorTime = raw;
      smoothClock.anchorMs = now;
      smoothClock.lastSmooth = raw;
      smoothClock.rawChangeMs = now;
      return raw;
    }
    var pred = smoothClock.anchorTime + (now - smoothClock.anchorMs) / 1000;
    var isSp = isSpotifyPlayingSource();
    var snapThresh = isSp ? 1.35 : 0.45;
    var stallLimitMs = isSp ? 4500 : 1800;
    if (Math.abs(raw - smoothClock.raw) > 0.001) {
      smoothClock.raw = raw;
      smoothClock.rawChangeMs = now;
      if (Math.abs(raw - pred) > snapThresh) {
        smoothClock.anchorTime = raw;
        smoothClock.anchorMs = now;
        smoothClock.lastSmooth = raw;
        return raw;
      }
      // 温和收敛锚点，避免阶梯跳变或倒退
      var blended = Math.max(smoothClock.lastSmooth, pred * 0.72 + raw * 0.28);
      smoothClock.anchorTime = blended;
      smoothClock.anchorMs = now;
      smoothClock.lastSmooth = blended;
      return blended;
    }
    // 若底层时间超时未更新（缓冲/停顿），停止外推
    if (now - smoothClock.rawChangeMs > stallLimitMs) {
      return smoothClock.lastSmooth;
    }
    var next = Math.max(smoothClock.lastSmooth, pred);
    smoothClock.lastSmooth = next;
    return next;
  }

  var internalSeekUntil = 0;

  function syncLocalPlayerSeek(sec) {
    if (!isFinite(sec) || sec < 0) return;
    resetSmoothClock();
    if (isJocActiveSource()) {
      try { window.__AM_JOC_PLAYER__.seek(sec); } catch (_e) {}
    } else if (state.currentSource !== "musickit") {
      var el = activeEl();
      if (el && el.src) {
        try {
          if (isFinite(el.duration) && el.duration > 1) {
            el.currentTime = Math.min(el.duration - 0.3, sec);
          } else {
            el.currentTime = sec;
          }
        } catch (_e) {}
      }
    }
  }

  function seekPlaybackTo(sec) {
    internalSeekUntil = Date.now() + 900;
    syncLocalPlayerSeek(sec);
    if(isSpotifyPlayingSource()){
      var live=spotifyMedia();
      if(live)try{live.currentTime=sec;}catch(_){}
      return;
    }
    try {
      var mk = window.MusicKit && window.MusicKit.getInstance && window.MusicKit.getInstance();
      if (mk && typeof mk.seekToTime === "function") mk.seekToTime(sec);
    } catch (_e) {}
  }

  var lyricsRafId = 0;
  var cachedLyrNodes = null;
  var cachedActiveIdx = -2;
  var cachedWordSpans = null;
  var cachedFillEl = null;
  var cachedTransFillEl = null;
  var lyrUserScrollUntil = 0;

  function invalidateLyricsDomCache() {
    cachedLyrNodes = null;
    cachedActiveIdx = -2;
    cachedWordSpans = null;
    cachedFillEl = null;
    cachedTransFillEl = null;
  }

  function scrollLyricsNodeToCenter(page, node, instant) {
    if (!page || !node) return;
    var head = page.querySelector(".am-lyr-head");
    var headH = head ? head.offsetHeight : 58;
    var pRect = page.getBoundingClientRect();
    var nRect = node.getBoundingClientRect();
    // 扣除顶部标题栏高度，将当前播放行（含双语译文）精准对齐到可视区 46% 黄金视觉中心
    var visualCenterY = pRect.top + headH + (pRect.height - headH) * 0.46;
    var nodeCenterY = nRect.top + (nRect.height / 2);
    var targetTop = Math.max(0, page.scrollTop + (nodeCenterY - visualCenterY));
    try {
      page.scrollTo({ top: targetTop, behavior: instant ? "auto" : "smooth" });
    } catch (_e) {
      page.scrollTop = targetTop;
    }
  }

  function updateLyricsWordProgress(activeNode, line, t) {
    if (!activeNode || !line) return;
    if (cachedActiveIdx !== state.lyricsActiveIdx) {
      cachedActiveIdx = state.lyricsActiveIdx;
      cachedWordSpans = (line.words && line.words.length) ? activeNode.querySelectorAll(".am-lyr-w") : null;
      cachedFillEl = cachedWordSpans ? null : activeNode.querySelector(".am-lyr-line-fill");
      cachedTransFillEl = activeNode.querySelector(".am-lyr-trans-fill");
    }
    var dur = Math.max(0.4, (line.endSec || (line.startSec + 4)) - line.startSec);
    var lpct = Math.max(0, Math.min(100, ((t - line.startSec) / dur) * 100));
    var lval = lpct.toFixed(1) + "%";

    if (cachedWordSpans && cachedWordSpans.length) {
      for (var k = 0; k < cachedWordSpans.length; k++) {
        var sp = cachedWordSpans[k];
        var ws = parseFloat(sp.getAttribute("data-s"));
        var we = parseFloat(sp.getAttribute("data-e"));
        var pct = 0;
        if (t >= we) pct = 100;
        else if (t > ws && we > ws) pct = ((t - ws) / (we - ws)) * 100;
        var val = pct.toFixed(1) + "%";
        if (sp._lastP !== val) {
          sp._lastP = val;
          sp.style.setProperty("--p", val);
        }
      }
    } else if (cachedFillEl) {
      if (cachedFillEl._lastP !== lval) {
        cachedFillEl._lastP = lval;
        cachedFillEl.style.setProperty("--p", lval);
      }
    }
    if (cachedTransFillEl && cachedTransFillEl._lastP !== lval) {
      cachedTransFillEl._lastP = lval;
      cachedTransFillEl.style.setProperty("--p", lval);
    }
  }

  function syncLyricsHighlight() {
    if (!state.lyricsOpen || !state.lyricsLines.length) return;
    // 若整份歌词没有任何时间轴（静态无时间戳歌词，如 itunes:timing="None"），保持顶部清晰展示供自由滑动，绝不滚到最后一行
    var hasAnyTiming = state.lyricsLines.some(function (l) { return l && l.startSec > 0.01; });
    if (!hasAnyTiming) {
      var staticPage = document.getElementById("am-lyrics-page");
      if (staticPage && state.lyricsActiveIdx !== -99) {
        state.lyricsActiveIdx = -99;
        staticPage.querySelectorAll(".am-lyr-line").forEach(function (n) {
          n.classList.remove("active");
          n.style.opacity = "0.9";
        });
      }
      return;
    }
    var t = getSmoothPlaybackTimeSec();
    var idx = -1;
    for (var i = 0; i < state.lyricsLines.length; i++) {
      if (state.lyricsLines[i].startSec <= t + 0.06) idx = i;
      else break;
    }
    var page = document.getElementById("am-lyrics-page");
    if (!page) return;
    if (!cachedLyrNodes) {
      cachedLyrNodes = page.querySelectorAll(".am-lyr-line");
    }
    var nodes = cachedLyrNodes;
    if (idx !== state.lyricsActiveIdx) {
      state.lyricsActiveIdx = idx;
      cachedActiveIdx = -2;
      for (var j = 0; j < nodes.length; j++) {
        if (j === idx) {
          nodes[j].classList.add("active");
        } else {
          nodes[j].classList.remove("active");
        }
      }
      if (idx >= 0 && nodes[idx] && Date.now() > lyrUserScrollUntil) {
        scrollLyricsNodeToCenter(page, nodes[idx], false);
      }
    }
    if (idx >= 0 && nodes[idx]) {
      updateLyricsWordProgress(nodes[idx], state.lyricsLines[idx], t);
    }
  }

  function startLyricsRaf() {
    if (lyricsRafId) return;
    function tick() {
      if (!state.lyricsOpen) {
        lyricsRafId = 0;
        return;
      }
      syncLyricsHighlight();
      lyricsRafId = window.requestAnimationFrame(tick);
    }
    lyricsRafId = window.requestAnimationFrame(tick);
  }

  function stopLyricsRaf() {
    if (lyricsRafId) {
      try { window.cancelAnimationFrame(lyricsRafId); } catch (_e) {}
      lyricsRafId = 0;
    }
  }

  var playReqSeq = 0;
  var trackStartedAt = 0;

  function isSameTrack(a, b) {
    if (!a || !b) return false;
    if (a.adamId && b.adamId && String(a.adamId) === String(b.adamId)) return true;
    var ntA = normalizeText(a.title);
    var ntB = normalizeText(b.title);
    return !!(ntA && ntA === ntB && normalizeText(a.artist) === normalizeText(b.artist));
  }

  function playOfflineAtmosTrack(url, hit, opts) {
    opts = opts || {};
    var reqSeq = opts.reqSeq;
    return loadJocPlayer().then(function (jp) {
      if (reqSeq != null && reqSeq !== playReqSeq) return "superseded";
      return jp.playOffline(url, {
        mode: "speaker",
        gainDb: 12,
        startSec: opts.startSec || 0,
        getStartOffset: opts.getStartOffset,
        fadeInMs: opts.fadeInMs || 0,
        onBeforePlay: function () {
          if (reqSeq == null || reqSeq === playReqSeq) {
            if (isSpotifyPlayingSource())return;
            if (opts.smoothCrossfade) smoothCrossfadeFromMusicKit(null, opts.fadeInMs || 240);
            else setMusicKitMuted(true);
          }
        },
        onEnded: function () {
          if (reqSeq == null || reqSeq === playReqSeq) {
            onDeckEnded();
          }
        },
        onError: function (err) {
          if (reqSeq != null && reqSeq !== playReqSeq) return;
          if(spotifyLosslessActive || spotifyPending){releaseSpotify("杜比播放失败，恢复 Spotify");return;}
          stopLosslessDecks();
          state.currentSource = "musickit";
          state.lastReason = "杜比软解异常已自动恢复原版 AAC (" + (err && err.message ? err.message : "err") + ")";
          updateBadge();
          if (state.panelOpen) renderPanel();
        },
      }).then(function (info) {
        if (reqSeq != null && reqSeq !== playReqSeq) {
          try { jp.stop(); } catch (_e) {}
          return "superseded";
        }
        var sz = (hit && hit.sizeBytes) || 0;
        var dur = (info && info.durationSec) || 0;
        state.audioMeta = {
          codec: "Dolby Atmos (JOC WASM · Speaker 2.0)",
          bitrateKbps: (sz > 0 && dur > 1) ? Math.round((sz * 8) / dur / 1000) : 768,
          sampleRate: (info && info.sampleRate) || 48000,
          bitDepth: 24,
          channels: 2,
          sizeBytes: sz,
        };
        atmosLocalUrl=url; rememberLocal(url);
        return "offline-atmos";
      });
    });
  }

  function playTrackWithFallback(track, useCrossfade) {
    if (playingOwner && playingOwner!=="AppleMusic") return Promise.resolve("superseded");
    var hasManualPick = Boolean(manualOfflinePick && Date.now() < manualOfflinePick.expiresAt);
    // 若同一首歌已在离线播放且未暂停（且非用户手动切换 FLAC/ATMOS），原生切歌事件到达时直接跳过，避免砍断重播卡顿
    if (!useCrossfade && !hasManualPick && isSameTrack(state.currentTrack, track) && state.currentSource.indexOf("offline-") === 0) {
      if (isJocActiveSource() && window.__AM_JOC_PLAYER__.isPlaying()) {
        setMusicKitMuted(true);
        return Promise.resolve(state.currentSource);
      }
      var curEl = activeEl();
      if (curEl && curEl.src && !curEl.paused && !curEl.ended) {
        setMusicKitMuted(true);
        return Promise.resolve(state.currentSource);
      }
    }
    var reqSeq = ++playReqSeq;
    trackStartedAt = Date.now();
    resetSmoothClock();
    ensureDecks();
    // 若已能在本地离线列表同步命中，立刻预静音原生 MusicKit，零等待直接播放离线无损/杜比
    var preHit = (state.settings.qualityMode!=="musickit" && state.settings.enabled && state.settings.preferOffline && state.offlineTracks && state.offlineTracks.length)
      ? matchFromLocalList(state.offlineTracks, track.adamId, track.title, track.artist)
      : null;
    if (!useCrossfade) {
      stopLosslessDecks();
      if (preHit) {
        setMusicKitMuted(true);
        track.source = "AppleMusic";
        lastActiveSource = "AppleMusic";
        state.currentMatched = preHit;
        state.currentTrack = track;
        var fastUrl = resolveStreamUrl(preHit.streamUrl);
        var preIsAtmos = isAtmosFile(preHit);
        var fastTag = preIsAtmos ? "offline-atmos" : (preHit.format === "flac" ? "offline-flac" : "offline-alac");
        state.currentSource = fastTag;
        state.lastReason = "";
        updateBadge();
        // 歌词异步加载，绝不阻塞音频首帧出声
        setTimeout(function () {
          if (reqSeq === playReqSeq) loadLyricsForTrack(track, preHit);
        }, 0);
        if (preIsAtmos) {
          setMusicKitMuted(false);
          state.currentSource = "musickit";
          updateBadge();
          return Promise.resolve("musickit");
        }
        var fastDeck = decks[state.activeDeck];
        return tryPlayUrlFast(fastDeck, fastUrl, fastTag, 6500).then(function (tag) {
          if (reqSeq !== playReqSeq) {
            try { fastDeck.pause(); } catch (_e) {}
            return "superseded";
          }
          setMusicKitMuted(true);
          state.currentSource = tag;
          probeOfflineFlacMeta(fastUrl, preHit.sizeBytes || 0, fastDeck);
          try {
            console.log("[AM_LOSSLESS] FAST PLAY source=" + tag + " title=" + (track.title || "") + " url=" + fastUrl);
          } catch (_e) {}
          updateBadge();
          if (state.panelOpen) renderPanel();
          return tag;
        }).catch(function () {
          if (reqSeq !== playReqSeq) return "superseded";
          setMusicKitMuted(false);
          state.currentSource = "musickit";
          updateBadge();
          return "musickit";
        });
      }
      setMusicKitMuted(false);
      state.currentSource = "musickit";
      state.audioMeta = null;
      updateBadge();
    }
    track.source = "AppleMusic";
    lastActiveSource = "AppleMusic";
    state.currentTrack = track;
    state.currentMatched = null;
    state.lastReason = "";

    var s = state.settings;
    if (!s.enabled || s.qualityMode === "musickit") {
      stopLosslessDecks();
      state.currentSource = "musickit";
      state.lastReason = "设置选择原始 MusicKit 最高音质";
      loadLyricsForTrack(track, null);
      updateBadge();
      return Promise.resolve("musickit");
    }

    var targetKey = useCrossfade ? standbyKey() : state.activeDeck;
    var deck = decks[targetKey];
    var prevDeck = decks[state.activeDeck];

    var startChain = Promise.resolve(null);
    if (s.preferOffline) {
      var ensureList = (state.offlineTracks && state.offlineTracks.length > 0)
        ? Promise.resolve(state.offlineTracks)
        : refreshOfflineList().then(function () { return state.offlineTracks || []; });
      startChain = ensureList.then(function (list) {
        var localHit = matchFromLocalList(list, track.adamId, track.title, track.artist) || localDolby(list,track);
        if (localHit) {
          state.currentMatched = localHit;
          return {
            url: resolveStreamUrl(localHit.streamUrl),
            source: isAtmosFile(localHit) ? "offline-atmos" : localHit.format === "flac" ? "offline-flac" : "offline-alac",
            hit: localHit,
          };
        }
        return null;
      }).catch(function () { return null; });
    }

    return startChain.then(function (offlineCandidate) {
      if (reqSeq !== playReqSeq) return "superseded";
      loadLyricsForTrack(track, state.currentMatched);
      var list = [];
      if (offlineCandidate) list.push(offlineCandidate);
      list = list.concat(buildCandidateChain(track));

      var idx = 0;
      function tryOnlineWasm() {
        if (reqSeq !== playReqSeq) return Promise.reject(new Error("superseded"));
        if (!track.adamId || !/^\d+$/.test(String(track.adamId))) {
          return Promise.reject(new Error("非数字 catalogId，无法在线解码"));
        }
        return loadWasmPlayer().then(function (wp) {
          if (reqSeq !== playReqSeq) throw new Error("superseded");
          stopActiveWasm();
          var ac = typeof AbortController === "function" ? new AbortController() : null;
          activeWasmAbort = ac;
          deck.volume = useCrossfade ? 0 : 1;
          return wp.playLossless(deck, {
            adamId: track.adamId,
            region: s.wrapperRegion || "in",
            maxSampleRate: s.maxSampleRate || 192000,
            prefer: s.qualityMode === "flac" ? "flac" : (s.qualityMode === "alac" ? "alac" : "auto"),
            preferDolby: false,
            bridgeUrl: BRIDGE,
            wrapperUrl: s.wrapperUrl,
            wrapperToken: s.wrapperToken,
            signal: ac ? ac.signal : undefined,
            getStartOffset: function () {
              if (useCrossfade) return 0;
              var real = getRealMusicKitTime();
              if (real > 0.3) return real;
              return trackStartedAt ? Math.max(0, (Date.now() - trackStartedAt) / 1000) : 0;
            },
            onBeforePlay: function () {
              if (reqSeq === playReqSeq) {
                setMusicKitMuted(true);
              }
            },
            onRuntimeError: function (err) {
              if (reqSeq !== playReqSeq) return;
              stopLosslessDecks();
              state.currentSource = "musickit";
              state.lastReason = "在线流中断已自动切回 MusicKit (" + (err && err.message ? err.message : "err") + ")";
              updateBadge();
              if (state.panelOpen) renderPanel();
            },
          });
        }).then(function (info) {
          if (reqSeq !== playReqSeq) {
            try { info.stop(); } catch (_e) {}
            return "superseded";
          }
          wasmStopHandle = info.stop;
          var srcTag = info.format === "atmos" ? "wrapper-atmos" : (info.format === "alac" ? "wrapper-alac" : "wrapper-flac");
          setMusicKitMuted(true);
          state.currentSource = srcTag;
          state.audioMeta = {
            codec: (info.format || "flac").toUpperCase() + " (WASM)",
            bitrateKbps: info.bandwidth ? Math.round(info.bandwidth / 1000) : 0,
            sampleRate: info.sampleRate || 0,
            bitDepth: info.bitDepth || 24,
            channels: info.format === "atmos" ? 6 : 2,
            sizeBytes: 0,
            region: info.region || "",
          };
          state.lastReason = info.sampleRate ? ("WASM " + info.format.toUpperCase() + " " + (info.bitDepth || 24) + "bit/" + (info.sampleRate / 1000) + "kHz [" + info.region + "]") : "";
          try {
            console.log("[AM_LOSSLESS] WASM PLAY source=" + srcTag + " title=" + (track.title || "") + " id=" + track.adamId + " region=" + info.region);
          } catch (_e) {}
          // 开启「边听边存」且未离线命中时，检测到 U 盘已挂载即自动加入后台下载队列
          if (s.autoDownloadOnPlay && !state.currentMatched && track.adamId && /^\d+$/.test(String(track.adamId))) {
            if (state.status && state.status.usbMounted) {
              enqueueDownloadTrack(track);
            }
          }
          if (useCrossfade && prevDeck && prevDeck !== deck && !prevDeck.paused) {
            runCrossfade(prevDeck, deck, targetKey, (s.autoMixDurationSec || 6) * 1000);
          } else {
            if (prevDeck && prevDeck !== deck) {
              try { prevDeck.pause(); } catch (_e) {}
            }
            deck.volume = 1;
            state.activeDeck = targetKey;
          }
          updateBadge();
          if (state.panelOpen) renderPanel();
          return srcTag;
        });
      }

      function nextAttempt() {
        if (idx < list.length) {
          var c = list[idx++];
          if (c.source === "offline-atmos") {
            stopActiveWasm();
            return playOfflineAtmosTrack(c.url, c.hit || state.currentMatched, {
              reqSeq: reqSeq,
              getStartOffset: function () {
                var off = getRealMusicKitTime();
                return off > 1.8 ? off : 0;
              },
              fadeInMs: 120,
            }).then(function (srcTag) {
              if (srcTag === "superseded" || reqSeq !== playReqSeq) return "superseded";
              setMusicKitMuted(true);
              state.currentSource = srcTag;
              state.lastReason = "";
              try { console.log("[AM_LOSSLESS] JOC PLAY source=" + srcTag + " title=" + (track.title || "") + " url=" + c.url); } catch (_e) {}
              updateBadge();
              if (state.panelOpen) renderPanel();
              return srcTag;
            }).catch(function (err) {
              state.lastReason = "offline-atmos 失败 (" + (err && err.message ? err.message : "err") + ")";
              return nextAttempt();
            });
          }
          if (c.source.indexOf("offline-") === 0) {
            stopActiveWasm();
            deck.volume = useCrossfade ? 0 : 1;
            return tryPlayUrl(deck, c.url, c.source, 6500, useCrossfade).then(function (srcTag) {
              if (reqSeq !== playReqSeq) {
                try { deck.pause(); } catch (_e) {}
                return "superseded";
              }
              setMusicKitMuted(true);
              state.currentSource = srcTag;
              state.lastReason = "";
              probeOfflineFlacMeta(c.url, state.currentMatched ? state.currentMatched.sizeBytes : 0, deck);
              try {
                console.log("[AM_LOSSLESS] PLAY source=" + srcTag + " title=" + (track.title || "") + " artist=" + (track.artist || "") + " url=" + c.url);
              } catch (_e) {}
              if (useCrossfade && prevDeck && prevDeck !== deck && !prevDeck.paused) {
                runCrossfade(prevDeck, deck, targetKey, (s.autoMixDurationSec || 6) * 1000);
              } else {
                if (prevDeck && prevDeck !== deck) {
                  try { prevDeck.pause(); } catch (_e) {}
                }
                deck.volume = 1;
                state.activeDeck = targetKey;
              }
              updateBadge();
              if (state.panelOpen) renderPanel();
              return srcTag;
            }).catch(function (err) {
              state.lastReason = c.source + " 失败 (" + (err && err.message ? err.message : "err") + ")";
              return nextAttempt();
            });
          }
        }
        // 离线未命中或失败后：默认不再在线实时接管（避免车机网速波动卡顿），改为稳播原生 AAC + 后台自动离线下载
        if (!s.onlineTakeover) {
          if (reqSeq !== playReqSeq) return "superseded";
          stopLosslessDecks();
          setMusicKitMuted(false);
          state.currentSource = "musickit";
          if (s.autoDownloadOnPlay && track.adamId && /^\d+$/.test(String(track.adamId)) && state.status && state.status.usbMounted) {
            state.lastReason = "未命中 U 盘离线，稳播原生 AAC 并已加入后台自动下载";
            setTimeout(function () {
              if (reqSeq === playReqSeq) enqueueDownloadTrack(track);
            }, 300);
          } else {
            state.lastReason = "未命中 U 盘离线，当前稳播原生 AAC（可在设置中开启在线接管）";
          }
          updateBadge();
          if (state.panelOpen) renderPanel();
          return "musickit";
        }
        return tryOnlineWasm().catch(function (wErr) {
          if (reqSeq !== playReqSeq) return "superseded";
          // AutoMix 提前预加载下一首失败时，绝不打断正在播放的当前无损曲目，也不解除原生静音
          if (useCrossfade) {
            try { console.log("[AM_LOSSLESS] AUTOMIX preload skipped: " + (wErr && wErr.message ? wErr.message : "err")); } catch (_e) {}
            return "automix-skip";
          }
          stopLosslessDecks();
          setMusicKitMuted(false);
          state.currentSource = "musickit";
          state.lastReason = "在线无损回退 MusicKit (" + (wErr && wErr.message ? wErr.message : "err") + ")";
          try {
            console.log("[AM_LOSSLESS] FALLBACK musickit title=" + (track.title || "") + " reason=" + state.lastReason);
          } catch (_e) {}
          updateBadge();
          if (state.panelOpen) renderPanel();
          return "musickit";
        });
      }
      return nextAttempt();
    });
  }

  function onDeckTimeUpdate(_deck) {
    // AutoMix 已移除
  }

  function onDeckEnded() {
    if(spotifyLosslessActive || spotifyPending){releaseSpotify("已恢复 Spotify 队列");return;}
    if (trackStartedAt && Date.now() - trackStartedAt < 5000) return;
    try {
      var mk = window.MusicKit && window.MusicKit.getInstance && window.MusicKit.getInstance();
      if (mk && mk.skipToNextItem) mk.skipToNextItem();
    } catch (_e) {}
  }

  function extractTrack(item) {
    if (!item) return null;
    var attr = item.attributes || {};
    var pp = attr.playParams || {};
    var id = String(
      pp.catalogId ||
      (item.id && /^\d+$/.test(String(item.id)) ? item.id : "") ||
      pp.id ||
      item.id ||
      ""
    );
    if (!id && !attr.name) return null;
    return {
      adamId: id,
      title: attr.name || "",
      artist: attr.artistName || "",
      album: attr.albumName || "",
    };
  }

  var pauseDebounceTimer = null;

  // Firmware awaits stop before SET_QUEUE_START and already handles a rejected stop.
  function installQueueStopGuard(mk, limitMs) {
    if (typeof mk.stop !== "function" || mk.stop.__tlGuard) return;
    var stop = mk.stop;
    function guardedStop(options) {
      var result = stop.apply(this, arguments);
      if (!options || !Object.prototype.hasOwnProperty.call(options, "endReasonType") ||
          !result || typeof result.then !== "function") return result;
      return new Promise(function (resolve, reject) {
        var timer = setTimeout(function () {
          console.warn("[AM_LOSSLESS] QUEUE_STOP_TIMEOUT " + limitMs);
          reject(new Error("MusicKit pre-queue stop timed out"));
        }, limitMs);
        Promise.resolve(result).then(function (value) {
          clearTimeout(timer);
          resolve(value);
        }, function (err) {
          clearTimeout(timer);
          reject(err);
        });
      });
    }
    guardedStop.__tlGuard = true;
    try {
      mk.stop = guardedStop;
      if (mk.stop === guardedStop) console.info("[AM_LOSSLESS] QUEUE_STOP_GUARD tl-3.5.1");
    } catch (e) { console.warn("[AM_LOSSLESS] QUEUE_STOP_GUARD unavailable"); }
  }

  function hookMusicKit() {
    if (state.mkHooked) return;
    try {
      if (!window.MusicKit || !window.MusicKit.getInstance) return;
      var mk = window.MusicKit.getInstance();
      if (!mk || !mk.addEventListener) return;
      installQueueStopGuard(mk, 10000);
      state.mkHooked = true;
      mk.addEventListener("nowPlayingItemDidChange", function (ev) {
        lastObservedMkTime = -1;
        var tr = extractTrack((ev && ev.item) || mk.nowPlayingItem);
        if (tr) playTrackWithFallback(tr, false);
      });
      // Hook 原生进度条拖动：拦截 seekToTime 并监听 playbackTimeDidChange 跳变，同步到离线 FLAC / JOC 杜比
      if (typeof mk.seekToTime === "function" && !mk.__amLosslessSeekHooked) {
        var origSeekToTime = mk.seekToTime.bind(mk);
        mk.__amLosslessSeekHooked = true;
        mk.seekToTime = function (sec) {
          var t = Number(sec);
          if (isFinite(t) && t >= 0 && Date.now() > internalSeekUntil && state.currentSource !== "musickit") {
            internalSeekUntil = Date.now() + 700;
            lastObservedMkTime = t;
            syncLocalPlayerSeek(t);
          }
          return origSeekToTime(sec);
        };
      }
      var lastObservedMkTime = -1;
      mk.addEventListener("playbackTimeDidChange", function (ev) {
        if(playingOwner && playingOwner!=="AppleMusic")return;
        var mkT = (ev && typeof ev.currentPlaybackTime === "number")
          ? ev.currentPlaybackTime
          : (typeof mk.currentPlaybackTime === "number" ? mk.currentPlaybackTime : -1);
        if (!isFinite(mkT) || mkT < 0) return;
        var prevT = lastObservedMkTime;
        lastObservedMkTime = mkT;
        if (state.currentSource === "musickit") return;
        if (Date.now() < internalSeekUntil) return;
        if (trackStartedAt && Date.now() - trackStartedAt < 2500) return;
        // 仅当原生进度发生明显非自然跳变 (>2.0s) 且与当前播放器差值 >2.2s 时触发同步拖动
        if (prevT >= 0 && Math.abs(mkT - prevT) > 2.0) {
          var curT = getCurrentPlaybackTimeSec();
          if (Math.abs(mkT - curT) > 2.2) {
            internalSeekUntil = Date.now() + 700;
            syncLocalPlayerSeek(mkT);
          }
        }
      });
      mk.addEventListener("playbackStateDidChange", function () {
        if(playingOwner && playingOwner!=="AppleMusic")return;
        if (state.currentSource === "musickit") return;
        var st = mk.playbackState;
        // 切去 Spotify/其他音源或 MusicKit 明确停止/结束时，立刻停止无损/杜比接管并恢复原生音频通道
        if (st === 0 || st === 4 || st === 5 || st === 10) {
          if (pauseDebounceTimer) {
            clearTimeout(pauseDebounceTimer);
            pauseDebounceTimer = null;
          }
          stopLosslessDecks();
          state.currentSource = "musickit";
          updateBadge();
          try { console.log("[AM_LOSSLESS] MK_STOPPED state=" + st + " -> stopped lossless deck"); } catch (_e) {}
          return;
        }
        if (isJocActiveSource()) {
          try {
            if (pauseDebounceTimer) {
              clearTimeout(pauseDebounceTimer);
              pauseDebounceTimer = null;
            }
            if (st === 3) {
              pauseDebounceTimer = setTimeout(function () {
                if (isJocActiveSource() && mk.playbackState === 3 && window.__AM_JOC_PLAYER__.isPlaying()) {
                  window.__AM_JOC_PLAYER__.pause();
                }
              }, 300);
            } else if (st === 2 && !window.__AM_JOC_PLAYER__.isPlaying()) {
              setMusicKitMuted(true);
              window.__AM_JOC_PLAYER__.resume();
            }
          } catch (_e) {}
          return;
        }
        var el = activeEl();
        if (!el || !el.src) return;
        try {
          if (pauseDebounceTimer) {
            clearTimeout(pauseDebounceTimer);
            pauseDebounceTimer = null;
          }
          if (st === 3) {
            // 300ms 防抖，避免 MusicKit 内部缓冲状态瞬切误暂停无损播放
            pauseDebounceTimer = setTimeout(function () {
              if (state.currentSource !== "musickit" && mk.playbackState === 3 && !el.paused) {
                el.pause();
              }
            }, 300);
          } else if (st === 2 && el.paused) {
            setMusicKitMuted(true);
            el.play().catch(function () {});
          }
        } catch (_e) {}
      });
    } catch (_e) {}
  }

  var MAX_CONCURRENT_DOWNLOADS = 1;
  var activeDownloadTasks = [];
  var downloadQueue = [];
  var lastDlPanelRenderAt = 0;

  function findActiveDownloadTask(id) {
    for (var i = 0; i < activeDownloadTasks.length; i++) {
      if (activeDownloadTasks[i].id === id) return activeDownloadTasks[i];
    }
    return null;
  }

  function removeActiveDownloadTask(id) {
    for (var i = activeDownloadTasks.length - 1; i >= 0; i--) {
      if (activeDownloadTasks[i].id === id) activeDownloadTasks.splice(i, 1);
    }
  }

  function formatSpeed(bps) {
    if (!bps || bps <= 0) return "--";
    if (bps >= 1048576) return (bps / 1048576).toFixed(2) + " MB/s";
    return Math.round(bps / 1024) + " KB/s";
  }

  function upsertHistory(item) {
    var list = state.downloadHistory || [];
    var idx = -1;
    for (var i = 0; i < list.length; i++) {
      if (list[i].id === item.id) { idx = i; break; }
    }
    if (idx >= 0) list[idx] = Object.assign({}, list[idx], item);
    else list.unshift(item);
    state.downloadHistory = list;
    saveDownloadHistory(list);
  }

  function updateDownloadProgressUI(forceRender) {
    var pill = document.getElementById("am-dl-progress-pill");
    if (pill) {
      if (activeDownloadTasks.length) {
        pill.style.display = "inline-flex";
        var qSuffix = downloadQueue.length ? (" (+" + downloadQueue.length + ")") : "";
        if (activeDownloadTasks.length === 1) {
          var t0 = activeDownloadTasks[0];
          var fmtLbl = t0.fmtLabel || "FLAC";
          pill.className = "am-pill dlprog " + (fmtLbl==="ATMOS"?"atmos":"flac");
          pill.textContent = fmtLbl + " " + t0.pct + "% · " + formatSpeed(t0.speedBps) + qSuffix;
        } else {
          var sumPct = 0;
          var sumSpeed = 0;
          for (var i = 0; i < activeDownloadTasks.length; i++) {
            sumPct += (activeDownloadTasks[i].pct || 0);
            sumSpeed += (activeDownloadTasks[i].speedBps || 0);
          }
          var avgPct = Math.round(sumPct / activeDownloadTasks.length);
          pill.className = "am-pill dlprog";
          pill.textContent = activeDownloadTasks.length + "首并行 " + avgPct + "% · " + formatSpeed(sumSpeed) + qSuffix;
        }
      } else {
        pill.style.display = "none";
      }
    }
    if (state.panelOpen && (state.activeSection === "downloads" || state.activeSection === "usb" || state.activeSection === "diag")) {
      var now = Date.now();
      if (forceRender || (now - lastDlPanelRenderAt) >= 250) {
        lastDlPanelRenderAt = now;
        renderPanel();
      }
    }
  }

  function renderDownloadCardHtml() {
    if (!activeDownloadTasks.length) return "";
    return activeDownloadTasks.map(function (t, idx) {
      var mb = ((t.bytesDone || 0) / 1048576).toFixed(1);
      var qInfo = (idx === activeDownloadTasks.length - 1 && downloadQueue.length)
        ? (" · 队列剩余 " + downloadQueue.length + " 首")
        : "";
      return '<div class="am-dl-card" style="' + (idx > 0 ? "margin-top:8px;" : "") + '">' +
        '<div class="am-dl-top">' +
          '<div class="am-dl-name">' + esc(t.fileName) + "</div>" +
          '<div class="am-dl-stat">' + t.pct + "% · " + esc(formatSpeed(t.speedBps)) + " · " + mb + " MB</div>" +
        "</div>" +
        '<div class="am-dl-bar-bg"><div class="am-dl-bar-fill" style="width:' + t.pct + '%"></div></div>' +
        '<div class="am-sub" style="margin-top:8px;">' + esc(t.text) + qInfo + "</div>" +
      "</div>";
    }).join("");
  }

  function startOneDownload(job) {
    var controller = new AbortController(), idleTimer;
    function heartbeat(){
      clearTimeout(idleTimer);
      idleTimer=setTimeout(function(){controller.abort();},60000);
    }
    heartbeat();
    var taskObj = {
      id: job.id,
      adamId: job.adamId,
      title: job.title,
      artist: job.artist,
      fileName: job.fileName,
      fmtLabel: "FLAC",
      pct: 1,
      speedBps: 0,
      bytesDone: 0,
      text: "获取音轨信息...",
    };
    activeDownloadTasks.push(taskObj);
    upsertHistory({
      id: job.id,
      kind: "song",
      adamId: job.adamId,
      title: job.title,
      artist: job.artist,
      fileName: job.fileName,
      status: "downloading",
      statusText: "下载中",
      pct: 1,
      speedBps: 0,
      bytes: 0,
      updatedAt: Date.now(),
    });
    updateDownloadProgressUI(true);

    loadWasmPlayer().then(function (wp) {
      if (!wp || typeof wp.downloadLosslessFlac !== "function") {
        throw new Error("WASM 下载模块未就绪");
      }
      return wp.downloadLosslessFlac({
        signal: controller.signal,
        adamId: job.adamId,
        fileName: job.fileName,
        region: state.settings.wrapperRegion || "in",
        maxSampleRate: state.settings.maxSampleRate || 192000,
        preferDolby: false,
        bridgeUrl: BRIDGE,
        wrapperUrl: state.settings.wrapperUrl,
        wrapperToken: state.settings.wrapperToken,
        onProgress: function (pct, text, stats) {
          heartbeat();
          var cur = findActiveDownloadTask(job.id);
          if (cur) {
            cur.pct = pct;
            cur.text = text;
            if (stats) {
              cur.speedBps = stats.speedBps || 0;
              cur.bytesDone = stats.bytesDone || 0;
              if (stats.format === "atmos") {
                cur.fmtLabel = "ATMOS";
              } else if (stats.format === "flac") {
                cur.fmtLabel = "FLAC";
              }
              if (stats.fileName) {
                cur.fileName = stats.fileName;
                job.fileName = stats.fileName;
              }
            }
            if (text && (text.indexOf("ATMOS") !== -1 || text.indexOf("杜比") !== -1)) {
              cur.fmtLabel = "ATMOS";
            } else if (text && (text.indexOf("FLAC") !== -1 || text.indexOf("转码") !== -1)) {
              cur.fmtLabel = "FLAC";
            }
            upsertHistory({
              id: job.id,
              fileName: cur.fileName,
              format: cur.fmtLabel,
              pct: pct,
              speedBps: cur.speedBps,
              bytes: cur.bytesDone,
              statusText: text,
              updatedAt: Date.now(),
            });
            updateDownloadProgressUI(false);
          }
        },
      });
    }).then(function (info) {
      var bytes = (info && info.bytes) || 0;
      var mb = (bytes / 1048576).toFixed(1);
      var finalFileName = (info && info.fileName) || job.fileName;
      var finalFmt = (info && info.format === "atmos") ? "ATMOS" : "FLAC";
      job.fileName = finalFileName;
      upsertHistory({
        id: job.id,
        fileName: finalFileName,
        format: finalFmt,
        status: "done",
        statusText: "已下载 " + finalFmt + " 至 U 盘",
        pct: 100,
        bytes: bytes,
        speedBps: 0,
        updatedAt: Date.now(),
      });
      toast("下载完成 [" + finalFmt + " · " + mb + " MB]: " + finalFileName);
      refreshOfflineList().then(function (list) {
        if (isSpotifyPlayingSource()) return;
        // 仅当用户开启「下载完成后立即热切」且当前仍在播原生 AAC 时，才中途交叉淡变切到刚落盘的 U 盘曲目
        if (playingOwner==="AppleMusic" && state.settings.switchAfterDownload && state.currentSource === "musickit" && isSameTrack(state.currentTrack, job)) {
          var hit = matchFromLocalList(list || state.offlineTracks, job.adamId, job.title, job.artist);
          if (hit) {
            var url = resolveStreamUrl(hit.streamUrl);
            state.currentMatched = hit;
            if (isAtmosFile(hit)) {
              var curSeq = playReqSeq;
              playOfflineAtmosTrack(url, hit, {
                reqSeq: curSeq,
                getStartOffset: function () { return getRealMusicKitTime() + 0.08; },
                fadeInMs: 240,
                smoothCrossfade: true,
              }).then(function (t) {
                if (t === "superseded" || curSeq !== playReqSeq) return;
                state.currentSource = t;
                state.lastReason = "已自动切换至刚下载的 U 盘杜比 (JOC WASM)";
                updateBadge();
                toast("已自动切至 U 盘杜比: " + (job.title || ""));
                if (state.panelOpen) renderPanel();
              }).catch(function () {});
            } else {
              ensureDecks();
              var d = decks[state.activeDeck];
              var tag = String(hit.format).toLowerCase() === "flac" ? "offline-flac" : "offline-alac";
              d.volume = 0;
              var appleSwitchSeq=playReqSeq;
              tryPlayUrl(d, url, tag, 6500, false, true).then(function (t) {
                if(appleSwitchSeq!==playReqSeq || playingOwner!=="AppleMusic" || !isSameTrack(state.currentTrack,job))return;
                state.currentSource = t;
                state.lastReason = "已自动切换至刚下载的 U 盘无损";
                probeOfflineFlacMeta(url, hit.sizeBytes || 0, d);
                updateBadge();
                toast("已自动切至 U 盘无损: " + (job.title || ""));
                smoothCrossfadeFromMusicKit(d, 240);
                if (state.panelOpen) renderPanel();
              }).catch(function () {
                if(appleSwitchSeq===playReqSeq && playingOwner==="AppleMusic")try { d.volume = 1; } catch (_e) {}
              });
            }
          }
        }
      });
    }).catch(function (err) {
      var msg = (err && err.message) ? err.message : "未知错误";
      if(/未包含 ALAC 无损音轨/.test(msg)){
        upsertHistory({id:job.id,status:"skipped",noAlac:true,statusText:msg,speedBps:0,updatedAt:Date.now()});
        return;
      }
      if((controller.signal.aborted || /network|failed to fetch|timeout|timed out|load failed/i.test(msg)) && (job.retries||0)<2){
        job.retries=(job.retries||0)+1;
        job.retryAt=Date.now()+(job.retries===1?3000:12000);
        downloadQueue.push(job);
        upsertHistory({id:job.id,status:"queued",statusText:"网络中断，准备重试 "+job.retries+"/2",updatedAt:Date.now()});
        setTimeout(processDownloadQueue,job.retryAt-Date.now()+50);
        return;
      }
      upsertHistory({
        id: job.id,
        status: "failed",
        statusText: msg,
        speedBps: 0,
        updatedAt: Date.now(),
      });
      toast("下载失败: " + msg);
    }).then(function () {
      clearTimeout(idleTimer);
      removeActiveDownloadTask(job.id);
      updateDownloadProgressUI(true);
      processDownloadQueue();
    });
  }

  function processDownloadQueue() {
    while (activeDownloadTasks.length < MAX_CONCURRENT_DOWNLOADS && downloadQueue.length) {
      if(navigator.onLine===false)return;
      var index=downloadQueue.findIndex(function(x){return !x.retryAt || x.retryAt<=Date.now();});
      if(index<0)return;
      startOneDownload(downloadQueue.splice(index,1)[0]);
    }
  }

  var spotifyAutoDlTimer = 0;
  var spotifyAutoDlTried = {};

  function scheduleSpotifyAutoDownload(tr) {
    if (spotifyAutoDlTimer) {
      clearTimeout(spotifyAutoDlTimer);
      spotifyAutoDlTimer = 0;
    }
    if (!tr || !tr.title) return;
    if (!state.settings.autoDownloadOnPlay) return;
    var key = normalizeText(tr.artist) + "::" + normalizeText(tr.title);
    if(Object.keys(spotifyAutoDlTried).length>=128)delete spotifyAutoDlTried[Object.keys(spotifyAutoDlTried)[0]];
    if (!key || spotifyAutoDlTried[key]) return;
    // 延迟 1.5s 再匹配下载，防止快速连切时无效请求
    spotifyAutoDlTimer = setTimeout(function () {
      spotifyAutoDlTimer = 0;
      if (!state.settings.autoDownloadOnPlay) return;
      if (!isSpotifyPlayingSource()) return;
      if (!state.currentTrack || (normalizeText(state.currentTrack.artist) + "::" + normalizeText(state.currentTrack.title)) !== key) return;
      var usbOk = Boolean((state.status && state.status.usbMounted) || (state.offlineTracks && state.offlineTracks.length > 0));
      if (!usbOk) return;
      // 先查本地 U 盘是否已离线同一首歌
      var localHit = matchFromLocalList(state.offlineTracks || [], "", tr.title, tr.artist);
      if (localHit && spotifyMatch([localHit],tr)) {
        spotifyAutoDlTried[key] = "offline";
        try { console.log("[AM_LOSSLESS] SPOTIFY_AUTO_DL SKIP already_offline title=" + tr.title + " file=" + localHit.fileName); } catch (_e) {}
        return;
      }
      spotifyAutoDlTried[key] = "pending";
      spotifyCatalog(tr).then(function (r) {
        if (!r || !r.ok || !r.adamId || !/^\d+$/.test(String(r.adamId))) {
          spotifyAutoDlTried[key] = "miss";
          try { console.log("[AM_LOSSLESS] SPOTIFY_AUTO_DL MISS title=" + tr.title + " artist=" + (tr.artist || "")); } catch (_e) {}
          return;
        }
        if(!isSpotifyPlayingSource() || state.currentTrack!==tr){delete spotifyAutoDlTried[key];return;}
        tr.catalogMatch={id:String(r.adamId),title:normalizeText(r.title||tr.title),artist:normalizeText(r.artist||tr.artist)};
        if(Object.keys(spotifyCatalogCache).length>=128)delete spotifyCatalogCache[Object.keys(spotifyCatalogCache)[0]];
        spotifyCatalogCache[key] = tr.catalogMatch;

        // Existing catalog match can have a localized title.
        var hit2 = matchFromLocalList(state.offlineTracks || [], r.adamId, r.title || tr.title, r.artist || tr.artist);
        if (hit2 && spotifyMatch([hit2],tr)) {
          spotifyAutoDlTried[key] = "offline";
          try { console.log("[AM_LOSSLESS] SPOTIFY_AUTO_DL SKIP matched_offline adamId=" + r.adamId + " file=" + hit2.fileName); } catch (_e) {}
          return;
        }
        spotifyAutoDlTried[key] = "queued";
        try { console.log("[AM_LOSSLESS] SPOTIFY_AUTO_DL MATCH adamId=" + r.adamId + " score=" + (r.score || 0) + " amTitle=" + (r.title || "") + " amArtist=" + (r.artist || "")); } catch (_e) {}
        enqueueDownloadTrack({
          adamId: String(r.adamId),
          title: r.title || tr.title,
          artist: r.artist || tr.artist,
          album: r.album || tr.album || "",
        });
      }).catch(function () {
        delete spotifyAutoDlTried[key];
      });
    }, 1500);
  }

  function enqueueDownloadTrack(tr, forceFormat) {
    if (!tr || !tr.adamId) {
      toast("当前没有可下载的 Apple Music 曲目");
      return;
    }
    if (!/^\d+$/.test(String(tr.adamId))) {
      toast("当前曲目无数字 catalogId，无法从 wrapper 下载");
      return;
    }
    var usbOk = Boolean((state.status && state.status.usbMounted) || (state.offlineTracks && state.offlineTracks.length > 0));
    if (!usbOk) {
      toast("未检测到 U 盘 (" + state.settings.usbMountPath + ")");
      return;
    }
    var safeArtist = String(tr.artist || "Unknown").replace(/[\\/:*?"<>|]+/g, "_").trim();
    var safeTitle = String(tr.title || tr.adamId).replace(/[\\/:*?"<>|]+/g, "_").trim();
    var fileName = safeArtist + " - " + safeTitle + ".flac";
    var fmtTag = "FLAC";
    if(!forceFormat && unavailableAlac(tr))return;
    var jobId = "song_" + String(tr.adamId) + "_flac";
    if (findActiveDownloadTask(jobId) || downloadQueue.some(function (q) { return q.id === jobId; })) {
      toast("已在下载队列中 [" + fmtTag + "]: " + safeTitle);
      return;
    }
    var job = {
      id: jobId,
      adamId: String(tr.adamId),
      title: tr.title || "",
      artist: tr.artist || "",
      fileName: fileName,
      forceFormat: forceFormat || "",
    };
    downloadQueue.push(job);
    upsertHistory({
      id: jobId,
      kind: "song",
      adamId: job.adamId,
      title: job.title,
      artist: job.artist,
      fileName: fileName,
      format: fmtTag,
      status: "queued",
      statusText: "排队等待下载 " + fmtTag,
      pct: 0,
      speedBps: 0,
      bytes: 0,
      updatedAt: Date.now(),
    });
    var poolFull = activeDownloadTasks.length >= MAX_CONCURRENT_DOWNLOADS;
    toast(poolFull ? ("已加入下载队列 [" + fmtTag + "]: " + safeTitle) : ("开始并行下载 [" + fmtTag + "]: " + safeTitle));
    updateDownloadProgressUI(true);
    processDownloadQueue();
  }

  var forceWrapperBusy = false;

  function forceWrapperCurrentTrack() {
    var tr = state.currentTrack;
    if (!tr || !tr.adamId) {
      toast("当前没有正在播放的曲目");
      return;
    }
    if (!/^\d+$/.test(String(tr.adamId))) {
      toast("当前曲目无数字 catalogId，无法请求 wrapper");
      state.lastReason = "非数字 catalogId (" + tr.adamId + ")，无法走 wrapper";
      if (state.panelOpen) renderPanel();
      return;
    }
    if (forceWrapperBusy) return;
    forceWrapperBusy = true;
    var reqSeq = ++playReqSeq;
    ensureDecks();
    stopActiveWasm();
    var deck = decks[state.activeDeck];
    var s = state.settings;
    state.lastReason = "正在强制请求 wrapper (" + (s.wrapperUrl || "https://wm.wol.moe") + ")...";
    toast("正在强制请求 wrapper 无损...");
    if (state.panelOpen) renderPanel();

    loadWasmPlayer().then(function (wp) {
      if (reqSeq !== playReqSeq) throw new Error("已切歌，本次请求取消");
      var ac = typeof AbortController === "function" ? new AbortController() : null;
      activeWasmAbort = ac;
      deck.volume = 1;
      return wp.playLossless(deck, {
        adamId: tr.adamId,
        region: s.wrapperRegion || "in",
        maxSampleRate: s.maxSampleRate || 192000,
        prefer: s.qualityMode === "flac" ? "flac" : (s.qualityMode === "alac" ? "alac" : "auto"),
        preferDolby: false,
        bridgeUrl: BRIDGE,
        wrapperUrl: s.wrapperUrl,
        wrapperToken: s.wrapperToken,
        signal: ac ? ac.signal : undefined,
        // 强制模式不拦截 >10.5s，从 0:00 安全接管播放
        getStartOffset: function () { return 0; },
        onBeforePlay: function () {
          if (reqSeq === playReqSeq) setMusicKitMuted(true);
        },
        onRuntimeError: function (err) {
          if (reqSeq !== playReqSeq) return;
          stopLosslessDecks();
          state.currentSource = "musickit";
          state.lastReason = "在线流中断已自动切回 MusicKit (" + (err && err.message ? err.message : "err") + ")";
          updateBadge();
          if (state.panelOpen) renderPanel();
        },
      });
    }).then(function (info) {
      forceWrapperBusy = false;
      if (reqSeq !== playReqSeq) {
        try { info.stop(); } catch (_e) {}
        return;
      }
      wasmStopHandle = info.stop;
      var srcTag = info.format === "atmos" ? "wrapper-atmos" : (info.format === "alac" ? "wrapper-alac" : "wrapper-flac");
      setMusicKitMuted(true);
      state.currentSource = srcTag;
      state.audioMeta = {
        codec: (info.format || "flac").toUpperCase() + " (WASM)",
        bitrateKbps: info.bandwidth ? Math.round(info.bandwidth / 1000) : 0,
        sampleRate: info.sampleRate || 0,
        bitDepth: info.bitDepth || 24,
        channels: info.format === "atmos" ? 6 : 2,
        sizeBytes: 0,
        region: info.region || "",
      };
      state.lastReason = "强制切换成功 · " + info.format.toUpperCase() + " [" + info.region + "]";
      updateBadge();
      toast("已切换到在线 wrapper " + info.format.toUpperCase() + " [" + info.region + "]");
      if (state.panelOpen) renderPanel();
    }).catch(function (err) {
      forceWrapperBusy = false;
      var msg = (err && err.message) ? err.message : "请求失败";
      state.lastReason = "强制请求 wrapper 失败: " + msg;
      toast("wrapper 请求失败: " + msg);
      if (state.panelOpen) renderPanel();
    });
  }

  function downloadCurrentTrack(forceFormat) {
    enqueueDownloadTrack(state.currentTrack, forceFormat);
  }

  function switchToNativeAac() {
    var curT = getCurrentPlaybackTimeSec();
    stopLosslessDecks();
    setMusicKitMuted(false);
    state.currentSource = "musickit";
    state.audioMeta = null;
    state.lastReason = "手动切换至原生 AAC 播放";
    try {
      var mk = window.MusicKit && window.MusicKit.getInstance && window.MusicKit.getInstance();
      if (mk) {
        if (curT > 0.5 && typeof mk.currentPlaybackTime === "number" && Math.abs(mk.currentPlaybackTime - curT) > 1.5 && typeof mk.seekToTime === "function") {
          mk.seekToTime(curT);
        }
        if (mk.playbackState !== 2 && typeof mk.play === "function") {
          mk.play().catch(function () {});
        }
      }
    } catch (_e) {}
    updateBadge();
    toast("已切换为原生 AAC");
    if (state.panelOpen) renderPanel();
  }

  function deleteUsbTrack(fileName) {
    if (!fileName) return;
    fetch("http://127.0.0.1:18766/__delete_track/" + encodeURIComponent(fileName), { method: "POST" })
      .then(function (r) { return r.json(); })
      .then(function (j) {
        if (!j || !j.ok) throw new Error((j && j.error) || "删除失败");
        if (state.currentMatched && state.currentMatched.fileName === fileName) {
          stopLosslessDecks();
          state.currentSource = "musickit";
          state.currentMatched = null;
          updateBadge();
        }
        state.downloadHistory = (state.downloadHistory || []).filter(function (it) { return it.fileName !== fileName; });
        saveDownloadHistory(state.downloadHistory);
        toast("已删除 U 盘文件: " + fileName);
        return refreshOfflineList();
      })
      .then(function () {
        if (state.panelOpen) renderPanel();
      })
      .catch(function (err) {
        toast("删除失败: " + ((err && err.message) || "err"));
      });
  }

  function deleteUsbLyric(fileName) {
    if (!fileName) return;
    fetch("http://127.0.0.1:18766/__delete_lyric/" + encodeURIComponent(fileName), { method: "POST" })
      .then(function (r) { return r.json(); })
      .then(function (j) {
        if (!j || !j.ok) throw new Error((j && j.error) || "删除失败");
        toast("已删除歌词缓存: " + fileName);
        return refreshLyricsCacheList();
      })
      .then(function () {
        if (state.panelOpen) renderPanel();
      })
      .catch(function (err) {
        toast("删除歌词失败: " + ((err && err.message) || "err"));
      });
  }

  function pingSingleWrapper(targetUrl) {
    var clean = String(targetUrl || "").trim().replace(/\/+$/, "");
    if (!clean) return Promise.resolve();
    state.wrapperPingResults[clean] = { ok: false, testing: true, latencyMs: 0, regions: [], error: "" };
    if (state.panelOpen && state.activeSection === "wrapper") renderPanel();
    return fetchJSON("/api/wrapper/ping?url=" + encodeURIComponent(clean))
      .then(function (j) {
        state.wrapperPingResults[clean] = {
          ok: !!(j && j.ok),
          testing: false,
          latencyMs: (j && j.latencyMs) || 0,
          regions: (j && Array.isArray(j.regions)) ? j.regions : [],
          clientCount: j ? j.clientCount : null,
          degraded: j ? j.degraded : null,
          error: (j && j.error) || "",
        };
      })
      .catch(function () {
        var t0 = Date.now();
        var hdrs = state.settings.wrapperToken ? { Authorization: "Bearer " + state.settings.wrapperToken } : {};
        return fetch(clean + "/status", { headers: hdrs })
          .then(function (r) {
            var ms = Date.now() - t0;
            return r.json().catch(function () { return null; }).then(function (j) {
              var regs = (j && j.data && Array.isArray(j.data.regions)) ? j.data.regions : [];
              state.wrapperPingResults[clean] = {
                ok: r.ok,
                testing: false,
                latencyMs: ms,
                regions: regs,
                error: r.ok ? "" : ("HTTP " + r.status),
              };
            });
          })
          .catch(function (err) {
            state.wrapperPingResults[clean] = {
              ok: false,
              testing: false,
              latencyMs: Date.now() - t0,
              regions: [],
              error: (err && err.message) ? err.message : "连接失败",
            };
          });
      })
      .then(function () {
        if (state.panelOpen && state.activeSection === "wrapper") renderPanel();
      });
  }

  function pingAllWrappers() {
    if (state.wrapperTesting) return;
    state.wrapperTesting = true;
    var urls = ["https://wm.wol.moe", "https://wrapper.example.invalid"];
    var cur = String(state.settings.wrapperUrl || "").trim().replace(/\/+$/, "");
    if (cur && urls.indexOf(cur) === -1) urls.push(cur);
    if (state.panelOpen && state.activeSection === "wrapper") renderPanel();
    Promise.all(urls.map(pingSingleWrapper)).then(function () {
      state.wrapperTesting = false;
      if (state.panelOpen && state.activeSection === "wrapper") renderPanel();
      toast("节点延迟检测完成");
    });
  }

  function toast(msg) {
    var el = document.getElementById("am-lossless-toast");
    if (!el) {
      el = document.createElement("div");
      el.id = "am-lossless-toast";
      el.className = "am-native-toast";
      document.body.appendChild(el);
    }
    el.textContent = msg;
    el.classList.add("show");
    clearTimeout(el.__t);
    el.__t = setTimeout(function () {
      el.classList.remove("show");
    }, 2600);
  }

  // ---------- Tesla Apple Music 原生风格样式 ----------
  function injectStyles() {
    if (document.getElementById("am-lossless-style")) return;
    var st = document.createElement("style");
    st.id = "am-lossless-style";
    st.textContent =
      /* 合并后的大号可拖动防穿透悬浮状态面板（下载进度在上行，歌词 + 音质在下行并排） */
      "#am-lossless-bar{position:fixed;left:24px;bottom:24px;z-index:2147483200;display:none;flex-direction:column;align-items:stretch;gap:8px;padding:8px 9px;border-radius:16px;background:rgba(24,24,28,.86);backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px);border:1px solid rgba(255,255,255,.16);box-shadow:0 8px 26px rgba(0,0,0,.38);font-family:var(--main-font-family);touch-action:none;user-select:none;-webkit-user-select:none;cursor:grab;}" +
      "#am-lossless-bar.dragging{cursor:grabbing;transform:scale(1.03);box-shadow:0 14px 36px rgba(0,0,0,.52);border-color:rgba(255,255,255,.35);}" +
      ".day #am-lossless-bar{background:rgba(255,255,255,.92);border-color:rgba(0,0,0,.14);box-shadow:0 8px 24px rgba(0,0,0,.16);}" +
      ".am-bar-row{display:flex;flex-direction:row;align-items:center;gap:8px;}" +
      ".am-pill{height:48px;min-width:96px;padding:0 18px;border-radius:11px;border:none;background:var(--background-secondary);color:var(--text-primary);font:600 19px/24px var(--main-font-family);cursor:pointer;display:inline-flex;align-items:center;justify-content:center;gap:6px;white-space:nowrap;opacity:.98;transition:opacity .15s,transform .12s;-webkit-tap-highlight-color:transparent;touch-action:none;}" +
      ".am-pill:active{opacity:.76;transform:scale(.97);}" +
      ".am-pill.offline{background:#15803d;color:#ffffff;font-weight:700;}" +
      ".am-pill.online{background:var(--apple-music-primary,#FA586A);color:#ffffff;font-weight:700;}" +
      ".am-pill.dolby{background:#7036d7;color:#ffffff;font-weight:700;}" +
      ".am-pill.ogg{background:#1ed760;color:#062d18;font-weight:700;}.am-pill.flac{background:#ffd460;color:#3b2201;font-weight:700;}" +
      ".am-pill.aac{background:#d82043;color:#ffffff;font-weight:700;}" +
      ".am-pill.lyr{background:#0f766e;color:#ffffff;font-weight:700;min-width:80px;}" +
      ".am-pill.dlprog{width:100%;height:42px;background:#0284c7;color:#ffffff;font-weight:700;font-size:17px;display:none;box-sizing:border-box;}" +
      ".am-pill.dlprog.atmos{background:#7036d7;}" +
      ".am-fmt-tag{display:inline-flex;align-items:center;padding:2px 8px;border-radius:6px;font:700 13px/18px var(--main-font-family);margin-right:8px;vertical-align:middle;letter-spacing:.03em;}" +
      ".am-fmt-tag.atmos{background:#7036d7;color:#fff;}.night .am-fmt-tag.atmos,.night .am-pill.dolby,.night .am-pill.dlprog.atmos,.darkday .am-fmt-tag.atmos,.darkday .am-pill.dolby{background:#c3a6ff;color:#241142;}" +
      ".am-fmt-tag.alac{background:#15803d;color:#fff;}.am-pill.dlprog.flac,.am-fmt-tag.flac,.am-btn.flac{background:#ffbd26;color:#3b2201;}.night .am-pill.dlprog.flac,.night .am-fmt-tag.flac,.night .am-btn.flac,.darkday .am-fmt-tag.flac,.darkday .am-btn.flac{background:#ffd460;color:#3b2201;}" +
      ".am-dl-card{background:var(--background-secondary);border-radius:12px;padding:16px 22px;margin-bottom:20px;border:1px solid var(--apple-music-primary,#FA586A);}" +
      ".am-dl-top{display:flex;justify-content:space-between;align-items:center;gap:12px;margin-bottom:10px;}" +
      ".am-dl-name{font:600 18px/24px var(--main-font-family);color:var(--text-primary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}" +
      ".am-dl-stat{font:600 16px/22px var(--main-font-family);color:var(--apple-music-primary,#FA586A);white-space:nowrap;}" +
      ".am-dl-bar-bg{height:10px;border-radius:5px;background:var(--transparent-secondary);overflow:hidden;}" +
      ".am-dl-bar-fill{height:100%;border-radius:5px;background:var(--apple-music-primary,#FA586A);transition:width .18s ease;}" +
      ".am-pill.disabled{opacity:.45;cursor:not-allowed;}" +
      /* 顶部原生风格「歌词 / 设置」TAB 容器：紧跟在「库」右侧，字号与间距对齐原生 4 Tab */
      "#am-fallback-nav-tabs{position:fixed;top:2px;left:786px;height:var(--app-header-height,100px);z-index:2147483200;display:none;align-items:center;gap:30px;font-family:var(--main-font-family);pointer-events:auto;}" +
      "#am-native-settings-tab,#am-native-lyrics-tab,#am-native-downloads-tab{font:500 21px/var(--app-header-height,100px) var(--main-font-family);color:var(--text-secondary);white-space:nowrap;display:inline-flex;align-items:center;cursor:pointer;transition:.2s color ease;-webkit-tap-highlight-color:transparent;background:transparent;border:none;padding:0;margin:0;}" +
      "#am-native-settings-tab.active,#am-native-lyrics-tab.active,#am-native-downloads-tab.active{color:var(--text-primary);}" +
      /* 原生全屏歌词页：居中大字 + 上下大留白精准居中 + 翻译进度扫色 + 最右侧进度条 + 阻断下拉关窗 */
      "#am-lyrics-page{position:fixed;left:0;right:0;top:var(--app-header-height,100px);bottom:0;z-index:2147483090;display:none;background:var(--background-primary);color:var(--text-primary);font-family:var(--main-font-family);overflow-y:scroll;-webkit-overflow-scrolling:touch;scrollbar-gutter:stable;overscroll-behavior:contain;overscroll-behavior-y:contain;touch-action:pan-y;}" +
      "#am-lyrics-page::-webkit-scrollbar{width:10px;display:block;}" +
      "#am-lyrics-page::-webkit-scrollbar-track{background:rgba(140,145,155,.16);border-radius:5px;margin:16px 0;}" +
      "#am-lyrics-page::-webkit-scrollbar-thumb{background:rgba(255,255,255,.45);border-radius:5px;min-height:64px;}" +
      ".day #am-lyrics-page::-webkit-scrollbar-thumb{background:rgba(0,0,0,.32);}" +
      ".am-lyr-head{position:sticky;top:0;z-index:5;height:58px;padding:0 28px;display:flex;justify-content:space-between;align-items:center;gap:16px;background:var(--background-primary);border-bottom:1px solid var(--transparent-secondary);box-sizing:border-box;text-align:left;}" +
      ".am-lyr-meta{display:flex;align-items:center;gap:12px;min-width:0;flex:1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}" +
      ".am-lyr-song{font:700 20px/26px var(--main-font-family);color:var(--text-primary);overflow:hidden;text-overflow:ellipsis;}" +
      ".am-lyr-artist{font:500 18px/24px var(--main-font-family);color:var(--text-secondary);overflow:hidden;text-overflow:ellipsis;}" +
      ".am-lyr-src{flex-shrink:0;padding:4px 14px;border-radius:8px;background:var(--transparent-secondary);color:#ffffff;font:700 15px/22px var(--main-font-family);}" +
      ".am-lyr-src.offline{background:#15803d;color:#ffffff;}" +
      ".am-lyr-src.online-am{background:var(--apple-music-primary,#FA586A);color:#ffffff;}" +
      ".am-lyr-src.online-lrc{background:#2563eb;color:#ffffff;}" +
      ".am-lyr-src.loading{background:#b45309;color:#ffffff;}" +
      ".am-lyr-src.empty{background:rgba(120,125,135,.45);color:#e5e7eb;}" +
      ".am-lyr-actions{display:flex;gap:12px;align-items:center;flex-shrink:0;}" +
      ".am-lyr-actions .am-btn.lyr-refresh{height:44px;padding:0 22px;font:700 18px/44px var(--main-font-family);border-radius:10px;}" +
      ".am-lyr-wrap{max-width:none;margin:0;padding:24vh 84px 45vh;text-align:center;box-sizing:border-box;position:relative;}" +
      ".am-lyr-line{padding:var(--am-lyr-pad,30px) 0;border-radius:14px;cursor:pointer;transition:opacity .25s ease;color:var(--text-secondary);opacity:.42;}" +
      ".am-lyr-line:hover{opacity:.78;}" +
      ".am-lyr-line.active{opacity:1;padding:var(--am-lyr-pad-active,40px) 0;color:var(--text-primary);}" +
      ".am-lyr-main{font:500 var(--am-lyr-other,41px)/1.42 var(--main-font-family);letter-spacing:.01em;word-break:break-word;}" +
      ".am-lyr-line.active .am-lyr-main{font-weight:700;font-size:var(--am-lyr-active,68px);line-height:1.3;}" +
      ".am-lyr-line.active .am-lyr-w,.am-lyr-line.active .am-lyr-line-fill,.am-lyr-line.active .am-lyr-trans-fill{background-image:linear-gradient(90deg,var(--text-primary,#ffffff) var(--p,0%),rgba(148,154,166,.44) var(--p,0%));-webkit-background-clip:text;background-clip:text;color:transparent;-webkit-text-fill-color:transparent;will-change:background-image;}" +
      ".am-lyr-trans{font:500 var(--am-lyr-trans-other,24px)/1.4 var(--main-font-family);color:var(--text-secondary);margin-top:10px;opacity:.68;}" +
      ".am-lyr-line.active .am-lyr-trans{font-size:var(--am-lyr-trans-active,35px);line-height:1.36;margin-top:14px;opacity:.92;}" +
      "@keyframes amLyrPulse{0%,100%{opacity:.45;}50%{opacity:1;}}" +
      ".am-lyr-loading{padding:160px 0;color:var(--text-secondary);font:600 36px/48px var(--main-font-family);animation:amLyrPulse 1.5s ease-in-out infinite;}" +
      /* 原生全屏设置页：铺在顶部导航栏正下方，不遮挡顶部 TAB 与头像 */
      "#am-settings-page{position:fixed;left:0;right:0;top:var(--app-header-height,100px);bottom:0;z-index:2147483100;display:none;background:var(--background-primary);color:var(--text-primary);font-family:var(--main-font-family);overflow-y:auto;-webkit-overflow-scrolling:touch;}" +
      "#am-settings-page::-webkit-scrollbar{display:none;}" +
      ".am-page-inner{max-width:1280px;margin:0 auto;padding:14px var(--app-page-margin,30px) 72px;box-sizing:border-box;}" +
      /* 仿 AppleMusicCategoryTabs 的横向等宽分段按钮栏（吸顶 + 高对比度选中态） */
      ".am-cat-tabs{position:sticky;top:0;z-index:10;display:grid;grid-template-columns:repeat(5,1fr);gap:10px;padding:10px 0 18px;margin-bottom:14px;background:var(--background-primary);}" +
      ".am-cat-btn{height:60px;border:1px solid var(--transparent-secondary);border-radius:12px;background:var(--background-secondary);color:var(--text-secondary);font:var(--body-2,600 20px/24px var(--main-font-family));cursor:pointer;transition:background .15s,color .15s,border-color .15s,transform .1s;-webkit-tap-highlight-color:transparent;}" +
      ".am-cat-btn:active{transform:scale(.98);}" +
      ".am-cat-btn.selected{background:var(--apple-music-primary,#FA586A);border-color:var(--apple-music-primary,#FA586A);color:#ffffff;font-weight:700;box-shadow:0 4px 14px rgba(250,88,106,.28);}" +
      /* 原生分组标题与列表卡片 */
      ".am-sec-title{font:var(--header-3,700 28px/34px var(--main-font-family));color:var(--text-primary);margin:4px 0 18px;display:flex;justify-content:space-between;align-items:center;}" +
      ".am-group-title{font:600 16px/20px var(--main-font-family);color:var(--text-secondary);margin:20px 0 10px 6px;letter-spacing:.03em;}" +
      ".am-group{background:var(--background-secondary);border:1px solid var(--transparent-secondary);border-radius:14px;padding:4px 24px;margin-bottom:20px;}" +
      ".am-row{display:flex;justify-content:space-between;align-items:center;min-height:76px;padding:15px 0;gap:20px;}" +
      ".am-row+.am-row{border-top:1px solid var(--transparent-secondary);}" +
      ".am-row-text{flex:1;min-width:0;}" +
      ".am-label{font:var(--body-1,600 21px/26px var(--main-font-family));color:var(--text-primary);}" +
      ".am-sub{font:var(--caption-1,400 16.5px/22px var(--main-font-family));color:var(--text-secondary);margin-top:5px;}" +
      /* 播放器卡片右侧按钮宽度实时预览条 */
      ".am-card-preview{display:flex;align-items:center;gap:8px;padding:14px 16px;margin:8px 0 14px;border-radius:12px;background:var(--background-primary);border:1px solid var(--transparent-primary);}" +
      ".am-cp-cover{width:46px;height:46px;border-radius:8px;background:linear-gradient(135deg,#FA586A,#fb7185);flex-shrink:0;display:flex;align-items:center;justify-content:center;color:#fff;font:700 15px/1 var(--main-font-family);}" +
      ".am-cp-meta{flex:1;min-width:0;padding:0 8px;}" +
      ".am-cp-title{font:700 17px/22px var(--main-font-family);color:var(--text-primary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}" +
      ".am-cp-sub{font:400 14px/18px var(--main-font-family);color:var(--text-secondary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}" +
      ".am-cp-btns{display:flex;align-items:center;gap:4px;flex-shrink:0;}" +
      ".am-cp-btn{height:40px;border-radius:8px;background:var(--transparent-secondary);border:1px solid var(--transparent-primary);color:var(--text-primary);display:flex;align-items:center;justify-content:center;font:600 13px/1 var(--main-font-family);transition:width .1s;}" +
      ".am-preset-row{display:flex;flex-wrap:wrap;gap:10px;margin:6px 0 14px;}" +
      ".am-btn.preset-on{background:var(--apple-music-primary,#FA586A);color:#fff;font-weight:700;}" +
      /* iOS / Tesla 风格触摸开关 */
      ".am-switch{position:relative;display:inline-block;width:62px;height:36px;flex-shrink:0;}" +
      ".am-switch input{opacity:0;width:0;height:0;}" +
      ".am-slider{position:absolute;cursor:pointer;inset:0;background:var(--transparent-primary);border-radius:36px;transition:.2s;}" +
      ".am-slider:before{content:'';position:absolute;height:28px;width:28px;left:4px;bottom:4px;background:#ffffff;border-radius:50%;box-shadow:0 2px 6px rgba(0,0,0,.22);transition:.2s;}" +
      ".am-switch input:checked+.am-slider{background:var(--apple-music-primary,#FA586A);}" +
      ".am-switch input:checked+.am-slider:before{transform:translateX(26px);}" +
      /* 控件 */
      ".am-select,.am-input{height:48px;background:var(--background-primary);color:var(--text-primary);border:1px solid var(--transparent-primary);border-radius:10px;padding:0 14px;font:var(--caption-1,500 18px/24px var(--main-font-family));outline:none;box-sizing:border-box;}" +
      ".am-input{width:340px;max-width:46vw;}" +
      ".am-range{width:220px;accent-color:var(--apple-music-primary,#FA586A);height:28px;}" +
      ".am-actions{display:flex;gap:12px;margin-bottom:20px;flex-wrap:wrap;align-items:center;}" +
      ".am-btn{height:50px;padding:0 22px;border-radius:10px;border:1px solid var(--transparent-secondary);background:var(--background-secondary);color:var(--text-primary);font:var(--body-2,600 19px/24px var(--main-font-family));cursor:pointer;transition:background .15s,border-color .15s,transform .1s;-webkit-tap-highlight-color:transparent;}" +
      ".am-btn:active{opacity:.82;transform:scale(.98);}" +
      ".am-btn.accent{background:var(--apple-music-primary,#FA586A);border-color:var(--apple-music-primary,#FA586A);color:#ffffff;font-weight:700;}" +
      ".am-btn.sm{height:42px;padding:0 16px;font:var(--caption-1,600 16.5px/22px var(--main-font-family));}" +
      ".am-btn.touch{height:52px;min-width:98px;padding:0 22px;border-radius:10px;font:700 19px/24px var(--main-font-family);}" +
      ".am-btn.danger{background:rgba(239,68,68,.14);border-color:rgba(239,68,68,.28);color:#ef4444;}" +
      ".am-seg-bar{display:flex;flex-wrap:wrap;gap:12px;align-items:center;justify-content:space-between;margin-bottom:16px;padding:12px 16px;background:var(--background-secondary);border:1px solid var(--transparent-secondary);border-radius:14px;}" +
      ".am-seg-group{display:inline-flex;gap:6px;align-items:center;background:var(--background-primary);padding:4px;border-radius:10px;border:1px solid var(--transparent-secondary);}" +
      ".am-seg-btn{height:38px;padding:0 14px;border:none;border-radius:8px;background:transparent;color:var(--text-secondary);font:600 16px/20px var(--main-font-family);cursor:pointer;transition:background .15s,color .15s;}" +
      ".am-seg-btn.active{background:var(--apple-music-primary,#FA586A);color:#ffffff;font-weight:700;}" +
      ".am-stepper{display:inline-flex;align-items:center;gap:8px;background:var(--background-primary);padding:4px 6px;border-radius:12px;border:1px solid var(--transparent-primary);}" +
      ".am-step-btn{width:42px;height:40px;border:none;border-radius:8px;background:var(--transparent-secondary);color:var(--text-primary);font:700 22px/1 var(--main-font-family);cursor:pointer;}" +
      ".am-step-btn:active{opacity:.75;}" +
      ".am-step-val{min-width:86px;text-align:center;font:700 18px/22px var(--main-font-family);color:var(--text-primary);padding:0 6px;}" +
      /* 状态徽章 */
      ".am-badge{display:inline-flex;align-items:center;height:34px;padding:0 12px;border-radius:6px;font:var(--caption-1,600 16px/20px var(--main-font-family));background:var(--transparent-secondary);color:var(--text-primary);white-space:nowrap;}" +
      ".am-badge.ok{background:#15803d;color:#ffffff;}" +
      ".am-badge.warn{background:#b45309;color:#ffffff;}" +
      ".am-badge.accent{background:var(--apple-music-primary,#FA586A);color:#ffffff;}" +
      /* 离线曲目行（仿原生 TrackListItem） */
      ".am-track-row{display:flex;justify-content:space-between;align-items:center;padding:14px 0;gap:16px;}" +
      ".am-track-row+.am-track-row{border-top:1px solid var(--transparent-secondary);}" +
      ".am-track-meta{flex:1;min-width:0;}" +
      ".am-track-title{font:var(--body-2,600 20px/24px var(--main-font-family));color:var(--text-primary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}" +
      ".am-track-sub{font:var(--caption-1,400 16px/22px var(--main-font-family));color:var(--text-secondary);margin-top:4px;}" +
      /* 彻底隐藏旧版右下角「码率信息」按钮，使用 !important 压制旧定时器防止闪烁 */
      "html.am-apple-route #ma-info-btn,html.am-apple-route #ma-info-overlay{display:none!important;visibility:hidden!important;opacity:0!important;pointer-events:none!important;}" +
      /* Toast */
      ".am-native-toast{position:fixed;left:50%;bottom:48px;transform:translateX(-50%);z-index:2147483500;background:var(--toast-background,#ffffff);color:var(--text-primary);padding:14px 26px;border-radius:10px;font:var(--body-2,500 20px/24px var(--main-font-family));box-shadow:0 8px 30px var(--shadow,rgba(0,0,0,.25));opacity:0;pointer-events:none;transition:opacity .2s;}" +
      ".am-native-toast.show{opacity:1;}";
    document.head.appendChild(st);
  }

  var navMountLogged = false;
  function syncNativeTabInjection() {
    var wrap = document.getElementById("am-fallback-nav-tabs");
    if (!wrap) {
      ensureUI();
      wrap = document.getElementById("am-fallback-nav-tabs");
      if (!wrap) return;
    }
    var owner = headerOwner();
    var onApple = owner === "AppleMusic", onSpotify = owner === "Spotify";
    var previous = lastOwner;
    lastOwner = owner;
    if (previous && previous !== owner) {
      if (state.panelOpen) closePanel();
      if (state.lyricsOpen) closeLyrics();
    }
    if (!owner) {
      wrap.style.display = "none";
      navMountLogged = false;
      return;
    }
    wrap.style.display = "flex";

    var lyrTab = document.getElementById("am-native-lyrics-tab");
    if (!state.settings.lyricsEnabled) {
      if (lyrTab && lyrTab.parentNode) lyrTab.parentNode.removeChild(lyrTab);
      if (state.lyricsOpen) closeLyrics();
      lyrTab = null;
    } else {
      if (!lyrTab) {
        lyrTab = document.createElement("div");
        lyrTab.id = "am-native-lyrics-tab";
        lyrTab.textContent = "歌词";
        lyrTab.addEventListener("click", function (e) {
          e.stopPropagation();
          if (!headerOwner() || headerOwner() !== lastOwner) return;
          if ((headerOwner() === "Spotify")) syncSpotifyTrackIfChanged(false);
          if (state.lyricsOpen) closeLyrics();
          else openLyrics();
        });
      }
      if (lyrTab.parentNode !== wrap) wrap.insertBefore(lyrTab, wrap.firstChild);
    }

    var dlTab = document.getElementById("am-native-downloads-tab");
    if (onApple || onSpotify) {
      if (!dlTab) {
        dlTab = document.createElement("div");
        dlTab.id = "am-native-downloads-tab";
        dlTab.textContent = "下载";
        dlTab.addEventListener("click", function (e) {
          e.stopPropagation();
          if (!headerOwner() || headerOwner() !== lastOwner) return;
          if (state.panelOpen && state.activeSection === "downloads") closePanel();
          else openPanel("downloads");
        });
      }
      dlTab.style.display = "inline-flex";
      if (dlTab.parentNode !== wrap) wrap.appendChild(dlTab);
      dlTab.classList.toggle("active", state.panelOpen && state.activeSection === "downloads");
    } else if (dlTab) {
      dlTab.style.display = "none";
    }

    var tab = document.getElementById("am-native-settings-tab");
    if (onApple || onSpotify) {
      if (!tab) {
        tab = document.createElement("div");
        tab.id = "am-native-settings-tab";
        tab.textContent = "设置";
        tab.addEventListener("click", function (e) {
          e.stopPropagation();
          if (!headerOwner() || headerOwner() !== lastOwner) return;
          if (state.panelOpen && state.activeSection !== "downloads") closePanel();
          else {
            var targetSec = state.activeSection === "downloads"
              ? ((headerOwner() === "Spotify") ? "lyrics" : "audio")
              : ((headerOwner() === "Spotify") ? "lyrics" : state.activeSection);
            openPanel(targetSec);
          }
        });
      }
      tab.style.display = "inline-flex";
      if (tab.parentNode !== wrap) wrap.appendChild(tab);
      tab.classList.toggle("active", state.panelOpen && state.activeSection !== "downloads");
    } else if (tab) {
      tab.style.display = "none";
      if (state.panelOpen) closePanel();
    }

    if (lyrTab) lyrTab.classList.toggle("active", state.lyricsOpen);

    if (!navMountLogged) {
      navMountLogged = true;
      try {
        var r1 = lyrTab ? lyrTab.getBoundingClientRect() : null;
        var r2 = tab ? tab.getBoundingClientRect() : null;
        console.log("[AM_LOSSLESS] NAV_FIXED route=" + (onSpotify ? "spotify" : "apple") +
          " vw=" + window.innerWidth + " vh=" + window.innerHeight +
          " dpr=" + (window.devicePixelRatio || 1) +
          " lyr=" + (r1 ? Math.round(r1.left) + "-" + Math.round(r1.right) : "none") +
          " set=" + (r2 ? Math.round(r2.left) + "-" + Math.round(r2.right) : "none"));
      } catch (_) {}
    }
  }

  function applySavedFloatBarPos(bar) {
    if (!bar) return;
    try {
      var raw = localStorage.getItem(LS_FLOAT_POS_KEY);
      if (!raw) return;
      var pos = JSON.parse(raw);
      if (pos && isFinite(pos.left) && isFinite(pos.top)) {
        var vw = window.innerWidth || 1180;
        var vh = window.innerHeight || 1040;
        var bw = bar.offsetWidth || 260;
        var bh = bar.offsetHeight || 62;
        var cl = Math.max(8, Math.min(vw - bw - 8, pos.left));
        var ct = Math.max(104, Math.min(vh - bh - 8, pos.top));
        bar.style.left = cl + "px";
        bar.style.top = ct + "px";
        bar.style.bottom = "auto";
        bar.style.right = "auto";
      }
    } catch (_e) {}
  }

  function resetFloatBarPos() {
    try { localStorage.removeItem(LS_FLOAT_POS_KEY); } catch (_e) {}
    var bar = document.getElementById("am-lossless-bar");
    if (bar) {
      bar.style.left = "24px";
      bar.style.bottom = "24px";
      bar.style.top = "auto";
      bar.style.right = "auto";
    }
  }

  function attachFloatBarDragAndShield(bar) {
    if (!bar || bar.__amDragBound) return;
    bar.__amDragBound = true;
    var dragging = false;
    var moved = false;
    var activePointerId = null;
    var suppressClickUntil = 0;
    var startX = 0;
    var startY = 0;
    var origLeft = 0;
    var origTop = 0;
    var holdTimer = null;

    function getPt(e) {
      if (e.touches && e.touches.length) return { x: e.touches[0].clientX, y: e.touches[0].clientY };
      if (e.changedTouches && e.changedTouches.length) return { x: e.changedTouches[0].clientX, y: e.changedTouches[0].clientY };
      return { x: e.clientX, y: e.clientY };
    }

    function onStart(e) {
      e.stopPropagation();
      var pt = getPt(e);
      var rect = bar.getBoundingClientRect();
      startX = pt.x;
      startY = pt.y;
      origLeft = rect.left;
      origTop = rect.top;
      dragging = true;
      moved = false;
      activePointerId = e.pointerId != null ? e.pointerId : null;
      clearTimeout(holdTimer);
      holdTimer = setTimeout(function () {
        if (dragging) bar.classList.add("dragging");
      }, 180);
    }

    function onMove(e) {
      if (!dragging) return;
      if (activePointerId != null && e.pointerId != null && e.pointerId !== activePointerId) return;
      if (e.pointerType === "mouse" && e.buttons === 0) {
        onEnd(e);
        return;
      }
      e.stopPropagation();
      var pt = getPt(e);
      var dx = pt.x - startX;
      var dy = pt.y - startY;
      if (!moved && Math.hypot(dx, dy) < 8) return;
      moved = true;
      bar.classList.add("dragging");
      if (e.cancelable) e.preventDefault();
      var vw = window.innerWidth || 1180;
      var vh = window.innerHeight || 1040;
      var bw = bar.offsetWidth || 260;
      var bh = bar.offsetHeight || 62;
      var nl = Math.max(8, Math.min(vw - bw - 8, origLeft + dx));
      var nt = Math.max(104, Math.min(vh - bh - 8, origTop + dy));
      bar.style.left = Math.round(nl) + "px";
      bar.style.top = Math.round(nt) + "px";
      bar.style.bottom = "auto";
      bar.style.right = "auto";
    }

    function onEnd(e) {
      if (!dragging) return;
      if (e && activePointerId != null && e.pointerId != null && e.pointerId !== activePointerId) return;
      var pid = activePointerId;
      dragging = false;
      activePointerId = null;
      clearTimeout(holdTimer);
      bar.classList.remove("dragging");
      if (pid != null && bar.releasePointerCapture) {
        try { bar.releasePointerCapture(pid); } catch (_e) {}
      }
      if (moved) {
        suppressClickUntil = Date.now() + 320;
        var rect = bar.getBoundingClientRect();
        try {
          localStorage.setItem(LS_FLOAT_POS_KEY, JSON.stringify({
            left: Math.round(rect.left),
            top: Math.round(rect.top),
          }));
        } catch (_e) {}
      }
      moved = false;
    }

    // 彻底阻断事件穿透到下方原生页面（挂在 bar 冒泡阶段，不阻塞捕获阶段 onEnd 释放拖动）
    ["pointerdown", "pointerup", "mousedown", "mouseup", "touchstart", "touchend", "click"].forEach(function (evtName) {
      bar.addEventListener(evtName, function (e) {
        e.stopPropagation();
      });
    });

    if (typeof window.PointerEvent === "function") {
      bar.addEventListener("pointerdown", function (e) {
        onStart(e);
      });
      bar.addEventListener("pointermove", function (e) {
        var wasMoved = moved;
        onMove(e);
        if (!wasMoved && moved && bar.setPointerCapture && e.pointerId != null) {
          try { bar.setPointerCapture(e.pointerId); } catch (_e) {}
        }
      }, { passive: false });
      bar.addEventListener("pointerup", onEnd);
      bar.addEventListener("pointercancel", onEnd);
      bar.addEventListener("lostpointercapture", onEnd);
      window.addEventListener("pointermove", onMove, { passive: false, capture: true });
      window.addEventListener("pointerup", onEnd, true);
      window.addEventListener("pointercancel", onEnd, true);
    } else {
      bar.addEventListener("touchstart", onStart, { passive: true });
      bar.addEventListener("touchmove", onMove, { passive: false });
      bar.addEventListener("touchend", onEnd);
      bar.addEventListener("touchcancel", onEnd);
      window.addEventListener("touchmove", onMove, { passive: false, capture: true });
      window.addEventListener("touchend", onEnd, true);
      window.addEventListener("touchcancel", onEnd, true);
      bar.addEventListener("mousedown", onStart);
      window.addEventListener("mousemove", onMove, true);
      window.addEventListener("mouseup", onEnd, true);
    }

    bar.__isClickSuppressed = function () {
      return Date.now() < suppressClickUntil;
    };
  }

  function ensureUI() {
    injectStyles();
    if (!document.getElementById("am-fallback-nav-tabs")) {
      var fb = document.createElement("div");
      fb.id = "am-fallback-nav-tabs";
      document.body.appendChild(fb);
    }
    if (!document.getElementById("am-lossless-bar")) {
      var bar = document.createElement("div");
      bar.id = "am-lossless-bar";
      bar.innerHTML =
        '<button class="am-pill dlprog" id="am-dl-progress-pill" title="查看下载进度">FLAC 0%</button>' +
        '<div class="am-bar-row">' +
          '<button class="am-pill lyr" id="am-lyr-quick-btn" title="打开歌词（长按拖动可移动面板）">歌词</button>' +
          '<button class="am-pill aac" id="am-badge-btn" title="查看音源诊断（长按拖动可移动面板）">原生 AAC</button>' +
        "</div>";
      document.body.appendChild(bar);
      attachFloatBarDragAndShield(bar);
      applySavedFloatBarPos(bar);
      bar.querySelector("#am-lyr-quick-btn").addEventListener("click", function (e) {
        e.stopPropagation();
        if (bar.__isClickSuppressed && bar.__isClickSuppressed()) return;
        try { console.log("[AM_LOSSLESS] CLICK_LYR_BTN route=" + (isSpotifyRoute() ? "spotify" : "apple")); } catch (_e) {}
        if (state.lyricsOpen) closeLyrics();
        else openLyrics();
      });
      bar.querySelector("#am-dl-progress-pill").addEventListener("click", function (e) {
        e.stopPropagation();
        if (bar.__isClickSuppressed && bar.__isClickSuppressed()) return;
        openPanel("downloads");
      });
      bar.querySelector("#am-badge-btn").addEventListener("click", function (e) {
        e.stopPropagation();
        if (bar.__isClickSuppressed && bar.__isClickSuppressed()) return;
        try { console.log("[AM_LOSSLESS] CLICK_BADGE_BTN"); } catch (_e) {}
        openPanel("diag");
      });
    }
    if (!document.getElementById("am-settings-page")) {
      var page = document.createElement("div");
      page.id = "am-settings-page";
      document.body.appendChild(page);
      page.addEventListener("scroll", function () {
        if (state.panelOpen) syncTearGestureForEl(page);
      }, { passive: true });
    }
    if (!document.getElementById("am-lyrics-page")) {
      var lyrPage = document.createElement("div");
      lyrPage.id = "am-lyrics-page";
      document.body.appendChild(lyrPage);
      // 联动车机原生 EnableTearGesture：不在最顶部时禁用系统下拉关窗，仅滑到顶部再下拉才允许关闭
      lyrPage.addEventListener("scroll", function () {
        if (state.lyricsOpen) syncTearGestureForEl(lyrPage);
      }, { passive: true });
      lyrPage.addEventListener("touchstart", function () {
        lyrUserScrollUntil = Date.now() + 4000;
        if (state.lyricsOpen) syncTearGestureForEl(lyrPage);
      }, { passive: true });
      lyrPage.addEventListener("touchmove", function () {
        lyrUserScrollUntil = Date.now() + 4000;
        if (state.lyricsOpen) syncTearGestureForEl(lyrPage);
      }, { passive: true });
      lyrPage.addEventListener("wheel", function () {
        lyrUserScrollUntil = Date.now() + 4000;
        if (state.lyricsOpen) syncTearGestureForEl(lyrPage);
      }, { passive: true });
    }
    updateVisibility();
    updateBadge();
    applyLyricsFontScale(state.settings.lyricsActiveSize || 68);
  }

  function applyLyricsFontScale(activePx) {
    var sz = Math.max(40, Math.min(96, Math.round(Number(activePx) || 68)));
    var otherPx = Math.max(24, Math.round(sz * 0.60));
    var transActivePx = Math.max(20, Math.round(sz * 0.52));
    var transOtherPx = Math.max(16, Math.round(sz * 0.36));
    var padPx = Math.max(16, Math.round(sz * 0.44));
    var padActivePx = Math.max(22, Math.round(sz * 0.58));
    var root = document.documentElement;
    if (root && root.style) {
      root.style.setProperty("--am-lyr-active", sz + "px");
      root.style.setProperty("--am-lyr-other", otherPx + "px");
      root.style.setProperty("--am-lyr-trans-active", transActivePx + "px");
      root.style.setProperty("--am-lyr-trans-other", transOtherPx + "px");
      root.style.setProperty("--am-lyr-pad", padPx + "px");
      root.style.setProperty("--am-lyr-pad-active", padActivePx + "px");
    }
  }

  function updateVisibility() {
    var onApple = isAppleRoute();
    var onSpotify = isSpotifyRoute();
    try {
      document.documentElement.classList.toggle("am-apple-route", onApple);
      document.documentElement.classList.toggle("am-spotify-route", onSpotify);
    } catch (_e) {}
    var bar = document.getElementById("am-lossless-bar");
    var showBar = (onApple || onSpotify) && state.settings.showFloatingTab !== false;
    if (bar) {
      bar.style.display = showBar ? "flex" : "none";
      var dlPill = bar.querySelector("#am-dl-progress-pill");
      var badgeBtn = bar.querySelector("#am-badge-btn");
      if (badgeBtn) badgeBtn.style.display = onApple ? "inline-flex" : "none";
      if (dlPill && !onApple && !onSpotify) dlPill.style.display = "none";
    }
    syncNativeTabInjection();
  }

  function updateBadge() {
    var badge = document.getElementById("am-badge-btn");
    if (badge) {
      if (state.currentSource === "offline-atmos") {
        badge.textContent = "U 盘 ATMOS";
        badge.className = "am-pill dolby";
      } else if (state.currentSource.indexOf("offline-") === 0) {
        badge.textContent = "U 盘 " + (state.currentSource==="offline-alac"?"ALAC":"FLAC");
        badge.className = state.currentSource==="offline-alac"?"am-pill offline":"am-pill flac";
      } else if (state.currentSource === "wrapper-atmos") {
        badge.textContent = "在线 ATMOS";
        badge.className = "am-pill dolby";
      } else if (state.currentSource.indexOf("wrapper-") === 0) {
        badge.textContent = "在线 " + (state.currentSource==="wrapper-alac"?"ALAC":"FLAC");
        badge.className = state.currentSource==="wrapper-alac"?"am-pill online":"am-pill flac";
      } else {
        badge.textContent = isSpotifyPlayingSource()?"原生 OGG":"原生 AAC";
        badge.className = isSpotifyPlayingSource()?"am-pill ogg":"am-pill aac";
      }
    }
    pushBadgeToFirmware(false);
  }

  var lastSentBadgeMode=-1, lastBadgeOwner="", badgeSeq=0, clearRetry=0;
  function badgeOwner() {
    var src=nativeVehicle ? firmwareOwner() : playingOwner;
    return (src==="Spotify" || src==="AppleMusic") && src===playingOwner ? src : "";
  }
  function getNativeBadgeMode() {
    var owner=badgeOwner();
    if (!owner || !state.settings.nativeAudioBadge) return 0;
    if (owner==="Spotify" && !spotifyLosslessActive) return 5;
    if (state.currentSource === "offline-atmos" || state.currentSource === "wrapper-atmos") return 4;
    if (state.currentSource === "offline-flac" || state.currentSource === "wrapper-flac") return 2;
    if (state.currentSource === "offline-alac" || state.currentSource === "wrapper-alac") return 3;
    return owner==="Spotify" ? 5 : 1;
  }
  function pushBadgeToFirmware(force) {
    var owner=badgeOwner(), mode=getNativeBadgeMode();
    if (!force && mode===lastSentBadgeMode && owner===lastBadgeOwner) return;
    var seq=++badgeSeq, previous=lastBadgeOwner;
    clearTimeout(clearRetry);
    getFirmwareWsRx().then(function(rx){
      if(seq!==badgeSeq || owner!==badgeOwner() || mode!==getNativeBadgeMode())return;
      if(!rx || !rx.SendLyrics) throw Error("badge channel unavailable");
      function send(src,n) { rx.SendLyrics(src,"__AMB__:"+n,"[00:00.00]\u200b"); }
      if (mode) send(owner,mode);
      else {
        // The native player can keep either provider's badge after a handoff.
        function clear(){
          if(seq!==badgeSeq || getNativeBadgeMode()!==0)return;
          var first=previous||owner||"AppleMusic";
          send(first,0);send(first==="AppleMusic"?"Spotify":"AppleMusic",0);
        }
        clear();
        clearRetry=setTimeout(function(){
          try {clear();} catch(_){lastSentBadgeMode=-1;firmwareWsRxPromise=null;}
        },450);
      }
      lastBadgeOwner=owner;lastSentBadgeMode=mode;
    }).catch(function(){if(seq===badgeSeq){lastSentBadgeMode=-1;firmwareWsRxPromise=null;}});
  }
  if(nativeVehicle){
    window.addEventListener("pageshow",function(){syncPlayingOwner();pushBadgeToFirmware(true);});
    document.addEventListener("visibilitychange",function(){syncPlayingOwner();pushBadgeToFirmware(true);});
  }

  function openPanel(section) {
    var hadLyrics = !!state.lyricsOpen;
    state.panelOpen = true;
    retentionRequest({}).then(function(){
      if (state.panelOpen && state.activeSection === "downloads") renderPanel();
    }).catch(function(){});
    fetchCardWidth().then(function(){
      var rng = document.getElementById("f-card-width");
      if (rng && document.activeElement !== rng) {
        rng.value = String(cardWidthValue);
        updateCardWidthPreviewUI(cardWidthValue);
      }
    }).catch(function(){});
    if (section) state.activeSection = section;
    var page = document.getElementById("am-settings-page");
    renderPanel();
    if (page) {
      page.style.display = "block";
      syncTearGestureForEl(page);
    }
    if (hadLyrics) closeLyrics();
    syncNativeTabInjection();
    refreshStatus();
    refreshOfflineList();
    refreshLyricsCacheList();
    refreshDownloads();
  }

  function restoreNativeTearGesture() {
    var atTop = (window.scrollY || document.documentElement.scrollTop || 0) <= 2;
    if (atTop) {
      try {
        var scrollers = document.querySelectorAll(".scroll-wrapper, .virtual-list, .library-container");
        for (var i = 0; i < scrollers.length; i++) {
          if ((scrollers[i].scrollTop || 0) > 2) {
            atTop = false;
            break;
          }
        }
      } catch (_e) {}
    }
    setTearGesture(atTop);
  }

  function closePanel() {
    state.panelOpen = false;
    var page = document.getElementById("am-settings-page");
    if (page) page.style.display = "none";
    restoreNativeTearGesture();
    syncNativeTabInjection();
  }

  function openLyrics() {
    var hadPanel = !!state.panelOpen;
    if (isSpotifyRoute()) syncSpotifyTrackIfChanged(!state.lyricsLines.length);
    state.lyricsOpen = true;
    var page = document.getElementById("am-lyrics-page");
    renderLyricsPage();
    if (page) {
      page.style.display = "block";
      syncTearGestureForEl(page);
    }
    if (hadPanel) closePanel();
    syncNativeTabInjection();
    syncLyricsHighlight();
    startLyricsRaf();
  }

  function closeLyrics() {
    state.lyricsOpen = false;
    stopLyricsRaf();
    var page = document.getElementById("am-lyrics-page");
    if (page) page.style.display = "none";
    restoreNativeTearGesture();
    syncNativeTabInjection();
  }

  function renderLyricsPage() {
    var page = document.getElementById("am-lyrics-page");
    if (!page) return;
    var body = "";
    if (!state.lyricsLines.length) {
      if (state.lyricsLoading) {
        body = '<div class="am-lyr-loading">正在获取歌词…</div>';
      } else {
        body = '<div style="padding:140px 0;color:var(--text-secondary);font:500 32px/44px var(--main-font-family);">暂无歌词（支持 U 盘离线或 Apple Music 原生歌词）</div>';
      }
    } else {
      body = state.lyricsLines.map(function (l, i) {
        var mainHtml = "";
        if (l.words && l.words.length) {
          mainHtml = l.words.map(function (w) {
            return '<span class="am-lyr-w" data-s="' + w.startSec + '" data-e="' + w.endSec + '">' + esc(w.text) + "</span>";
          }).join("");
        } else {
          mainHtml = '<span class="am-lyr-line-fill">' + esc(l.text) + "</span>";
        }
        return '<div class="am-lyr-line' + (i === state.lyricsActiveIdx ? " active" : "") + '" data-seek="' + l.startSec + '">' +
          '<div class="am-lyr-main">' + mainHtml + "</div>" +
          (state.settings.lyricsShowTranslation && l.trans ? '<div class="am-lyr-trans"><span class="am-lyr-trans-fill">' + esc(l.trans) + "</span></div>" : "") +
        "</div>";
      }).join("");
    }
    page.innerHTML = '<div class="am-lyr-wrap">' + body + "</div>";
    invalidateLyricsDomCache();
    resetSmoothClock();
    page.querySelectorAll(".am-lyr-line").forEach(function (el) {
      el.addEventListener("click", function () {
        var sec = parseFloat(el.getAttribute("data-seek"));
        if (isFinite(sec)) seekPlaybackTo(sec);
      });
    });
  }

  function esc(s) {
    return String(s || "").replace(/[&<>"']/g, function (c) {
      return ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c];
    });
  }

  function toggleHtml(id, checked) {
    return '<label class="am-switch"><input type="checkbox" id="' + id + '" ' + (checked ? "checked" : "") + ' /><span class="am-slider"></span></label>';
  }

  function renderPanel() {
    var page = document.getElementById("am-settings-page");
    if (!page) return;
    var s = state.settings;
    var st = state.status || {};
    var sec = state.activeSection === "usb" ? "downloads" : state.activeSection;

    var catTabs =
      '<div class="am-cat-tabs">' +
        catBtn("quality", "音质与无损") +
        catBtn("lyrics", "歌词设置") +
        catBtn("downloads", "下载与离线") +
        catBtn("wrapper", "wrapper-lite") +
        catBtn("diag", "播放诊断") +
      "</div>";

    var body = "";
    if (sec === "quality") {
      var cw = Math.max(70, Math.min(117, Math.round(Number(cardWidthValue) || 80)));
      var savedPx = (117 - cw) * 3;
      var presets = [
        { v: 70, label: "70 极窄" },
        { v: 80, label: "80 推荐" },
        { v: 90, label: "90 均衡" },
        { v: 100, label: "100 宽松" },
        { v: 117, label: "117 原厂" }
      ];
      body =
        '<div class="am-sec-title"><span>音质与界面设置</span><button class="am-btn sm" id="btn-close-page">返回</button></div>' +
        '<div class="am-group-title">无损播放与缓存策略</div>' +
        group(
          row("启用无损增强", "优先匹配 U 盘离线无损，其次尝试在线无损流", toggleHtml("f-enabled", s.enabled)) +
          row("在线实时流接管", "默认关闭（防网速波动顿挫）；未命中 U 盘时稳播原生 AAC 并后台下载", toggleHtml("f-online-takeover", s.onlineTakeover)) +
          row("边听边存（自动后台下载）", "播放在线 wrapper 曲目时自动缓存至 /mnt/usb/Music", toggleHtml("f-auto-dl", s.autoDownloadOnPlay)) +
          row("Apple Music 下载后立即切换", "仅影响 Apple Music。Spotify 只在开播时选择已缓存的音轨", toggleHtml("f-switch-after-dl", !!s.switchAfterDownload)) +
          row("播放降级策略", "推荐顺序：ALAC → FLAC → 原版 MusicKit 最高音质",
            '<select class="am-select" id="f-quality">' +
              opt("auto", "自动 (ALAC → FLAC → MusicKit)", s.qualityMode) +
              opt("alac", "仅 ALAC (失败降级 MusicKit)", s.qualityMode) +
              opt("flac", "强制 FLAC (失败降级 MusicKit)", s.qualityMode) +
              opt("musickit", "仅原始 MusicKit 最高音质", s.qualityMode) +
            "</select>") +
          row("最高采样率上限", "支持 24-bit / 192 kHz Hi-Res 无损",
            '<select class="am-select" id="f-rate">' +
              opt("192000", "24-bit / 192 kHz (Hi-Res)", String(s.maxSampleRate)) +
              opt("96000", "24-bit / 96 kHz", String(s.maxSampleRate)) +
              opt("48000", "24-bit / 48 kHz", String(s.maxSampleRate)) +
              opt("44100", "16-bit / 44.1 kHz (CD)", String(s.maxSampleRate)) +
            "</select>")
        ) +
        '<div class="am-group-title">左下角播放器卡片外观（Apple Music / Spotify 共用）</div>' +
        group(
          row("右侧三按钮宽度（歌词 / 随机 / 循环）",
            "范围 70 ~ 117px（117 为原厂宽度）；数值越小，歌名显示越宽。修改后只需重启 QtCar 界面（约 12 秒，无需重启车机）",
            '<div style="display:flex;align-items:center;gap:10px;">' +
              '<button class="am-btn sm" id="btn-cw-dec" style="min-width:44px;font-size:22px;">-</button>' +
              '<input class="am-range" id="f-card-width" type="range" min="70" max="117" step="1" value="' + cw + '" style="width:200px;" />' +
              '<button class="am-btn sm" id="btn-cw-inc" style="min-width:44px;font-size:22px;">+</button>' +
              '<span class="am-badge ok" id="f-card-width-val" style="min-width:68px;justify-content:center;">' + cw + "px</span>" +
            "</div>") +
          '<div style="padding:4px 0 12px;">' +
            '<div class="am-preset-row">' +
              presets.map(function (pr) {
                return '<button class="am-btn sm ' + (pr.v === cw ? "preset-on" : "") + '" data-cw-preset="' + pr.v + '">' + pr.label + "</button>";
              }).join("") +
            "</div>" +
            '<div class="am-card-preview">' +
              '<div class="am-cp-cover">FLAC</div>' +
              '<div class="am-cp-meta">' +
                '<div class="am-cp-title">歌名显示区域预览 · <span id="f-cw-gain">' + (savedPx > 0 ? ("比原厂多 +" + savedPx + "px") : "原厂宽度") + "</span></div>" +
                '<div class="am-cp-sub">拖动滑块可实时查看歌名区与右侧三按钮的比例</div>' +
              "</div>" +
              '<div class="am-cp-btns">' +
                '<div class="am-cp-btn" data-cp-btn style="width:' + cw + 'px;">歌词</div>' +
                '<div class="am-cp-btn" data-cp-btn style="width:' + cw + 'px;">随机</div>' +
                '<div class="am-cp-btn" data-cp-btn style="width:' + cw + 'px;">循环</div>' +
              "</div>" +
            "</div>" +
            '<div class="am-actions" style="margin-bottom:4px;">' +
              '<button class="am-btn accent" id="btn-cw-apply-restart">应用宽度并重启 QtCar 界面</button>' +
              '<button class="am-btn" id="btn-cw-save-only">仅保存宽度（稍后重启）</button>' +
              '<button class="am-btn danger" id="btn-restart-qtcar-only">重启 QtCar 界面</button>' +
              (cardWidthPendingRestart ? '<span class="am-badge warn" style="align-self:center;">宽度已保存，待重启 QtCar 生效</span>' : "") +
            "</div>" +
          "</div>" +
          row("显示悬浮状态面板", "在页面显示可长按拖动的「歌词 / 音质 / 下载进度」一体化悬浮面板",
            '<div style="display:flex;align-items:center;gap:14px;">' +
              '<button class="am-btn sm" id="btn-reset-float-pos">重置位置</button>' +
              toggleHtml("f-show-float", s.showFloatingTab !== false) +
            "</div>")
        ) +
        '<div class="am-group-title">车机浏览器解码能力</div>' +
        group(
          row("车机浏览器 ALAC 探测", 'audio/mp4; codecs="alac"',
            '<span class="am-badge ok">' + (state.canPlayALAC ? "支持原生" : "WASM 无损软解 (flac.wasm)") + "</span>") +
          row("车机浏览器 FLAC 探测", "audio/flac",
            '<span class="am-badge ' + (state.canPlayFLAC ? "ok" : "warn") + '">' + (state.canPlayFLAC ? "支持原生" : "不支持 → 回退 MusicKit") + "</span>")
        );
    } else if (sec === "lyrics") {
      var lyrStat = state.lyricsLines.length
        ? '<span class="am-badge ok">' + esc(state.lyricsSource || "已加载") + " · " + state.lyricsLines.length + " 行</span>"
        : '<span class="am-badge warn">当前曲目无歌词</span>';
      var curLyrPx = Math.max(40, Math.min(96, Math.round(Number(s.lyricsActiveSize) || 68)));
      body =
        '<div class="am-sec-title"><span>歌词设置与状态</span><button class="am-btn sm" id="btn-close-page">返回</button></div>' +
        '<div class="am-group-title">歌词显示与字体</div>' +
        group(
          row("当前歌词状态", esc((state.currentTrack && state.currentTrack.title) || "暂无播放记录"), lyrStat) +
          row("启用歌词功能", "在顶部显示「歌词」TAB 并自动匹配当前曲目歌词", toggleHtml("f-lyr-enabled", s.lyricsEnabled)) +
          row("当前播放行歌词大小", "默认 68px；上下行（60%）、译文与行距自动按比例联动缩放",
            '<div style="display:flex;align-items:center;gap:12px;">' +
              '<button class="am-btn sm" id="btn-lyr-sz-dec" style="min-width:46px;font-size:22px;">-</button>' +
              '<input class="am-range" id="f-lyr-size" type="range" min="40" max="96" step="2" value="' + curLyrPx + '" />' +
              '<button class="am-btn sm" id="btn-lyr-sz-inc" style="min-width:46px;font-size:22px;">+</button>' +
              '<span class="am-badge ok" id="f-lyr-size-val" style="min-width:66px;justify-content:center;">' + curLyrPx + "px</span>" +
            "</div>") +
          row("显示歌词翻译（若有）", "Apple Music 原生歌词含翻译轨道时在歌词页与车机卡片显示译文", toggleHtml("f-lyr-trans", s.lyricsShowTranslation))
        ) +
        '<div class="am-group-title">歌词来源与车机联动</div>' +
        group(
          row("推送给车机原生固件", "复刻网易云/QQ音乐 SendLyrics 协议同步至迷你卡片", toggleHtml("f-lyr-fw", s.lyricsPushFirmware)) +
          row("启用 LRCLIB 公共兜底", "U 盘与 wrapper 均无歌词时按歌名+歌手免费查询", toggleHtml("f-lyr-lrclib", s.lyricsUseLrclib))
        ) +
        '<div class="am-actions">' +
          '<button class="am-btn accent" id="btn-reload-lyrics">重新拉取当前曲目歌词</button>' +
          '<button class="am-btn" id="btn-open-lyrics-view">打开歌词页</button>' +
        "</div>";
    } else if (sec === "downloads") {
      var usbOk = Boolean(st.usbMounted || (state.offlineTracks && state.offlineTracks.length > 0));
      var usbBadge = usbOk
        ? '<span class="am-badge ok">已挂载' + (st.usbFreeBytes ? " · 可用 " + fmtBytes(st.usbFreeBytes) : "") + "</span>"
        : '<span class="am-badge warn">未检测到 U 盘</span>';
      var flt = state.dlFilter || "all";
      var knd = state.dlKind || "song";
      var sortBy = state.dlSort || "time";
      var activeItems = (state.downloadHistory || []).filter(function (it) {
        return it.status === "downloading" || it.status === "queued" || it.status === "failed" || it.status === "interrupted";
      });
      var doneSongs = (state.offlineTracks || []).filter(function (t) { return !isAtmosFile(t); }).map(function (t) {
        return {
          kind: "song",
          title: t.title || t.fileName,
          artist: t.artist || "",
          fileName: t.fileName,
          format: String(t.format || "flac").toUpperCase(),
          sizeBytes: t.sizeBytes || 0,
          modTime: Number(t.modTime || 0),
          streamUrl: t.streamUrl || "",
          statusText: "已下载至 U 盘",
        };
      });
      var doneLyrics = (state.offlineLyrics || []).map(function (l) {
        var meta = resolveLyricDisplayMeta(l.fileName);
        var displayTitle = meta && meta.title
          ? ((meta.artist ? meta.artist + " - " : "") + meta.title)
          : l.fileName;
        return {
          kind: "lyric",
          title: displayTitle,
          artist: meta ? l.fileName : "Apple Music 原生缓存",
          fileName: l.fileName,
          format: String(l.format || "ttml").toUpperCase(),
          sizeBytes: l.sizeBytes || 0,
          modTime: Number(l.modTime || 0),
          statusText: "已自动缓存",
        };
      });
      function sortList(arr) {
        return arr.slice().sort(function (a, b) {
          if (sortBy === "name") {
            return String(a.fileName || a.title || "").localeCompare(String(b.fileName || b.title || ""), "zh-Hans-CN", { sensitivity: "base" });
          }
          return (Number(b.modTime || b.updatedAt || 0) - Number(a.modTime || a.updatedAt || 0)) ||
            String(a.fileName || a.title || "").localeCompare(String(b.fileName || b.title || ""), "zh-Hans-CN");
        });
      }
      activeItems = sortList(activeItems);
      doneSongs = sortList(doneSongs);
      doneLyrics = sortList(doneLyrics);

      var failedCount = activeItems.filter(function (it) { return it.status === "failed" || it.status === "interrupted"; }).length;
      var filterBar =
        '<div class="am-seg-bar">' +
          '<div class="am-seg-group">' +
            '<button class="am-seg-btn ' + (flt === "active" ? "active" : "") + '" data-dl-flt="active">当前下载 (' + activeItems.length + ")</button>" +
            '<button class="am-seg-btn ' + (flt === "done" ? "active" : "") + '" data-dl-flt="done">已下载 (' + (knd === "song" ? doneSongs.length : doneLyrics.length) + ")</button>" +
            '<button class="am-seg-btn ' + (flt === "all" ? "active" : "") + '" data-dl-flt="all">全部</button>' +
          "</div>" +
          '<div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;">' +
            '<div class="am-seg-group">' +
              '<button class="am-seg-btn ' + (knd === "song" ? "active" : "") + '" data-dl-knd="song">歌曲 (' + doneSongs.length + ")</button>" +
              '<button class="am-seg-btn ' + (knd === "lyric" ? "active" : "") + '" data-dl-knd="lyric">歌词 (' + doneLyrics.length + ")</button>" +
            "</div>" +
            '<div class="am-seg-group">' +
              '<button class="am-seg-btn ' + (sortBy === "time" ? "active" : "") + '" data-dl-sort="time">按时间</button>' +
              '<button class="am-seg-btn ' + (sortBy === "name" ? "active" : "") + '" data-dl-sort="name">按名称</button>' +
            "</div>" +
            (failedCount > 0 ? '<button class="am-btn sm danger" id="btn-clear-failed-dl">清除失败 (' + failedCount + ")</button>" : "") +
          "</div>" +
        "</div>";

      var listHtml = "";
      if (knd === "lyric") {
        if (flt === "active") {
          listHtml = '<div class="am-row"><div class="am-sub">歌曲播放获取到歌词后会自动缓存到 U 盘，无需手动下载。</div></div>';
        } else {
          listHtml = doneLyrics.length
            ? doneLyrics.slice(0, 120).map(function (it) {
                var kb = ((it.sizeBytes || 0) / 1024).toFixed(1) + " KB";
                var sub = (it.title !== it.fileName ? (it.fileName + " · ") : "") + "Apple Music 原生缓存 · " + it.format + " · " + kb;
                return '<div class="am-track-row"><div class="am-track-meta">' +
                  '<div class="am-track-title">' + esc(it.title) + "</div>" +
                  '<div class="am-track-sub">' + esc(sub) + "</div></div>" +
                  '<div style="display:flex;gap:14px;flex-shrink:0;align-items:center;">' +
                    '<span class="am-badge ok">已缓存</span>' +
                    '<button class="am-btn touch danger" data-del-lyric="' + esc(it.fileName) + '">删除</button>' +
                  "</div></div>";
              }).join("")
            : '<div class="am-row"><div class="am-sub">暂无缓存歌词（需要插入含 /mnt/usb/Music 目录的音乐 U 盘，播放时自动写入 .lyrics_cache/）</div></div>';
        }
      } else {
        var rows = [];
        if (flt === "active" || flt === "all") {
          activeItems.forEach(function (it) {
            var isRun = it.status === "downloading";
            var isQ = it.status === "queued";
            var badgeCls = isRun ? "accent" : (isQ ? "" : "warn");
            var fmtUp = String(it.format || (/\.atmos\.m4a$/i.test(it.fileName || "") ? "ATMOS" : "FLAC")).toUpperCase();
            var fmtTagHtml = '<span class="am-fmt-tag ' + (fmtUp === "ATMOS" ? "atmos" : fmtUp === "FLAC" ? "flac" : "alac") + '">' + esc(fmtUp) + "</span>";
            var rightBtn = (it.status === "failed" || it.status === "interrupted")
              ? '<button class="am-btn touch accent" data-dl-retry="' + esc(it.adamId) + '" data-dl-title="' + esc(it.title) + '" data-dl-artist="' + esc(it.artist) + '">重试</button>'
              : '<span class="am-badge ' + badgeCls + '">' + (isRun ? (it.pct + "% · " + esc(formatSpeed(it.speedBps))) : "排队中") + "</span>";
            rows.push('<div class="am-track-row"><div class="am-track-meta">' +
              '<div class="am-track-title">' + fmtTagHtml + esc(it.fileName || it.title) + "</div>" +
              '<div class="am-track-sub">' + esc(it.statusText || "") + "</div></div>" + rightBtn + "</div>");
          });
        }
        if (flt === "done" || flt === "all") {
          doneSongs.slice(0, 120).forEach(function (t) {
            var mb = ((t.sizeBytes || 0) / 1048576).toFixed(1) + " MB";
            var fmtUp = String(t.format || "FLAC").toUpperCase();
            var fmtTagHtml = '<span class="am-fmt-tag ' + (fmtUp === "ATMOS" ? "atmos" : fmtUp === "FLAC" ? "flac" : "alac") + '">' + esc(fmtUp) + "</span>";
            rows.push('<div class="am-track-row"><div class="am-track-meta">' +
              '<div class="am-track-title">' + fmtTagHtml + esc(t.title) + "</div>" +
              '<div class="am-track-sub">' + esc(t.artist) + " · " + esc(fmtUp) + " · " + mb + "</div></div>" +
              '<div style="display:flex;gap:14px;flex-shrink:0;">' +
                '<button class="am-btn touch accent" data-play-file="' + esc(t.streamUrl) + '" data-play-fmt="' + esc(fmtUp.toLowerCase()) + '" data-play-title="' + esc(t.title) + '" data-play-artist="' + esc(t.artist) + '">播放</button>' +
                '<button class="am-btn touch danger" data-del-track="' + esc(t.fileName) + '">删除</button>' +
              "</div></div>");
          });
        }
        listHtml = rows.length ? rows.join("") : '<div class="am-row"><div class="am-sub">当前分类下暂无歌曲记录</div></div>';
      }

      var totalSongBytes = doneSongs.reduce(function (acc, t) { return acc + (Number(t.sizeBytes) || 0); }, 0);
      var totalLyrBytes = doneLyrics.reduce(function (acc, l) { return acc + (Number(l.sizeBytes) || 0); }, 0);
      var totalUsedBytes = totalSongBytes + totalLyrBytes;
      var curTr = state.currentTrack || null;
      var curLocalFlac = curTr ? matchFromLocalList(state.offlineTracks || [], curTr.adamId, curTr.title, curTr.artist, "flac") : null;
      var flacActionBtn = curLocalFlac
        ? '<button class="am-btn touch flac" data-play-file="' + esc(curLocalFlac.streamUrl) + '" data-play-fmt="' + esc(String(curLocalFlac.format || "flac").toLowerCase()) + '" data-play-title="' + esc(curLocalFlac.title || (curTr && curTr.title) || "") + '" data-play-artist="' + esc(curLocalFlac.artist || (curTr && curTr.artist) || "") + '">播放当前 ' + esc(String(curLocalFlac.format || "FLAC").toUpperCase()) + "</button>"
        : '<button class="am-btn touch flac" id="btn-dl-flac">下载当前 FLAC</button>';
      var retPresets = [
        { d: 0, label: "关闭" },
        { d: 7, label: "7天" },
        { d: 15, label: "15天" },
        { d: 30, label: "30天" },
        { d: 90, label: "90天" },
        { d: 180, label: "180天" }
      ];
      body =
        '<div class="am-sec-title"><span>下载与离线曲库（U 盘）</span><button class="am-btn sm" id="btn-close-page">返回</button></div>' +
        '<div class="am-group-title">存储状态与清理策略</div>' +
        group(
          row("U 盘状态 (" + esc(s.downloadDir) + ")", "已存储 " + doneSongs.length + " 首歌曲 (" + fmtBytes(totalSongBytes) + ") · " + doneLyrics.length + " 份歌词 (" + fmtBytes(totalLyrBytes) + ") · 共占 " + fmtBytes(totalUsedBytes), usbBadge) +
          row("优先匹配 U 盘离线无损", "播放时自动按 歌手 - 歌名 优先命中本地离线文件；无无损时自动兜底杜比转标准 FLAC", toggleHtml("f-prefer-offline", s.preferOffline)) +
          row("自动清理离线音乐", "超过设定天数未播放自动删除（保留歌词），点击档位或 +/- 立即保存",
            '<div class="am-stepper">' +
              '<button class="am-step-btn" id="btn-ret-dec">-</button>' +
              '<span class="am-step-val" id="f-ret-val">' + (retentionDays > 0 ? (retentionDays + " 天") : "已关闭") + "</span>" +
              '<button class="am-step-btn" id="btn-ret-inc">+</button>' +
            "</div>") +
          '<div class="am-preset-row" style="padding:2px 0 12px;">' +
            retPresets.map(function (rp) {
              return '<button class="am-btn sm ' + (retentionDays === rp.d ? "preset-on" : "") + '" data-ret-days="' + rp.d + '">' + rp.label + "</button>";
            }).join("") +
          "</div>"
        ) +
        '<div class="am-actions">' +
          flacActionBtn +
          '<button class="am-btn touch" id="btn-play-native-aac">播放原生 AAC</button>' +
          '<button class="am-btn touch" id="btn-dl-refetch-lyr">重新请求歌词</button>' +
          '<button class="am-btn touch" id="btn-refresh-dl-page">刷新列表</button>' +
        "</div>" +
        renderDownloadCardHtml() +
        '<div class="am-group-title">离线文件与下载队列</div>' +
        filterBar +
        group(listHtml);
    } else if (sec === "wrapper") {
      var curUrlClean = String(s.wrapperUrl || "").trim().replace(/\/+$/, "");
      var matchedPreset = WRAPPER_PRESETS.find(function (pr) { return pr.url && pr.url === curUrlClean; });
      var activePresetId = matchedPreset ? matchedPreset.id : "custom";

      function pingBadge(url) {
        var r = state.wrapperPingResults[url];
        if (!r) return '<span class="am-badge">未测速</span>';
        if (r.testing) return '<span class="am-badge warn">测速中...</span>';
        if (!r.ok) return '<span class="am-badge warn">超时 / 不可用</span>';
        var cls = r.latencyMs < 900 ? "ok" : (r.latencyMs < 2200 ? "" : "warn");
        var regStr = r.regions && r.regions.length ? (" · " + r.regions.length + "区") : "";
        return '<span class="am-badge ' + cls + '">' + r.latencyMs + " ms" + regStr + "</span>";
      }

      var presetTabs =
        '<div class="am-actions" style="margin-bottom:14px;">' +
          WRAPPER_PRESETS.map(function (pr) {
            var isSel = pr.id === activePresetId;
            return '<button class="am-btn sm ' + (isSel ? "accent" : "") + '" data-wrap-preset="' + pr.id + '" data-wrap-url="' + esc(pr.url) + '">' + esc(pr.label) + "</button>";
          }).join("") +
          '<button class="am-btn sm" id="btn-ping-wrappers">' + (state.wrapperTesting ? "测速中..." : "延迟 / 测速检测") + "</button>" +
        "</div>";

      var pingRows =
        row("wm.wol.moe", "https://wm.wol.moe", pingBadge("https://wm.wol.moe")) +
        row("wrapper.example.invalid", "https://wrapper.example.invalid", pingBadge("https://wrapper.example.invalid"));
      if (curUrlClean && curUrlClean !== "https://wm.wol.moe" && curUrlClean !== "https://wrapper.example.invalid") {
        pingRows += row("当前私有节点", esc(curUrlClean), pingBadge(curUrlClean));
      }
      var pingCards = group(pingRows);

      var wRegs = Array.isArray(st.wrapperRegions) ? st.wrapperRegions : [];
      var wRegText = wRegs.length === 0
        ? ""
        : (wRegs.length <= 3
          ? (" · " + wRegs.length + " 个地区 (" + wRegs.map(function (x) { return String(x).toUpperCase(); }).join(", ") + ")")
          : (" · " + wRegs.length + " 个地区"));
      var wBadge = st.wrapperAlive
        ? '<span class="am-badge ok">在线' + esc(wRegText) + "</span>"
        : '<span class="am-badge warn">未连接</span>';
      body =
        '<div class="am-sec-title"><span>wrapper-lite 后端服务</span><button class="am-btn sm" id="btn-close-page">返回</button></div>' +
        '<div class="am-group-title">预设节点与测速</div>' +
        presetTabs +
        pingCards +
        '<div class="am-group-title">节点鉴权与曲库地区</div>' +
        group(
          row("当前生效节点", esc(s.wrapperUrl), wBadge) +
          row("wrapper-lite 地址", "可切换上方节点 Tab 或在此自定义输入",
            '<input class="am-input" id="f-wrapper-url" value="' + esc(s.wrapperUrl) + '" />') +
          row("Bearer Token", "鉴权密钥（已预填，两节点共用）",
            '<input class="am-input" id="f-wrapper-token" type="password" value="' + esc(s.wrapperToken || "") + '" placeholder="Authorization Bearer token" />') +
          row("曲库地区 (region)", "多区节点必须指定地区；未命中时自动回退其他地区",
            '<select class="am-select" id="f-wrapper-region">' +
              opt("in", "IN (印度)", s.wrapperRegion) +
              opt("cn", "CN (国区)", s.wrapperRegion) +
              opt("us", "US (美区)", s.wrapperRegion) +
              opt("jp", "JP (日区)", s.wrapperRegion) +
              opt("gb", "GB (英区)", s.wrapperRegion) +
              opt("sg", "SG (新加坡)", s.wrapperRegion) +
              opt("ca", "CA (加拿大)", s.wrapperRegion) +
              opt("au", "AU (澳大利亚)", s.wrapperRegion) +
              opt("it", "IT (意大利)", s.wrapperRegion) +
              opt("tr", "TR (土耳其)", s.wrapperRegion) +
              opt("br", "BR (巴西)", s.wrapperRegion) +
              opt("cm", "CM (喀麦隆)", s.wrapperRegion) +
            "</select>") +
          row("可选代理地址", "留空直连",
            '<input class="am-input" id="f-proxy-url" value="' + esc(s.proxyUrl || "") + '" placeholder="http://127.0.0.1:7890" />')
        ) +
        '<div class="am-sub" style="padding:4px 6px;">所有设置修改后自动保存并立即生效，无需手动点击保存。</div>';
    } else {
      var cur = state.currentTrack || {};
      var srcClass = state.currentSource.indexOf("offline-") === 0 ? "ok" : (state.currentSource.indexOf("wrapper-") === 0 ? "accent" : "");
      var metaInfo = formatAudioMetaSummary();
      body =
        '<div class="am-sec-title"><span>当前播放诊断</span><button class="am-btn sm" id="btn-close-page">返回</button></div>' +
        '<div class="am-group-title">实时播放链路状态</div>' +
        group(
          row("本地桥接服务", BRIDGE, '<span class="am-badge ' + (st.ok ? "ok" : "warn") + '">' + (st.ok ? "已连接 v" + esc(st.bridgeVersion) : "同源离线模式") + "</span>") +
          row("当前曲目", esc(cur.title || "暂无播放记录"), '<span class="am-sub">' + esc(cur.artist || "") + "</span>") +
          row("当前码率 / 音质详情", esc(metaInfo.detail), '<span class="am-badge ' + (srcClass || "ok") + '">' + esc(metaInfo.badge) + "</span>") +
          row("曲目 ID (catalogId / id)", esc(cur.adamId || "-"), '<span class="am-badge ' + srcClass + '">' + esc(sourceLabel(state.currentSource)) + "</span>") +
          row("U 盘离线曲库", "已加载 " + state.offlineTracks.length + " 首无损曲目", '<span class="am-badge ' + (state.offlineTracks.length ? "ok" : "warn") + '">' + (state.offlineTracks.length ? "已就绪" : "空") + "</span>") +
          row("当前歌词状态", esc(state.lyricsSource || "未命中 / 未加载"), '<span class="am-badge ' + (state.lyricsLines.length ? "ok" : "warn") + '">' + (state.lyricsLines.length ? state.lyricsLines.length + " 行" : "无歌词") + "</span>") +
          row("最近降级/状态说明", esc(state.lastReason || "正常"), "")
        ) +
        '<div class="am-actions">' +
          '<button class="am-btn accent" id="btn-force-wrapper">' +
            (forceWrapperBusy ? "正在请求 wrapper..." : "强制走 wrapper 无损") +
          "</button>" +
          '<button class="am-btn" id="btn-dl-diag">' +
            (activeDownloadTasks.length ? (activeDownloadTasks.length + "首下载中 · " + esc(formatSpeed(activeDownloadTasks.reduce(function (s, t) { return s + (t.speedBps || 0); }, 0)))) : "下载当前无损到 U 盘") +
          "</button>" +
          '<button class="am-btn" id="btn-refresh-diag">刷新诊断状态</button>' +
        "</div>" +
        renderDownloadCardHtml();
    }

    page.innerHTML = '<div class="am-page-inner">' + catTabs + body + "</div>";

    page.querySelectorAll(".am-cat-btn").forEach(function (btn) {
      btn.addEventListener("click", function () {
        state.activeSection = btn.getAttribute("data-sec");
        renderPanel();
      });
    });

    bind("#btn-close-page", closePanel);
    function bindAutoSave(selectors, fn) {
      selectors.forEach(function (sel) {
        var el = page.querySelector(sel);
        if (el) el.addEventListener("change", fn);
      });
    }

    function autoSaveQuality() {
      saveSettings({
        enabled: !!valCheck("#f-enabled"),
        onlineTakeover: !!valCheck("#f-online-takeover"),
        preferDolby: false,
        showFloatingTab: !!valCheck("#f-show-float"),
        autoDownloadOnPlay: !!valCheck("#f-auto-dl"),
        switchAfterDownload: !!valCheck("#f-switch-after-dl"),
        qualityMode: valStr("#f-quality"),
        maxSampleRate: parseInt(valStr("#f-rate"), 10) || 192000,
      }).then(function () {
        updateVisibility();
      });
    }
    bindAutoSave(
      ["#f-enabled", "#f-online-takeover", "#f-show-float", "#f-auto-dl", "#f-switch-after-dl", "#f-quality", "#f-rate"],
      autoSaveQuality
    );
    bind("#btn-reset-float-pos", function () {
      resetFloatBarPos();
      toast("悬浮面板位置已重置到左下角");
    });
    var cwRange = page.querySelector("#f-card-width");
    function updateCardWidthPreviewUI(v) {
      var clamped = Math.max(70, Math.min(117, Math.round(Number(v) || 80)));
      cardWidthValue = clamped;
      if (cwRange) cwRange.value = String(clamped);
      var valEl = page.querySelector("#f-card-width-val");
      if (valEl) valEl.textContent = clamped + "px";
      var gainEl = page.querySelector("#f-cw-gain");
      var saved = (117 - clamped) * 3;
      if (gainEl) gainEl.textContent = saved > 0 ? ("比原厂多 +" + saved + "px") : "原厂宽度";
      page.querySelectorAll("[data-cp-btn]").forEach(function (b) {
        b.style.width = clamped + "px";
      });
      page.querySelectorAll("[data-cw-preset]").forEach(function (b) {
        b.classList.toggle("preset-on", Number(b.getAttribute("data-cw-preset")) === clamped);
      });
    }
    window.updateCardWidthPreviewUI = updateCardWidthPreviewUI;
    if (cwRange) {
      cwRange.addEventListener("input", function () { updateCardWidthPreviewUI(cwRange.value); });
    }
    bind("#btn-cw-dec", function () { updateCardWidthPreviewUI(cardWidthValue - 1); });
    bind("#btn-cw-inc", function () { updateCardWidthPreviewUI(cardWidthValue + 1); });
    page.querySelectorAll("[data-cw-preset]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        updateCardWidthPreviewUI(btn.getAttribute("data-cw-preset"));
      });
    });
    bind("#btn-cw-save-only", function () {
      if (cardWidthBusy) return;
      saveCardWidth(cardWidthValue, false).then(function () {
        toast("按钮宽度已保存为 " + cardWidthValue + "px（重启 QtCar 后生效）");
        renderPanel();
      }).catch(function (e) { toast("保存失败: " + (e.message || e)); });
    });
    bind("#btn-cw-apply-restart", function () {
      if (cardWidthBusy) return;
      saveCardWidth(cardWidthValue, true).then(function () {
        toast("已应用 " + cardWidthValue + "px，正在重启 QtCar 界面（约 12 秒）...");
      }).catch(function (e) { toast("应用失败: " + (e.message || e)); });
    });
    bind("#btn-restart-qtcar-only", function () {
      restartQtCarFromUI().then(function () {
        toast("正在重启 QtCar 界面（约 12 秒恢复）...");
      }).catch(function (e) { toast("重启失败: " + (e.message || e)); });
    });
    bindAutoSave(
      ["#f-lyr-enabled", "#f-lyr-trans", "#f-lyr-fw", "#f-lyr-lrclib"],
      function () {
        saveSettings({
          lyricsEnabled: !!valCheck("#f-lyr-enabled"),
          lyricsShowTranslation: !!valCheck("#f-lyr-trans"),
          lyricsPushFirmware: !!valCheck("#f-lyr-fw"),
          lyricsUseLrclib: !!valCheck("#f-lyr-lrclib"),
        }).then(function () {
          syncNativeTabInjection();
          if (state.lyricsLines.length) pushLyricsToFirmware(state.lyricsLines);
        });
      }
    );
    var lyrSizeInput = page.querySelector("#f-lyr-size");
    var lyrSizeValEl = page.querySelector("#f-lyr-size-val");
    function setLyricsSizeLive(v, persist) {
      var clamped = Math.max(40, Math.min(96, Math.round(Number(v) || 68)));
      if (lyrSizeInput) lyrSizeInput.value = String(clamped);
      if (lyrSizeValEl) lyrSizeValEl.textContent = clamped + "px";
      applyLyricsFontScale(clamped);
      if (persist) saveSettings({ lyricsActiveSize: clamped });
    }
    if (lyrSizeInput) {
      lyrSizeInput.addEventListener("input", function () { setLyricsSizeLive(lyrSizeInput.value, false); });
      lyrSizeInput.addEventListener("change", function () { setLyricsSizeLive(lyrSizeInput.value, true); });
    }
    bind("#btn-lyr-sz-dec", function () {
      var curV = parseInt((lyrSizeInput && lyrSizeInput.value) || state.settings.lyricsActiveSize || 68, 10);
      setLyricsSizeLive(curV - 2, true);
    });
    bind("#btn-lyr-sz-inc", function () {
      var curV = parseInt((lyrSizeInput && lyrSizeInput.value) || state.settings.lyricsActiveSize || 68, 10);
      setLyricsSizeLive(curV + 2, true);
    });
    bind("#btn-reload-lyrics", function () {
      if (!state.currentTrack) return toast("当前没有正在播放的曲目");
      loadLyricsForTrack(state.currentTrack, state.currentMatched, { skipCache: true });
      toast("正在重新请求 Apple Music 原生歌词...");
    });
    bind("#btn-open-lyrics-view", function () {
      openLyrics();
    });
    bindAutoSave(
      ["#f-prefer-offline", "#f-dl-format", "#f-dl-dir"],
      function () {
        saveSettings({
          preferOffline: !!valCheck("#f-prefer-offline"),

        });
      }
    );
    function applyRetentionDays(days) {
      var clamped = Math.max(0, Math.min(3650, Math.round(Number(days) || 0)));
      retentionRequest({ days: clamped }).then(function (d) {
        if (!d.ok || d.days !== clamped) throw Error();
        toast(clamped ? ("已保存：" + clamped + " 天未播放自动清理") : "自动清理已关闭");
        renderPanel();
      }).catch(function () { toast("清理设置保存失败"); refreshStatus(); });
    }
    bind("#btn-ret-dec", function () {
      var next = retentionDays <= 5 ? 0 : (retentionDays - 5);
      applyRetentionDays(next);
    });
    bind("#btn-ret-inc", function () {
      var next = retentionDays === 0 ? 7 : (retentionDays + 5);
      applyRetentionDays(next);
    });
    page.querySelectorAll("[data-ret-days]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        applyRetentionDays(Number(btn.getAttribute("data-ret-days")));
      });
    });
    bind("#btn-clear-failed-dl", function () {
      state.downloadHistory = (state.downloadHistory || []).filter(function (it) {
        return it.status !== "failed" && it.status !== "interrupted";
      });
      saveDownloadHistory();
      toast("已清除失败的下载记录");
      renderPanel();
    });
    bind("#btn-scan-usb", function () {
      refreshOfflineList().then(function () { toast("已刷新离线曲目列表 (" + state.offlineTracks.length + " 首)"); });
    });
    bind("#btn-dl-cur", function () { downloadCurrentTrack(); });
    bind("#btn-dl-flac", function () { downloadCurrentTrack("flac"); });
    bind("#btn-play-native-aac", switchToNativeAac);
    bind("#btn-dl-refetch-lyr", function () {
      if (!state.currentTrack) return toast("当前没有正在播放的曲目");
      loadLyricsForTrack(state.currentTrack, state.currentMatched, { skipCache: true });
      toast("正在按 网易云 → Apple Music → LRCLIB 重新请求歌词...");
    });
    bind("#btn-refresh-dl-page", function () {
      refreshOfflineList();
      refreshLyricsCacheList();
      toast("已刷新歌曲与歌词缓存列表");
    });
    page.querySelectorAll("[data-del-track]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        deleteUsbTrack(btn.getAttribute("data-del-track"));
      });
    });
    page.querySelectorAll("[data-del-lyric]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        deleteUsbLyric(btn.getAttribute("data-del-lyric"));
      });
    });
    page.querySelectorAll("[data-dl-flt]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        state.dlFilter = btn.getAttribute("data-dl-flt") || "all";
        renderPanel();
      });
    });
    page.querySelectorAll("[data-dl-knd]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        state.dlKind = btn.getAttribute("data-dl-knd") || "song";
        renderPanel();
      });
    });
    page.querySelectorAll("[data-dl-sort]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        state.dlSort = btn.getAttribute("data-dl-sort") || "time";
        renderPanel();
      });
    });
    page.querySelectorAll("[data-dl-retry]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        enqueueDownloadTrack({
          adamId: btn.getAttribute("data-dl-retry"),
          title: btn.getAttribute("data-dl-title") || "",
          artist: btn.getAttribute("data-dl-artist") || "",
        });
      });
    });
    page.querySelectorAll("[data-wrap-preset]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        var pid = btn.getAttribute("data-wrap-preset");
        var pu = btn.getAttribute("data-wrap-url") || "";
        if (pid === "custom") {
          var inp = page.querySelector("#f-wrapper-url");
          if (inp) inp.focus();
          return;
        }
        saveSettings({ wrapperUrl: pu }).then(function () {
          toast("已切换节点: " + pu);
          renderPanel();
          pingSingleWrapper(pu);
        });
      });
    });
    bind("#btn-ping-wrappers", pingAllWrappers);
    bindAutoSave(
      ["#f-wrapper-url", "#f-wrapper-token", "#f-wrapper-region", "#f-proxy-url"],
      function () {
        saveSettings({
          wrapperUrl: valStr("#f-wrapper-url").trim() || DEFAULT_SETTINGS.wrapperUrl,
          wrapperToken: valStr("#f-wrapper-token").trim(),
          wrapperRegion: valStr("#f-wrapper-region") || "in",
          proxyUrl: valStr("#f-proxy-url").trim(),
        });
      }
    );
    bind("#btn-force-wrapper", forceWrapperCurrentTrack);
    bind("#btn-dl-diag", function () { downloadCurrentTrack(); });
    bind("#btn-refresh-diag", function () {
      refreshStatus();
      refreshOfflineList();
    });

    page.querySelectorAll("[data-play-file]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        var u = btn.getAttribute("data-play-file");
        var fmt = btn.getAttribute("data-play-fmt") || "flac";
        var title = btn.getAttribute("data-play-title") || "";
        var artist = btn.getAttribute("data-play-artist") || "";
        var fullUrl = resolveStreamUrl(u);
        var isAtmos = fmt === "atmos" || /\.atmos\.m4a$/i.test(u || "");
        var matchedOff = (state.offlineTracks || []).find(function (x) { return resolveStreamUrl(x.streamUrl) === fullUrl; });
        var fileName = (matchedOff && matchedOff.fileName) || decodeURIComponent((u || "").split("/").pop() || title);
        var adamId = (matchedOff && matchedOff.adamId) || findAdamIdForOffline(fileName, title, artist);

        var isCurrentSameSong = isSameTrack(state.currentTrack, { adamId: adamId, title: title, artist: artist });
        var resumeSec = isCurrentSameSong ? Math.max(0, getCurrentPlaybackTimeSec()) : 0;

        // 优先同步原生 MusicKit 切到对应歌曲，让左下角车机播放器卡片封面/歌名/进度条完全同步
        try {
          var mk = window.MusicKit && window.MusicKit.getInstance && window.MusicKit.getInstance();
          if (mk) {
            var qItems = (mk.queue && mk.queue.items) || [];
            var nt = normalizeText(title);
            var na = normalizeText(artist);
            var qIdx = -1;
            for (var qi = 0; qi < qItems.length; qi++) {
              var qa = (qItems[qi] && qItems[qi].attributes) || {};
              var qpp = qa.playParams || {};
              var qid = String(qpp.catalogId || qItems[qi].id || "");
              if ((adamId && qid === adamId) || (nt && normalizeText(qa.name) === nt && (!na || normalizeText(qa.artistName).indexOf(na) !== -1))) {
                qIdx = qi;
                if (!adamId && /^\d+$/.test(qid)) adamId = qid;
                break;
              }
            }
            manualOfflinePick = {
              adamId: adamId,
              title: title,
              artist: artist,
              fileName: fileName,
              format: isAtmos ? "atmos" : fmt,
              streamUrl: u,
              sizeBytes: (matchedOff && matchedOff.sizeBytes) || 0,
              expiresAt: Date.now() + 9000,
            };
            if (isCurrentSameSong) {
              // 同一首歌切换 FLAC <-> ATMOS：不重置进度，保留左下角当前进度无缝续播
              manualOfflinePick = null;
              if (resumeSec > 0.4 && typeof mk.currentPlaybackTime === "number" && Math.abs(mk.currentPlaybackTime - resumeSec) > 1.2 && typeof mk.seekToTime === "function") {
                internalSeekUntil = Date.now() + 900;
                try { mk.seekToTime(resumeSec); } catch (_e) {}
              }
              if (mk.playbackState !== 2 && typeof mk.play === "function") {
                try { mk.play().catch(function () {}); } catch (_e) {}
              }
            } else if (qIdx >= 0 && typeof mk.changeToMediaAtIndex === "function") {
              setMusicKitMuted(true);
              mk.changeToMediaAtIndex(qIdx).catch(function () {});
              toast("正在切换播放 [" + (isAtmos ? "ATMOS" : fmt.toUpperCase()) + "]: " + title);
              return;
            } else if (adamId && typeof mk.setQueue === "function") {
              setMusicKitMuted(true);
              mk.setQueue({ song: adamId }).then(function () {
                if (typeof mk.play === "function") return mk.play();
              }).catch(function () {});
              toast("正在切换播放 [" + (isAtmos ? "ATMOS" : fmt.toUpperCase()) + "]: " + title);
              return;
            } else if (typeof mk.pause === "function") {
              // 纯本地文件无 catalogId：暂停原版 MusicKit 避免左下角继续跑上一首进度
              try { mk.pause(); } catch (_e) {}
            }
          }
        } catch (_e) {}

        stopLosslessDecks();
        setMusicKitMuted(true);
        lastActiveSource = "AppleMusic";
        state.currentTrack = { adamId: adamId || "", source: "AppleMusic", title: title, artist: artist, album: "" };
        if (!isCurrentSameSong) loadLyricsForTrack(state.currentTrack, matchedOff || null);
        if (isAtmos) {
          var reqSeq = ++playReqSeq;
          playOfflineAtmosTrack(fullUrl, matchedOff || { format: "atmos", fileName: fileName }, { reqSeq: reqSeq, startSec: resumeSec, fadeInMs: 80 }).then(function (tag) {
            if (tag === "superseded") return;
            state.currentSource = tag;
            state.lastReason = isCurrentSameSong ? "同曲接续切换至 U 盘 ATMOS" : "手动播放 U 盘 ATMOS (JOC WASM)";
            updateBadge();
            toast("已切换 U 盘 ATMOS: " + title);
            if (state.panelOpen) renderPanel();
          }).catch(function (err) {
            setMusicKitMuted(false);
            state.currentSource = "musickit";
            toast("离线杜比播放失败: " + (err && err.message ? err.message : "err"));
            updateBadge();
          });
          return;
        }
        ensureDecks();
        var d = activeEl();
        tryPlayUrl(d, fullUrl, fmt === "flac" ? "offline-flac" : "offline-alac", 5000, !isCurrentSameSong, false, resumeSec).then(function (tag) {
          state.currentSource = tag;
          state.lastReason = isCurrentSameSong ? ("同曲接续切换至 U 盘 " + fmt.toUpperCase()) : "";
          probeOfflineFlacMeta(fullUrl, (matchedOff && matchedOff.sizeBytes) || 0, d);
          updateBadge();
          toast("已切换 U 盘 " + fmt.toUpperCase() + ": " + title);
          if (state.panelOpen) renderPanel();
        });
      });
    });

    function catBtn(id, label) {
      return '<button class="am-cat-btn ' + (sec === id ? "selected" : "") + '" data-sec="' + id + '">' + label + "</button>";
    }
    function group(inner) {
      return '<div class="am-group">' + inner + "</div>";
    }
    function row(label, sub, right) {
      return '<div class="am-row"><div class="am-row-text"><div class="am-label">' + label + "</div>" +
        (sub ? '<div class="am-sub">' + sub + "</div>" : "") + "</div><div>" + right + "</div></div>";
    }
    function opt(v, text, curVal) {
      return '<option value="' + v + '"' + (v === curVal ? " selected" : "") + ">" + text + "</option>";
    }
    function bind(sel, fn) {
      var el = page.querySelector(sel);
      if (el) el.addEventListener("click", fn);
    }
    function valStr(sel) {
      var el = page.querySelector(sel);
      return el ? el.value : "";
    }
    function valCheck(sel) {
      var el = page.querySelector(sel);
      return el ? el.checked : false;
    }
  }

  var interruptedResumedOnce = false;

  function resumeInterruptedDownloads() {
    if (interruptedResumedOnce) return;
    interruptedResumedOnce = true;
    var hist = state.downloadHistory || [];
    var pending = hist.filter(function (it) {
      return it && it.kind === "song" && it.status === "interrupted" && it.adamId && /^\d+$/.test(String(it.adamId));
    });
    if (!pending.length) return;
    var usbOk = Boolean((state.status && state.status.usbMounted) || (state.offlineTracks && state.offlineTracks.length > 0));
    if (!usbOk) return;
    var resumedCount = 0;
    pending.forEach(function (it) {
      var hit = matchFromLocalList(state.offlineTracks || [], it.adamId, it.title, it.artist);
      if (hit) {
        upsertHistory(Object.assign({}, it, {
          status: "done",
          statusText: "已存在 U 盘",
          pct: 100,
          updatedAt: Date.now(),
        }));
        return;
      }
      var fmt = it.format === "ATMOS" ? "atmos" : (it.format === "FLAC" ? "flac" : "");
      enqueueDownloadTrack({
        adamId: String(it.adamId),
        title: it.title || "",
        artist: it.artist || "",
      }, fmt);
      resumedCount++;
    });
    if (resumedCount > 0) {
      try { console.log("[AM_LOSSLESS] AUTO_RESUME_INTERRUPTED count=" + resumedCount); } catch (_e) {}
      toast("检测到 " + resumedCount + " 首中断下载，已自动继续");
    }
  }

  var networkEpoch=0, recoveryTimer=0, appleStall=null, appleRetryTrack=null;
  function networkChanged() {
    var epoch=++networkEpoch;
    clearTimeout(recoveryTimer);
    if(navigator.onLine===false)return;
    recoveryTimer=setTimeout(function(){
      if(networkEpoch!==epoch || navigator.onLine===false)return;
      refreshStatus(); refreshOfflineList(); processDownloadQueue();
      pushBadgeToFirmware(true);
      if(state.currentTrack && !state.lyricsLines.length &&
         (playingOwner==="Spotify" || playingOwner==="AppleMusic"))
        loadLyricsForTrack(state.currentTrack,state.currentMatched);
      if(appleStall)appleStall.since=Date.now()-9000;
      if(isSpotifyPlayingSource() && latestSpotifyTrack && !spotifyLosslessActive && !spotifyPending)
        scheduleSpotifyAutoDownload(latestSpotifyTrack);
    },1500);
  }

  // Retry at most once per stalled item. Never override pause, stop or a new source.
  function checkAppleStall(mk) {
    if(!mk || playingOwner!=="AppleMusic" || state.currentSource!=="musickit" ||
        !mk.nowPlayingItem || navigator.onLine===false){appleStall=null;return;}
    var codes=window.MusicKit.PlaybackStates || {};
    var name=String(codes[mk.playbackState] || mk.playbackState).toLowerCase();
    var key=mk.nowPlayingItem.id || mk.nowPlayingItem;
    if (name==="playing" || mk.playbackState===2) {appleStall=null;appleRetryTrack=null;return;}
    if(!/^(waiting|loading|stalled|buffering)$/.test(name)){appleStall=null;return;}
    var t=Number(mk.currentPlaybackTime)||0;
    if(!appleStall || key!==appleStall.id || t!==appleStall.t){
      appleStall={id:key,t:t,since:Date.now()};return;
    }
    if(appleRetryTrack===key || Date.now()-appleStall.since<12000 || !mk.play)return;
    appleRetryTrack=key;
    try {Promise.resolve(mk.play()).catch(function(){console.warn("[AM_LOSSLESS] native retry failed");});}
    catch(e){console.warn("[AM_LOSSLESS] native retry unavailable");}
  }
  function boot() {
    console.info("[AM_LOSSLESS] spotify-sync-7");
    retentionRequest({}).catch(function(){});
    setInterval(protectLocalTracks,30000);
    window.addEventListener("pageshow",protectLocalTracks);
    window.addEventListener("online",networkChanged);
    window.addEventListener("offline",networkChanged);
    if(navigator.connection && navigator.connection.addEventListener)
      navigator.connection.addEventListener("change",networkChanged);
    ensureUI();
    hookMusicKit();
    // 启动时主动把本地保存的用户设置同步给 bridge，防止后端重启后与前端配置不一致
    fetchJSON("/api/settings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(state.settings),
    }).catch(function () {});
    Promise.all([refreshStatus(), refreshOfflineList()]).then(function () {
      setTimeout(resumeInterruptedDownloads, 800);
    }, function () {
      setTimeout(resumeInterruptedDownloads, 1500);
    });
    // 点击顶部原生导航栏（非设置/歌词 TAB 区域）时，无条件关闭设置/歌词页，保证 100% 可切回主页/最新/广播/库
    function onDocTopTap(e) {
      if (!state.panelOpen && !state.lyricsOpen) return;
      var target = e.target;
      if (target && target.closest) {
        if (
          target.closest("#am-settings-page") ||
          target.closest("#am-lyrics-page") ||
          target.closest("#am-native-settings-tab") ||
          target.closest("#am-native-downloads-tab") ||
          target.closest("#am-native-lyrics-tab") ||
          target.closest("#am-lossless-bar")
        ) {
          return;
        }
      }
      var y = typeof e.clientY === "number" ? e.clientY : 9999;
      if (y <= 125 || (target && target.closest && target.closest(".container-nav"))) {
        if (state.panelOpen) closePanel();
        if (state.lyricsOpen) closeLyrics();
      }
    }
    document.addEventListener("click", onDocTopTap, true);

    var observedPath = mediaPath();
    function onRouteChange() {
      var path = mediaPath();
      lastObservedHref = location.href;
      if (path !== observedPath) {
        observedPath = path;
        if (state.panelOpen) closePanel();
        if (state.lyricsOpen) closeLyrics();
      }
      updateVisibility();
    }
    // React before paint when Svelte replaces or updates its native tabs.
    var navObserver = new MutationObserver(function (records) {
      for (var i = 0; i < records.length; i++) {
        var rec = records[i];
        if (rec.target.closest && rec.target.closest(".container-nav")) return onRouteChange();
        if (rec.type !== "childList") continue;
        var nodes = Array.from(rec.addedNodes).concat(Array.from(rec.removedNodes));
        if (nodes.some(function (n) {
          return n.nodeType === 1 && (n.matches(".container-nav") || n.querySelector(".container-nav"));
        })) return onRouteChange();
      }
    });
    if (nativeVehicle) {
      if (document.readyState === "complete") bindVehicleSource();
      else window.addEventListener("load", bindVehicleSource, { once:true });
    } else navObserver.observe(document.body, {subtree:true, childList:true, attributes:true, attributeFilter:["class","src","hidden"]});
    window.addEventListener("popstate", onRouteChange);
    window.addEventListener("hashchange", onRouteChange);
    try {
      var origPush = history.pushState;
      history.pushState = function () {
        var r = origPush.apply(this, arguments);
        onRouteChange();
        return r;
      };
      var origReplace = history.replaceState;
      history.replaceState = function () {
        var r = origReplace.apply(this, arguments);
        onRouteChange();
        return r;
      };
    } catch (_e) {}
    document.addEventListener("play", function (ev) {
      var t = ev && ev.target;
      if (!t || (t.tagName !== "AUDIO" && t.tagName !== "VIDEO")) return;
      if (t.id === "am-lossless-deck-a" || t.id === "am-lossless-deck-b") return;
      var mk = null;
      try { mk = window.MusicKit && window.MusicKit.getInstance && window.MusicKit.getInstance(); } catch (_e) {}
      if (isMusicKitAudioEl(t, mk)) return;
      // 若 Spotify 正在通过我们的无损/杜比音轨接管播放，继续保持原版 Spotify 静音
      if (spotifyLosslessActive && isSpotifyPlayingSource()) {
        if(getSpotifyAudioEls().indexOf(t)>=0)muteSpotifyElement(t);
        return;
      }
      // 外部音源（如 Spotify / QQ 音乐 / 网易云）开始播放时，0ms 停止 Apple Music 无损接管并恢复其音量
      if (!isAppleRoute() || !(mk && (mk.isPlaying === true || mk.playbackState === 2))) {
        if (state.currentSource !== "musickit") {
          stopLosslessDecks();
          state.currentSource = "musickit";
          updateBadge();
          try { console.log("[AM_LOSSLESS] FOREIGN_AUDIO_PLAY -> stopped lossless deck"); } catch (_e) {}
        }
        restoreMedia(t);
      }
    }, true);

    var silentTicks = 0, localWatch = null;
    // The three visible DOM controls own their clicks. Never replay old native touch logs.
    var lastObservedHref = window.location.href;
    document.addEventListener("visibilitychange", onRouteChange);
    window.addEventListener("focus", onRouteChange);
    setInterval(function () {
      if (nativeVehicle && firmwareSource && (firmwareOwner() || "None") !== playingOwner) syncPlayingOwner();
      if (document.hidden) return;
      if (window.location.href !== lastObservedHref ||
          (nativeVehicle && lastOwner !== headerOwner())) onRouteChange();
    }, 100);
    setInterval(function () {
      updateVisibility();
      if (nativeVehicle && !binding) bindVehicleSource();
      hookMusicKit();
      hookFirmwareNowPlaying();
      syncPlayingOwner();
      try { checkAppleStall(window.MusicKit && window.MusicKit.getInstance()); }catch(_){}
      pushBadgeToFirmware(false);
      if (isSpotifyRoute()) syncSpotifyTrackIfChanged(false);
      if(isSpotifyPlayingSource()){
        var liveSpotify=spotifyMedia();
        if(liveSpotify && !liveSpotify.paused && liveSpotify.readyState>=2) latestSpotifyPlaying=true;
      }
      if (spotifyLosslessActive && !isJocActiveSource()) {
        var sp = activeEl();
        var spPausedBySpotify = isSpotifyExplicitlyPaused();
        if (!spPausedBySpotify && sp.paused && !sp.ended && sp.readyState >= 2) {
          try { sp.play().catch(function () {}); } catch (_e) {}
        }

        if (!spPausedBySpotify && sp.currentTime === stallPosition) {
          stallSeconds++;
        } else {
          stallSeconds = 0;
        }
        stallPosition = sp.currentTime;
        if (stallSeconds >= 4) {
          releaseSpotify("无损停滞(rs=" + sp.readyState + " ns=" + sp.networkState + " ct=" + (isFinite(sp.currentTime) ? sp.currentTime.toFixed(1) : "?") + ")，已恢复 Spotify");
        }
      }
      // 无声自愈 + 反向孤儿音轨看门狗（Spotify 无损接管态由 syncSpotifyLosslessState 独立维护）
      if (state.currentSource !== "musickit" && !state.crossfading && !(spotifyLosslessActive && isSpotifyPlayingSource())) {
        var mk = null;
        var mkPlaying = false;
        var mkState = -1;
        try {
          mk = window.MusicKit && window.MusicKit.getInstance && window.MusicKit.getInstance();
          mkState = mk && typeof mk.playbackState === "number" ? mk.playbackState : -1;
          mkPlaying = !!(mk && (mk.isPlaying === true || mkState === 2));
        } catch (_e) {}
        var isSilent = false;
        if (state.currentSource === "offline-atmos" || state.currentSource === "wrapper-atmos") {
          isSilent = !(window.__AM_JOC_PLAYER__ && window.__AM_JOC_PLAYER__.isPlaying());
        } else {
          var el = activeEl();
          isSilent = (!el || el.paused || !el.src || !!el.error);
          if (!mkPlaying || isSilent || playingOwner!=="AppleMusic") localWatch=null;
          else if (!localWatch || localWatch.seq!==playReqSeq || localWatch.time!==el.currentTime)
            localWatch={seq:playReqSeq,time:el.currentTime,since:Date.now()};
          else if (Date.now()-localWatch.since>=6000) isSilent=true;
        }
        // 反向守护：切到 Spotify 等其他音源后 MusicKit 已停止/非播放态，立刻停止残留的无损/杜比音轨
        var trackAge = trackStartedAt ? (Date.now() - trackStartedAt) : 99999;
        if (trackAge > 2000 && !isSilent && (mkState === 0 || mkState === 4 || mkState === 5 || mkState === 10 || (lastActiveSource === "Spotify" && !mkPlaying))) {
          silentTicks = 0;
          stopLosslessDecks();
          state.currentSource = "musickit";
          updateBadge();
          try { console.log("[AM_LOSSLESS] ORPHAN_GUARD stopped lossless deck (mkState=" + mkState + ", onApple=" + isAppleRoute() + ")"); } catch (_e) {}
          return;
        }
        if (trackAge > 2000 && !isSilent && mkState === 3) {
          try {
            if (isJocActiveSource()) window.__AM_JOC_PLAYER__.pause();
            else if (activeEl() && !activeEl().paused) activeEl().pause();
          } catch (_e) {}
          return;
        }
        if (mkPlaying && isSilent) {
          silentTicks++;
          if (silentTicks >= 2) {
            ++playReqSeq; localWatch=null;
            silentTicks = 0;
            stopLosslessDecks();
            state.currentSource = "musickit";
            state.lastReason = "检测到无损音轨异常静默，已自动恢复原版 AAC 出声";
            updateBadge();
            try { console.warn("[AM_LOSSLESS] SILENCE_GUARD recovered to musickit"); } catch (_e) {}
          }
        } else {
          silentTicks = 0;
        }
      } else {
        silentTicks = 0;
      }
    }, 1000);
    setInterval(function () {
      try {
        if (shouldPushFirmwareProgress() && isPlaybackRunning()) {
          pushProgressToFirmware(getSmoothPlaybackTimeSec());
        }
      } catch (_e) {}
    }, 33);
    setInterval(function () {
      try {
        syncSpotifyLosslessState();
        if (shouldPushFirmwareProgress()) {
          pushProgressToFirmware(getSmoothPlaybackTimeSec());
        }
      } catch (_e) {}
      syncLyricsHighlight();
    }, 250);
    setInterval(function () {
      if (!document.hidden && (isAppleRoute() || isSpotifyRoute())) {
        refreshStatus();
        refreshOfflineList();
      }
    }, 30000);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
