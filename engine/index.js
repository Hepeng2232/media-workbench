// 浏览器版本地 API：素材库、任务队列、成品下载，全部在本机完成
import {
  loadEngine, run, writeFile, readFile, deleteFile, getTailLogs,
} from './ffmpeg.js';
import { probeBytes } from './probe.js';
import { buildPlan, TASK_LABELS } from './recipes.js?v=7';
import * as qmc from './qmc.js';
import * as motion from './motionphoto.js';
import * as store from './store.js';

const ALLOWED_EXT = new Set([
  '.mp4', '.m4v', '.mov', '.mp3', '.m4a', '.aac', '.wav', '.flac', '.gif',
  '.jpg', '.jpeg', '.livp',
  ...Object.keys(qmc.ENCRYPTED_EXT_MAP),
]);

const MAX_BYTES = 1.5 * 1024 * 1024 * 1024;
const ANIMATED_EXT = new Set(['.gif']);
const MOTION_INPUT_EXT = new Set(['.jpg', '.jpeg', '.livp']);

const state = {
  assets: new Map(),
  outputs: new Map(),
  jobs: new Map(),
  urls: new Map(),
};

let initPromise = null;
let taskChain = Promise.resolve();

const extOf = (name) => {
  const idx = String(name || '').lastIndexOf('.');
  return idx >= 0 ? String(name).slice(idx).toLowerCase() : '';
};

const stripExt = (name) => String(name || '').replace(/\.[^.]+$/, '');

const mimeOf = (ext) => ({
  '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime',
  '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.wav': 'audio/wav', '.flac': 'audio/flac',
  '.gif': 'image/gif', '.ogg': 'audio/ogg', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.livp': 'application/octet-stream',
}[ext] || 'application/octet-stream');

