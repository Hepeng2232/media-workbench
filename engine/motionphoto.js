// 手机动态照片解析与重打包（纯 JS，Node 与浏览器通用）
// 支持：安卓 Motion Photo（.jpg 内嵌 MP4）、iPhone Live Photo（.livp zip / .mov）

const u32be = (b, o) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
const u32le = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
const u16le = (b, o) => b[o] | (b[o + 1] << 8);

const latin1 = (bytes) => {
  let out = '';
  const chunk = 8192;
  for (let i = 0; i < bytes.length; i += chunk) {
    out += String.fromCharCode(...bytes.subarray(i, Math.min(bytes.length, i + chunk)));
  }
  return out;
};

function hasMp4Signature(bytes, offset) {
  return offset + 8 <= bytes.length
    && bytes[offset + 4] === 0x66 && bytes[offset + 5] === 0x74
    && bytes[offset + 6] === 0x79 && bytes[offset + 7] === 0x70;
}

/** 在 JPEG 尾部寻找内嵌 MP4 的起点 */
export function findEmbeddedMp4(bytes) {
  if (!bytes || bytes.length < 16) return -1;
  for (let i = bytes.length - 8; i >= 2; i -= 1) {
    if (hasMp4Signature(bytes, i)) {
      const size = u32be(bytes, i);
      if (size >= 8 && size <= 64) return i;
    }
  }
  return -1;
}

/** 更新 Motion Photo XMP 中记录的媒体长度（若存在） */
function patchXmpLengths(stillBytes, videoLength) {
  const text = latin1(stillBytes);
  if (!/Item:Length=|MotionPhoto/.test(text)) return stillBytes;
  let index = 0;
  const patched = text.replace(/Item:Length="(\d+)"/g, (match, value) => {
    index += 1;
    // 第一项通常是静态图，第二项是视频
    const next = index === 1 ? stillBytes.length : videoLength;
    return `Item:Length="${next}"`;
  });
  if (patched.length !== text.length) {
    // 长度变化会破坏 JPEG 内部偏移，保守起见不修改
    return stillBytes;
  }
  return new TextEncoder().encode(patched);
}

export function repackAndroid(stillBytes, videoBytes) {
  const still = patchXmpLengths(stillBytes, videoBytes.length);
  const out = new Uint8Array(still.length + videoBytes.length);
  out.set(still, 0);
  out.set(videoBytes, still.length);
  return out;
}

/* ---------------- ZIP（.livp） ---------------- */

async function inflateRaw(bytes) {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('当前环境不支持解压该 Live Photo 压缩包，请直接导入 .mov 视频');
  }
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  const buffer = await new Response(stream).arrayBuffer();
  return new Uint8Array(buffer);
}

