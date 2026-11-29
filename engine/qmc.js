// 浏览器端 QMC / MFLAC / MGG 解密（依赖 vendor/qmcwasm.js 暴露的 window.QmcCryptoModule）
const ENCRYPTED_EXT_MAP = {
  '.qmc0': 'mp3', '.qmc2': 'ogg', '.qmc3': 'mp3', '.qmc4': 'm4a', '.qmc6': 'm4a', '.qmc8': 'm4a',
  '.qmcflac': 'flac', '.qmcogg': 'ogg', '.mflac': 'flac', '.mflac0': 'flac',
  '.mgg': 'ogg', '.mgg0': 'ogg', '.mgg1': 'ogg', '.mgg3': 'ogg', '.tkm': 'm4a',
  '.bkcmp3': 'mp3', '.bkcflac': 'flac',
};

const MAX_ENCRYPTED_BYTES = 512 * 1024 * 1024;
const TAIL_BYTES = 0x4000;

const STATIC_CIPHER_BOX = new Uint8Array([
  0x77, 0x48, 0x32, 0x73, 0xDE, 0xF2, 0xC0, 0xC8, 0x95, 0xEC, 0x30, 0xB2, 0x51, 0xC3, 0xE1, 0xA0,
  0x9E, 0xE6, 0x9D, 0xCF, 0xFA, 0x7F, 0x14, 0xD1, 0xCE, 0xB8, 0xDC, 0xC3, 0x4A, 0x67, 0x93, 0xD6,
  0x28, 0xC2, 0x91, 0x70, 0xCA, 0x8D, 0xA2, 0xA4, 0xF0, 0x08, 0x61, 0x90, 0x7E, 0x6F, 0xA2, 0xE0,
  0xEB, 0xAE, 0x3E, 0xB6, 0x67, 0xC7, 0x92, 0xF4, 0x91, 0xB5, 0xF6, 0x6C, 0x5E, 0x84, 0x40, 0xF7,
  0xF3, 0x1B, 0x02, 0x7F, 0xD5, 0xAB, 0x41, 0x89, 0x28, 0xF4, 0x25, 0xCC, 0x52, 0x11, 0xAD, 0x43,
  0x68, 0xA6, 0x41, 0x8B, 0x84, 0xB5, 0xFF, 0x2C, 0x92, 0x4A, 0x26, 0xD8, 0x47, 0x6A, 0x7C, 0x95,
  0x61, 0xCC, 0xE6, 0xCB, 0xBB, 0x3F, 0x47, 0x58, 0x89, 0x75, 0xC3, 0x75, 0xA1, 0xD9, 0xAF, 0xCC,
  0x08, 0x73, 0x17, 0xDC, 0xAA, 0x9A, 0xA2, 0x16, 0x41, 0xD8, 0xA2, 0x06, 0xC6, 0x8B, 0xFC, 0x66,
  0x34, 0x9F, 0xCF, 0x18, 0x23, 0xA0, 0x0A, 0x74, 0xE7, 0x2B, 0x27, 0x70, 0x92, 0xE9, 0xAF, 0x37,
  0xE6, 0x8C, 0xA7, 0xBC, 0x62, 0x65, 0x9C, 0xC2, 0x08, 0xC9, 0x88, 0xB3, 0xF3, 0x43, 0xAC, 0x74,
  0x2C, 0x0F, 0xD4, 0xAF, 0xA1, 0xC3, 0x01, 0x64, 0x95, 0x4E, 0x48, 0x9F, 0xF4, 0x35, 0x78, 0x95,
  0x7A, 0x39, 0xD6, 0x6A, 0xA0, 0x6D, 0x40, 0xE8, 0x4F, 0xA8, 0xEF, 0x11, 0x1D, 0xF3, 0x1B, 0x3F,
  0x3F, 0x07, 0xDD, 0x6F, 0x5B, 0x19, 0x30, 0x19, 0xFB, 0xEF, 0x0E, 0x37, 0xF0, 0x0E, 0xCD, 0x16,
  0x49, 0xFE, 0x53, 0x47, 0x13, 0x1A, 0xBD, 0xA4, 0xF1, 0x40, 0x19, 0x60, 0x0E, 0xED, 0x68, 0x09,
  0x06, 0x5F, 0x4D, 0xCF, 0x3D, 0x1A, 0xFE, 0x20, 0x77, 0xE4, 0xD9, 0xDA, 0xF9, 0xA4, 0x2B, 0x76,
  0x1C, 0x71, 0xDB, 0x00, 0xBC, 0xFD, 0x0C, 0x6C, 0xA5, 0x47, 0xF7, 0xF6, 0x00, 0x79, 0x4A, 0x11,
]);

let modulePromise = null;
let queue = Promise.resolve();

