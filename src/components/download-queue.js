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