export async function unzip(bytes) {
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65558); i -= 1) {
    if (u32le(bytes, i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('不是有效的 Live Photo 压缩包');

  const count = u16le(bytes, eocd + 10);
  let offset = u32le(bytes, eocd + 16);
  const entries = [];

  for (let n = 0; n < count; n += 1) {
    if (u32le(bytes, offset) !== 0x02014b50) break;
    const method = u16le(bytes, offset + 10);
    const compressed = u32le(bytes, offset + 20);
    const nameLen = u16le(bytes, offset + 28);
    const extraLen = u16le(bytes, offset + 30);
    const commentLen = u16le(bytes, offset + 32);
    const local = u32le(bytes, offset + 42);
    const name = new TextDecoder().decode(bytes.subarray(offset + 46, offset + 46 + nameLen));

    const localNameLen = u16le(bytes, local + 26);
    const localExtraLen = u16le(bytes, local + 28);
    const dataStart = local + 30 + localNameLen + localExtraLen;
    const raw = bytes.subarray(dataStart, dataStart + compressed);
    let data;
    if (method === 0) data = raw.slice();
    else if (method === 8) data = await inflateRaw(raw);
    else throw new Error(`暂不支持的压缩方式：${method}`);

    entries.push({ name, data, method: 0 });
    offset += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** 以 stored 方式打包 zip（.livp 重打包用） */
export function zipStore(entries) {
  const parts = [];
  const central = [];
  let offset = 0;
  const encoder = new TextEncoder();

  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.name);
    const data = entry.data;
    const crc = crc32(data);
    const local = new Uint8Array(30 + nameBytes.length);
    const dv = new DataView(local.buffer);
    dv.setUint32(0, 0x04034b50, true);
    dv.setUint16(4, 20, true);
    dv.setUint16(6, 0, true);
    dv.setUint16(8, 0, true);
    dv.setUint32(14, crc, true);
    dv.setUint32(18, data.length, true);
    dv.setUint32(22, data.length, true);
    dv.setUint16(26, nameBytes.length, true);
    dv.setUint16(28, 0, true);
    local.set(nameBytes, 30);
    parts.push(local, data);

    const header = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(header.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(10, 0, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(42, offset, true);
    header.set(nameBytes, 46);
    central.push(header);
    offset += local.length + data.length;
  }

  const centralSize = central.reduce((s, c) => s + c.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);

  const total = offset + centralSize + eocd.length;
  const out = new Uint8Array(total);
  let cursor = 0;
  for (const part of [...parts, ...central, eocd]) {
    out.set(part, cursor);
    cursor += part.length;
  }
  return out;
}

/* ---------------- 入口 ---------------- */

/**
 * 解析动态照片，返回 { kind, video, videoExt, still?, stillName?, container? }
 * kind: android | livephoto | none
 */
export async function parseMotionPhoto(bytes, ext, filename = '') {
  const suffix = String(ext || '').toLowerCase();

  if (suffix === '.livp' || (bytes[0] === 0x50 && bytes[1] === 0x4b)) {
    const entries = await unzip(bytes);
    const videoEntry = entries.find((e) => /\.(mov|mp4)$/i.test(e.name));
    if (!videoEntry) return { kind: 'none' };
    const stillEntry = entries.find((e) => /\.(heic|heif|jpg|jpeg)$/i.test(e.name));
    return {
      kind: 'livephoto',
      video: videoEntry.data,
      videoExt: videoEntry.name.toLowerCase().endsWith('.mov') ? 'mov' : 'mp4',
      still: stillEntry ? stillEntry.data : null,
      stillName: stillEntry ? stillEntry.name : null,
      videoName: videoEntry.name,
      entries,
    };
  }

  if (suffix === '.jpg' || suffix === '.jpeg' || (bytes[0] === 0xff && bytes[1] === 0xd8)) {
    const offset = findEmbeddedMp4(bytes);
    if (offset < 0) return { kind: 'none' };
    return {
      kind: 'android',
      video: bytes.subarray(offset),
      videoExt: 'mp4',
      still: bytes.subarray(0, offset),
      stillName: filename || 'photo.jpg',
    };
  }

  return { kind: 'none' };
}

/** 重打包：安卓 .jpg / Live Photo .livp */
export function repackMotion(parsed, processedVideo, videoExt = 'mp4') {
  if (parsed.kind === 'android') {
    return { bytes: repackAndroid(parsed.still, processedVideo), ext: 'jpg', mime: 'image/jpeg' };
  }
  if (parsed.kind === 'livephoto') {
    const entries = (parsed.entries || []).map((entry) => {
      if (parsed.videoName && entry.name === parsed.videoName) {
        const name = entry.name.replace(/\.[^.]+$/, `.${videoExt}`);
        return { name, data: processedVideo };
      }
      return { name: entry.name, data: entry.data };
    });
    if (!parsed.videoName) entries.push({ name: `video.${videoExt}`, data: processedVideo });
    return { bytes: zipStore(entries), ext: 'livp', mime: 'application/octet-stream' };
  }
  throw new Error('该素材不支持重打包为动态照片');
}