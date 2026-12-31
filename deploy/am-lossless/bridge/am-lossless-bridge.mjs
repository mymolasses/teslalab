#!/usr/bin/env node
/*
 * am-lossless-bridge.mjs — 车机 Node.js v20 零依赖无损桥接服务
 * 直接使用车机系统签名 /opt/tesla-wmpf/bin/node 运行，完全绕开 xpin / noexec 限制。
 * 默认监听: 127.0.0.1:18765
 * 数据目录: /home/tesla/am-lossless/data
 * U 盘目录: /mnt/usb/Music  (格式: {artist} - {SongName}.flac / .m4a)
 */
import http from "node:http";
import dns from "node:dns";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";

try { dns.setDefaultResultOrder("ipv4first"); } catch {}

const VERSION = "3.6.0-beta.1";
const LISTEN_HOST = process.env.AM_HOST || "127.0.0.1";
const LISTEN_PORT = parseInt(process.env.AM_PORT || "18765", 10);
const DATA_DIR = process.env.AM_DATA_DIR || "/home/tesla/am-lossless/data";
const SETTINGS_PATH = path.join(DATA_DIR, "settings.json");
const USB_INDEX_PATH = path.join(DATA_DIR, "usb_index.json");
const FFMPEG = fs.existsSync("/usr/bin/ffmpeg") ? "/usr/bin/ffmpeg" : "ffmpeg";

const DEFAULT_SETTINGS = {
  enabled: true,
  qualityMode: "auto",          // auto | alac | flac | musickit
  maxSampleRate: 192000,        // 192000 | 96000 | 48000 | 44100
  wrapperUrl: process.env.AM_WRAPPER_URL || "https://wm.wol.moe",
  wrapperToken: process.env.AM_WRAPPER_TOKEN ?? "",
  wrapperRegion: "in",
  proxyUrl: "",
  preferOffline: true,
  usbMountPath: "/mnt/usb",
  downloadDir: "/mnt/usb/Music",
  downloadFormat: "flac",       // flac | alac
  autoMixEnabled: true,
  autoMixDurationSec: 6,
  lyricsEnabled: true,
  lyricsShowTranslation: true,
  lyricsPushFirmware: true,
  lyricsUseLrclib: true,
  showFloatingTab: true,
};

fs.mkdirSync(DATA_DIR, { recursive: true });

let settings = loadSettings();
let downloads = [];

