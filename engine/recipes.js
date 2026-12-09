// 浏览器端任务命令构建（从服务端 lib/recipes.js 移植，改用虚拟文件系统文件名）
export const TASK_LABELS = {
  'merge-video': '视频拼接',
  'merge-audio': '音频拼接',
  'extract-audio': '提取音频',
  mux: '视频配乐',
  trim: '片段裁剪',
  convert: '格式导出',
  dewatermark: '视频去水印',
};

const RESOLUTION_PRESETS = {
  '4k': { width: 3840, height: 2160 },
  '1080p': { width: 1920, height: 1080 },
  '720p': { width: 1280, height: 720 },
  '480p': { width: 854, height: 480 },
  '360p': { width: 640, height: 360 },
};

const PRESETS = ['ultrafast', 'superfast', 'veryfast', 'faster', 'fast', 'medium', 'slow'];

const WATERMARK_MODES = {
  crop: '裁切边缘',
  blur: '模糊遮盖',
  mosaic: '马赛克遮盖',
  color: '纯色遮盖',
  delogo: '邻域修复',
};

const clamp = (value, min, max) => {
  const n = Number(value);
  if (!Number.isFinite(n)) return min;
  return Math.min(max, Math.max(min, n));
};

const even = (n) => {
  const v = Math.max(2, Math.round(Number(n) || 2));
  return v % 2 === 0 ? v : v + 1;
};

