/*
 * joc-player.js — Tesla Apple Music Dolby Atmos (E-AC-3 JOC) 软解播放器
 * 基于 joc.wasm (16 对象 Atmos 解码与 Speaker 2.0 渲染) + AudioWorklet (output-worklet.js)
 * 支持离线 U 盘 .atmos.m4a 播放/拖动/暂停/淡入，以及在线解密分片流式播放。
 */
(function (global) {
  "use strict";

  var SAMPLE_RATE = 48000;
  var WORKER_URL = "/_am_wasm/joc/decode-worker.js";
  var WORKLET_URL = "/_am_wasm/joc/output-worklet.js";

  var audioCtx = null;
  var gainNode = null;
  var limiterNode = null;
  var workletNode = null;
  var workletLoaded = false;
  var worker = null;
  var workerPortReady = false;
  var workerReqId = 0;
  var workerPending = {};
  var currentEpoch = 0;

  var sessionSeq = 0;
  var feedSeq = 0;
  var expectedEpoch = -1;
  var activeFetchAbort = null;
  var active = false;
  var paused = false;
  var ended = false;
  var durationSec = 0;
  var playOriginCtxTime = 0;
  var playOriginTrackSec = 0;
  var pausedAtSec = 0;
  var currentFragments = null; // [{ bytes, startSec, durationSec }]
  var currentMode = "speaker";
  var currentGainDb = 12; // 固定 +12dB WebAudio 线性增益 + 软限幅，对齐普通 FLAC 响度
  var currentOnEnded = null;
  var currentOnError = null;
  var primedWaiter = null; // { epoch, resolve, reject, timer }
  var endCheckTimer = null;
  var targetVolume = 1;

  function isSupported() {
    var AC = global.AudioContext || global.webkitAudioContext;
    return Boolean(
      AC &&
      typeof global.WebAssembly === "object" &&
      typeof global.Worker === "function" &&
      typeof global.AudioWorkletNode === "function"
    );
  }

  function parseBoxes(bytes, start, end) {
    var view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    var out = [];
    var p = start || 0;
    var limit = end == null ? bytes.length : end;
    while (p + 8 <= limit) {
      var size = view.getUint32(p);
      var type = String.fromCharCode(bytes[p + 4], bytes[p + 5], bytes[p + 6], bytes[p + 7]);
      var header = 8;
      if (size === 1) {
        if (p + 16 > limit) break;
        size = view.getUint32(p + 8) * 4294967296 + view.getUint32(p + 12);
        header = 16;
      } else if (size === 0) {
        size = limit - p;
      }
      if (size < header || p + size > limit) break;
      out.push({ type: type, start: p, body: p + header, end: p + size });
      p += size;
    }
    return out;
  }

  function countFragmentSamples(bytes) {
    try {
      var view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      var tops = parseBoxes(bytes, 0, bytes.length);
      var moof = null;
      for (var i = 0; i < tops.length; i++) {
        if (tops[i].type === "moof") { moof = tops[i]; break; }
      }
      if (!moof) return 0;
      var trafs = parseBoxes(bytes, moof.body, moof.end);
      var traf = null;
      for (var j = 0; j < trafs.length; j++) {
        if (trafs[j].type === "traf") { traf = trafs[j]; break; }
      }
      if (!traf) return 0;
      var children = parseBoxes(bytes, traf.body, traf.end);
      var totalCount = 0;
      for (var k = 0; k < children.length; k++) {
        if (children[k].type === "trun") {
          totalCount += view.getUint32(children[k].body + 4);
        }
      }
      // E-AC-3 JOC 每帧固定 1536 样本 (32ms @ 48kHz)
      return totalCount * 1536;
    } catch (_e) {
      return 0;
    }
  }

  function parseFmp4Fragments(arrayBuffer) {
    var bytes = new Uint8Array(arrayBuffer);
    var tops = parseBoxes(bytes, 0, bytes.length);
    var frags = [];
    var cursorSamples = 0;
    for (var i = 0; i < tops.length; i++) {
      if (tops[i].type === "moof") {
        var mdat = null;
        for (var j = i + 1; j < tops.length; j++) {
          if (tops[j].type === "mdat") {
            mdat = tops[j];
            break;
          }
          if (tops[j].type === "moof") break;
        }
        if (mdat) {
          var fragBytes = bytes.slice(tops[i].start, mdat.end);
          var samples = countFragmentSamples(fragBytes) || (300 * 1536);
          var startSec = cursorSamples / SAMPLE_RATE;
          var durSec = samples / SAMPLE_RATE;
          frags.push({
            bytes: fragBytes,
            startSec: startSec,
            durationSec: durSec,
            samples: samples,
          });
          cursorSamples += samples;
          i = j;
        }
      }
    }
    return {
      fragments: frags,
      durationSec: cursorSamples / SAMPLE_RATE,
    };
  }

  function callWorker(op, payload, transfer) {
    return new Promise(function (resolve, reject) {
      if (!worker) {
        reject(new Error("JOC worker not initialized"));
        return;
      }
      var id = ++workerReqId;
      workerPending[id] = { resolve: resolve, reject: reject };
      var msg = Object.assign({ id: id, op: op }, payload || {});
      try {
        worker.postMessage(msg, transfer || []);
      } catch (e) {
        delete workerPending[id];
        reject(e);
      }
    });
  }

  async function ensureEngine() {
    if (!isSupported()) throw new Error("当前浏览器不支持 AudioWorklet / WASM");
    var AC = global.AudioContext || global.webkitAudioContext;
    if (!audioCtx) {
      audioCtx = new AC({ sampleRate: SAMPLE_RATE });
      gainNode = audioCtx.createGain();
      gainNode.gain.value = 0;
      if (typeof audioCtx.createDynamicsCompressor === "function") {
        // 软限幅防削波：在 WebAudio 增益拉升后保护大动态鼓点不破音
        limiterNode = audioCtx.createDynamicsCompressor();
        limiterNode.threshold.value = -2.0;
        limiterNode.knee.value = 10;
        limiterNode.ratio.value = 8;
        limiterNode.attack.value = 0.002;
        limiterNode.release.value = 0.08;
        gainNode.connect(limiterNode);
        limiterNode.connect(audioCtx.destination);
      } else {
        gainNode.connect(audioCtx.destination);
      }
    }
    if (!workletLoaded) {
      await audioCtx.audioWorklet.addModule(WORKLET_URL);
      workletLoaded = true;
    }
    if (!workletNode) {
      workletNode = new AudioWorkletNode(audioCtx, "joc-output", {
        numberOfInputs: 0,
        numberOfOutputs: 1,
        outputChannelCount: [2],
      });
      workletNode.connect(gainNode);
      workletNode.port.onmessage = function (ev) {
        var d = ev.data || {};
        if (d.stall && active && !paused) {
          playOriginCtxTime += d.stall / SAMPLE_RATE;
        }
      };
    }
    if (!worker) {
      worker = new Worker(WORKER_URL, { type: "module" });
      worker.onmessage = function (ev) {
        var d = ev.data || {};
        if (d.id && workerPending[d.id]) {
          var cb = workerPending[d.id];
          delete workerPending[d.id];
          if (d.ok) cb.resolve(d.result);
          else cb.reject(new Error(d.error || "JOC worker error"));
          return;
        }
        if (d.event === "primed") {
          currentEpoch = d.epoch;
          if (primedWaiter && (primedWaiter.epoch < 0 || d.epoch === primedWaiter.epoch)) {
            var w = primedWaiter;
            primedWaiter = null;
            clearTimeout(w.timer);
            w.resolve(d.epoch);
          }
        } else if (d.event === "error") {
          if (active && currentOnError) {
            currentOnError(new Error(d.error || "JOC runtime error"));
          }
        }
      };
      worker.onerror = function (err) {
        var keys = Object.keys(workerPending);
        for (var i = 0; i < keys.length; i++) {
          workerPending[keys[i]].reject(new Error((err && err.message) || "JOC worker crash"));
          delete workerPending[keys[i]];
        }
        if (active && currentOnError) {
          currentOnError(new Error((err && err.message) || "JOC worker crash"));
        }
      };
    }
    if (!workerPortReady) {
      var ch = new MessageChannel();
      workletNode.port.postMessage({ port: ch.port2 }, [ch.port2]);
      await callWorker("open", { mode: currentMode, gainDb: 0, port: ch.port1 }, [ch.port1]);
      workerPortReady = true;
    }
  }

  function clearEndTimer() {
    if (endCheckTimer) {
      clearInterval(endCheckTimer);
      endCheckTimer = null;
    }
  }

  function startEndWatch(mySeq) {
    clearEndTimer();
    endCheckTimer = setInterval(function () {
      if (!active || mySeq !== sessionSeq) {
        clearEndTimer();
        return;
      }
      if (paused || !durationSec) return;
      var cur = getCurrentTime();
      if (cur >= durationSec + 0.35) {
        ended = true;
        clearEndTimer();
        if (currentOnEnded) {
          var cb = currentOnEnded;
          currentOnEnded = null;
          try { cb(); } catch (_e) {}
        }
      }
    }, 350);
  }

  function effectiveLinearGain() {
    var mult = Math.pow(10, currentGainDb / 20);
    return targetVolume * mult;
  }

  function rampVolume(fromVal, toVal, ms) {
    if (!audioCtx || !gainNode) return;
    var now = audioCtx.currentTime;
    try {
      gainNode.gain.cancelScheduledValues(now);
      gainNode.gain.setValueAtTime(fromVal, now);
      if (ms > 0) {
        gainNode.gain.linearRampToValueAtTime(toVal, now + ms / 1000);
      } else {
        gainNode.gain.setValueAtTime(toVal, now);
      }
    } catch (_e) {
      gainNode.gain.value = toVal;
    }
  }

  function cancelPrimedWaiter() {
    if (!primedWaiter) return;
    var w = primedWaiter;
    primedWaiter = null;
    clearTimeout(w.timer);
    try { w.resolve(null); } catch (_e) {}
  }

  function waitForPrimed(epochNum, timeoutMs) {
    cancelPrimedWaiter();
    return new Promise(function (resolve, reject) {
      var timer = setTimeout(function () {
        if (primedWaiter && primedWaiter.resolve === resolve) {
          primedWaiter = null;
          reject(new Error("JOC 解码起播超时"));
        }
      }, timeoutMs || 9000);
      primedWaiter = { epoch: epochNum, resolve: resolve, reject: reject, timer: timer };
    });
  }

  function stop() {
    sessionSeq++;
    feedSeq++;
    expectedEpoch = -1;
    active = false;
    paused = false;
    ended = false;
    if (activeFetchAbort) {
      try { activeFetchAbort.abort(); } catch (_e) {}
      activeFetchAbort = null;
    }
    cancelPrimedWaiter("Stopped");
    currentOnEnded = null;
    currentOnError = null;
    currentFragments = null;
    durationSec = 0;
    clearEndTimer();
    if (audioCtx && gainNode) {
      rampVolume(0, 0, 0);
      if (audioCtx.state === "running") {
        try { audioCtx.suspend(); } catch (_e) {}
      }
    }
    if (worker && workerPortReady) {
      try {
        worker.postMessage({ op: "abort" });
        callWorker("reset", { skipFrames: 0 }).catch(function () {});
      } catch (_e) {}
    }
  }

  async function feedFragmentsFrom(frags, startSec, mySeq, fadeInMs, onBeforePlay) {
    if (!frags || !frags.length) throw new Error("未找到有效的 E-AC-3 fMP4 分片");
    var myFeed = ++feedSeq;
    var targetSec = Math.max(0, Number(startSec) || 0);
    var startIdx = 0;
    for (var i = 0; i < frags.length; i++) {
      if (frags[i].startSec + frags[i].durationSec > targetSec) {
        startIdx = i;
        break;
      }
    }
    // 若 Seek 点靠近分片开头，往前多喂 1 个分片做 64-frame 预滚，避免爆音
    var feedStartIdx = startIdx;
    if (targetSec > 0 && startIdx > 0 && (targetSec - frags[startIdx].startSec) < 2.5) {
      feedStartIdx = startIdx - 1;
    }
    var skipFrames = Math.max(0, Math.round((targetSec - frags[feedStartIdx].startSec) * SAMPLE_RATE));

    cancelPrimedWaiter("Reseek");
    worker.postMessage({ op: "abort" });
    var resetRes = await callWorker("reset", { skipFrames: skipFrames });
    if (mySeq !== sessionSeq || myFeed !== feedSeq) return;
    expectedEpoch = (resetRes && typeof resetRes.epoch === "number") ? resetRes.epoch : -1;

    var waitPrimed = waitForPrimed(expectedEpoch, 9000);

    // 先送前 2 个分片，触发 primed
    var preCount = Math.min(frags.length, feedStartIdx + 2);
    for (var k = feedStartIdx; k < preCount; k++) {
      if (mySeq !== sessionSeq || myFeed !== feedSeq) {
        cancelPrimedWaiter("Superseded");
        return;
      }
      var copy = frags[k].bytes.slice().buffer;
      await callWorker("decode", { buf: copy }, [copy]);
    }
    if (mySeq !== sessionSeq || myFeed !== feedSeq) {
      cancelPrimedWaiter("Superseded");
      return;
    }
    if (preCount >= frags.length) {
      await callWorker("finish");
    }

    var primedEpoch = await waitPrimed;
    if (primedEpoch == null || mySeq !== sessionSeq || myFeed !== feedSeq) return;

    if (audioCtx.state === "suspended") {
      await audioCtx.resume();
    }
    if (mySeq !== sessionSeq || myFeed !== feedSeq) return;

    if (typeof onBeforePlay === "function") {
      try { onBeforePlay(); } catch (_e) {}
    }

    var startAt = audioCtx.currentTime + 0.04;
    playOriginCtxTime = startAt;
    playOriginTrackSec = targetSec;
    pausedAtSec = targetSec;
    active = true;
    paused = false;
    ended = false;

    if (fadeInMs && fadeInMs > 0) {
      rampVolume(0, effectiveLinearGain(), fadeInMs);
    } else {
      rampVolume(effectiveLinearGain(), effectiveLinearGain(), 0);
    }
    workletNode.port.postMessage({ start: startAt, epoch: primedEpoch });
    startEndWatch(mySeq);

    // 异步继续把剩余分片送给 worker 排队（decode-worker 低延迟模式会按播放进度按需渲染）
    (async function feedRest() {
      try {
        for (var m = preCount; m < frags.length; m++) {
          if (mySeq !== sessionSeq || myFeed !== feedSeq) return;
          var b = frags[m].bytes.slice().buffer;
          await callWorker("decode", { buf: b }, [b]);
        }
        if (mySeq === sessionSeq && myFeed === feedSeq) {
          await callWorker("finish");
        }
      } catch (_e) {}
    })();
  }

  async function playOffline(url, opts) {
    opts = opts || {};
    stop();
    var mySeq = sessionSeq;
    currentOnEnded = typeof opts.onEnded === "function" ? opts.onEnded : null;
    currentOnError = typeof opts.onError === "function" ? opts.onError : null;
    if (opts.mode) currentMode = opts.mode;
    if (opts.gainDb != null && isFinite(Number(opts.gainDb))) {
      currentGainDb = Math.max(-6, Math.min(18, Number(opts.gainDb)));
    }

    var fetchAc = typeof AbortController === "function" ? new AbortController() : null;
    activeFetchAbort = fetchAc;
    if (opts.signal && fetchAc) {
      if (opts.signal.aborted) fetchAc.abort();
      else opts.signal.addEventListener("abort", function () { fetchAc.abort(); }, { once: true });
    }

    await ensureEngine();
    if (mySeq !== sessionSeq) throw new DOMException("Aborted", "AbortError");

    var res = await fetch(url, { signal: fetchAc ? fetchAc.signal : opts.signal });
    if (!res.ok) throw new Error("离线杜比文件读取失败 HTTP " + res.status);
    var ab = await res.arrayBuffer();
    if (mySeq !== sessionSeq) throw new DOMException("Aborted", "AbortError");

    var parsed = parseFmp4Fragments(ab);
    if (!parsed.fragments.length) throw new Error("离线杜比文件不包含有效 fMP4 分片");
    currentFragments = parsed.fragments;
    durationSec = parsed.durationSec;

    var startSec = typeof opts.getStartOffset === "function"
      ? (Number(opts.getStartOffset()) || 0)
      : (Number(opts.startSec) || 0);
    if (startSec >= durationSec - 1) startSec = 0;

    await feedFragmentsFrom(currentFragments, startSec, mySeq, opts.fadeInMs || 0, opts.onBeforePlay);
    return {
      format: "atmos",
      sampleRate: SAMPLE_RATE,
      bitDepth: 24,
      channels: 2,
      durationSec: durationSec,
      mode: currentMode,
    };
  }

  async function playOnlineTrack(track, opts) {
    opts = opts || {};
    stop();
    var mySeq = sessionSeq;
    var myFeed = ++feedSeq;
    currentOnEnded = typeof opts.onEnded === "function" ? opts.onEnded : null;
    currentOnError = typeof opts.onError === "function" ? opts.onError : null;
    if (opts.mode) currentMode = opts.mode;

    await ensureEngine();
    if (mySeq !== sessionSeq) throw new DOMException("Aborted", "AbortError");

    var segs = track.segments || [];
    if (!segs.length) throw new Error("杜比轨道无可用分片");

    var totalDur = 0;
    for (var i = 0; i < segs.length; i++) {
      totalDur += Number(segs[i].duration || 0);
    }
    durationSec = totalDur;

    worker.postMessage({ op: "abort" });
    var resetRes = await callWorker("reset", { skipFrames: 0 });
    if (mySeq !== sessionSeq || myFeed !== feedSeq) throw new DOMException("Aborted", "AbortError");
    expectedEpoch = (resetRes && typeof resetRes.epoch === "number") ? resetRes.epoch : -1;

    var waitPrimed = waitForPrimed(expectedEpoch, 12000);

    // 解密并送入首段
    var firstBuf = await track.load(segs[0], opts.signal);
    if (mySeq !== sessionSeq || myFeed !== feedSeq) {
      cancelPrimedWaiter("Aborted");
      throw new DOMException("Aborted", "AbortError");
    }
    await callWorker("decode", { buf: firstBuf }, [firstBuf]);
    if (segs.length === 1) await callWorker("finish");

    var primedEpoch = await waitPrimed;
    if (primedEpoch == null || mySeq !== sessionSeq || myFeed !== feedSeq) throw new DOMException("Aborted", "AbortError");

    if (audioCtx.state === "suspended") {
      await audioCtx.resume();
    }
    if (mySeq !== sessionSeq || myFeed !== feedSeq) throw new DOMException("Aborted", "AbortError");

    if (typeof opts.onBeforePlay === "function") {
      try { opts.onBeforePlay(); } catch (_e) {}
    }

    var startAt = audioCtx.currentTime + 0.04;
    playOriginCtxTime = startAt;
    playOriginTrackSec = 0;
    pausedAtSec = 0;
    active = true;
    paused = false;
    ended = false;
    rampVolume(0, effectiveLinearGain(), opts.fadeInMs || 180);
    workletNode.port.postMessage({ start: startAt, epoch: primedEpoch });
    startEndWatch(mySeq);

    // 后台顺序拉取剩余分片并喂入
    (async function pumpOnline() {
      try {
        for (var idx = 1; idx < segs.length; idx++) {
          if (mySeq !== sessionSeq || myFeed !== feedSeq || (opts.signal && opts.signal.aborted)) return;
          var segBuf = await track.load(segs[idx], opts.signal);
          if (mySeq !== sessionSeq || myFeed !== feedSeq || (opts.signal && opts.signal.aborted)) return;
          await callWorker("decode", { buf: segBuf }, [segBuf]);
        }
        if (mySeq === sessionSeq && myFeed === feedSeq) {
          await callWorker("finish");
        }
      } catch (err) {
        if (mySeq === sessionSeq && active && currentOnError) {
          currentOnError(err);
        }
      }
    })();

    return {
      format: "atmos",
      sampleRate: SAMPLE_RATE,
      bitDepth: 24,
      channels: 2,
      durationSec: durationSec,
      mode: currentMode,
      stop: stop,
    };
  }

  function pause() {
    if (!active || paused || !audioCtx) return;
    pausedAtSec = getCurrentTime();
    paused = true;
    try { audioCtx.suspend(); } catch (_e) {}
  }

  function resume() {
    if (!active || !paused || !audioCtx) return;
    paused = false;
    playOriginTrackSec = pausedAtSec;
    playOriginCtxTime = audioCtx.currentTime;
    try { audioCtx.resume(); } catch (_e) {}
  }

  function seek(sec) {
    if (!active || !currentFragments || !currentFragments.length) return;
    var mySeq = sessionSeq;
    var target = Math.max(0, Math.min(durationSec > 1 ? durationSec - 0.5 : sec, Number(sec) || 0));
    feedFragmentsFrom(currentFragments, target, mySeq, 60, null).catch(function () {});
  }

  function setGainDb(db) {
    var val = Number(db);
    if (!isFinite(val)) return;
    currentGainDb = Math.max(-6, Math.min(18, val));
    if (audioCtx && gainNode && active) {
      rampVolume(gainNode.gain.value, effectiveLinearGain(), 40);
    }
  }

  function setVolume(v) {
    var val = Math.max(0, Math.min(1, Number(v)));
    if (!isFinite(val)) val = 1;
    targetVolume = val;
    if (audioCtx && gainNode && active) {
      rampVolume(gainNode.gain.value, effectiveLinearGain(), 40);
    }
  }

  function getCurrentTime() {
    if (!active) return 0;
    if (paused) return pausedAtSec;
    if (!audioCtx) return playOriginTrackSec;
    var elapsed = Math.max(0, audioCtx.currentTime - playOriginCtxTime);
    var t = playOriginTrackSec + elapsed;
    return durationSec > 0 ? Math.min(durationSec, t) : t;
  }

  function getDuration() {
    return durationSec || 0;
  }

  function isActive() {
    return active;
  }

  function isPlaying() {
    return active && !paused && !ended;
  }

  global.__AM_JOC_PLAYER__ = {
    isSupported: isSupported,
    playOffline: playOffline,
    playOnlineTrack: playOnlineTrack,
    pause: pause,
    resume: resume,
    seek: seek,
    stop: stop,
    setVolume: setVolume,
    setGainDb: setGainDb,
    getCurrentTime: getCurrentTime,
    getDuration: getDuration,
    isActive: isActive,
    isPlaying: isPlaying,
  };
})(typeof window !== "undefined" ? window : globalThis);