function loadSettings() {
  try {
    const raw = fs.readFileSync(SETTINGS_PATH, "utf8");
    return { ...DEFAULT_SETTINGS, ...JSON.parse(raw) };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

function saveSettings(next) {
  const merged = { ...DEFAULT_SETTINGS, ...next };
  if (!["auto", "alac", "flac", "musickit"].includes(merged.qualityMode)) merged.qualityMode = "auto";
  if (!["flac", "alac"].includes(merged.downloadFormat)) merged.downloadFormat = "flac";
  merged.maxSampleRate = Number(merged.maxSampleRate) || 192000;
  merged.autoMixDurationSec = Math.max(2, Math.min(12, Number(merged.autoMixDurationSec) || 6));
  merged.usbMountPath = (merged.usbMountPath || "/mnt/usb").trim();
  merged.downloadDir = (merged.downloadDir || "/mnt/usb/Music").trim();
  merged.wrapperUrl = (merged.wrapperUrl || "https://wm.wol.moe").trim().replace(/\/+$/, "");
  merged.wrapperToken = (merged.wrapperToken || "").trim();
  const parsedW = normalizeWrapperAuth(merged.wrapperUrl, merged.wrapperToken);
  merged.wrapperUrl = parsedW.baseUrl;
  merged.wrapperToken = parsedW.token;
  merged.wrapperRegion = (merged.wrapperRegion || "in").trim().toLowerCase();
  merged.proxyUrl = (merged.proxyUrl || "").trim();
  const prevUrl = settings.wrapperUrl;
  const prevToken = settings.wrapperToken;
  if (merged.wrapperRegion !== settings.wrapperRegion) {
    lastGoodRegion = "";
  }
  const wrapperChanged = merged.wrapperUrl !== prevUrl || merged.wrapperToken !== prevToken;
  if (wrapperChanged) {
    probeGen += 1;
    probing = null;
    lastGoodRegion = "";
    lastSuccessfulProbe = 0;
    wrapperCache = { alive: false, regions: [], error: "switching", updatedAt: 0, url: merged.wrapperUrl };
  }
  const temp = SETTINGS_PATH + ".tmp";
  fs.writeFileSync(temp, JSON.stringify(merged, null, 2), "utf8");
  fs.renameSync(temp, SETTINGS_PATH);
  settings = merged;
  return { merged, wrapperChanged };
}

function isMountPoint(p) {
  const clean = path.resolve(p);
  try {
    const lines = fs.readFileSync("/proc/mounts", "utf8").split("\n");
    for (const line of lines) {
      const parts = line.split(/\s+/);
      if (parts.length >= 2 && path.resolve(parts[1]) === clean) return true;
    }
    return false;
  } catch {
    return false;
  }
}

function normalizeWrapperAuth(rawUrl, rawToken) {
  let baseUrl = String(rawUrl || "").trim().replace(/\/+$/, "");
  let token = String(rawToken || "").trim();
  try {
    const u = new URL(baseUrl);
    if (u.username && !token) {
      token = decodeURIComponent(u.username);
    }
    if (u.username || u.password) {
      u.username = "";
      u.password = "";
      baseUrl = u.toString().replace(/\/+$/, "");
    }
  } catch {}
  return { baseUrl, token };
}

function wrapperHeaders() {
  const { token } = normalizeWrapperAuth(settings.wrapperUrl, settings.wrapperToken);
  const h = {};
  if (token) h.Authorization = `Bearer ${token}`;
  return h;
}

function getDiskUsage(p) {
  try {
    if (typeof fs.statfsSync === "function") {
      const s = fs.statfsSync(p);
      return { freeBytes: s.bavail * s.bsize, totalBytes: s.blocks * s.bsize };
    }
  } catch {}
  return { freeBytes: 0, totalBytes: 0 };
}

let wrapperCache = { alive: false, regions: [], error: "initializing", updatedAt: 0, url: "" };

function extractWrapperRegions(j) {
  const raw = Array.isArray(j?.data?.regions)
    ? j.data.regions
    : Array.isArray(j?.regions)
      ? j.regions
      : (j?.data?.region ? [j.data.region] : (j?.region ? [j.region] : []));
  return Array.from(new Set(raw.map((r) => String(r || "").trim().toLowerCase()).filter(Boolean)));
}

let probing;
let probeGen = 0;
let lastSuccessfulProbe = 0;
function refreshWrapperCache() {
  if (!probing) {
    const gen = probeGen;
    probing = probeOnce(gen).finally(() => {
      if (probeGen === gen) probing = null;
    });
  }
  return probing;
}
async function probeOnce(gen) {
  const { baseUrl } = normalizeWrapperAuth(settings.wrapperUrl, settings.wrapperToken);
  const url = `${baseUrl}/status`;
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 10000);
  try {
    const r = await fetch(url, { signal: ac.signal, headers: wrapperHeaders() });
    if (gen !== probeGen) return wrapperCache;
    if (!r.ok) {
      const sameUrl = wrapperCache.url === baseUrl;
      wrapperCache = {
        alive: false,
        regions: sameUrl ? wrapperCache.regions : [],
        error: `HTTP ${r.status}`,
        updatedAt: Date.now(),
        url: baseUrl,
      };
      return wrapperCache;
    }
    const j = await r.json().catch(() => null);
    if (gen !== probeGen) return wrapperCache;
    const regions = extractWrapperRegions(j);
    const ok = j?.code === 0 || j?.data?.status === true || regions.length > 0;
    if (ok) lastSuccessfulProbe = Date.now();
    wrapperCache = { alive: ok, regions, error: ok ? "" : (j?.msg || "unhealthy"), updatedAt: Date.now(), url: baseUrl };
    return wrapperCache;
  } catch (e) {
    clearTimeout(timer);
    if (gen !== probeGen) return wrapperCache;
    const sameUrl = wrapperCache.url === baseUrl;
    const keepAlive = sameUrl && wrapperCache.alive && Date.now() - lastSuccessfulProbe < 120000;
    wrapperCache = {
      alive: keepAlive,
      regions: keepAlive ? wrapperCache.regions : [],
      error: String(e.message || e),
      updatedAt: Date.now(),
      url: baseUrl,
    };
    return wrapperCache;
  } finally { clearTimeout(timer); }
}

refreshWrapperCache();
setInterval(refreshWrapperCache, 30000);

async function probeWrapper() {
  const { baseUrl } = normalizeWrapperAuth(settings.wrapperUrl, settings.wrapperToken);
  if (wrapperCache.url !== baseUrl || Date.now() - wrapperCache.updatedAt > 30000) {
    await Promise.race([refreshWrapperCache(), new Promise((res) => setTimeout(res, 3500))]);
  }
  return wrapperCache;
}

let lastGoodRegion = "";

function buildRegionOrder(regionOpt) {
  const pref = (regionOpt || settings.wrapperRegion || "in").toLowerCase();
  const dynamic = Array.isArray(wrapperCache.regions)
    ? wrapperCache.regions.map((r) => String(r).toLowerCase()).filter(Boolean)
    : [];
  if (dynamic.length > 0) {
    const dynSet = new Set(dynamic);
    const ordered = Array.from(new Set([
      ...(dynSet.has(pref) ? [pref] : []),
      ...(dynSet.has(lastGoodRegion) ? [lastGoodRegion] : []),
      ...dynamic,
    ].filter(Boolean)));
    return ordered.slice(0, 5);
  }
  return Array.from(new Set([pref, lastGoodRegion, "cn", "us", "jp"].filter(Boolean))).slice(0, 4);
}

async function fetchWrapperM3U8(adamId, regionOpt) {
  const { baseUrl } = normalizeWrapperAuth(settings.wrapperUrl, settings.wrapperToken);
  const tryRegions = buildRegionOrder(regionOpt);
  let lastErr = "empty m3u8";
  for (const reg of tryRegions) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 5000);
    try {
      const r = await fetch(
        `${baseUrl}/m3u8?adamId=${encodeURIComponent(adamId)}&region=${encodeURIComponent(reg)}`,
        { signal: ac.signal, headers: wrapperHeaders() }
      );
      clearTimeout(timer);
      const j = await r.json().catch(() => null);
      if (j?.code === 0 && j?.data?.m3u8) {
        lastGoodRegion = reg;
        return { m3u8: j.data.m3u8, region: reg };
      }
      lastErr = j?.msg || `HTTP ${r.status}`;
      if (/rate limited/i.test(lastErr)) {
        await new Promise((res) => setTimeout(res, 600));
      }
    } catch (e) {
      clearTimeout(timer);
      lastErr = String(e.message || e);
    }
  }
  throw new Error(lastErr);
}