function safeName(name, fallback = 'media') {
  const base = String(name || '').replace(/[\\/:*?"<>|\r\n\t]/g, '_').replace(/\s+/g, ' ').trim();
  return base.slice(0, 60) || fallback;
}

function timestamp() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

function makeOutName(base, action, ext) {
  const stem = safeName(base || '影音文件', '影音文件')
    .replace(/\.(mp4|mp3|mov|m4a|mkv|avi|wav|aac|flac|gif|webp)$/i, '')
    .slice(0, 40);
  return `${stem}-${action}-${timestamp()}.${ext}`;
}

function hasAudio(item) { return Boolean(item && item.probe && item.probe.audio); }
function hasVideo(item) { return Boolean(item && item.probe && item.probe.video); }
function totalDuration(items) { return items.reduce((s, it) => s + (Number(it.probe && it.probe.duration) || 0), 0); }

function fail(message) { throw new Error(message); }

function ensureItems(items, min, label) {
  if (!Array.isArray(items) || items.length < min) fail(`${label}至少需要 ${min} 个文件`);
  return items;
}

function normalizeVideoOptions(raw = {}) {
  return {
    resolution: raw.resolution || 'source',
    fps: raw.fps && raw.fps !== 'source' ? clamp(Number(raw.fps), 1, 60) : 0,
    crf: clamp(raw.crf == null ? 21 : raw.crf, 0, 51),
    preset: PRESETS.includes(raw.preset) ? raw.preset : 'veryfast',
    fit: raw.fit === 'crop' ? 'crop' : 'pad',
    videoBitrate: clamp(raw.videoBitrate || 0, 0, 80000),
    audioBitrate: clamp(raw.audioBitrate || 192, 32, 512),
    speed: raw.speed === 'reencode' ? 'reencode' : 'auto',
  };
}

function resolveSize(resolution, sourceVideo) {
  if (resolution && RESOLUTION_PRESETS[resolution]) return { ...RESOLUTION_PRESETS[resolution] };
  if (typeof resolution === 'string') {
    const m = resolution.match(/^(\d{2,5})\s*[x×]\s*(\d{2,5})$/i);
    if (m) return { width: even(m[1]), height: even(m[2]) };
  }
  if (sourceVideo && sourceVideo.width && sourceVideo.height) {
    return { width: even(sourceVideo.width), height: even(sourceVideo.height) };
  }
  return { width: 1280, height: 720 };
}

function targetFps(options, sourceVideo) {
  if (options.fps) return options.fps;
  if (sourceVideo && sourceVideo.fps) return clamp(Math.round(sourceVideo.fps), 1, 60);
  return 30;
}

function videoFilterChain({ width, height, fps, fit }) {
  const scale = fit === 'crop'
    ? `scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height}`
    : `scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=black`;
  const parts = [scale, 'setsar=1'];
  if (fps) parts.push(`fps=${fps}`);
  parts.push('format=yuv420p');
  return parts.join(',');
}

function videoEncoderArgs(options) {
  const args = ['-c:v', 'libx264', '-preset', options.preset, '-profile:v', 'high', '-pix_fmt', 'yuv420p'];
  if (options.videoBitrate > 0) {
    const k = Math.round(options.videoBitrate);
    args.push('-b:v', `${k}k`, '-maxrate', `${k}k`, '-bufsize', `${k * 2}k`);
  } else {
    args.push('-crf', String(Math.round(options.crf)));
  }
  return args;
}

function audioEncoderArgs(options, { codec = 'aac' } = {}) {
  if (codec === 'mp3') {
    return ['-c:a', 'libmp3lame', '-b:a', `${Math.round(options.audioBitrate)}k`, '-ar', '44100'];
  }
  return ['-c:a', 'aac', '-b:a', `${Math.round(options.audioBitrate)}k`, '-ar', '48000', '-ac', '2'];
}

function timeRange(params, sourceDuration) {
  const total = Number(sourceDuration) || 0;
  const start = clamp(params.start || 0, 0, Math.max(0, total));
  let end = params.end == null || params.end === '' ? total : clamp(params.end, 0, total);
  if (!total) end = Number(params.end) || 0;
  if (end <= start) fail('结束时间必须大于开始时间');
  return { start, end, duration: end - start };
}

function canFastConcat(items, options) {
  if (options.speed === 'reencode') return false;
  if (options.resolution !== 'source' || options.fps) return false;
  const sig = (item) => {
    const p = item.probe || {};
    const v = p.video;
    if (!v) return 'no-video';
    return [v.codec, v.width, v.height, Math.round(v.fps || 0), p.audio ? p.audio.codec : 'no-audio'].join('|');
  };
  const first = sig(items[0]);
  return first !== 'no-video' && items.every((item) => sig(item) === first);
}

function concatList(name, files) {
  return { name, content: files.map((f) => `file '${f}'`).join('\n') + '\n' };
}

/* ---------------- 视频拼接 ---------------- */

function buildVideoMerge(params, ctx) {
  const items = ensureItems(params.items, 2, '视频拼接');
  const options = normalizeVideoOptions(params.options);
  const firstVideo = items[0].probe && items[0].probe.video;
  const size = resolveSize(options.resolution, firstVideo);
  const fps = targetFps(options, firstVideo);
  const sumDuration = totalDuration(items);
  const outFile = `${ctx.outBase}.mp4`;
  const outName = makeOutName(params.nameBase || items[0].name, '拼接', 'mp4');
  const listFiles = [];

  if (canFastConcat(items, options)) {
    const listName = `${ctx.jobId}-concat.txt`;
    listFiles.push(concatList(listName, items.map((it) => it.fs)));
    return {
      outFile, outName, duration: sumDuration, mode: 'copy', listFiles,
      steps: [{
        label: `无损拼接 ${items.length} 个片段`,
        duration: sumDuration,
        args: ['-f', 'concat', '-safe', '0', '-i', listName, '-c', 'copy', '-movflags', '+faststart', outFile],
      }],
    };
  }

  const steps = [];
  const normalized = [];
  items.forEach((item, index) => {
    const file = `${ctx.jobId}-norm-${index}.mp4`;
    normalized.push(file);
    const withAudio = hasAudio(item);
    const args = ['-i', item.fs];
    if (!withAudio) args.push('-f', 'lavfi', '-i', 'anullsrc=channel_layout=stereo:sample_rate=48000');
    args.push('-map', '0:v:0', '-map', withAudio ? '0:a:0' : '1:a:0');
    args.push('-vf', videoFilterChain({ ...size, fps, fit: options.fit }), ...videoEncoderArgs(options), ...audioEncoderArgs(options));
    if (!withAudio) args.push('-shortest');
    args.push('-movflags', '+faststart', file);
    steps.push({ label: `统一格式 ${index + 1}/${items.length}`, duration: Number(item.probe.duration) || 1, args });
  });

  const listName = `${ctx.jobId}-concat.txt`;
  listFiles.push(concatList(listName, normalized));
  steps.push({
    label: `拼接 ${items.length} 个片段`,
    duration: sumDuration,
    args: ['-f', 'concat', '-safe', '0', '-i', listName, '-c', 'copy', '-movflags', '+faststart', outFile],
  });

  return { outFile, outName, duration: sumDuration, mode: 'reencode', steps, listFiles };
}

/* ---------------- 音频合并 ---------------- */

function buildAudioMerge(params, ctx) {
  const items = ensureItems(params.items, 2, '音频拼接');
  const raw = params.options || {};
  const bitrate = clamp(raw.audioBitrate || 192, 64, 320);
  const normalize = raw.normalize !== false;
  const sumDuration = totalDuration(items);
  const outFile = `${ctx.outBase}.mp3`;
  const outName = makeOutName(params.nameBase || items[0].name, '音频拼接', 'mp3');

  const filters = [];
  items.forEach((item, i) => {
    filters.push(`[${i}:a]aformat=sample_rates=44100:channel_layouts=stereo,asetpts=N/SR/TB[a${i}]`);
  });
  filters.push(`${items.map((_, i) => `[a${i}]`).join('')}concat=n=${items.length}:v=0:a=1[cat]`);
  filters.push(normalize ? '[cat]loudnorm=I=-16:TP=-1.5:LRA=11[out]' : '[cat]anull[out]');

  const args = [];
  items.forEach((item) => args.push('-i', item.fs));
  args.push('-filter_complex', filters.join(';'), '-map', '[out]', '-c:a', 'libmp3lame', '-b:a', `${bitrate}k`, '-ar', '44100', '-id3v2_version', '3', outFile);

  return {
    outFile, outName, duration: sumDuration,
    steps: [{ label: `合并 ${items.length} 段音频${normalize ? '（统一音量）' : ''}`, duration: sumDuration, args }],
  };
}

/* ---------------- 提取音频 ---------------- */

function buildExtractAudio(params, ctx) {
  const item = params.item;
  if (!item) fail('请选择要提取音频的视频');
  const options = normalizeVideoOptions(params.options);
  const range = timeRange(params, item.probe.duration);
  const outFile = `${ctx.outBase}.mp3`;
  const outName = makeOutName(params.nameBase || item.name, '音频', 'mp3');
  return {
    outFile, outName, duration: range.duration,
    steps: [{
      label: '提取音轨并编码 MP3',
      duration: range.duration,
      args: ['-ss', range.start.toFixed(3), '-t', range.duration.toFixed(3), '-i', item.fs, '-vn', '-map', '0:a:0?', ...audioEncoderArgs(options, { codec: 'mp3' }), outFile],
    }],
  };
}

/* ---------------- 视频配乐 ---------------- */

function buildMux(params, ctx) {
  const video = params.video;
  const music = params.audio;
  if (!video || !hasVideo(video)) fail('请选择一个视频文件');
  if (!music || !hasAudio(music)) fail('请选择一段音乐文件');
  const raw = params.options || {};
  const mode = raw.mode === 'replace' ? 'replace' : 'mix';
  const options = normalizeVideoOptions(raw);
  const musicVolume = clamp(raw.musicVolume == null ? 0.6 : raw.musicVolume, 0, 1.5);
  const originalVolume = clamp(raw.originalVolume == null ? 1 : raw.originalVolume, 0, 1.5);
  const loop = raw.loop !== false;
  const reencodeVideo = options.resolution !== 'source' || Boolean(options.fps);

  const outFile = `${ctx.outBase}.mp4`;
  const outName = makeOutName(params.nameBase || video.name, '配乐', 'mp4');
  const duration = Number(video.probe.duration) || 0;

  const args = ['-i', video.fs];
  if (loop) args.push('-stream_loop', '-1');
  args.push('-i', music.fs);

  const filters = [];
  if (mode === 'mix' && hasAudio(video)) {
    filters.push(`[0:a]volume=${originalVolume},aresample=48000,asetpts=N/SR/TB[a0]`);
    filters.push(`[1:a]volume=${musicVolume},aresample=48000,asetpts=N/SR/TB[a1]`);
    filters.push('[a0][a1]amix=inputs=2:duration=first:normalize=0[aout]');
    args.push('-map', '0:v:0', '-map', '[aout]');
  } else {
    filters.push(`[1:a]volume=${musicVolume},aresample=48000,aformat=channel_layouts=stereo[aout]`);
    args.push('-map', '0:v:0', '-map', '[aout]');
  }

  if (reencodeVideo) {
    const size = resolveSize(options.resolution, video.probe.video);
    const fps = targetFps(options, video.probe.video);
    args.push('-vf', videoFilterChain({ ...size, fps, fit: options.fit }), ...videoEncoderArgs(options));
  } else {
    args.push('-c:v', 'copy');
  }

  args.push('-filter_complex', filters.join(';'), ...audioEncoderArgs(options), '-shortest', '-movflags', '+faststart', outFile);

  return {
    outFile, outName, duration,
    steps: [{ label: mode === 'replace' ? '替换视频音轨' : '混合背景音乐', duration, args }],
  };
}

/* ---------------- 片段裁剪 ---------------- */

function buildTrim(params, ctx) {
  const item = params.item;
  if (!item) fail('请选择要裁剪的素材');
  const output = params.output === 'mp3' ? 'mp3' : 'mp4';
  const range = timeRange(params, item.probe.duration);
  const options = normalizeVideoOptions(params.options);

  if (output === 'mp3') {
    const outFile = `${ctx.outBase}.mp3`;
    const outName = makeOutName(params.nameBase || item.name, '裁剪', 'mp3');
    return {
      outFile, outName, duration: range.duration,
      steps: [{
        label: '裁剪音频',
        duration: range.duration,
        args: ['-ss', range.start.toFixed(3), '-t', range.duration.toFixed(3), '-i', item.fs, '-vn', '-map', '0:a:0?', ...audioEncoderArgs(options, { codec: 'mp3' }), outFile],
      }],
    };
  }

  if (!hasVideo(item)) fail('该素材没有视频画面，请选择导出 MP3');
  const outFile = `${ctx.outBase}.mp4`;
  const outName = makeOutName(params.nameBase || item.name, '裁剪', 'mp4');
  const size = resolveSize(options.resolution, item.probe.video);
  const fps = targetFps(options, item.probe.video);
  const fastCopy = params.fastCopy === true && options.resolution === 'source' && !options.fps;

  let args;
  if (fastCopy) {
    args = ['-ss', range.start.toFixed(3), '-t', range.duration.toFixed(3), '-i', item.fs, '-c', 'copy', '-avoid_negative_ts', 'make_zero', '-movflags', '+faststart', outFile];
  } else {
    args = ['-ss', range.start.toFixed(3), '-t', range.duration.toFixed(3), '-i', item.fs];
    if (!hasAudio(item)) args.push('-f', 'lavfi', '-i', 'anullsrc=channel_layout=stereo:sample_rate=48000');
    args.push('-map', '0:v:0', '-map', hasAudio(item) ? '0:a:0' : '1:a:0');
    args.push('-vf', videoFilterChain({ ...size, fps, fit: options.fit }), ...videoEncoderArgs(options), ...audioEncoderArgs(options));
    if (!hasAudio(item)) args.push('-shortest');
    args.push('-movflags', '+faststart', outFile);
  }

  return {
    outFile, outName, duration: range.duration,
    steps: [{ label: fastCopy ? '快速裁剪（关键帧对齐）' : '精确裁剪', duration: range.duration, args }],
  };
}

/* ---------------- 格式转换 ---------------- */

function buildConvert(params, ctx) {
  const item = params.item;
  if (!item) fail('请选择要导出的素材');
  const format = params.format === 'mp3' ? 'mp3' : 'mp4';
  const options = normalizeVideoOptions(params.options);
  const sourceDuration = Number(item.probe.duration) || 0;

  if (format === 'mp3') {
    const range = timeRange(params, sourceDuration);
    const outFile = `${ctx.outBase}.mp3`;
    const outName = makeOutName(params.nameBase || item.name, '音频', 'mp3');
    return {
      outFile, outName, duration: range.duration,
      steps: [{
        label: '导出 MP3',
        duration: range.duration,
        args: ['-ss', range.start.toFixed(3), '-t', range.duration.toFixed(3), '-i', item.fs, '-vn', '-map', '0:a:0?', ...audioEncoderArgs(options, { codec: 'mp3' }), outFile],
      }],
    };
  }

  const size = resolveSize(options.resolution, item.probe.video);
  const outFile = `${ctx.outBase}.mp4`;
  const outName = makeOutName(params.nameBase || item.name, '视频', 'mp4');

  if (!hasVideo(item)) {
    const fps = options.fps || 30;
    return {
      outFile, outName, duration: sourceDuration,
      steps: [{
        label: '音频转视频（纯色底）',
        duration: sourceDuration,
        args: [
          '-f', 'lavfi', '-i', `color=c=0x0d1417:s=${size.width}x${size.height}:r=${fps}`,
          '-i', item.fs, '-map', '0:v:0', '-map', '1:a:0',
          ...videoEncoderArgs(options), ...audioEncoderArgs(options), '-shortest', '-movflags', '+faststart', outFile,
        ],
      }],
    };
  }

  const fps = targetFps(options, item.probe.video);
  const args = ['-i', item.fs];
  if (!hasAudio(item)) args.push('-f', 'lavfi', '-i', 'anullsrc=channel_layout=stereo:sample_rate=48000');
  args.push('-map', '0:v:0', '-map', hasAudio(item) ? '0:a:0' : '1:a:0');
  args.push('-vf', videoFilterChain({ ...size, fps, fit: options.fit }), ...videoEncoderArgs(options), ...audioEncoderArgs(options));
  if (!hasAudio(item)) args.push('-shortest');
  args.push('-movflags', '+faststart', outFile);

  return {
    outFile, outName, duration: sourceDuration,
    steps: [{ label: '重新编码导出 MP4', duration: sourceDuration, args }],
  };
}

/* ---------------- 视频去水印 ---------------- */

function normalizeBox(raw, width, height) {
  if (!raw) return null;
  const nums = [raw.x, raw.y, raw.w, raw.h].map((v) => Number(v));
  if (nums.some((v) => !Number.isFinite(v))) return null;
  let [x, y, w, h] = nums.map((v) => Math.round(v));
  x = clamp(x, 0, width - 2);
  y = clamp(y, 0, height - 2);
  w = clamp(w, 1, width - x);
  h = clamp(h, 1, height - y);
  if (w < 4 || h < 4) return null;
  return { x, y, w, h };
}

function sanitizeColor(raw) {
  const text = String(raw || '').trim().replace(/^#/, '');
  return /^[0-9a-fA-F]{6}$/.test(text) ? `0x${text.toUpperCase()}` : '0x000000';
}

function cropRectFor(box, width, height) {
  const candidates = [
    { side: 'bottom', loss: height - box.y, rect: { x: 0, y: 0, w: width, h: box.y } },
    { side: 'right', loss: width - box.x, rect: { x: 0, y: 0, w: box.x, h: height } },
    { side: 'top', loss: box.y + box.h, rect: { x: 0, y: box.y + box.h, w: width, h: height - (box.y + box.h) } },
    { side: 'left', loss: box.x + box.w, rect: { x: box.x + box.w, y: 0, w: width - (box.x + box.w), h: height } },
  ];
  const usable = candidates.filter((item) => item.rect.w >= 32 && item.rect.h >= 32);
  const pool = usable.length ? usable : candidates;
  return pool.reduce((best, item) => (item.loss < best.loss ? item : best), pool[0]);
}

function buildDewatermark(params, ctx) {
  const item = params.item;
  if (!item) fail('请选择要去水印的视频、动态照片或动图');
  const video = item.probe && item.probe.video;
  if (!video || !video.width || !video.height) fail('无法读取视频尺寸，请确认文件是有效的 MP4 / MOV / 动态照片 / GIF');

  const width = video.width;
  const height = video.height;
  const box = normalizeBox(params.box, width, height);
  if (!box) fail('请先在预览上框选水印区域');

  const isMotion = Boolean(item.motion);
  const isAnimated = Boolean(item.animated);
  const isVideo = !isMotion && !isAnimated;
  const mode = WATERMARK_MODES[params.mode] ? params.mode : 'color';
  const motionRepack = params.format === 'motion' && isMotion;
  const format = motionRepack || isVideo || params.format === 'mp4' ? 'mp4' : 'gif';
  const fps = clamp(params.fps || video.fps || (isVideo ? 30 : 10), 1, 60);
  const sourceDuration = Number(item.probe.duration) || 0;
  const outFile = `${ctx.outBase}.${motionRepack ? 'mp4' : format}`;
  const outName = makeOutName(params.nameBase || item.name, '去水印', motionRepack ? (item.motion.kind === 'android' ? 'jpg' : 'livp') : format);

  let cropInfo = null;
  if (mode === 'crop') {
    cropInfo = cropRectFor(box, width, height);
    if (cropInfo.rect.w < 32 || cropInfo.rect.h < 32) fail('框选区域过大，裁切后画面太小，请缩小选区或改用遮盖');
  }

  const graphParts = [];
  if (mode === 'crop') {
    graphParts.push(`[0:v]crop=${cropInfo.rect.w}:${cropInfo.rect.h}:${cropInfo.rect.x}:${cropInfo.rect.y}[src]`);
  } else if (mode === 'delogo') {
    const dx = clamp(box.x, 1, width - 2);
    const dy = clamp(box.y, 1, height - 2);
    const dw = Math.max(1, Math.min(box.w, width - dx - 1));
    const dh = Math.max(1, Math.min(box.h, height - dy - 1));
    graphParts.push(`[0:v]delogo=x=${dx}:y=${dy}:w=${dw}:h=${dh}[src]`);
  } else if (mode === 'color') {
    graphParts.push(`[0:v]drawbox=x=${box.x}:y=${box.y}:w=${box.w}:h=${box.h}:color=${sanitizeColor(params.color)}@1:t=fill[src]`);
  } else {
    const patch = mode === 'blur'
      ? `boxblur=${Math.max(2, Math.round(Math.min(box.w, box.h) / 8))}:2`
      : `scale=${Math.max(2, Math.round(box.w / 10))}:${Math.max(2, Math.round(box.h / 10))}:flags=neighbor,scale=${box.w}:${box.h}:flags=neighbor`;
    graphParts.push('[0:v]split=2[wmbase][wmpatch]');
    graphParts.push(`[wmpatch]crop=${box.w}:${box.h}:${box.x}:${box.y},${patch}[wmpatched]`);
    graphParts.push(`[wmbase][wmpatched]overlay=${box.x}:${box.y}[src]`);
  }

  const baseWidth = mode === 'crop' ? cropInfo.rect.w : width;
  const targetWidth = clamp(params.width || 0, 0, 4096);
  const post = [];
  if (targetWidth > 0 && targetWidth !== baseWidth) {
    post.push(`scale=${format === 'mp4' ? even(targetWidth) : targetWidth}:-${format === 'mp4' ? 2 : 1}:flags=lanczos`);
  }
  post.push(`fps=${fps}`);
  graphParts.push(`[src]${post.join(',')}[v]`);
  if (format === 'gif') {
    graphParts.push('[v]split[s0][s1];[s0]palettegen=max_colors=256:stats_mode=diff[p];[s1][p]paletteuse=dither=sierra2_4a[gout]');
  }

  const args = ['-i', item.fs, '-filter_complex', graphParts.join(';'), '-map', format === 'gif' ? '[gout]' : '[v]'];
  if (format === 'gif') {
    args.push('-loop', '0');
  } else {
    args.push('-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '20', '-preset', 'veryfast', '-movflags', '+faststart');
    if (isVideo && hasAudio(item)) {
      args.push('-map', '0:a:0?', '-c:a', 'aac', '-b:a', '128k');
    } else {
      args.push('-an');
    }
  }
  args.push(outFile);

  const detail = mode === 'crop'
    ? `裁掉${cropInfo.side === 'bottom' ? '底部' : cropInfo.side === 'top' ? '顶部' : cropInfo.side === 'left' ? '左侧' : '右侧'}`
    : WATERMARK_MODES[mode];

  return {
    outFile, outName, duration: sourceDuration,
    repack: motionRepack ? { assetId: item.id, kind: item.motion.kind } : null,
    steps: [{ label: `${isVideo ? '视频' : isMotion ? '动态照片' : '动图'}去水印 · ${detail}`, duration: sourceDuration || 1, args }],
  };
}

const BUILDERS = {
  'merge-video': buildVideoMerge,
  'merge-audio': buildAudioMerge,
  'extract-audio': buildExtractAudio,
  mux: buildMux,
  trim: buildTrim,
  convert: buildConvert,
  dewatermark: buildDewatermark,
};

export function buildPlan(type, params, ctx) {
  const builder = BUILDERS[type];
  if (!builder) fail(`未知的任务类型：${type}`);
  const plan = builder(params, ctx);
  const total = plan.steps.reduce((sum, step) => sum + (Number(step.duration) || 1), 0) || 1;
  plan.steps = plan.steps.map((step) => ({ ...step, weight: (Number(step.duration) || 1) / total }));
  plan.totalDuration = plan.duration;
  plan.listFiles = plan.listFiles || [];
  return plan;
}

export { normalizeBox, cropRectFor, WATERMARK_MODES };