function humanDuration(seconds) {
  const total = Math.max(0, Math.round(Number(seconds) || 0));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function objectUrl(key, blob) {
  if (state.urls.has(key)) return state.urls.get(key);
  const url = URL.createObjectURL(blob);
  state.urls.set(key, url);
  return url;
}

function revokeUrl(key) {
  const url = state.urls.get(key);
  if (url) {
    URL.revokeObjectURL(url);
    state.urls.delete(key);
  }
}

function publicAsset(asset) {
  return {
    id: asset.id,
    name: asset.name,
    kind: asset.kind,
    ext: asset.ext,
    size: asset.size,
    createdAt: asset.createdAt,
    probe: asset.probe,
    durationText: humanDuration(asset.probe && asset.probe.duration),
    resolution: asset.probe && asset.probe.video ? `${asset.probe.video.width}×${asset.probe.video.height}` : null,
    encrypted: Boolean(asset.encrypted),
    sourceExt: asset.encrypted ? asset.encrypted.sourceExt : null,
    decryptedExt: asset.encrypted ? asset.encrypted.decryptedExt : null,
    songId: asset.encrypted ? asset.encrypted.songId || '' : '',
    animated: Boolean(asset.animated),
    motion: asset.motion ? { kind: asset.motion.kind, ext: asset.motion.ext } : null,
    url: objectUrl(`a:${asset.id}`, asset.blob),
    downloadUrl: objectUrl(`a:${asset.id}`, asset.blob),
  };
}

function publicOutput(output) {
  return {
    id: output.id,
    name: output.name,
    size: output.size,
    createdAt: output.createdAt,
    url: objectUrl(`o:${output.id}`, output.blob),
  };
}

function publicJob(job) {
  return {
    id: job.id,
    type: job.type,
    label: job.label,
    status: job.status,
    progress: Math.round(job.progress || 0),
    stage: job.stage,
    duration: job.duration || 0,
    error: job.error,
    output: job.output,
    createdAt: job.createdAt,
    finishedAt: job.finishedAt,
  };
}

export function init() {
  if (initPromise) return initPromise;
  initPromise = (async () => {
    const [assets, outputs] = await Promise.all([store.listAssets(), store.listOutputs()]);
    assets.forEach((asset) => state.assets.set(asset.id, asset));
    outputs.forEach((output) => state.outputs.set(output.id, output));
  })();
  return initPromise;
}

/* ---------------- 上传与解密 ---------------- */

export async function upload(file, onProgress = () => {}) {
  await init();
  const name = file.name || `素材-${Date.now()}`;
  const ext = extOf(name);
  if (!ALLOWED_EXT.has(ext)) {
    throw new Error(`不支持的文件类型：${ext || '未知'}（支持 MP4 / MP3 / MOV / M4A / WAV / GIF / 动态照片，以及 QQ 音乐加密格式）`);
  }
  if (file.size > MAX_BYTES) {
    throw new Error('文件超过 1.5GB，浏览器版无法处理，请改用本地服务版');
  }

  onProgress(4, '读取文件');
  const raw = new Uint8Array(await file.arrayBuffer());

  let bytes = raw;
  let finalExt = ext;
  let encrypted = null;
  let motionInfo = null;
  let sourceBlob = null;

  if (MOTION_INPUT_EXT.has(ext)) {
    onProgress(12, '解析动态照片');
    const parsed = await motion.parseMotionPhoto(raw, ext, name);
    if (parsed.kind === 'none') throw new Error('没有在这个文件里找到内嵌视频：它可能不是动态照片，或云相册导出时已转成静态图。请用手机「文件」App 选择相机目录里的原始 .jpg');
    motionInfo = { kind: parsed.kind, ext, videoName: parsed.videoName || '' };
    sourceBlob = new Blob([raw.slice().buffer], { type: 'application/octet-stream' });
    bytes = parsed.video;
    finalExt = `.${parsed.videoExt}`;
    onProgress(30, '已提取内嵌视频');
  }

  if (qmc.isEncryptedExt(ext)) {
    onProgress(18, 'QQ 音乐解密');
    const dec = await qmc.decryptBuffer(raw, ext);
    bytes = dec.bytes;
    finalExt = `.${dec.ext}`;
    encrypted = { sourceExt: ext, decryptedExt: dec.ext, songId: dec.songId || '' };
    onProgress(42, '解密完成');
  } else {
    onProgress(18, '准备识别');
  }

  const probe = await probeBytes(bytes, finalExt);
  if (!probe.video && !probe.audio) throw new Error('文件里没有可用的视频或音频轨道');
  onProgress(82, '保存到本地素材库');

  const id = crypto.randomUUID().replace(/-/g, '').slice(0, 16);
  const displayName = (encrypted || motionInfo)
    ? `${stripExt(name)}.${finalExt.slice(1)}`
    : name;
  const blob = new Blob([bytes.slice().buffer], { type: mimeOf(finalExt) });

  const asset = {
    id,
    name: displayName,
    ext: finalExt,
    kind: probe.video ? 'video' : 'audio',
    size: bytes.length,
    createdAt: Date.now(),
    probe,
    encrypted,
    motion: motionInfo,
    source: sourceBlob,
    animated: ANIMATED_EXT.has(finalExt),
    blob,
  };
  await store.putAsset(asset);
  state.assets.set(id, asset);
  onProgress(100, '已导入');
  return publicAsset(asset);
}

async function deleteAsset(id) {
  const asset = state.assets.get(id);
  if (!asset) throw new Error('素材不存在');
  state.assets.delete(id);
  revokeUrl(`a:${id}`);
  await store.deleteAsset(id);
}

async function deleteOutput(name) {
  const output = state.outputs.get(name);
  state.outputs.delete(name);
  revokeUrl(`o:${name}`);
  await store.deleteOutput(name);
}

/* ---------------- 任务 ---------------- */

function resolveAsset(id) {
  const asset = state.assets.get(id);
  if (!asset) throw new Error('选中的素材已不存在，请刷新页面');
  return asset;
}

function fsName(jobId, asset, index = 0) {
  const ext = String(asset.ext || '.bin').replace(/^\./, '');
  return `in_${jobId}_${index}.${ext}`;
}

async function cleanupJob(jobId, outFile) {
  try {
    const names = ['outFile', ...[]];
    void names;
    await deleteFile(outFile);
  } catch (_) { /* ignore */ }
  // 删除以 jobId 或 in_jobId 开头的中间文件
  try {
    const ff = await loadEngine();
    if (ff.listDir) {
      const entries = await ff.listDir('/');
      for (const entry of entries) {
        const name = entry.name || entry;
        if (typeof name === 'string' && (name.startsWith(`${jobId}-`) || name.startsWith(`in_${jobId}_`))) {
          await deleteFile(name);
        }
      }
    }
  } catch (_) { /* ignore */ }
}

function friendlyTaskError(type, message) {
  const text = String(message || '');
  if (['extract-audio', 'convert', 'trim'].includes(type) && /does not contain any stream|matches no streams|stream map|没有音轨|no audio/i.test(text)) {
    return '未能导出音频：没有检测到可用音轨。手机录屏常见原因是录屏时未开启麦克风或系统声音，请先确认这段视频本身有声音。';
  }
  return text || '处理失败';
}

async function executeJob(job, plan, inputs) {
  job.status = 'running';
  let completed = 0;
  try {
    await loadEngine((stage) => { job.stage = stage; });
    job.stage = '写入素材';
    for (const input of inputs) {
      await writeFile(input.fs, new Uint8Array(await input.asset.blob.arrayBuffer()));
    }
    for (const list of plan.listFiles) {
      await writeFile(list.name, new TextEncoder().encode(list.content));
    }

    for (const step of plan.steps) {
      job.stage = step.label;
      await run(step.args, (p) => {
        job.progress = Math.min(99, (completed + p * step.weight) * 100);
      });
      completed += step.weight;
      job.progress = Math.min(99, completed * 100);
    }

    job.stage = '保存成品';
    const bytes = await readFile(plan.outFile);
    if (!bytes || !bytes.length) throw new Error('输出文件为空，请检查源素材是否完整');

    let outBytes = bytes;
    let outExt = extOf(plan.outFile);
    if (plan.repack) {
      const asset = state.assets.get(plan.repack.assetId);
      if (!asset || !asset.source) throw new Error('找不到动态照片源文件，请重新导入');
      const sourceBytes = new Uint8Array(await asset.source.arrayBuffer());
      const parsed = await motion.parseMotionPhoto(sourceBytes, asset.motion.ext, asset.name);
      const packed = motion.repackMotion(parsed, bytes, 'mp4');
      outBytes = packed.bytes;
      outExt = `.${packed.ext}`;
    }

    const output = {
      id: plan.outName,
      name: plan.outName,
      size: outBytes.length,
      createdAt: Date.now(),
      blob: new Blob([outBytes.slice().buffer], { type: outExt === '.livp' ? 'application/octet-stream' : mimeOf(outExt) }),
    };
    await store.putOutput(output);
    state.outputs.set(output.id, output);

    job.output = {
      name: output.name,
      size: output.size,
      url: objectUrl(`o:${output.id}`, output.blob),
      duration: plan.totalDuration || 0,
      mode: plan.mode || '',
    };
    job.status = 'done';
    job.progress = 100;
    job.stage = '已完成';
    job.finishedAt = Date.now();
  } catch (err) {
    job.status = 'error';
    job.progress = 100;
    job.stage = '失败';
    job.error = friendlyTaskError(job.type, err.message);
    job.finishedAt = Date.now();
  } finally {
    await deleteFile(plan.outFile);
    await cleanupJob(job.id, plan.outFile);
  }
}

function createJobType(type, payload) {
  if (!TASK_LABELS[type]) throw new Error('未知的任务类型');
  const params = {
    options: payload.options || {},
    start: payload.start,
    end: payload.end,
    output: payload.output,
    format: payload.format,
    fastCopy: payload.fastCopy === true,
    box: payload.box,
    mode: payload.mode,
    fps: payload.fps,
    width: payload.width,
    color: payload.color,
  };

  const inputs = [];
  const addInput = (asset) => {
    if (!inputs.find((x) => x.asset.id === asset.id)) {
      inputs.push({ asset, fs: '' });
    }
    return inputs.find((x) => x.asset.id === asset.id);
  };

  const jobId = crypto.randomUUID().slice(0, 8);

  if (type === 'merge-video' || type === 'merge-audio') {
    if (!Array.isArray(payload.itemIds) || !payload.itemIds.length) throw new Error('请先选择素材');
    params.items = payload.itemIds.map((id) => {
      const asset = resolveAsset(id);
      const entry = addInput(asset);
      return { ...asset, probe: asset.probe, fs: '' };
    });
    params.nameBase = params.items[0].name;
  } else if (type === 'mux') {
    params.video = { ...resolveAsset(payload.videoId) };
    params.audio = { ...resolveAsset(payload.audioId) };
    addInput(params.video); addInput(params.audio);
    params.nameBase = params.video.name;
  } else {
    if (!payload.itemId) throw new Error('请先选择素材');
    params.item = { ...resolveAsset(payload.itemId) };
    addInput(params.item);
    params.nameBase = params.item.name;
  }

  inputs.forEach((entry, index) => { entry.fs = fsName(jobId, entry.asset, index); });
  const fsById = new Map(inputs.map((entry) => [entry.asset.id, entry.fs]));
  if (params.items) params.items.forEach((item) => { item.fs = fsById.get(item.id); });
  if (params.video) params.video.fs = fsById.get(params.video.id);
  if (params.audio) params.audio.fs = fsById.get(params.audio.id);
  if (params.item) params.item.fs = fsById.get(params.item.id);

  const plan = buildPlan(type, params, { jobId, outBase: `out_${jobId}` });
  const job = {
    id: jobId,
    type,
    label: TASK_LABELS[type],
    status: 'queued',
    progress: 0,
    stage: '排队中',
    duration: plan.totalDuration,
    createdAt: Date.now(),
    finishedAt: null,
    output: null,
    error: null,
  };
  state.jobs.set(job.id, job);
  taskChain = taskChain.then(() => executeJob(job, plan, inputs)).catch(() => {});
  return { job, mode: plan.mode || 'reencode' };
}

/* ---------------- 路由 ---------------- */

export async function request(path, options = {}) {
  await init();
  const url = new URL(path, location.origin);
  const p = url.pathname;
  const method = String(options.method || 'GET').toUpperCase();
  const body = options.body ? JSON.parse(options.body) : {};

  if (p === '/api/health') {
    return { ok: true, ffmpeg: 'browser', version: 'ffmpeg.wasm (single thread)', platform: 'web', outputsDir: '浏览器本地存储' };
  }
  if (p === '/api/assets' && method === 'GET') {
    return { ok: true, assets: [...state.assets.values()].sort((a, b) => b.createdAt - a.createdAt).map(publicAsset) };
  }
  if (p === '/api/assets/delete' && method === 'POST') {
    await deleteAsset(body.id);
    return { ok: true };
  }
  if (p === '/api/tasks' && method === 'POST') {
    const { job, mode } = createJobType(body.type, body);
    return { ok: true, job: publicJob(job), mode };
  }
  if (p.startsWith('/api/tasks/') && method === 'GET') {
    const id = p.split('/').pop();
    const job = state.jobs.get(id);
    if (!job) return { ok: false, error: '任务不存在或已过期' };
    return { ok: true, job: publicJob(job) };
  }
  if (p === '/api/tasks' && method === 'GET') {
    const jobs = [...state.jobs.values()].sort((a, b) => b.createdAt - a.createdAt).slice(0, 15).map(publicJob);
    return { ok: true, jobs };
  }
  if (p === '/api/outputs' && method === 'GET') {
    return { ok: true, outputs: [...state.outputs.values()].sort((a, b) => b.createdAt - a.createdAt).map(publicOutput) };
  }
  if (p === '/api/outputs/delete' && method === 'POST') {
    await deleteOutput(body.name || body.id);
    return { ok: true };
  }
  if (p === '/api/outputs/open' && method === 'POST') {
    return { ok: false, error: '浏览器版没有本地文件夹，请直接点击“下载”保存文件' };
  }
  return { ok: false, error: `不支持的接口：${p}` };
}

export { loadEngine };