async function fetchWrapperKey(adamId, uri, regionOpt) {
  const { baseUrl } = normalizeWrapperAuth(settings.wrapperUrl, settings.wrapperToken);
  const tryRegions = buildRegionOrder(regionOpt);
  let lastErr = "key failed";
  for (const reg of tryRegions) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 5000);
    try {
      const r = await fetch(
        `${baseUrl}/key?adamId=${encodeURIComponent(adamId)}&uri=${encodeURIComponent(uri)}&region=${encodeURIComponent(reg)}`,
        { signal: ac.signal, headers: wrapperHeaders() }
      );
      clearTimeout(timer);
      const j = await r.json().catch(() => null);
      if (j?.code === 0 && j?.data) {
        lastGoodRegion = reg;
        return { data: j.data, region: reg };
      }
      lastErr = j?.msg || `HTTP ${r.status}`;
      if (/rate limited/i.test(lastErr)) {
        await new Promise((res) => setTimeout(res, 600));
      }
    } catch (e) {
      clearTimeout(timer);
      lastErr = String(e.message || e);
    }
  }
  throw new Error(lastErr);
}

async function fetchWrapperLyrics(adamId, regionOpt) {
  const { baseUrl } = normalizeWrapperAuth(settings.wrapperUrl, settings.wrapperToken);
  const pref = (regionOpt || settings.wrapperRegion || "in").toLowerCase();
  const primaryRegions = Array.from(new Set([pref, "cn", "us"].filter(Boolean)));

  async function tryOne(reg, timeoutMs) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    try {
      const r = await fetch(
        `${baseUrl}/lyrics?adamId=${encodeURIComponent(adamId)}&region=${encodeURIComponent(reg)}&syllable=1&language=zh-Hans-CN`,
        { signal: ac.signal, headers: wrapperHeaders() }
      );
      clearTimeout(timer);
      const j = await r.json().catch(() => null);
      if (j?.code === 0 && j?.data?.lyrics) {
        return { lyrics: j.data.lyrics, syllable: j.data.syllable, region: reg };
      }
      throw new Error(j?.msg || `HTTP ${r.status}`);
    } catch (e) {
      clearTimeout(timer);
      throw e;
    }
  }

  try {
    return await Promise.any(primaryRegions.map((reg) => tryOne(reg, 10000)));
  } catch (_e) {
    const fallbackRegions = ["jp", "gb"].filter((r) => !primaryRegions.includes(r));
    if (fallbackRegions.length) {
      return await Promise.any(fallbackRegions.map((reg) => tryOne(reg, 8000)));
    }
    throw new Error("lyrics not found");
  }
}

async function pickBestStream(masterUrl, maxRate) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 15000);
  let body;
  try {
    const r = await fetch(masterUrl, { signal: ac.signal });
    clearTimeout(timer);
    body = await r.text();
  } catch (e) {
    clearTimeout(timer);
    throw e;
  }
  const lines = body.split("\n");
  const choices = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (line.startsWith("#EXT-X-STREAM-INF:")) {
      const bw = Number((line.match(/BANDWIDTH=(\d+)/) || [])[1]) || 0;
      const codecs = (line.match(/CODECS="([^"]+)"/) || [])[1] || "";
      const gid = (line.match(/AUDIO="([^"]+)"/) || [])[1] || "";
      const srMatch = gid.match(/audio-stereo-(\d+)-(\d+)/);
      const sampleRate = srMatch ? Number(srMatch[1]) : 0;
      const isALAC = codecs.toLowerCase().includes("alac") || gid.toLowerCase().includes("alac");
      let url = "";
      for (let j = i + 1; j < lines.length; j++) {
        const u = lines[j].trim();
        if (u && !u.startsWith("#")) {
          url = new URL(u, masterUrl).toString();
          i = j;
          break;
        }
      }
      if (url) choices.push({ url, bandwidth: bw, sampleRate, isALAC });
    }
  }
  if (!choices.length) {
    return { url: masterUrl, sampleRate: 48000, isALAC: masterUrl.includes("alac") };
  }
  choices.sort((a, b) => {
    if (a.isALAC !== b.isALAC) return a.isALAC ? -1 : 1;
    if (a.sampleRate !== b.sampleRate) return b.sampleRate - a.sampleRate;
    return b.bandwidth - a.bandwidth;
  });
  const fit = choices.find((c) => c.isALAC && (!maxRate || !c.sampleRate || c.sampleRate <= maxRate));
  return fit || choices[0];
}

function setCORS(res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Range, Authorization");
  res.setHeader("Access-Control-Expose-Headers", "X-AM-Source, X-AM-Format, X-AM-SampleRate, Content-Length, Content-Range, Accept-Ranges");
}

function sendJSON(res, status, obj) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(obj));
}

function readBodyJSON(req) {
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", (chunk) => {
      data += chunk;
      if (data.length > 1024 * 1024) {
        req.destroy();
        reject(new Error("body too large"));
      }
    });
    req.on("end", () => {
      try {
        resolve(data ? JSON.parse(data) : {});
      } catch (e) {
        reject(e);
      }
    });
    req.on("error", reject);
  });
}

