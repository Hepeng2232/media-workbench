// 浏览器内 ffmpeg.wasm 封装：加载、执行、日志与进度
import { FFmpeg } from '../vendor/ffmpeg/index.js';

let ffmpeg = null;
let loadPromise = null;
let loadError = null;
const tailLogs = [];
const listeners = new Set();

function pushLog(message) {
  tailLogs.push(message);
  if (tailLogs.length > 300) tailLogs.shift();
  listeners.forEach((fn) => {
    try { fn(message); } catch (_) { /* ignore */ }
  });
}

export function getTailLogs(count = 20) {
  return tailLogs.slice(-count);
}

export function isLoaded() {
  return Boolean(ffmpeg);
}

export function loadEngine(onStage) {
  if (loadError) return Promise.reject(loadError);
  if (loadPromise) return loadPromise;
  loadPromise = (async () => {
    if (onStage) onStage('正在加载浏览器转码引擎（约 32MB，仅首次）…');
    const ff = new FFmpeg();
    ff.on('log', ({ message }) => pushLog(message));
    await ff.load({
      coreURL: new URL('../vendor/core/ffmpeg-core.js', import.meta.url).href,
      wasmURL: new URL('../vendor/core/ffmpeg-core.wasm', import.meta.url).href,
    });
    ffmpeg = ff;
    return ff;
  })().catch((err) => {
    loadError = err;
    loadPromise = null;
    throw err;
  });
  return loadPromise;
}

/** 执行命令，返回 { code, logs }，不因非零退出码抛错 */
export async function runCapture(args, onProgress) {
  const ff = await loadEngine();
  const logs = [];
  const logHandler = ({ message }) => {
    logs.push(message);
    pushLog(message);
  };
  const progressHandler = ({ progress }) => {
    if (onProgress && Number.isFinite(progress)) onProgress(Math.max(0, Math.min(0.995, progress)));
  };
  ff.on('log', logHandler);
  ff.on('progress', progressHandler);
  try {
    try {
      const code = await ff.exec(args);
      return { code, logs };
    } catch (err) {
      // 某些情况下 ffmpeg 以非零码退出会直接 reject，探测时需要拿到日志继续解析
      return { code: 1, logs, error: err };
    }
  } finally {
    ff.off('log', logHandler);
    ff.off('progress', progressHandler);
  }
}

/** 执行命令，非零退出码时抛出带日志的错误 */
export async function run(args, onProgress) {
  const { code, logs } = await runCapture(args, onProgress);
  if (code !== 0) {
    const line = logs.filter((l) => /error|invalid|failed|unable|not found|does not|denied/i.test(l)).slice(-3).join(' | ');
    throw new Error(line || `ffmpeg 执行失败（code ${code}）`);
  }
  return logs;
}

export async function writeFile(name, data) {
  const ff = await loadEngine();
  // writeFile 会把底层 ArrayBuffer 转移给 worker，先复制一份避免调用方数据被 detach
  const copy = data instanceof Uint8Array ? data.slice() : new Uint8Array(data).slice();
  await ff.writeFile(name, copy);
}

export async function readFile(name) {
  const ff = await loadEngine();
  const data = await ff.readFile(name);
  if (typeof data === 'string') return new TextEncoder().encode(data);
  return data;
}

export async function deleteFile(name) {
  if (!ffmpeg) return;
  try { await ffmpeg.deleteFile(name); } catch (_) { /* ignore */ }
}

export function subscribeLogs(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}