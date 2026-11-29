// 浏览器端媒体探测：借用 ffmpeg -i 的日志解析
import { runCapture, writeFile, deleteFile } from './ffmpeg.js';

function parseTimecode(text) {
  const raw = String(text || '').trim();
  if (!raw) return 0;
  const parts = raw.split(':').map(Number);
  if (parts.some((n) => Number.isNaN(n))) return 0;
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  return parts[0] || 0;
}

export function parseProbeText(text) {
  const info = { duration: 0, size: 0, bitrate: 0, format: '', video: null, audio: null };
  const all = String(text || '');

  const dur = all.match(/Duration:\s*(\d+:\d+:\d+(?:\.\d+)?)/);
  if (dur) info.duration = parseTimecode(dur[1]);

  const fmt = all.match(/Input #0,\s*(.+?),\s*from/);
  if (fmt) info.format = fmt[1].trim();

  const br = all.match(/bitrate:\s*(\d+)\s*kb\/s/);
  if (br) info.bitrate = Number(br[1]);

  const videoLine = all.split(/\r?\n/).find((line) => /Stream #\d+:\d+.*: Video:/.test(line));
  if (videoLine) {
    const codec = (videoLine.match(/Video:\s*([^\s,(]+)/) || [])[1] || 'unknown';
    const size = videoLine.match(/(?:^|[\s,])(\d{2,5})x(\d{2,5})(?:[\s,\[]|$)/);
    const fps = videoLine.match(/(\d+(?:\.\d+)?)\s*fps/);
    info.video = {
      codec,
      width: size ? Number(size[1]) : 0,
      height: size ? Number(size[2]) : 0,
      fps: fps ? Number(fps[1]) : 0,
      pixFmt: '',
      tenBit: /10bit|10 bit|Main 10/i.test(videoLine),
    };
  }

  const audioLine = all.split(/\r?\n/).find((line) => /Stream #\d+:\d+.*: Audio:/.test(line));
  if (audioLine) {
    const codec = (audioLine.match(/Audio:\s*([^\s,(]+)/) || [])[1] || 'unknown';
    const rate = audioLine.match(/(\d+)\s*Hz/);
    const ch = audioLine.match(/stereo|mono|5\.1|7\.1/i);
    info.audio = {
      codec,
      sampleRate: rate ? Number(rate[1]) : 0,
      channels: ch ? ch[0].toLowerCase() : '',
    };
  }

  return info;
}

let probeSeq = 0;

export async function probeBytes(bytes, ext) {
  const cleanExt = String(ext || 'bin').replace(/^\./, '') || 'bin';
  probeSeq += 1;
  const name = `probe_${Date.now()}_${probeSeq}.${cleanExt}`;
  await writeFile(name, bytes);
  try {
    const { logs } = await runCapture(['-hide_banner', '-i', name]);
    const text = logs.join('\n');
    if (!/Stream #|Duration:/.test(text)) {
      throw new Error(`无法识别该媒体文件：${logs.slice(-2).join(' ').trim() || '未知错误'}`);
    }
    return parseProbeText(text);
  } finally {
    await deleteFile(name);
  }
}

export { parseTimecode };