function serveAudioFile(req, res, filePath, formatTag) {
  const st = fs.statSync(filePath, { throwIfNoEntry: false });
  if (!st) {
    return sendJSON(res, 404, { ok: false, error: "not found" });
  }
  const contentType = formatTag === "flac" ? "audio/flac" : "audio/mp4";
  res.setHeader("Content-Type", contentType);
  res.setHeader("Accept-Ranges", "bytes");
  res.setHeader("X-AM-Source", formatTag === "flac" ? "offline-flac" : "offline-alac");
  res.setHeader("X-AM-Format", formatTag);

  let start = 0;
  let end = st.size - 1;
  let isRange = false;
  const range = req.headers.range;
  if (range) {
    const m = range.match(/bytes=(\d*)-(\d*)/);
    if (m) {
      start = m[1] ? parseInt(m[1], 10) : 0;
      end = m[2] ? Math.min(st.size - 1, parseInt(m[2], 10)) : st.size - 1;
      if (start >= st.size || start > end) {
        res.writeHead(416, { "Content-Range": `bytes */${st.size}` });
        return res.end();
      }
      isRange = true;
    }
  }
  const len = end - start + 1;
  if (isRange) {
    res.writeHead(206, {
      "Content-Range": `bytes ${start}-${end}/${st.size}`,
      "Content-Length": len,
    });
  } else {
    res.writeHead(200, { "Content-Length": st.size });
  }

  try {
    const fd = fs.openSync(filePath, "r");
    fs.closeSync(fd);
    return fs.createReadStream(filePath, isRange ? { start, end } : undefined).pipe(res);
  } catch {
    // xpin fallback: stream via system-signed /bin/cat or /bin/dd
    if (isRange && (start > 0 || end < st.size - 1)) {
      const p = spawn("/bin/sh", [
        "-c",
        `tail -c +$(( $1 + 1 )) "$3" | head -c "$2"`,
        "--",
        String(start),
        String(len),
        filePath,
      ]);
      p.stdout.pipe(res);
      res.on("close", () => { try { p.kill("SIGKILL"); } catch {} });
    } else {
      const p = spawn("/bin/cat", [filePath]);
      p.stdout.pipe(res);
      res.on("close", () => { try { p.kill("SIGKILL"); } catch {} });
    }
  }
}