export function isEncryptedExt(ext) {
  return Object.prototype.hasOwnProperty.call(ENCRYPTED_EXT_MAP, String(ext || '').toLowerCase());
}

export function expectedExt(ext) {
  return ENCRYPTED_EXT_MAP[String(ext || '').toLowerCase()] || '';
}

function getModule() {
  if (!modulePromise) {
    if (typeof window.QmcCryptoModule !== 'function') {
      modulePromise = Promise.reject(new Error('缺少 QQ 音乐解密模块（vendor/qmcwasm.js）'));
    } else {
      modulePromise = Promise.resolve(window.QmcCryptoModule());
    }
  }
  return modulePromise;
}

function serialized(fn) {
  const run = queue.then(() => getModule().then(fn)).catch((err) => {
    modulePromise = null;
    throw err;
  });
  queue = run.catch(() => {});
  return run;
}

function sniffExt(bytes) {
  if (!bytes || bytes.length < 12) return null;
  const head = bytes.subarray(0, 12);
  const text = (start, end) => String.fromCharCode(...head.subarray(start, end));
  if (text(0, 3) === 'ID3') return 'mp3';
  if (head[0] === 0xff && (head[1] & 0xe0) === 0xe0) return 'mp3';
  if (text(0, 4) === 'fLaC') return 'flac';
  if (text(0, 4) === 'OggS') return 'ogg';
  if (text(4, 8) === 'ftyp') return 'm4a';
  if (text(0, 4) === 'RIFF') return 'wav';
  return null;
}

function decryptStatic(bytes) {
  const out = new Uint8Array(bytes.length);
  for (let i = 0; i < bytes.length; i += 1) {
    let o = i;
    if (o > 0x7fff) o %= 0x7fff;
    out[i] = bytes[i] ^ STATIC_CIPHER_BOX[(o * o + 27) & 0xff];
  }
  return out;
}

function footerKind(bytes) {
  if (!bytes || bytes.length < 8) return 'unknown';
  const tail = String.fromCharCode(...bytes.subarray(bytes.length - 8));
  if (tail === 'musicex\u0000') return 'musicex';
  if (tail.endsWith('STag')) return 'STag';
  if (tail.endsWith('QTag')) return 'QTag';
  return 'legacy';
}

export function decryptBuffer(buffer, ext) {
  const suffix = String(ext || '').toLowerCase();
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);

  if (!bytes.length) return Promise.reject(new Error('文件内容为空'));
  if (bytes.length > MAX_ENCRYPTED_BYTES) return Promise.reject(new Error('加密文件超过 512MB，浏览器版暂不支持'));

  const footer = footerKind(bytes);
  if (footer === 'musicex') {
    return Promise.reject(new Error('检测到 QQ 音乐 2026 新版 musicex 加密：密钥不在文件里，无法离线解密，请改用 PC 客户端 19.51 及更早版本或简洁版重新下载'));
  }
  if (footer === 'STag') {
    return Promise.reject(new Error('该文件的密钥未写入文件（STag），需要从 QQ 音乐客户端提取密钥后才能解密'));
  }

  return serialized((m) => {
    const tail = bytes.subarray(Math.max(0, bytes.length - TAIL_BYTES));
    let tailPtr = 0;
    let dataPtr = 0;
    try {
      tailPtr = m._malloc(tail.length);
      m.HEAPU8.set(tail, tailPtr);
      const pre = m.preDec(tailPtr, tail.length, suffix);
      m._free(tailPtr);
      tailPtr = 0;
      if (pre < 0) throw new Error((m.getErr && m.getErr()) || `无法识别该加密文件（错误码 ${pre}）`);

      const tailSize = Math.min(pre, bytes.length);
      const audio = bytes.subarray(0, bytes.length - tailSize);
      dataPtr = m._malloc(audio.length);
      m.HEAPU8.set(audio, dataPtr);
      const code = m.decBlob(dataPtr, audio.length, 0);
      if (code < 0) throw new Error((m.getErr && m.getErr()) || `解密失败（错误码 ${code}）`);

      let out = m.HEAPU8.slice(dataPtr, dataPtr + audio.length);
      let detected = sniffExt(out);
      if (!detected) {
        const alt = decryptStatic(audio);
        const altExt = sniffExt(alt);
        if (altExt) { out = alt; detected = altExt; }
      }
      if (!detected) throw new Error('解密后未能识别出有效音频格式，文件可能已损坏或加密版本暂不支持');
      return { bytes: out, ext: detected, songId: (m.getSongId && m.getSongId()) || '' };
    } finally {
      if (tailPtr) { try { m._free(tailPtr); } catch (_) { /* ignore */ } }
      if (dataPtr) { try { m._free(dataPtr); } catch (_) { /* ignore */ } }
    }
  });
}

export { ENCRYPTED_EXT_MAP };