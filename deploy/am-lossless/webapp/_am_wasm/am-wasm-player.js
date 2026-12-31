/*
 * am-wasm-player.js — 浏览器端 WASM FairPlay 解密 + ALAC->FLAC 实时 MSE 流式播放引擎
 * 复用 itouakirai/am-hook 开源 WASM 模块 (hook.wasm + flac.wasm)，零后端 ffmpeg 依赖。
 */
(function (global) {
  "use strict";
  if (global.AmWasmPlayer) return;

  var decryptScriptPromise = null;
  var flacWorker = null;
  var flacSeq = 0;
  var flacPending = new Map();

  function loadDecryptScript() {
    if (global.AmDecrypt) return Promise.resolve(global.AmDecrypt);
    if (!decryptScriptPromise) {
      decryptScriptPromise = new Promise(function (resolve, reject) {
        var sc = document.createElement("script");
        sc.src = "/_am_wasm/decrypt/decrypt.js";
        sc.onload = function () {
          if (global.AmDecrypt) resolve(global.AmDecrypt);
          else reject(new Error("AmDecrypt 未初始化"));
        };
        sc.onerror = function () {
          decryptScriptPromise = null;
          reject(new Error("加载 /_am_wasm/decrypt/decrypt.js 失败"));
        };
        document.head.appendChild(sc);
      });
    }
    return decryptScriptPromise;
  }

  function callFlacWorker(op, payload, transfer) {
    if (!flacWorker) {
      flacWorker = new Worker("/_am_wasm/flac/transcode-worker.js?v=tl-3.6.0-beta.1");
      flacWorker.onmessage = function (e) {
        var d = e.data || {};
        var p = flacPending.get(d.id);
        if (!p) return;
        flacPending.delete(d.id);
        if (d.ok) p.resolve(d.result);
        else p.reject(new Error(d.error || "flac worker error"));
      };
      flacWorker.onerror = function (e) {
        var err = new Error(e.message || "flac worker crashed");
        flacPending.forEach(function (p) { p.reject(err); });
        flacPending.clear();
        try { flacWorker.terminate(); } catch (_e) {}
        flacWorker = null;
      };
    }
    if (op === "reset") {
      flacWorker.postMessage({ op: "reset" });
      return Promise.resolve();
    }
    var id = ++flacSeq;
    return new Promise(function (resolve, reject) {
      flacPending.set(id, { resolve: resolve, reject: reject });
      var msg = Object.assign({ id: id, op: op }, payload || {});
      flacWorker.postMessage(msg, transfer || []);
    });
  }

  function normalizeWrapperUrl(rawUrl, rawToken) {
    var base = String(rawUrl || "https://wm.wol.moe").trim().replace(/\/+$/, "");
    var token = String(rawToken || "").trim();
    try {
      var u = new URL(base);
      if (u.username && !token) token = decodeURIComponent(u.username);
      if (u.username || u.password) {
        u.username = "";
        u.password = "";
        base = u.toString().replace(/\/+$/, "");
      }
    } catch (_e) {}
    return { base: base, token: token };
  }

  function wrapperFetchJson(bridgeUrl, wrapperUrl, wrapperToken, path, queryStr, signal) {
    var bridgeBase = String(bridgeUrl || "http://127.0.0.1:18765").replace(/\/+$/, "");
    return fetch(bridgeBase + "/api/wrapper" + path + "?" + queryStr, { signal: signal })
      .then(function (r) { return r.json(); })
      .then(function (j) {
        if (j && j.code === 0 && j.data) return j;
        throw new Error((j && j.msg) || "bridge wrapper error");
      })
      .catch(function (bridgeErr) {
        if (signal && signal.aborted) throw bridgeErr;
        // Fallback: direct HTTPS call to wrapper-lite with Bearer token & multi-region rotation
        var w = normalizeWrapperUrl(wrapperUrl, wrapperToken);
        var headers = {};
        if (w.token) headers.Authorization = "Bearer " + w.token;
        var m = queryStr.match(/(?:^|&)region=([^&]+)/);
        var pref = m ? decodeURIComponent(m[1]).toLowerCase() : "in";
        var regs = [pref, "in", "cn", "us", "jp", "gb", "sg", "ca"].filter(function (v, i, a) { return v && a.indexOf(v) === i; });
        var idx = 0;
        var lastErr = bridgeErr;
        function tryNext() {
          if (signal && signal.aborted) return Promise.reject(new DOMException("Aborted", "AbortError"));
          if (idx >= regs.length) return Promise.reject(lastErr || new Error("direct wrapper error"));
          var reg = regs[idx++];
          var qs = m ? queryStr.replace(/(^|&)region=[^&]+/, "$1region=" + encodeURIComponent(reg)) : (queryStr + "&region=" + encodeURIComponent(reg));
          return fetch(w.base + path + "?" + qs, { signal: signal, headers: headers })
            .then(function (r) { return r.json(); })
            .then(function (j) {
              if (j && j.code === 0 && j.data) {
                if (typeof j.data === "object" && !j.data.region) j.data.region = reg;
                return j;
              }
              lastErr = new Error((j && j.msg) || "direct wrapper error");
              return tryNext();
            })
            .catch(function (err) {
              if (signal && signal.aborted) throw err;
              lastErr = err;
              return tryNext();
            });
        }
        return tryNext();
      });
  }

  function configureAmWrapper(opts) {
    var activeRegion = opts.region || "in";
    global.AmWrapper = {
      key: function (adamId, uri) {
        var qs = "adamId=" + encodeURIComponent(String(adamId)) +
          "&uri=" + encodeURIComponent(String(uri)) +
          "&region=" + encodeURIComponent(activeRegion);
        return wrapperFetchJson(opts.bridgeUrl, opts.wrapperUrl, opts.wrapperToken, "/key", qs, opts.signal)
          .then(function (j) {
            return typeof j.data === "string" ? j.data : JSON.stringify(j.data);
          });
      },
      license: function () {
        return Promise.reject(new Error("license not enabled"));
      },
    };
  }

  function pickDolbyFromMaster(masterText, masterUrl) {
    var lines = masterText.split("\n");
    var candidates = [];
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i].trim();
      if (line.indexOf("#EXT-X-STREAM-INF:") === 0) {
        var bw = Number((line.match(/BANDWIDTH=(\d+)/) || [])[1]) || 0;
        var codecs = (line.match(/CODECS="([^"]+)"/) || [])[1] || "";
        var gid = (line.match(/AUDIO="([^"]+)"/) || [])[1] || "";
        var lc = codecs.toLowerCase();
        var lg = gid.toLowerCase();
        var isDolby = lc.indexOf("ec-3") !== -1 || lc.indexOf("ec+3") !== -1 || lc.indexOf("ac-4") !== -1 ||
          lg.indexOf("atmos") !== -1 || lg.indexOf("ec3") !== -1 || lg.indexOf("ac4") !== -1 || lg.indexOf("spatial") !== -1;
        var uri = "";
        for (var j = i + 1; j < lines.length; j++) {
          var u = lines[j].trim();
          if (u && u.indexOf("#") !== 0) {
            uri = new URL(u, masterUrl).toString();
            i = j;
            break;
          }
        }
        if (uri && isDolby) {
          var mimeCodec = lc.indexOf("ac-4") !== -1 ? "ac-4" : "ec-3";
          candidates.push({ url: uri, bandwidth: bw, sampleRate: 48000, bitDepth: 24, isDolby: true, mimeCodec: mimeCodec });
        }
      }
    }
    if (!candidates.length) return null;
    candidates.sort(function (a, b) { return b.bandwidth - a.bandwidth; });
    return candidates[0];
  }

  function pickAlacFromMaster(masterText, masterUrl, maxSampleRate) {
    var lines = masterText.split("\n");
    var candidates = [];
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i].trim();
      if (line.indexOf("#EXT-X-STREAM-INF:") === 0) {
        var bw = Number((line.match(/BANDWIDTH=(\d+)/) || [])[1]) || 0;
        var codecs = (line.match(/CODECS="([^"]+)"/) || [])[1] || "";
        var gid = (line.match(/AUDIO="([^"]+)"/) || [])[1] || "";
        var isAlac = codecs.toLowerCase().indexOf("alac") !== -1 || gid.toLowerCase().indexOf("alac") !== -1;
        var srMatch = gid.match(/alac-stereo-(\d+)-(\d+)/i) || gid.match(/audio-stereo-(\d+)-(\d+)/i);
        var sampleRate = srMatch ? Number(srMatch[1]) : 0;
        var bitDepth = srMatch ? Number(srMatch[2]) : 0;
        var uri = "";
        for (var j = i + 1; j < lines.length; j++) {
          var u = lines[j].trim();
          if (u && u.indexOf("#") !== 0) {
            uri = new URL(u, masterUrl).toString();
            i = j;
            break;
          }
        }
        if (uri && isAlac) {
          candidates.push({ url: uri, bandwidth: bw, sampleRate: sampleRate, bitDepth: bitDepth });
        }
      }
    }
    if (!candidates.length) return null;
    candidates.sort(function (a, b) {
      if (a.sampleRate !== b.sampleRate) return b.sampleRate - a.sampleRate;
      return b.bandwidth - a.bandwidth;
    });
    for (var k = 0; k < candidates.length; k++) {
      if (!maxSampleRate || !candidates[k].sampleRate || candidates[k].sampleRate <= maxSampleRate) {
        return candidates[k];
      }
    }
    return candidates[candidates.length - 1];
  }

  function waitBufferUpdate(sb) {
    if (!sb.updating) return Promise.resolve();
    return new Promise(function (resolve, reject) {
      var deadline=setTimeout(function(){cleanup();reject(new Error("buffer timeout"));},12000);
      function onEnd() { cleanup(); resolve(); }
      function onErr(e) { cleanup(); reject(e); }
      function cleanup() {
        clearTimeout(deadline);
        sb.removeEventListener("updateend", onEnd);
        sb.removeEventListener("error", onErr);
      }
      sb.addEventListener("updateend", onEnd);
      sb.addEventListener("error", onErr);
    });
  }

  async function evictOldBuffer(audioEl, sb, signal) {
    try {
      if (!sb.buffered || sb.buffered.length === 0) return;
      var start = sb.buffered.start(0);
      var safeEnd = Math.max(0, (audioEl.currentTime || 0) - 4);
      if (safeEnd > start + 2) {
        await waitBufferUpdate(sb);
        if (signal && signal.aborted) return;
        sb.remove(start, safeEnd);
        await waitBufferUpdate(sb);
      }
    } catch (_e) {}
  }

  async function appendSafe(audioEl, sb, buf, signal) {
    if (signal && signal.aborted) throw new DOMException("Aborted", "AbortError");
    await evictOldBuffer(audioEl, sb, signal);
    await waitBufferUpdate(sb);
    if (signal && signal.aborted) throw new DOMException("Aborted", "AbortError");
    try {
      sb.appendBuffer(buf);
      await waitBufferUpdate(sb);
    } catch (err) {
      if (err && (err.name === "QuotaExceededError" || String(err.message || "").indexOf("SourceBuffer is full") !== -1)) {
        await evictOldBuffer(audioEl, sb, signal);
        await waitBufferUpdate(sb);
        if (signal && signal.aborted) throw new DOMException("Aborted", "AbortError");
        sb.appendBuffer(buf);
        await waitBufferUpdate(sb);
        return;
      }
      throw err;
    }
  }

  function waitForBufferRoom(audioEl, sb, signal) {
    return new Promise(function (resolve, reject) {
      function check() {
        if (signal && signal.aborted) return reject(new DOMException("Aborted", "AbortError"));
        try {
          if (sb.buffered && sb.buffered.length > 0) {
            var end = sb.buffered.end(sb.buffered.length - 1);
            // 车机 Chromium SourceBuffer 内存配额较小，控制在 14 秒前瞻避免 QuotaExceededError
            if (end - audioEl.currentTime > 14) {
              setTimeout(check, 500);
              return;
            }
          }
        } catch (_e) {}
        resolve();
      }
      check();
    });
  }

  function isSupported() {
    return typeof MediaSource !== "undefined" && typeof Worker !== "undefined" && typeof WebAssembly === "object";
  }

  /**
   * 播放一首在线无损曲目到指定 audioEl
   * 返回 Promise<{ format: 'alac'|'flac', sampleRate, bitDepth, region, stop: fn }>
   */
  async function playLossless(audioEl, opts) {
    if (!isSupported()) throw new Error("浏览器不支持 MSE/WASM");
    var adamId = String(opts.adamId || "").trim();
    if (!/^\d+$/.test(adamId)) throw new Error("需要纯数字 catalogId，当前: " + adamId);

    var ac = new AbortController();
    var signal = ac.signal;
    if (opts.signal) {
      if (opts.signal.aborted) throw new DOMException("Aborted", "AbortError");
      opts.signal.addEventListener("abort", function () { ac.abort(); }, { once: true });
    }

    var region = opts.region || "in";
    var qs = "adamId=" + encodeURIComponent(adamId) + "&region=" + encodeURIComponent(region);
    var m3u8Resp = await wrapperFetchJson(opts.bridgeUrl, opts.wrapperUrl, opts.wrapperToken, "/m3u8", qs, signal);
    var resolvedRegion = (m3u8Resp.data && m3u8Resp.data.region) || region;
    var masterUrl = m3u8Resp.data.m3u8;

    configureAmWrapper({
      bridgeUrl: opts.bridgeUrl,
      wrapperUrl: opts.wrapperUrl,
      wrapperToken: opts.wrapperToken,
      region: resolvedRegion,
      signal: signal,
    });

    var masterRes = await fetch(masterUrl, { signal: signal });
    if (!masterRes.ok) throw new Error("master m3u8 HTTP " + masterRes.status);
    var masterText = await masterRes.text();
    var canMseAlac = MediaSource.isTypeSupported('audio/mp4; codecs="alac"');
    var canMseFlac = MediaSource.isTypeSupported('audio/mp4; codecs="flac"');
    var canMseEc3 = MediaSource.isTypeSupported('audio/mp4; codecs="ec-3"');
    var canMseAc4 = MediaSource.isTypeSupported('audio/mp4; codecs="ac-4"');
    var canJocWasm = typeof (global.AudioContext || global.webkitAudioContext) === "function" &&
      typeof global.AudioWorkletNode === "function" &&
      typeof global.WebAssembly === "object";
    var picked = null;
    var useDolby = false;
    var useJocSoftDecode = false;
    if (opts.preferDolby && (canMseEc3 || canMseAc4 || canJocWasm)) {
      var dCand = pickDolbyFromMaster(masterText, masterUrl);
      if (dCand) {
        if ((dCand.mimeCodec === "ac-4" && canMseAc4) || (dCand.mimeCodec === "ec-3" && canMseEc3)) {
          picked = dCand;
          useDolby = true;
        } else if (dCand.mimeCodec === "ec-3" && canJocWasm) {
          picked = dCand;
          useDolby = true;
          useJocSoftDecode = true;
        }
      }
    }
    if (!picked) {
      picked = pickAlacFromMaster(masterText, masterUrl, opts.maxSampleRate || 192000);
    }
    if (!picked) throw new Error("该曲目未包含 ALAC 无损音轨");

    var AmDecrypt = await loadDecryptScript();
    var track = await AmDecrypt.openTrack(picked.url, signal);

    // 提前验证轨道密钥可获取（避免第 0 段播完 15 秒后第 1 段拿不到 /key 卡死）
    if (track.keyUri) {
      await track.template();
    }

    if (useJocSoftDecode) {
      var jocPlayer = await loadJocPlayer();
      var jInfo = await jocPlayer.playOnlineTrack(track, {
        mode: "speaker",
        signal: signal,
        fadeInMs: 180,
        onBeforePlay: opts.onBeforePlay,
        onError: opts.onRuntimeError,
      });
      return {
        format: "atmos",
        sampleRate: jInfo.sampleRate || 48000,
        bitDepth: 24,
        bandwidth: picked.bandwidth || 768000,
        region: resolvedRegion,
        engine: "joc-wasm",
        stop: function () {
          ac.abort();
          try { jocPlayer.stop(); } catch (_e) {}
        },
      };
    }

    var useFlac = !useDolby && (opts.prefer === "flac" ? true : !canMseAlac);
    if (useFlac && !canMseFlac) throw new Error("浏览器不支持 FLAC MSE");
    if (!useDolby && !useFlac && !canMseAlac) throw new Error("浏览器不支持 ALAC MSE");

    var mime = useDolby
      ? ('audio/mp4; codecs="' + picked.mimeCodec + '"')
      : (useFlac ? 'audio/mp4; codecs="flac"' : 'audio/mp4; codecs="alac"');
    var ms = new MediaSource();
    var objUrl = URL.createObjectURL(ms);

    var disposed = false;
    function stop() {
      if (disposed) return;
      disposed = true;
      ac.abort();
      try { URL.revokeObjectURL(objUrl); } catch (_e) {}
      if (audioEl.src !== objUrl) return;
      try { audioEl.removeAttribute("src"); audioEl.load(); } catch (_e) {}
      try { if (useFlac && flacWorker) callFlacWorker("reset"); } catch (_e) {}
    }

    signal.addEventListener("abort", stop, { once: true });
    try {
      if (signal.aborted) throw new DOMException("Aborted", "AbortError");
      audioEl.src = objUrl;
      await new Promise(function (resolve, reject) {
        ms.addEventListener("sourceopen", resolve, { once: true });
        signal.addEventListener("abort", function () { reject(new DOMException("Aborted", "AbortError")); }, { once: true });
      });

      var sb = ms.addSourceBuffer(mime);
      var initBuf = await track.load(track.init, signal);
      if (useFlac) {
        await callFlacWorker("reset");
        var flacInit = await callFlacWorker("open", { buf: initBuf }, [initBuf]);
        await appendSafe(audioEl, sb, flacInit, signal);
      } else {
        await appendSafe(audioEl, sb, initBuf, signal);
      }

      // 先解码首段，确保能立刻开始播放
      var segs = track.segments || [];
      if (!segs.length) throw new Error("无可用音频分片");

      async function pushSeg(seg) {
        var plainBuf = await track.load(seg, signal);
        if (useFlac) {
          var frags = await callFlacWorker("transcode", { buf: plainBuf }, [plainBuf]);
          for (var i = 0; i < frags.length; i++) {
            await appendSafe(audioEl, sb, frags[i], signal);
          }
        } else {
          await appendSafe(audioEl, sb, plainBuf, signal);
        }
      }

      var nextSegIdx = 0;
      await pushSeg(segs[nextSegIdx++]);

      // 无缝进度接力：若真实播放时间超过 18 秒（外网拉流过慢），放弃中途抢占保持原版播放
      if (typeof opts.getStartOffset === "function") {
        var off = Number(opts.getStartOffset()) || 0;
        if (off > 18) {
          throw new Error("拉流耗时过长(" + off.toFixed(1) + "s)，保持原版播放");
        }
        if (off > 0.6 && sb.buffered && sb.buffered.length > 0) {
          var bufStart = sb.buffered.start(0);
          var bufEnd = sb.buffered.end(sb.buffered.length - 1);
          if (off >= bufStart && off < bufEnd - 0.5) {
            await new Promise(function (resolve) {
              var done = false;
              var fin = function () {
                if (done) return;
                done = true;
                audioEl.removeEventListener("seeked", fin);
                resolve();
              };
              audioEl.addEventListener("seeked", fin);
              setTimeout(fin, 260);
              audioEl.currentTime = off + 0.08;
            });
          } else if (off >= bufEnd - 0.5) {
            throw new Error("缓冲落后当前进度，保持原版播放");
          }
        }
      }
      if (signal.aborted) {
        stop();
        throw new DOMException("Aborted", "AbortError");
      }
      try { audioEl.volume = 0; } catch (_e) {}
      await audioEl.play();
      if (signal.aborted) {
        stop();
        throw new DOMException("Aborted", "AbortError");
      }
      if (opts.onBeforePlay) opts.onBeforePlay();
      // 180ms 平滑淡入消除原生 -> 在线硬切顿挫感
      (function fadeIn(el) {
        var startMs = Date.now();
        var durMs = 180;
        var t = setInterval(function () {
          if (signal.aborted) { clearInterval(t); return; }
          var p = Math.min(1, (Date.now() - startMs) / durMs);
          try { el.volume = p; } catch (_e) {}
          if (p >= 1) clearInterval(t);
        }, 20);
      })(audioEl);

      // 后台继续流式解密并追加后续分片；若中途失败则回调上层自动切回 MusicKit，避免静音假死
      var lastT = -1;
      var stallTicks = 0;
      var watchdog = setInterval(function () {
        if (signal.aborted) {
          clearInterval(watchdog);
          return;
        }
        if (audioEl.paused || audioEl.ended) {
          stallTicks = 0;
          return;
        }
        var cur = audioEl.currentTime || 0;
        if (Math.abs(cur - lastT) < 0.05) {
          stallTicks++;
          // 若存在微小缓冲间隙 (gap)，自动跨过继续播
          if (stallTicks === 3 && sb.buffered && sb.buffered.length > 0) {
            for (var b = 0; b < sb.buffered.length; b++) {
              var bs = sb.buffered.start(b);
              var be = sb.buffered.end(b);
              if (bs > cur && bs - cur < 2.5 && be > bs + 0.2) {
                try { audioEl.currentTime = bs + 0.05; } catch (_e) {}
                break;
              }
            }
          }
          // 连续 6 秒无进展，自动切回原版 MusicKit 恢复出声，绝不静音假死
          if (stallTicks >= 6) {
            clearInterval(watchdog);
            try { console.error("[AM_LOSSLESS] WASM stalled at " + cur.toFixed(1) + "s, falling back"); } catch (_e) {}
            if (opts.onRuntimeError) opts.onRuntimeError(new Error("播放缓冲停滞"));
          }
        } else {
          lastT = cur;
          stallTicks = 0;
        }
      }, 1000);
      signal.addEventListener("abort", function () { clearInterval(watchdog); }, { once: true });

      (async function pumpRest() {
        try {
          for (var idx = nextSegIdx; idx < segs.length; idx++) {
            if (signal.aborted || ms.readyState !== "open") return;
            await waitForBufferRoom(audioEl, sb, signal);
            if (signal.aborted || ms.readyState !== "open") return;
            await pushSeg(segs[idx]);
          }
          if (!signal.aborted && ms.readyState === "open") {
            await waitBufferUpdate(sb);
            ms.endOfStream();
          }
        } catch (err) {
          if (signal.aborted) return;
          clearInterval(watchdog);
          try { console.error("[AM_LOSSLESS] WASM pumpRest error:", err && err.message ? err.message : err); } catch (_e) {}
          if (opts.onRuntimeError) opts.onRuntimeError(err);
        }
      })();

      return {
        format: useDolby ? "atmos" : (useFlac ? "flac" : "alac"),
        sampleRate: picked.sampleRate,
        bitDepth: picked.bitDepth,
        bandwidth: picked.bandwidth || 0,
        region: resolvedRegion,
        stop: stop,
      };
    } catch (err) {
      stop();
      throw err;
    }
  }

  function buildFlacHeader(rate, channels, bits, maxBlock, totalSamples) {
    // 4 bytes "fLaC" + 4 bytes METADATA_BLOCK_HEADER (last=1, type=0 STREAMINFO, len=34) + 34 bytes STREAMINFO
    var h = new Uint8Array(42);
    h[0] = 0x66; h[1] = 0x4c; h[2] = 0x61; h[3] = 0x43; // fLaC
    h[4] = 0x80; h[5] = 0x00; h[6] = 0x00; h[7] = 0x22; // last STREAMINFO, 34 bytes
    var blk = Math.max(16, Math.min(65535, maxBlock || 4096));
    h[8] = (blk >> 8) & 0xff; h[9] = blk & 0xff;   // min blocksize
    h[10] = (blk >> 8) & 0xff; h[11] = blk & 0xff; // max blocksize
    // min/max framesize = 0 (bytes 12..17)
    var sr = rate || 44100;
    var ch = Math.max(1, Math.min(8, channels || 2)) - 1;
    var bps = Math.max(4, Math.min(32, bits || 16)) - 1;
    var ts = BigInt(Math.max(0, totalSamples || 0));
    h[18] = (sr >> 12) & 0xff;
    h[19] = (sr >> 4) & 0xff;
    h[20] = ((sr & 0x0f) << 4) | ((ch & 0x07) << 1) | ((bps >> 4) & 0x01);
    h[21] = ((bps & 0x0f) << 4) | Number((ts >> 32n) & 0x0fn);
    h[22] = Number((ts >> 24n) & 0xffn);
    h[23] = Number((ts >> 16n) & 0xffn);
    h[24] = Number((ts >> 8n) & 0xffn);
    h[25] = Number(ts & 0xffn);
    // MD5 = 0 (bytes 26..41)
    return h;
  }

  // One acknowledged USB write at a time. Keep at most 2 MiB between calls.
  function usbWriter(name, signal) {
    var sid = Date.now().toString(36) + Math.random().toString(36).slice(2);
    var offset = 0, done = false, buffer = new Uint8Array(2*1024*1024), used = 0;
    async function send(op, data) {
      var ctrl = new AbortController();
      function abort() { ctrl.abort(); }
      if (op !== "cancel") {
        if (signal.aborted) throw new DOMException("Aborted","AbortError");
        signal.addEventListener("abort",abort,{once:true});
      }
      var timer=setTimeout(abort,op==="cancel"?2500:30000);
      try {
        var path = "http://127.0.0.1:18766/__track_part/"+sid+"/"+offset+"/"+op+"/"+encodeURIComponent(name);
        var r=await fetch(path,{method:"POST",body:data,signal:ctrl.signal});
        var reply=await r.json();
        var expected = offset + ((op==="append"||op==="start")?data.byteLength:0);
        if (!r.ok || !reply.ok || (op!=="cancel" && reply.bytes!==expected))
          throw new Error("USB "+(reply.error||"short write"));
        offset=expected;
      } finally {clearTimeout(timer);signal.removeEventListener("abort",abort);}
    }
    async function flush(){
      if(!used)return;
      await send(offset?"append":"start",buffer.subarray(0,used));
      used=0;
    }
    return {
      write:async function(data){
        for(var i=0;i<data.length;) {
          var n=Math.min(buffer.length-used,data.length-i);
          buffer.set(data.subarray(i,i+n),used);used+=n;i+=n;
          if(used===buffer.length)await flush();
        }
      },
      finish:async function(header){
        await flush();await send("finish",header||null);done=true;return offset;
      },
      dispose:async function(){buffer=null;if(!done)await send("cancel",null).catch(function(){});}
    };
  }

  /**
   * 后台将在线 wrapper ALAC 无损解密并转码为标准 .flac 文件，直写车机 U 盘 (18766/__save_track)
   */
  async function downloadLosslessFlac(opts) {
    if (!isSupported()) throw new Error("浏览器不支持 WASM");
    var adamId = String(opts.adamId || "").trim();
    if (!/^\d+$/.test(adamId)) throw new Error("仅支持数字 catalogId 曲目下载");
    var fileName = String(opts.fileName || (adamId + ".flac")).replace(/[\\/:*?"<>|]+/g, "_");
    var onProgress = typeof opts.onProgress === "function" ? opts.onProgress : function () {};

    var ac = new AbortController();
    var signal = ac.signal;
    if (opts.signal) {
      if (opts.signal.aborted) throw new DOMException("Aborted", "AbortError");
      opts.signal.addEventListener("abort", function () { ac.abort(); }, { once: true });
    }

    onProgress(2, "获取无损音轨信息...");
    var region = opts.region || "in";
    var qs = "adamId=" + encodeURIComponent(adamId) + "&region=" + encodeURIComponent(region);
    var m3u8Resp = await wrapperFetchJson(opts.bridgeUrl, opts.wrapperUrl, opts.wrapperToken, "/m3u8", qs, signal);
    var resolvedRegion = (m3u8Resp.data && m3u8Resp.data.region) || region;
    var masterUrl = m3u8Resp.data.m3u8;

    configureAmWrapper({
      bridgeUrl: opts.bridgeUrl,
      wrapperUrl: opts.wrapperUrl,
      wrapperToken: opts.wrapperToken,
      region: resolvedRegion,
      signal: signal,
    });

    var masterRes = await fetch(masterUrl, { signal: signal });
    if (!masterRes.ok) throw new Error("master m3u8 HTTP " + masterRes.status);
    var masterText = await masterRes.text();
    var dlDolby = false;
    var picked = null;
    if (opts.preferDolby) {
      var dCand = pickDolbyFromMaster(masterText, masterUrl);
      if (dCand) {
        picked = dCand;
        dlDolby = true;
      }
    }
    if (!picked) {
      picked = pickAlacFromMaster(masterText, masterUrl, opts.maxSampleRate || 192000);
    }
    if (!picked) {
      var dFallback = pickDolbyFromMaster(masterText, masterUrl);
      if (dFallback) {
        picked = dFallback;
        dlDolby = true;
      }
    }
    if (!picked) throw new Error("该曲目无无损及杜比音轨（仅原生 AAC）");
    // 方案 A：杜比兜底也统一在下载阶段用轻量 E-AC-3 解码并下混为标准 2.0 FLAC 落盘，播放零开销不卡顿
    fileName = fileName.replace(/\.atmos\.m4a$/i, ".flac");
    if (!/\.flac$/i.test(fileName)) fileName += ".flac";
    var actualFormat = "flac";
    onProgress(4, dlDolby ? "无无损资源，已兜底杜比音轨并轻量化转码 FLAC..." : "已匹配 FLAC 真无损，开始下载...", {
      format: actualFormat,
      fileName: fileName,
      speedBps: 0,
      bytesDone: 0,
    });

    var AmDecrypt = await loadDecryptScript();
    var track = await AmDecrypt.openTrack(picked.url, signal);
    if (track.keyUri) await track.template();

    if (dlDolby) {
      var dSegs = track.segments || [];
      if (!dSegs.length) throw new Error("无可用杜比分片");
      var ec3Worker = new Worker("/_am_wasm/ec3/decode-worker.js?v=tl-3.6.0-beta.1");
      var ec3Seq = 0;
      function callEc3(payload, transfer) {
        return new Promise(function (resolve, reject) {
          var id = ++ec3Seq;
          if (signal.aborted) return reject(new DOMException("Aborted", "AbortError"));
          var deadline = setTimeout(function () { cleanup(); reject(new Error("ec3 worker timeout")); }, 30000);
          function cleanup() {
            clearTimeout(deadline);
            signal.removeEventListener("abort", abort);
            ec3Worker.removeEventListener("message", onMsg);
            ec3Worker.removeEventListener("error", onErr);
          }
          function abort() { cleanup(); reject(new DOMException("Aborted", "AbortError")); }
          function onMsg(e) {
            var d = e.data || {};
            if (d.id !== id) return;
            cleanup();
            if (d.ok) resolve(d.result);
            else reject(new Error(d.error || "ec3 decode error"));
          }
          function onErr(e) { cleanup(); reject(new Error(e.message || "ec3 worker crashed")); }
          signal.addEventListener("abort", abort, { once: true });
          ec3Worker.addEventListener("message", onMsg);
          ec3Worker.addEventListener("error", onErr);
          ec3Worker.postMessage(Object.assign({ id: id }, payload || {}), transfer || []);
        });
      }
      function crc8(bytes, len) {
        var c = 0;
        for (var i = 0; i < len; i++) {
          c ^= bytes[i];
          for (var b = 0; b < 8; b++) c = (c & 0x80) ? ((c << 1) ^ 0x07) & 0xff : (c << 1) & 0xff;
        }
        return c;
      }
      function crc16(bytes, len) {
        var c = 0;
        for (var i = 0; i < len; i++) {
          c ^= bytes[i] << 8;
          for (var b = 0; b < 8; b++) c = (c & 0x8000) ? ((c << 1) ^ 0x8005) & 0xffff : (c << 1) & 0xffff;
        }
        return c;
      }
      function encodeUtf8Num(n, out, pos) {
        if (n < 0x80) { out[pos++] = n; return pos; }
        if (n < 0x800) { out[pos++] = 0xc0 | (n >> 6); out[pos++] = 0x80 | (n & 0x3f); return pos; }
        if (n < 0x10000) { out[pos++] = 0xe0 | (n >> 12); out[pos++] = 0x80 | ((n >> 6) & 0x3f); out[pos++] = 0x80 | (n & 0x3f); return pos; }
        out[pos++] = 0xf0 | (n >> 18); out[pos++] = 0x80 | ((n >> 12) & 0x3f); out[pos++] = 0x80 | ((n >> 6) & 0x3f); out[pos++] = 0x80 | (n & 0x3f);
        return pos;
      }
      function encodeFlacVerbatimFrame(leftI16, rightI16, count, frameIdx, rate) {
        var rateCode = rate === 44100 ? 0x9 : (rate === 48000 ? 0xa : (rate === 96000 ? 0xb : 0xa));
        var is4096 = count === 4096;
        var buf = new Uint8Array(16 + count * 4 + 4);
        var p = 0;
        buf[p++] = 0xff;
        buf[p++] = 0xf8;
        buf[p++] = ((is4096 ? 0xc : 0x7) << 4) | rateCode;
        buf[p++] = (0x1 << 4) | (0x4 << 1); // 2ch L/R, 16-bit
        p = encodeUtf8Num(frameIdx, buf, p);
        if (!is4096) {
          var bm1 = count - 1;
          buf[p++] = (bm1 >> 8) & 0xff;
          buf[p++] = bm1 & 0xff;
        }
        buf[p++] = crc8(buf, p);
        buf[p++] = 0x02; // ch0 VERBATIM
        for (var i = 0; i < count; i++) {
          var s0 = leftI16[i];
          buf[p++] = (s0 >> 8) & 0xff;
          buf[p++] = s0 & 0xff;
        }
        buf[p++] = 0x02; // ch1 VERBATIM
        for (var j = 0; j < count; j++) {
          var s1 = rightI16[j];
          buf[p++] = (s1 >> 8) & 0xff;
          buf[p++] = s1 & 0xff;
        }
        var c16 = crc16(buf, p);
        buf[p++] = (c16 >> 8) & 0xff;
        buf[p++] = c16 & 0xff;
        return buf.subarray(0, p);
      }
      function softClipI16(x) {
        // +5dB 温和增益对齐普通 FLAC 响度，并软限幅防削波
        var g = x * 1.75;
        if (g > 0.95) g = 0.95 + 0.05 * Math.tanh((g - 0.95) * 4);
        else if (g < -0.95) g = -0.95 + 0.05 * Math.tanh((g + 0.95) * 4);
        var v = Math.round(g * 32767);
        return v > 32767 ? 32767 : (v < -32768 ? -32768 : v);
      }
      var dolbySink = usbWriter(fileName, signal);
      try {
        await dolbySink.write(new Uint8Array(42));
        var dRate = 48000;
        var dFrameIdx = 0;
        var dTotalSamples = 0;
        var dBytesOut = 42;
        var dStart = Date.now();
        var pendingL = new Int16Array(4096);
        var pendingR = new Int16Array(4096);
        var pendingFill = 0;
        for (var di = 0; di < dSegs.length; di++) {
          if (signal.aborted) throw new DOMException("Aborted", "AbortError");
          var dPlain = await track.load(dSegs[di], signal);
          var dec = await callEc3({ buf: dPlain }, [dPlain]);
          if (dec.rate) dRate = dec.rate;
          var ch = dec.channels || 2;
          var chunks = dec.chunks || [];
          var segFrames = [];
          var segFrameBytes = 0;
          for (var ci = 0; ci < chunks.length; ci++) {
            var ck = chunks[ci];
            var f32 = new Float32Array(ck.pcm);
            var cap = ck.capacity;
            var nSamp = ck.samples;
            for (var si = 0; si < nSamp; si++) {
              var l = f32[si];
              var r = ch >= 2 ? f32[cap + si] : l;
              if (ch >= 6) {
                var c = f32[2 * cap + si];
                var ls = f32[4 * cap + si];
                var rs = f32[5 * cap + si];
                l = l + 0.7071 * c + 0.7071 * ls;
                r = r + 0.7071 * c + 0.7071 * rs;
              } else if (ch >= 3) {
                var c3 = f32[2 * cap + si];
                l = l + 0.7071 * c3;
                r = r + 0.7071 * c3;
              }
              pendingL[pendingFill] = softClipI16(l);
              pendingR[pendingFill] = softClipI16(r);
              pendingFill++;
              if (pendingFill === 4096) {
                var fr = encodeFlacVerbatimFrame(pendingL, pendingR, 4096, dFrameIdx++, dRate);
                segFrames.push(fr);
                segFrameBytes += fr.byteLength;
                dTotalSamples += 4096;
                pendingFill = 0;
              }
            }
          }
          if (segFrameBytes > 0) {
            var mergedSeg = new Uint8Array(segFrameBytes);
            var off = 0;
            for (var fi = 0; fi < segFrames.length; fi++) {
              mergedSeg.set(segFrames[fi], off);
              off += segFrames[fi].byteLength;
            }
            await dolbySink.write(mergedSeg);
            dBytesOut += segFrameBytes;
          }
          var dElap = Math.max(0.15, (Date.now() - dStart) / 1000);
          var dPct = Math.round(5 + ((di + 1) / dSegs.length) * 85);
          onProgress(dPct, "杜比兜底转码 FLAC (" + (di + 1) + "/" + dSegs.length + ")", {
            format: "flac",
            fileName: fileName,
            speedBps: Math.round(dBytesOut / dElap),
            bytesDone: dBytesOut,
          });
        }
        if (pendingFill > 0) {
          var tailFr = encodeFlacVerbatimFrame(pendingL, pendingR, pendingFill, dFrameIdx++, dRate);
          await dolbySink.write(tailFr);
          dTotalSamples += pendingFill;
          dBytesOut += tailFr.byteLength;
        }
        onProgress(93, "写入 U 盘 FLAC...", {
          format: "flac",
          fileName: fileName,
          speedBps: Math.round(dBytesOut / Math.max(0.15, (Date.now() - dStart) / 1000)),
          bytesDone: dBytesOut,
        });
        var dHeader = buildFlacHeader(dRate, 2, 16, 4096, dTotalSamples);
        var dolbySize = await dolbySink.finish(dHeader);
        onProgress(100, "已将杜比音轨轻量化转为 FLAC 存至 U 盘");
        return {
          fileName: fileName,
          bytes: dolbySize,
          sampleRate: dRate,
          bitDepth: 16,
          format: "flac",
          fromDolby: true,
          region: resolvedRegion,
        };
      } finally {
        try { ec3Worker.terminate(); } catch (_e) {}
        await dolbySink.dispose();
      }
    }

    // 使用独立 Worker 进行下载转码，不干扰当前播放
    var dlWorker = new Worker("/_am_wasm/flac/transcode-worker.js?v=tl-3.6.0-beta.1");
    var wSeq = 0;
    function callDlWorker(op, payload, transfer) {
      return new Promise(function (resolve, reject) {
        var id = ++wSeq;
        if(signal.aborted)return reject(new DOMException("Aborted","AbortError"));
        var deadline=setTimeout(function(){cleanup();reject(new Error("worker timeout"));},30000);
        function cleanup(){
          clearTimeout(deadline);
          signal.removeEventListener("abort",abort);
          dlWorker.removeEventListener("message",onMsg);
          dlWorker.removeEventListener("error",onErr);
        }
        function abort(){cleanup();reject(new DOMException("Aborted","AbortError"));}
        function onMsg(e){
          var d=e.data||{}; if(d.id!==id)return;
          cleanup();if(d.ok)resolve(d.result);else reject(new Error(d.error||"dl worker error"));
        }
        function onErr(e){cleanup();reject(new Error(e.message||"dl worker crashed"));}
        signal.addEventListener("abort",abort,{once:true});
        dlWorker.addEventListener("message", onMsg);
        dlWorker.addEventListener("error", onErr);
        dlWorker.postMessage(Object.assign({ id: id, op: op }, payload || {}), transfer || []);
      });
    }

    try {
      var initBuf = await track.load(track.init, signal);
      var meta = await callDlWorker("openRaw", { buf: initBuf }, [initBuf]);
      var segs = track.segments || [];
      if (!segs.length) throw new Error("无可用音频分片");

      var sink=usbWriter(fileName,signal);
      await sink.write(new Uint8Array(42));
      var totalSamples = 0;
      var bytesDone = 0;
      var dlStartMs = Date.now();
      for (var i = 0; i < segs.length; i++) {
        if (signal.aborted) throw new DOMException("Aborted", "AbortError");
        var plainBuf = await track.load(segs[i], signal);
        var rawLen = plainBuf ? plainBuf.byteLength : 0;
        var res = await callDlWorker("transcodeRaw", { buf: plainBuf }, [plainBuf]);
        var outChunk = new Uint8Array(res.bytes);
        await sink.write(outChunk);
        totalSamples += (res.sampleCount || 0);
        bytesDone += (outChunk.byteLength || rawLen);
        var elapsedSec = Math.max(0.15, (Date.now() - dlStartMs) / 1000);
        var speedBps = Math.round(bytesDone / elapsedSec);
        var pct = Math.round(5 + ((i + 1) / segs.length) * 85);
        onProgress(pct, "转码 FLAC (" + (i + 1) + "/" + segs.length + ")", {
          format: "flac",
          fileName: fileName,
          speedBps: speedBps,
          bytesDone: bytesDone,
        });
      }

      var finalElapsed = Math.max(0.15, (Date.now() - dlStartMs) / 1000);
      onProgress(93, "写入 U 盘 FLAC...", {
        format: "flac",
        fileName: fileName,
        speedBps: Math.round(bytesDone / finalElapsed),
        bytesDone: bytesDone,
      });
      var header = buildFlacHeader(meta.rate, meta.channels, meta.bits, meta.maxBlock, totalSamples);
      var savedBytes=await sink.finish(header);
      onProgress(100, "已保存无损 FLAC 到 U 盘");
      return {
        fileName: fileName,
        bytes: savedBytes,
        sampleRate: meta.rate,
        bitDepth: meta.bits,
        region: resolvedRegion,
      };
    } finally {
      try { dlWorker.terminate(); } catch (_e) {}
      if(sink) await sink.dispose();
    }
  }

  var jocPlayerPromise = null;
  function loadJocPlayer() {
    if (global.__AM_JOC_PLAYER__) return Promise.resolve(global.__AM_JOC_PLAYER__);
    if (!jocPlayerPromise) {
      jocPlayerPromise = new Promise(function (resolve, reject) {
        var sc = document.createElement("script");
        sc.src = "/_am_wasm/joc/joc-player.js?v=1";
        sc.async = true;
        sc.onload = function () {
          if (global.__AM_JOC_PLAYER__) resolve(global.__AM_JOC_PLAYER__);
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

  global.AmWasmPlayer = {
    isSupported: isSupported,
    loadJocPlayer: loadJocPlayer,
    playLossless: playLossless,
    downloadLosslessFlac: downloadLosslessFlac,
  };
})(typeof window !== "undefined" ? window : globalThis);