function sanitizeFilePart(s) {
  return String(s || "").replace(/[\\/:*?"<>|]+/g, "_").trim().slice(0, 80);
}

// BEGIN download-queue
const waiting=[], destinations=new Map();
let activeDownloads=0, downloadSequence=0;
function pumpDownloads(){
  while(activeDownloads<2 && waiting.length){
    const {task,snapshot,key}=waiting.shift();
    activeDownloads++;
    runDownloadTask(task,snapshot).finally(()=>{
      activeDownloads--;
      destinations.delete(key);
      pumpDownloads();
    });
  }
}
function enqueueDownload(task,snapshot){
  const key=path.join(snapshot.downloadDir,task.fileName).normalize("NFC").toLowerCase();
  const existing=destinations.get(key);
  if(existing)return existing.adamId===task.adamId?existing:null;
  if(destinations.size>=12)return null;
  destinations.set(key,task);
  downloads.unshift(task);
  if(downloads.length>50){
    const i=downloads.findLastIndex(t=>t.status==="done"||t.status==="error");
    if(i>=0)downloads.splice(i,1);
  }
  waiting.push({task,snapshot,key});
  pumpDownloads();
  return task;
}
async function runDownloadTask(task, snap) {
  let partPath;
  const upd = (status, progress, error = "") => {
    task.status = status;
    task.progress = progress;
    task.error = error;
    task.updatedAt = Math.floor(Date.now() / 1000);
  };
  try {
    fs.mkdirSync(snap.downloadDir, { recursive: true });
    upd("downloading", 15);
    const { m3u8: masterUrl } = await fetchWrapperM3U8(task.adamId);
    const choice = await pickBestStream(masterUrl, snap.maxSampleRate);
    upd("transcoding", 45);
    const outPath = path.join(snap.downloadDir, task.fileName);
    partPath = `${outPath}.${task.taskId}.part`;
    const args = ["-y", "-hide_banner", "-loglevel", "error", "-i", choice.url, "-vn"];
    if (task.format === "flac") {
      args.push("-c:a", "flac", "-compression_level", "5");
    } else {
      args.push("-c:a", "copy");
    }
    args.push("-metadata", `title=${task.title}`, "-metadata", `artist=${task.artist}`);
    if (task.album) args.push("-metadata", `album=${task.album}`);
    args.push("-f",task.format==="flac"?"flac":"ipod",partPath);

    await new Promise((resolve, reject) => {
      const p = spawn(FFMPEG,args,{timeout:600000,killSignal:"SIGKILL",stdio:["ignore","ignore","pipe"]});
      let errBuf = "";
      p.stderr.on("data", d=>{errBuf=(errBuf+d.toString()).slice(-8192)});
      p.on("close", (code) => {
        if (code === 0) resolve();
        else reject(new Error(errBuf.trim() || `ffmpeg exit ${code}`));
      });
      p.on("error", reject);
    });
    fs.renameSync(partPath, outPath);
    upd("done", 100);
  } catch (e) {
    upd("error", 0, String(e.message || e).slice(-8192));
  }finally{
    if(partPath && task.status!=="done")try{fs.unlinkSync(partPath)}catch{}
  }
}
// END download-queue

const server = http.createServer(async (req, res) => {
  setCORS(res);
  if (req.method === "OPTIONS") {
    res.writeHead(204);
    return res.end();
  }
  const u = new URL(req.url || "/", `http://${LISTEN_HOST}:${LISTEN_PORT}`);
  const p = u.pathname;

  try {
    if (p === "/api/resources") {
      return sendJSON(res,200,{rss:Math.ceil(process.memoryUsage().rss/1048576),active:activeDownloads,waiting:waiting.length});
    }
    if (p === "/api/status") {
      const usbMounted = isMountPoint(settings.usbMountPath);
      const usage = usbMounted ? getDiskUsage(settings.usbMountPath) : { freeBytes: 0, totalBytes: 0 };
      const w = await probeWrapper();
      return sendJSON(res, 200, {
        ok: true,
        bridgeVersion: VERSION,
        wrapperUrl: settings.wrapperUrl,
        wrapperAlive: w.alive,
        wrapperRegions: w.regions,
        wrapperError: w.error,
        ffmpegReady: fs.existsSync(FFMPEG),
        usbMounted,
        usbPath: settings.usbMountPath,
        downloadDir: settings.downloadDir,
        usbFreeBytes: usage.freeBytes,
        usbTotalBytes: usage.totalBytes,
        offlineCount: 0,
        settings,
      });
    }

    if (p === "/api/settings") {
      if (req.method === "GET") return sendJSON(res, 200, { ok: true, settings });
      if (req.method === "POST") {
        const body = await readBodyJSON(req);
        const { merged: saved, wrapperChanged } = saveSettings(body);
        if (wrapperChanged) {
          await Promise.race([refreshWrapperCache(), new Promise((res) => setTimeout(res, 3500))]);
        }
        return sendJSON(res, 200, { ok: true, settings: saved, wrapperAlive: wrapperCache.alive, wrapperRegions: wrapperCache.regions });
      }
      return sendJSON(res, 405, { ok: false, error: "method not allowed" });
    }

    if (p === "/api/offline/list") {
      return sendJSON(res, 200, {
        ok: true,
        usbMounted: isMountPoint(settings.usbMountPath),
        downloadDir: settings.downloadDir,
        tracks: [],
      });
    }

    if (p === "/api/offline/match") {
      return sendJSON(res, 200, { ok: true, matched: false });
    }

    if (p === "/api/offline/stream") {
      const fileName = path.basename(u.searchParams.get("file") || "");
      if (!fileName || fileName === "." || fileName === "..") {
        return sendJSON(res, 400, { ok: false, error: "invalid file" });
      }
      const ext = path.extname(fileName).toLowerCase();
      return serveAudioFile(req, res, path.join(settings.downloadDir, fileName), ext === ".flac" ? "flac" : "alac");
    }

    if (p === "/api/offline/delete") {
      if (req.method !== "DELETE" && req.method !== "POST") {
        return sendJSON(res, 405, { ok: false, error: "method not allowed" });
      }
      const fileName = path.basename(u.searchParams.get("file") || "");
      if (!fileName) return sendJSON(res, 400, { ok: false, error: "invalid file" });
      fs.unlinkSync(path.join(settings.downloadDir, fileName));
      return sendJSON(res, 200, { ok: true });
    }

    if (p === "/api/wrapper/ping") {
      const targetRaw = (u.searchParams.get("url") || settings.wrapperUrl || "").trim();
      const parsed = normalizeWrapperAuth(targetRaw, settings.wrapperToken);
      const t0 = Date.now();
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), 8000);
      try {
        const hdrs = {};
        if (parsed.token) hdrs.Authorization = `Bearer ${parsed.token}`;
        const r = await fetch(`${parsed.baseUrl}/status`, { headers: hdrs, signal: ac.signal });
        clearTimeout(timer);
        const ms = Date.now() - t0;
        const j = await r.json().catch(() => null);
        const regions = extractWrapperRegions(j);
        const ok = r.ok && (j?.code === 0 || j?.data?.status === true || regions.length > 0);
        return sendJSON(res, 200, {
          ok,
          url: parsed.baseUrl,
          httpStatus: r.status,
          latencyMs: ms,
          regions,
          ready: Boolean(j?.data?.ready ?? ok),
          clientCount: j?.data?.clientCount ?? null,
          degraded: j?.data?.degraded ?? null,
          error: ok ? "" : (j?.msg || `HTTP ${r.status}`),
        });
      } catch (e) {
        clearTimeout(timer);
        return sendJSON(res, 200, {
          ok: false,
          url: parsed.baseUrl,
          httpStatus: 0,
          latencyMs: Date.now() - t0,
          regions: [],
          error: String(e.message || e),
        });
      }
    }

    if (p === "/api/wrapper/m3u8") {
      const adamId = (u.searchParams.get("adamId") || "").trim();
      const region = (u.searchParams.get("region") || "").trim();
      if (!adamId) return sendJSON(res, 400, { code: 400, msg: "missing adamId" });
      try {
        const out = await fetchWrapperM3U8(adamId, region);
        return sendJSON(res, 200, { code: 0, msg: "SUCCESS", data: { adamId, m3u8: out.m3u8, region: out.region } });
      } catch (e) {
        return sendJSON(res, 502, { code: -1, msg: String(e.message || e) });
      }
    }

    if (p === "/api/wrapper/key") {
      const adamId = (u.searchParams.get("adamId") || "").trim();
      const uri = (u.searchParams.get("uri") || "").trim();
      const region = (u.searchParams.get("region") || "").trim();
      if (!adamId || !uri) return sendJSON(res, 400, { code: 400, msg: "missing adamId or uri" });
      try {
        const out = await fetchWrapperKey(adamId, uri, region);
        return sendJSON(res, 200, { code: 0, msg: "SUCCESS", data: out.data, region: out.region });
      } catch (e) {
        return sendJSON(res, 502, { code: -1, msg: String(e.message || e) });
      }
    }

    if (p === "/api/wrapper/lyrics") {
      const adamId = (u.searchParams.get("adamId") || "").trim();
      const region = (u.searchParams.get("region") || "").trim();
      if (!adamId) return sendJSON(res, 400, { code: 400, msg: "missing adamId" });
      try {
        const out = await fetchWrapperLyrics(adamId, region);
        return sendJSON(res, 200, { code: 0, msg: "SUCCESS", data: { adamId, lyrics: out.lyrics, syllable: out.syllable, region: out.region } });
      } catch (e) {
        return sendJSON(res, 502, { code: -1, msg: String(e.message || e) });
      }
    }

    if (p === "/api/netease-lyrics") {
      const title = (u.searchParams.get("title") || "").trim();
      const artist = (u.searchParams.get("artist") || "").trim();
      if (!title) return sendJSON(res, 400, { ok: false, error: "missing title" });
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), 8000);
      const norm = (s) => String(s || "").toLowerCase()
        .replace(/[®™©]/g, "")
        .replace(/\s*[\(\[（](?:feat\.?|ft\.?|remaster(?:ed)?|live|remix|radio edit|explicit|clean|version|bonus|from\s+)[^)\]\）]*[\)\]）]/gi, "")
        .replace(/\s*-\s*(?:remaster(?:ed)?|live|remix|radio edit|single version|album version|from\s+).*$/i, "")
        .replace(/[\s_\-—()（）[\].,'"`!?:;&]+/g, "");
      const hdrs = {
        "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36",
        Referer: "https://music.163.com/",
      };
      try {
        const cleanTitle = title
          .replace(/[®™©]/g, "")
          .replace(/\s*[\(\[（](?:feat\.?|ft\.?|remaster(?:ed)?|from\s+)[^)\]\）]*[\)\]）]/gi, "")
          .replace(/\s*-\s*(?:remaster(?:ed)?|radio edit|single version|album version|from\s+).*$/i, "")
          .trim() || title;
        const firstArtist = artist.split(/[,，&/、]+/)[0].replace(/[®™©]/g, "").trim();
        const queries = firstArtist
          ? (cleanTitle !== title ? [`${title} ${firstArtist}`, `${cleanTitle} ${firstArtist}`, cleanTitle] : [`${cleanTitle} ${firstArtist}`, cleanTitle])
          : [cleanTitle];
        let bestSong = null;
        let bestOverallScore = -1;
        const durSec = Number(u.searchParams.get("duration") || 0);
        for (const q of queries) {
          const sr = await fetch(`https://music.163.com/api/search/get?s=${encodeURIComponent(q)}&type=1&limit=10`, {
            signal: ac.signal,
            headers: hdrs,
          });
          if (!sr.ok) continue;
          const sj = await sr.json().catch(() => null);
          const songs = sj?.result?.songs || [];
          if (!songs.length) continue;
          const nt = norm(cleanTitle);
          const rawNt = norm(title);
          const na = norm(firstArtist);
          for (const s of songs) {
            const sn = norm(s.name);
            const rawSn = String(s.name || "").toLowerCase().replace(/[®™©]/g, "");
            const sArts = (s.artists || []).map((a) => norm(a.name));
            const sArtJoin = sArts.join(" ");
            let score = 0;
            const titleExact = (sn === nt || sn === rawNt);
            if (titleExact) score += 50;
            else if (nt.length >= 2 && (sn.includes(nt) || nt.includes(sn))) score += 25;
            const artistMatch = !!(na && (sArts.some((a) => a === na || a.includes(na) || na.includes(a)) || sArtJoin.includes(na)));
            if (artistMatch) score += 45;
            else if (na) score -= 25; // 有指定歌手但完全不匹配时重扣分，杜绝同名翻唱/错配
            if (durSec > 10 && s.duration > 1000) {
              const diff = Math.abs(s.duration / 1000 - durSec);
              if (diff <= 3) score += 20;
              else if (diff <= 8) score += 8;
              else if (diff > 25) score -= 20;
            }
            if (/\b(instrumental|伴奏|纯音乐|karaoke)\b/i.test(rawSn)) score -= 40;
            if (/\b(cover|翻唱|dj版|慢摇|降调|升调|speed\s*up|slowed)\b/i.test(rawSn) && !/\b(cover|remix|speed|slowed)\b/i.test(title.toLowerCase())) {
              score -= 35;
            }
            if (score > bestOverallScore) {
              bestOverallScore = score;
              bestSong = s;
            }
          }
          if (bestSong && bestOverallScore >= 70) break;
        }
        if (!bestSong || !bestSong.id || bestOverallScore < 45) {
          return sendJSON(res, 200, { ok: false, error: "no reliable match" });
        }
        const lr = await fetch(`https://music.163.com/api/song/lyric?id=${bestSong.id}&lv=1&tv=1&rv=1&yv=1&ytv=1`, {
          signal: ac.signal,
          headers: hdrs,
        });
        if (!lr.ok) return sendJSON(res, 200, { ok: false, error: `lyric http ${lr.status}` });
        const lj = await lr.json().catch(() => null);
        const lrc = String(lj?.lrc?.lyric || "").trim();
        const tlyric = String(lj?.tlyric?.lyric || "").trim();
        const yrc = String(lj?.yrc?.lyric || "").trim();
        const ytlrc = String(lj?.ytlrc?.lyric || "").trim();
        if (!lrc && !yrc) return sendJSON(res, 200, { ok: false, error: "empty lyric" });
        const synced = /\[\d{1,2}:\d{2}(?:\.\d{1,3})?\]/.test(lrc) || /^\[\d+,\d+\]/m.test(yrc);
        return sendJSON(res, 200, {
          ok: true,
          id: bestSong.id,
          name: bestSong.name || "",
          artist: (bestSong.artists || []).map((a) => a.name).join(", "),
          lrc,
          tlyric,
          yrc,
          ytlrc,
          synced,
        });
      } catch (e) {
        return sendJSON(res, 200, { ok: false, error: String(e.message || e) });
      } finally {
        clearTimeout(timer);
      }
    }

    if (p === "/api/apple-search") {
      const title = (u.searchParams.get("title") || "").trim();
      const artist = (u.searchParams.get("artist") || "").trim();
      const durSec = Number(u.searchParams.get("duration") || 0);
      if (!title) return sendJSON(res, 400, { ok: false, error: "missing title" });
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), 9000);
      const normTitle = (s) => String(s || "").toLowerCase()
        .replace(/[®™©]/g, "")
        .replace(/\s*[\(\[（](?:feat\.?|ft\.?|remaster(?:ed)?|radio edit|explicit|clean|single version|album version|bonus|from\s+)[^)\]\）]*[\)\]）]/gi, "")
        .replace(/\s*-\s*(?:remaster(?:ed)?|radio edit|single version|album version|from\s+).*$/i, "")
        .replace(/[\s_\-—()（）[\].,'"`!?:;&]+/g, "");
      const normArtist = (s) => String(s || "").toLowerCase()
        .replace(/[®™©]/g, "")
        .replace(/[\s_\-—()（）[\].,'"`!?:;&/、，]+/g, "");
      const hasVariant = (s, kw) => new RegExp(`\\b${kw}\\b`, "i").test(String(s || ""));
      const wantTitleNorm = normTitle(title);
      const wantArtistList = artist.split(/[,，&/、]+/).map((x) => normArtist(x)).filter(Boolean);
      const firstArtistRaw = artist.split(/[,，&/、]+/)[0].replace(/[®™©]/g, "").trim();
      const cleanTitle = title
        .replace(/[®™©]/g, "")
        .replace(/\s*[\(\[（](?:feat\.?|ft\.?|remaster(?:ed)?|from\s+)[^)\]\）]*[\)\]）]/gi, "")
        .replace(/\s*-\s*(?:remaster(?:ed)?|radio edit|single version|album version|from\s+).*$/i, "")
        .trim() || title;
      const regions = [];
      const prefReg = String(settings.wrapperRegion || "us").toLowerCase().trim() || "us";
      for (const r of [prefReg, "us", "cn", "jp"]) {
        if (r && !regions.includes(r)) regions.push(r);
      }
      const queries = firstArtistRaw ? [`${cleanTitle} ${firstArtistRaw}`, cleanTitle] : [cleanTitle];
      let best = null;
      let bestScore = -1;
      try {
        for (const reg of regions) {
          for (const q of queries) {
            const sr = await fetch(`https://itunes.apple.com/search?term=${encodeURIComponent(q)}&entity=song&limit=10&country=${encodeURIComponent(reg)}`, {
              signal: ac.signal,
              headers: { "User-Agent": "TeslaAppleMusicLossless/1.0" },
            });
            if (!sr.ok) continue;
            const sj = await sr.json();
            const items = Array.isArray(sj?.results) ? sj.results : [];
            for (const it of items) {
              if (!it || !it.trackId || !it.trackName) continue;
              const candTitle = String(it.trackName || "");
              const candArtist = String(it.artistName || "");
              const ct = normTitle(candTitle);
              const ca = normArtist(candArtist);
              if (!ct || !wantTitleNorm) continue;
              let score = 0;
              if (ct === wantTitleNorm) score += 100;
              else if (ct.includes(wantTitleNorm) || wantTitleNorm.includes(ct)) {
                const ratio = Math.min(ct.length, wantTitleNorm.length) / Math.max(ct.length, wantTitleNorm.length);
                if (ratio < 0.65) continue;
                score += Math.round(75 * ratio);
              } else {
                continue;
              }
              // 版本防串台：live / remix / acoustic / instrumental / karaoke 必须一致
              let variantConflict = false;
              for (const kw of ["live", "remix", "acoustic", "instrumental", "karaoke", "sped up", "slowed"]) {
                if (hasVariant(title, kw) !== hasVariant(candTitle, kw)) {
                  variantConflict = true;
                  break;
                }
              }
              if (variantConflict) continue;
              // 歌手必须匹配（除非原曲无歌手信息）
              if (wantArtistList.length) {
                const artistMatched = wantArtistList.some((wa) => wa && ca && (ca.includes(wa) || wa.includes(ca)));
                if (!artistMatched) continue;
                score += 55;
              }
              // 时长校验
              const candDurSec = it.trackTimeMillis ? (it.trackTimeMillis / 1000) : 0;
              if (durSec > 10 && candDurSec > 10) {
                const diff = Math.abs(durSec - candDurSec);
                if (diff > 15) continue;
                if (diff <= 4) score += 20;
                else if (diff <= 8) score += 10;
              }
              if (score > bestScore) {
                bestScore = score;
                best = {
                  adamId: String(it.trackId),
                  title: candTitle,
                  artist: candArtist,
                  album: String(it.collectionName || ""),
                  durationSec: Math.round(candDurSec),
                  region: reg,
                  score,
                };
              }
            }
            if (bestScore >= 150) break;
          }
          if (bestScore >= 150) break;
        }
        if (!best || bestScore < 120) {
          return sendJSON(res, 200, { ok: false, reason: "no_exact_match", bestScore });
        }
        return sendJSON(res, 200, { ok: true, ...best });
      } catch (e) {
        return sendJSON(res, 200, { ok: false, error: String(e.message || e) });
      } finally {
        clearTimeout(timer);
      }
    }

    if (p === "/api/lrclib") {
      const title = (u.searchParams.get("title") || "").trim();
      const artist = (u.searchParams.get("artist") || "").trim();
      if (!title) return sendJSON(res, 400, { ok: false, error: "missing title" });
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), 8000);
      try {
        const qs = new URLSearchParams({ track_name: title, artist_name: artist });
        const r = await fetch(`https://lrclib.net/api/get?${qs.toString()}`, {
          signal: ac.signal,
          headers: { "User-Agent": "TeslaAppleMusicLossless/1.0" },
        });
        clearTimeout(timer);
        if (!r.ok) return sendJSON(res, 404, { ok: false, error: `HTTP ${r.status}` });
        const j = await r.json();
        const lrc = j?.syncedLyrics || j?.plainLyrics || "";
        if (!lrc) return sendJSON(res, 404, { ok: false, error: "empty" });
        return sendJSON(res, 200, { ok: true, synced: Boolean(j?.syncedLyrics), lyrics: lrc });
      } catch (e) {
        clearTimeout(timer);
        return sendJSON(res, 502, { ok: false, error: String(e.message || e) });
      }
    }

    if (p === "/api/stream") {
      const adamId = (u.searchParams.get("id") || "").trim();
      const title = u.searchParams.get("title") || "";
      const artist = u.searchParams.get("artist") || "";
      const prefer = (u.searchParams.get("prefer") || "alac").toLowerCase() === "flac" ? "flac" : "alac";
      const maxRate = parseInt(u.searchParams.get("maxRate") || "", 10) || settings.maxSampleRate;

      if (!adamId) {
        return sendJSON(res, 400, { ok: false, fallback: "musickit", error: "missing adamId" });
      }
      let masterUrl, choice;
      try {
        const resM = await fetchWrapperM3U8(adamId, u.searchParams.get("region") || "");
        masterUrl = resM.m3u8;
        choice = await pickBestStream(masterUrl, maxRate);
      } catch (e) {
        return sendJSON(res, 503, { ok: false, fallback: "musickit", error: String(e.message || e) });
      }

      const args = prefer === "flac"
        ? ["-hide_banner", "-loglevel", "error", "-i", choice.url, "-vn", "-c:a", "flac", "-compression_level", "3", "-f", "flac", "pipe:1"]
        : ["-hide_banner", "-loglevel", "error", "-i", choice.url, "-vn", "-c:a", "copy", "-movflags", "frag_keyframe+empty_moov", "-f", "mp4", "pipe:1"];

      if(res.destroyed||req.aborted)return;
      const ff = spawn(FFMPEG, args);
      const firstFrame=setTimeout(()=>ff.kill("SIGKILL"),30000);
      ff.once("close",()=>clearTimeout(firstFrame));
      ff.stderr.resume();
      ff.on("error", () => {
        if (!res.headersSent && !res.destroyed) sendJSON(res, 503, {ok:false,error:"decoder unavailable"});
      });
      let headersSent = false;
      ff.stdout.once("data", (chunk) => {
        clearTimeout(firstFrame);
        if(res.destroyed)return;
        headersSent = true;
        res.writeHead(200, {
          "Content-Type": prefer === "flac" ? "audio/flac" : "audio/mp4",
          "X-AM-Source": prefer === "flac" ? "wrapper-flac" : "wrapper-alac",
          "X-AM-Format": prefer,
          "X-AM-SampleRate": String(choice.sampleRate || 0),
        });
        res.write(chunk);
        ff.stdout.pipe(res);
      });
      ff.on("close", () => {
        if (res.writableEnded || res.destroyed) return;
        if (!headersSent) {
          sendJSON(res, 503, { ok: false, fallback: "musickit", error: "stream decode failed" });
        } else if (!res.writableEnded) {
          res.end();
        }
      });
      res.on("close", () => {
        try { ff.kill("SIGKILL"); } catch {}
      });
      return;
    }

    if (p === "/api/download") {
      if (req.method !== "POST") return sendJSON(res, 405, { ok: false, error: "method not allowed" });
      if (!isMountPoint(settings.usbMountPath)) {
        return sendJSON(res, 400, { ok: false, error: `未检测到 U 盘 (${settings.usbMountPath})` });
      }
      const body = await readBodyJSON(req);
      if (!body.adamId) return sendJSON(res, 400, { ok: false, error: "missing adamId" });
      const fmt = ["flac", "alac"].includes(body.format) ? body.format : settings.downloadFormat;
      const ext = fmt === "alac" ? ".m4a" : ".flac";
      const artist = sanitizeFilePart(body.artist || "Apple Music");
      const title = sanitizeFilePart(body.title || body.adamId);
      const task = {
        taskId: `dl-${Date.now()}-${++downloadSequence}`,
        adamId: String(body.adamId),
        title,
        artist,
        album: String(body.album || ""),
        format: fmt,
        status: "queued",
        progress: 5,
        fileName: `${artist} - ${title}${ext}`,
        error: "",
        updatedAt: Math.floor(Date.now() / 1000),
      };
      const queued=enqueueDownload(task,{...settings});
      if(!queued)return sendJSON(res,409,{ok:false,error:"下载队列已满或目标文件正在写入"});
      return sendJSON(res,200,{ok:true,task:queued});
    }

    if (p === "/api/downloads") {
      return sendJSON(res, 200, { ok: true, tasks: downloads });
    }

    sendJSON(res, 404, { ok: false, error: "not found" });
  } catch (e) {
    sendJSON(res, 500, { ok: false, error: String(e.message || e) });
  }
});

// One timer per bridge. The USB handler is the only writer of retention history.
async function maintenance(){
  try{
    if (!isMountPoint(settings.usbMountPath)) return;
    const r=await fetch("http://127.0.0.1:18766/__retention/scan",{method:"POST",body:"",signal:AbortSignal.timeout(300000)});
    const result=await r.json();
    if(result.removed)console.info("[retention] removed",result.removed);
  }catch(e){console.warn("[retention]",e.message)}
  finally{setTimeout(maintenance,3600000).unref()}
}
server.listen(LISTEN_PORT, LISTEN_HOST, () => {
  setTimeout(maintenance,60000).unref();
  console.log(`[am-lossless-bridge] v${VERSION} listening on http://${LISTEN_HOST}:${LISTEN_PORT}`);
});
