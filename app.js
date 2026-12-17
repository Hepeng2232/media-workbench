'use strict';

import * as localApi from './engine/index.js?v=9';

/* ============ 基础工具 ============ */
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const state = {
  assets: [],
  outputs: [],
  selection: {
    'merge-video': [],
    'merge-audio': [],
    'extract-audio': [],
    trim: [],
    convert: [],
    dewatermark: [],
  },
  slots: { video: null, audio: null },
  activeTab: 'merge-video',
};

const wmState = { assetId: null, box: null };

const KIND_LABEL = { video: '视频', audio: '音频' };
const ACCEPT = /\.(mp4|m4v|mov|mp3|m4a|aac|wav|flac|gif|jpe?g|livp|qmc[0-9]?|qmcflac|qmcogg|mflac0?|mgg[0-9]?|tkm|bkcmp3|bkcflac)$/i;

function escapeHtml(text) {
  return String(text == null ? '' : text)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function fmtSize(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

function fmtDuration(seconds) {
  const total = Math.max(0, Math.round(Number(seconds) || 0));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function fmtClock(seconds) {
  const total = Math.max(0, Number(seconds) || 0);
  if (total >= 3600) return fmtDuration(total);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${s.toFixed(1).padStart(4, '0')}`;
}

function assetById(id) {
  return state.assets.find((a) => a.id === id) || null;
}

function toast(message, type = '') {
  const node = document.createElement('div');
  node.className = `toast ${type}`;
  node.textContent = message;
  $('#toasts').appendChild(node);
  setTimeout(() => {
    node.style.transition = 'opacity .25s ease, transform .25s ease';
    node.style.opacity = '0';
    node.style.transform = 'translateY(6px)';
    setTimeout(() => node.remove(), 260);
  }, 3600);
}

async function api(path, options = {}) {
  const data = await localApi.request(path, options);
  if (!data || data.ok === false) {
    throw new Error((data && data.error) || '请求失败');
  }
  return data;
}

function postJson(path, payload) {
  return api(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

function assetMeta(asset) {
  const bits = [asset.durationText || '0:00'];
  if (asset.kind === 'video') bits.push(asset.resolution || '视频');
  if (asset.animated) bits.push('GIF 动图');
  if (asset.motion) bits.push(asset.motion.kind === 'android' ? '安卓动态照片' : 'Live Photo');
  if (asset.probe && asset.probe.audio) bits.push(asset.probe.audio.codec.toUpperCase());
  if (asset.encrypted) bits.push(`QQ音乐 ${asset.sourceExt} → ${String(asset.ext).replace('.', '').toUpperCase()}`);
  bits.push(fmtSize(asset.size));
  return bits.join(' · ');
}

/* ============ 输出设置模板 ============ */
function settingsHTML(kind) {
  const speedRow = kind === 'merge-video' ? `
      <label class="field">
        <span>拼接方式</span>
        <select name="speed">
          <option value="auto" selected>智能（参数一致时无损拼接）</option>
          <option value="reencode">全部重新编码（更规整）</option>
        </select>
      </label>` : '';

  return `
  <div class="setting-group">
    <h3>输出画面与音质</h3>
    <div class="grid">
      <label class="field">
        <span>分辨率</span>
        <select name="resolution">
          <option value="source" selected>保持原始</option>
          <option value="2160p">4K · 3840×2160</option>
          <option value="1080p">1080p · 1920×1080</option>
          <option value="720p">720p · 1280×720</option>
          <option value="480p">480p · 854×480</option>
          <option value="360p">360p · 640×360</option>
          <option value="custom">自定义尺寸…</option>
        </select>
      </label>
      <label class="field" data-custom hidden>
        <span>自定义宽 × 高</span>
        <div class="inline">
          <input type="number" name="customWidth" value="1920" min="16" max="7680" step="2" />
          <input type="number" name="customHeight" value="1080" min="16" max="4320" step="2" />
        </div>
      </label>
      <label class="field">
        <span>帧率</span>
        <select name="fps">
          <option value="source" selected>保持原始</option>
          <option value="60">60 fps</option>
          <option value="30">30 fps</option>
          <option value="25">25 fps</option>
          <option value="24">24 fps</option>
        </select>
      </label>
      <label class="field">
        <span>画面适配</span>
        <select name="fit">
          <option value="pad" selected>黑边填充（保留完整画面）</option>
          <option value="crop">裁切填满（去掉边缘）</option>
        </select>
      </label>
      <label class="field">
        <span>编码速度</span>
        <select name="preset">
          <option value="ultrafast">ultrafast · 最快</option>
          <option value="veryfast" selected>veryfast · 快</option>
          <option value="fast">fast</option>
          <option value="medium">medium · 均衡</option>
          <option value="slow">slow · 质量优先</option>
        </select>
      </label>
      <label class="field">
        <span>音频码率</span>
        <select name="audioBitrate">
          <option value="128">128 kbps</option>
          <option value="192" selected>192 kbps</option>
          <option value="256">256 kbps</option>
          <option value="320">320 kbps</option>
        </select>
      </label>${speedRow}
      <label class="field field-wide">
        <span>画质 CRF <b data-crf-label>21</b><em>数值越小越清晰、体积越大（18–28 常用）</em></span>
        <input type="range" name="crf" min="12" max="34" step="1" value="21" data-fill />
      </label>
      <label class="field">
        <span>目标码率 kbps</span>
        <input type="number" name="videoBitrate" value="" min="0" max="80000" step="100" placeholder="0 或留空 = 按 CRF" />
      </label>
    </div>
  </div>`;
}

function paintRange(input) {
  if (!input || input.type !== 'range') return;
  const min = Number(input.min) || 0;
  const max = Number(input.max) || 100;
  const val = Number(input.value) || 0;
  const pct = max > min ? ((val - min) / (max - min)) * 100 : 0;
  input.style.setProperty('--fill', `${pct}%`);
}

function mountSettings() {
  $$('[data-settings]').forEach((box) => {
    box.innerHTML = settingsHTML(box.dataset.settings);
  });

  $$('[data-settings] select[name="resolution"]').forEach((select) => {
    const box = select.closest('.setting-group');
    const custom = $('[data-custom]', box);
    const sync = () => { custom.hidden = select.value !== 'custom'; };
    select.addEventListener('change', sync);
    sync();
  });

  $$('input[type="range"]').forEach((input) => {
    paintRange(input);
    input.addEventListener('input', () => paintRange(input));
  });

  $$('[data-settings] input[name="crf"]').forEach((input) => {
    const box = input.closest('.setting-group');
    const label = $('[data-crf-label]', box);
    const sync = () => { label.textContent = input.value; };
    input.addEventListener('input', sync);
    sync();
  });

  $$('.field-wide').forEach((field) => {
    const em = $('em', field);
    if (em) field.querySelector('span').style.flexWrap = 'wrap';
  });
}

function readVideoSettings(panel) {
  const scope = panel.querySelector('[data-settings]');
  const get = (name) => scope.querySelector(`[name="${name}"]`);
  let resolution = get('resolution').value;
  if (resolution === 'custom') {
    const w = Number(get('customWidth').value);
    const h = Number(get('customHeight').value);
    resolution = w > 0 && h > 0 ? `${Math.round(w)}x${Math.round(h)}` : 'source';
  }
  const videoBitrate = Number(get('videoBitrate').value) || 0;
  return {
    resolution,
    fps: get('fps').value === 'source' ? 'source' : Number(get('fps').value),
    fit: get('fit').value,
    preset: get('preset').value,
    crf: Number(get('crf').value),
    videoBitrate,
    audioBitrate: Number(get('audioBitrate').value) || 192,
    speed: get('speed') ? get('speed').value : 'auto',
  };
}

/* ============ 素材库 ============ */
function renderAssets() {
  const list = $('#assetList');
  $('#assetCount').textContent = String(state.assets.length);
  list.innerHTML = '';
  if (!state.assets.length) {
    list.innerHTML = '<p class="empty">还没有素材，先导入 MP4 或 MP3。</p>';
    return;
  }
  for (const asset of state.assets) {
    const node = document.createElement('div');
    node.className = `asset ${asset.kind}${asset.animated ? ' animated' : ''}`;
    node.dataset.id = asset.id;
    node.innerHTML = `
      <button class="thumb" type="button" title="预览" data-preview="${asset.id}">
        <span class="thumb-icon">${asset.animated ? '动' : asset.kind === 'video' ? '▶' : '♪'}</span>
        <span class="thumb-dur">${escapeHtml(asset.durationText || '')}</span>
      </button>
      <div class="asset-main">
        <div class="asset-name" title="${escapeHtml(asset.name)}">${escapeHtml(asset.name)}</div>
        <div class="asset-meta"><span class="asset-meta-text">${escapeHtml(assetMeta(asset))}</span><span class="asset-tag">${escapeHtml(String(asset.ext || '').replace('.', '').toUpperCase())}</span></div>
      </div>
      <div class="asset-actions">
        ${asset.encrypted ? `<button class="mp3" type="button" data-mp3="${asset.id}" title="转为 MP3">MP3</button>` : ''}
        <button type="button" data-remove="${asset.id}" title="从素材库删除">✕</button>
      </div>`;
    list.appendChild(node);
  }

  $$('[data-preview]', list).forEach((btn) => {
    btn.addEventListener('click', () => previewAsset(assetById(btn.dataset.preview)));
  });

  $$('[data-remove]', list).forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.remove;
      const asset = assetById(id);
      if (!asset) return;
      if (!window.confirm(`从素材库删除「${asset.name}」？`)) return;
      try {
        await postJson('/api/assets/delete', { id });
        dropAssetFromSelections(id);
        await loadAssets();
        toast('已删除素材', 'ok');
      } catch (err) {
        toast(err.message, 'err');
      }
    });
  });

  $$('[data-mp3]', list).forEach((btn) => {
    btn.addEventListener('click', () => quickToMp3(btn.dataset.mp3));
  });
}

async function quickToMp3(id) {
  const asset = assetById(id);
  if (!asset) return;
  try {
    const data = await postJson('/api/tasks', {
      type: 'convert',
      itemId: id,
      format: 'mp3',
      options: { audioBitrate: 320 },
    });
    toast(`开始转 MP3：${asset.name}`, 'ok');
    watchJob(data.job);
  } catch (err) {
    toast(err.message, 'err');
  }
}

function dropAssetFromSelections(id) {
  for (const key of Object.keys(state.selection)) {
    state.selection[key] = state.selection[key].filter((x) => x !== id);
  }
  if (state.slots.video === id) state.slots.video = null;
  if (state.slots.audio === id) state.slots.audio = null;
  renderAllSelections();
}

async function loadAssets() {
  const data = await api('/api/assets');
  state.assets = data.assets || [];
  renderAssets();
  renderAllSelections();
}

function previewAsset(asset) {
  if (!asset) return;
  const wrap = document.createElement('div');
  wrap.className = 'modal';
  wrap.innerHTML = `
    <div class="modal-card" style="width:min(860px,100%)">
      <header>
        <h2>${escapeHtml(asset.name)}</h2>
        <button class="icon-btn" type="button" data-close aria-label="关闭">✕</button>
      </header>
      <div class="modal-body" style="padding:0;background:#04080a">
        ${asset.animated
          ? `<div style="padding:16px;text-align:center;background:#04080a"><img src="${asset.url}" alt="" style="max-width:100%;max-height:60vh;display:inline-block;border-radius:8px"></div>`
          : asset.kind === 'video'
          ? `<video src="${asset.url}" controls autoplay style="width:100%;max-height:60vh;display:block;background:#000"></video>`
          : `<div style="padding:30px 26px"><div style="font-size:42px;text-align:center;color:#f2b65e;opacity:.5;margin-bottom:16px">♪</div><audio src="${asset.url}" controls autoplay style="width:100%"></audio></div>`}
      </div>
      <footer>
        <span class="hint">${escapeHtml(assetMeta(asset))}</span>
        <div class="modal-actions">
          <a class="ghost" href="${asset.downloadUrl}" style="text-decoration:none">下载原件</a>
          <button class="ghost" type="button" data-close>关闭</button>
        </div>
      </footer>
    </div>`;
  document.body.appendChild(wrap);
  const close = () => wrap.remove();
  wrap.addEventListener('click', (event) => {
    if (event.target === wrap || event.target.closest('[data-close]')) close();
  });
  wrap._close = close;
}

/* ============ 已选素材 ============ */
function renderChosen(name) {
  const box = $(`#chosen-${name}`);
  if (!box) return;
  const ids = state.selection[name] || [];
  $$(`[data-clear="${name}"]`).forEach((btn) => { btn.disabled = ids.length === 0; });
  box.innerHTML = '';
  if (!ids.length) {
    box.innerHTML = '<p class="empty">还没有选择素材</p>';
    return;
  }
  ids.forEach((id, index) => {
    const asset = assetById(id);
    if (!asset) return;
    const chip = document.createElement('div');
    chip.className = 'chip';
    chip.dataset.id = id;
    chip.innerHTML = `
      <div class="chip-top">
        <span class="chip-index">${index + 1}</span>
        <button type="button" class="chip-x" data-rm="1" title="移除">✕</button>
      </div>
      <div class="chip-thumb">${asset.animated ? '动' : asset.kind === 'video' ? '▶' : '♪'}<em>${escapeHtml(asset.durationText || '')}</em></div>
      <div class="chip-main">
        <div class="chip-name" title="${escapeHtml(asset.name)}">${escapeHtml(asset.name)}</div>
        <div class="chip-meta">${escapeHtml(assetMeta(asset))}</div>
      </div>
      <div class="chip-foot">
        <span class="chip-tag">${escapeHtml(String(asset.ext || '').replace('.', '').toUpperCase())}</span>
        <div class="chip-tools">
          ${ids.length > 1 ? '<button type="button" data-move="-1" title="上移">↑</button><button type="button" data-move="1" title="下移">↓</button>' : ''}
        </div>
      </div>`;
    box.appendChild(chip);
  });
}

function bindChosen() {
  $$('.chosen').forEach((box) => {
    box.addEventListener('click', (event) => {
      const chip = event.target.closest('.chip');
      if (!chip) return;
      const name = box.id.replace('chosen-', '');
      const id = chip.dataset.id;
      const ids = state.selection[name] || [];
      const index = ids.indexOf(id);
      if (event.target.dataset.rm) {
        ids.splice(index, 1);
      } else if (event.target.dataset.move) {
        const dir = Number(event.target.dataset.move);
        const target = index + dir;
        if (target >= 0 && target < ids.length) {
          [ids[index], ids[target]] = [ids[target], ids[index]];
        }
      } else {
        return;
      }
      state.selection[name] = ids;
      renderChosen(name);
      refreshPanel(name);
    });
  });

  $$('[data-add]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const name = btn.dataset.add;
      const filter = name === 'extract-audio'
        ? 'video'
        : name === 'merge-audio'
          ? 'audio'
          : name === 'dewatermark'
            ? 'animated'
            : 'any';
      const ids = await openPicker({
        title: name === 'merge-video' ? '添加视频片段'
          : name === 'merge-audio' ? '添加音频片段'
            : name === 'extract-audio' ? '选择要提取音轨的视频'
              : name === 'dewatermark' ? '选择视频、动态照片或动图'
                : '选择素材',
        multiple: name === 'merge-video' || name === 'merge-audio',
        filter,
      });
      if (!ids || !ids.length) return;
      if (name === 'merge-video' || name === 'merge-audio') {
        const merged = state.selection[name].slice();
        ids.forEach((id) => { if (!merged.includes(id)) merged.push(id); });
        state.selection[name] = merged;
      } else {
        state.selection[name] = [ids[0]];
        if (name === 'dewatermark') setupWmStage(assetById(ids[0]));
        else setupRange(name, true);
      }
      renderChosen(name);
      refreshPanel(name);
    });
  });

  $$('[data-clear]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const name = btn.dataset.clear;
      state.selection[name] = [];
      renderChosen(name);
      refreshPanel(name);
    });
  });
}

function renderSlots() {
  ['video', 'audio'].forEach((key) => {
    const body = $(`[data-slot-body="${key}"]`);
    const slot = body.closest('.slot');
    const asset = assetById(state.slots[key]);
    if (!asset) {
      body.innerHTML = `<p class="empty">未选择${key === 'video' ? '视频' : '音乐'}</p>`;
      slot.classList.remove('filled');
      return;
    }
    slot.classList.add('filled');
    body.innerHTML = `
      <div class="slot-name" title="${escapeHtml(asset.name)}">${escapeHtml(asset.name)}</div>
      <div class="slot-meta">${escapeHtml(assetMeta(asset))}</div>`;
  });
}

function renderAllSelections() {
  Object.keys(state.selection).forEach(renderChosen);
  renderSlots();
  Object.keys(state.selection).forEach(refreshPanel);
  refreshPanel('mux');
  ensureRange('extract-audio');
  ensureRange('trim');
  setupWmStage(assetById((state.selection.dewatermark || [])[0]) || null);
}

/* ============ 素材选择弹窗 ============ */
let pickerResolve = null;
let pickerConfig = null;
let pickerIds = [];

function openPicker(config) {
  return new Promise((resolve) => {
    pickerConfig = { multiple: false, filter: 'any', ...config };
    pickerIds = [];
    pickerResolve = resolve;
    $('#pickerTitle').textContent = config.title || '选择素材';
    $('#pickerHint').textContent = pickerConfig.multiple
      ? '点击可多选，选择顺序即处理顺序'
      : '选择 1 个素材';
    $('#picker').hidden = false;
    renderPicker();
  });
}

function closePicker(value) {
  $('#picker').hidden = true;
  const resolve = pickerResolve;
  pickerResolve = null;
  pickerConfig = null;
  pickerIds = [];
  if (resolve) resolve(value);
}

function pickerAssets() {
  const filter = pickerConfig ? pickerConfig.filter : 'any';
  return state.assets.filter((asset) => {
    if (filter === 'any') return true;
    if (filter === 'animated') return Boolean(asset.animated || asset.motion || asset.kind === 'video');
    return asset.kind === filter;
  });
}

function renderPicker() {
  const body = $('#pickerBody');
  const assets = pickerAssets();
  body.innerHTML = '';
  if (!assets.length) {
    const label = pickerConfig.filter === 'video' ? '素材库里还没有视频'
      : pickerConfig.filter === 'audio' ? '素材库里还没有音频'
        : pickerConfig.filter === 'animated' ? '素材库里还没有视频、动态照片或动图'
          : '素材库是空的';
    body.innerHTML = `<p class="empty" style="padding:18px 4px">${label}，请先在左侧导入文件。</p>`;
    $('#pickerConfirm').disabled = true;
    return;
  }
  for (const asset of assets) {
    const selected = pickerIds.includes(asset.id);
    const order = pickerIds.indexOf(asset.id) + 1;
    const node = document.createElement('div');
    node.className = `pick ${asset.kind} ${selected ? 'selected' : ''}`;
    node.dataset.id = asset.id;
    node.innerHTML = `
      <div class="box">${selected ? `<span class="order">${order}</span>` : ''}</div>
      <div class="thumb">${asset.kind === 'video' ? '▶' : '♪'}</div>
      <div>
        <div class="pick-name" title="${escapeHtml(asset.name)}">${escapeHtml(asset.name)}</div>
        <div class="pick-meta">${escapeHtml(assetMeta(asset))}</div>
      </div>
      <span class="pick-tag">${asset.motion ? '动态照片' : asset.animated ? '动图' : KIND_LABEL[asset.kind] || ''}</span>`;
    node.addEventListener('click', () => {
      if (pickerConfig.multiple) {
        const at = pickerIds.indexOf(asset.id);
        if (at >= 0) pickerIds.splice(at, 1);
        else pickerIds.push(asset.id);
      } else {
        pickerIds = [asset.id];
      }
      renderPicker();
    });
    body.appendChild(node);
  }
  $('#pickerConfirm').disabled = pickerIds.length === 0;
}

function bindPicker() {
  $$('[data-close-picker]').forEach((btn) => {
    btn.addEventListener('click', () => closePicker(null));
  });
  $('#pickerConfirm').addEventListener('click', () => {
    closePicker(pickerIds.slice());
  });
  $('#picker').addEventListener('click', (event) => {
    if (event.target.id === 'picker') closePicker(null);
  });
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    if (!$('#picker').hidden) closePicker(null);
    $$('.modal').forEach((modal) => {
      if (modal.id !== 'picker' && modal._close) modal._close();
    });
  });
}

/* ============ 时间区间 ============ */
function rangeRow(name) {
  return $(`[data-range="${name}"]`);
}

function setupRange(name, reset = true) {
  const row = rangeRow(name);
  if (!row) return;
  const asset = assetById((state.selection[name] || [])[0]);
  if (!asset) {
    row.hidden = true;
    row.dataset.assetId = '';
    return;
  }
  const duration = Number(asset.probe && asset.probe.duration) || 0;
  const start = row.querySelector('[name="start"]');
  const end = row.querySelector('[name="end"]');
  const step = duration > 600 ? 1 : duration > 60 ? 0.5 : 0.1;
  row.hidden = false;
  row.dataset.total = String(duration);
  row.dataset.assetId = asset.id;
  for (const input of [start, end]) {
    input.min = '0';
    input.max = String(Math.max(step, duration));
    input.step = String(step);
  }
  if (reset) {
    start.value = '0';
    end.value = String(duration);
  }
  syncRange(name);
}

function ensureRange(name) {
  const row = rangeRow(name);
  if (!row) return;
  const id = (state.selection[name] || [])[0];
  if (!id) {
    row.hidden = true;
    row.dataset.assetId = '';
    return;
  }
  if (row.dataset.assetId !== id) setupRange(name, true);
  else syncRange(name);
}

function syncRange(name) {
  const row = rangeRow(name);
  if (!row || row.hidden) return;
  const duration = Number(row.dataset.total) || 0;
  const startInput = row.querySelector('[name="start"]');
  const endInput = row.querySelector('[name="end"]');
  const start = Number(startInput.value) || 0;
  const end = Number(endInput.value) || 0;
  row.querySelector('[data-out="start"]').textContent = `${start.toFixed(1)}s`;
  row.querySelector('[data-out="end"]').textContent = `${end.toFixed(1)}s`;
  const label = row.querySelector('[data-range-label]');
  const full = start <= 0.05 && Math.abs(end - duration) < 0.2;
  label.textContent = full
    ? `完整时长 ${fmtDuration(duration)}`
    : `${fmtClock(start)} – ${fmtClock(end)} · 选中 ${fmtClock(Math.max(0, end - start))}`;
  paintRange(startInput);
  paintRange(endInput);
}

function readRange(name) {
  const row = rangeRow(name);
  if (!row || row.hidden) return { start: 0, end: null };
  const start = Number(row.querySelector('[name="start"]').value) || 0;
  const end = Number(row.querySelector('[name="end"]').value) || 0;
  return { start, end };
}

function bindRanges() {
  $$('.range-row').forEach((row) => {
    const name = row.dataset.range;
    const start = row.querySelector('[name="start"]');
    const end = row.querySelector('[name="end"]');
    const step = () => Number(start.step) || 0.1;
    start.addEventListener('input', () => {
      if (Number(start.value) > Number(end.value) - step()) {
        start.value = String(Math.max(0, Number(end.value) - step()));
      }
      syncRange(name);
    });
    end.addEventListener('input', () => {
      if (Number(end.value) < Number(start.value) + step()) {
        end.value = String(Number(start.value) + step());
      }
      syncRange(name);
    });
    syncRange(name);
  });

  $$('[data-vol]').forEach((input) => {
    const label = $(`[data-vol-label="${input.dataset.vol}"]`);
    const sync = () => {
      if (label) label.textContent = `${input.value}%`;
      paintRange(input);
    };
    input.addEventListener('input', sync);
    sync();
  });
}

/* ============ 视频去水印 ============ */

const WM_SIDE_LABEL = { bottom: '底部', right: '右侧', top: '顶部', left: '左侧' };

function wmPanel() {
  return $('[data-panel="dewatermark"]');
}

function wmMetrics() {
  const img = $('#wmImage');
  const video = $('#wmVideo');
  const useVideo = video && !video.hidden;
  const el = useVideo ? video : img;
  if (!el) return null;
  return {
    el,
    rect: el.getBoundingClientRect(),
    naturalW: useVideo ? el.videoWidth : el.naturalWidth,
    naturalH: useVideo ? el.videoHeight : el.naturalHeight,
  };
}

function syncWmFormatOptions(asset) {
  const select = wmPanel() && wmPanel().querySelector('[name="wmFormat"]');
  if (!select) return;
  const isMotion = Boolean(asset && asset.motion);
  const isGif = Boolean(asset && asset.animated);
  const gifOption = select.querySelector('[data-gif-option]');
  const motionOption = select.querySelector('[data-motion-option]');
  if (gifOption) gifOption.hidden = !isGif;
  if (motionOption) motionOption.hidden = !isMotion;
  select.value = isGif ? 'gif' : 'mp4';
}

function setupWmStage(asset) {
  const wrap = $('#wmStageWrap');
  const img = $('#wmImage');
  const video = $('#wmVideo');
  const sel = $('#wmSelect');
  if (!wrap || !img || !sel) return;
  const supported = asset && (asset.animated || asset.motion || (asset.kind === 'video' && !asset.encrypted));
  if (!supported) {
    wmState.assetId = null;
    wmState.box = null;
    wrap.hidden = true;
    img.removeAttribute('src');
    img.hidden = false;
    if (video) { video.hidden = true; video.pause(); video.removeAttribute('src'); }
    sel.hidden = true;
    return;
  }
  if (wmState.assetId === asset.id && (img.getAttribute('src') || (video && video.getAttribute('src')))) return;
  wmState.assetId = asset.id;
  wmState.box = null;
  sel.hidden = true;
  wrap.hidden = false;
  const useVideo = Boolean(video && !asset.animated && asset.kind === 'video');
  if (useVideo) {
    img.hidden = true;
    img.removeAttribute('src');
    video.hidden = false;
    video.src = asset.url;
    video.load();
  } else {
    if (video) { video.hidden = true; video.pause(); video.removeAttribute('src'); }
    img.hidden = false;
    img.src = asset.url;
  }
  syncWmFormatOptions(asset);
  updateWmInfo();
}

function updateWmInfo() {
  const info = $('#wmInfo');
  if (!info) return;
  const asset = assetById(wmState.assetId);
  if (!asset) {
    info.textContent = '在预览上按住鼠标，拖出要盖住或裁掉的区域';
    return;
  }
  const video = (asset.probe && asset.probe.video) || {};
  const box = wmState.box;
  info.textContent = box
    ? `选区 ${box.w}×${box.h} @ (${box.x}, ${box.y}) · 原视频 ${video.width}×${video.height}`
    : `原视频 ${video.width}×${video.height} · 在预览上拖出要处理的水印区域`;
}

function paintWmBox(box) {
  const sel = $('#wmSelect');
  const metrics = wmMetrics();
  if (!sel || !metrics) return;
  if (!box || !metrics.naturalW) {
    sel.hidden = true;
    return;
  }
  const scaleX = metrics.rect.width / metrics.naturalW;
  const scaleY = metrics.rect.height / metrics.naturalH;
  sel.style.left = `${box.x * scaleX}px`;
  sel.style.top = `${box.y * scaleY}px`;
  sel.style.width = `${box.w * scaleX}px`;
  sel.style.height = `${box.h * scaleY}px`;
  sel.hidden = false;
}

function cropRectClient(box, width, height) {
  const candidates = [
    { side: 'bottom', loss: height - box.y, rect: { w: width, h: box.y } },
    { side: 'right', loss: width - box.x, rect: { w: box.x, h: height } },
    { side: 'top', loss: box.y + box.h, rect: { w: width, h: height - (box.y + box.h) } },
    { side: 'left', loss: box.x + box.w, rect: { w: width - (box.x + box.w), h: height } },
  ];
  const usable = candidates.filter((item) => item.rect.w >= 32 && item.rect.h >= 32);
  const pool = usable.length ? usable : candidates;
  return pool.reduce((best, item) => (item.loss < best.loss ? item : best), pool[0]);
}

function updateWmModeUI() {
  const panel = wmPanel();
  if (!panel) return;
  const mode = panel.querySelector('[name="wmMode"]').value;
  const colorField = panel.querySelector('[data-wm-color]');
  if (colorField) colorField.style.display = mode === 'color' ? '' : 'none';

  const hint = $('#wmCropHint');
  if (!hint) return;
  const asset = assetById((state.selection.dewatermark || [])[0]);
  const video = asset && asset.probe && asset.probe.video;
  if (mode === 'crop' && video && wmState.box) {
    const best = cropRectClient(wmState.box, video.width, video.height);
    hint.hidden = false;
    hint.className = 'hint';
    hint.textContent = `将保留 ${best.rect.w}×${best.rect.h} 的画面（裁掉${WM_SIDE_LABEL[best.side]} ${best.loss}px）`;
  } else {
    hint.hidden = true;
  }
}

function bindWm() {
  const stage = $('#wmStage');
  const sel = $('#wmSelect');
  if (!stage || !sel) return;

  let drag = null;
  const clampPos = (value, max) => Math.min(Math.max(0, value), max);

  stage.addEventListener('pointerdown', (event) => {
    if (!wmState.assetId) return;
    if (typeof event.button === 'number' && event.button !== 0) return;
    const metrics = wmMetrics();
    if (!metrics || metrics.rect.width < 4) return;
    drag = {
      x0: clampPos(event.clientX - metrics.rect.left, metrics.rect.width),
      y0: clampPos(event.clientY - metrics.rect.top, metrics.rect.height),
      rect: metrics.rect,
    };
    try { stage.setPointerCapture(event.pointerId); } catch (_) { /* ignore */ }
    sel.hidden = true;
    event.preventDefault();
  });

  stage.addEventListener('pointermove', (event) => {
    if (!drag) return;
    const x = clampPos(event.clientX - drag.rect.left, drag.rect.width);
    const y = clampPos(event.clientY - drag.rect.top, drag.rect.height);
    const left = Math.min(drag.x0, x);
    const top = Math.min(drag.y0, y);
    const w = Math.abs(x - drag.x0);
    const h = Math.abs(y - drag.y0);
    if (w < 4 || h < 4) {
      sel.hidden = true;
      return;
    }
    sel.style.left = `${left}px`;
    sel.style.top = `${top}px`;
    sel.style.width = `${w}px`;
    sel.style.height = `${h}px`;
    sel.hidden = false;
  });

  const finish = () => {
    if (!drag) return;
    const metrics = wmMetrics();
    const rect = drag.rect;
    drag = null;
    if (sel.hidden || !metrics) {
      wmState.box = null;
      refreshPanel('dewatermark');
      return;
    }
    const box = {
      x: Math.round((parseFloat(sel.style.left) || 0) / rect.width * metrics.naturalW),
      y: Math.round((parseFloat(sel.style.top) || 0) / rect.height * metrics.naturalH),
      w: Math.round((parseFloat(sel.style.width) || 0) / rect.width * metrics.naturalW),
      h: Math.round((parseFloat(sel.style.height) || 0) / rect.height * metrics.naturalH),
    };
    if (box.w < 4 || box.h < 4) {
      wmState.box = null;
      sel.hidden = true;
      refreshPanel('dewatermark');
      return;
    }
    wmState.box = box;
    paintWmBox(box);
    updateWmInfo();
    refreshPanel('dewatermark');
  };

  stage.addEventListener('pointerup', finish);
  stage.addEventListener('pointercancel', () => { drag = null; });

  $('#wmReset').addEventListener('click', () => {
    wmState.box = null;
    sel.hidden = true;
    updateWmInfo();
    refreshPanel('dewatermark');
  });

  const panel = wmPanel();
  panel.querySelector('[name="wmMode"]').addEventListener('change', () => {
    updateWmModeUI();
    refreshPanel('dewatermark');
  });
  panel.querySelector('[name="wmFormat"]').addEventListener('change', () => refreshPanel('dewatermark'));

  const video = $('#wmVideo');
  if (video) {
    video.addEventListener('loadedmetadata', () => {
      if (wmState.box) paintWmBox(wmState.box);
      updateWmInfo();
    });
  }

  window.addEventListener('resize', () => {
    if (wmState.box) paintWmBox(wmState.box);
  });

  updateWmModeUI();
}

/* ============ 提示与按钮状态 ============ */
function canFastConcatClient(ids, options) {
  if (options.speed === 'reencode' || options.resolution !== 'source' || options.fps !== 'source') return false;
  const list = ids.map(assetById).filter(Boolean);
  if (list.length < 2) return false;
  const signature = (asset) => {
    const v = asset.probe && asset.probe.video;
    if (!v) return 'no-video';
    return [v.codec, v.width, v.height, Math.round(v.fps || 0), asset.probe.audio ? asset.probe.audio.codec : 'none'].join('|');
  };
  const first = signature(list[0]);
  return first !== 'no-video' && list.every((asset) => signature(asset) === first);
}

function setHint(name, text, warn = false) {
  const id = name.endsWith('Hint') ? name : `${name}Hint`;
  const hint = document.getElementById(id);
  if (!hint) return;
  hint.textContent = text;
  hint.className = warn ? 'hint warn' : 'hint';
}

function setRunState(name, enabled) {
  const btn = $(`[data-run="${name}"]`);
  if (btn) btn.disabled = !enabled;
}

function refreshPanel(name) {
  const ids = state.selection[name] || [];

  if (name === 'merge-video') {
    const list = ids.map(assetById).filter(Boolean);
    const allVideo = list.every((a) => a.probe && a.probe.video);
    if (!list.length) {
      setHint('mergeVideo', '尚未选择素材');
      setRunState(name, false);
      return;
    }
    if (list.length < 2) {
      setHint('mergeVideo', '再添加 1 个视频即可开始', true);
      setRunState(name, false);
      return;
    }
    if (!allVideo) {
      setHint('mergeVideo', '视频拼接只能选择带画面的文件', true);
      setRunState(name, false);
      return;
    }
    const total = list.reduce((sum, a) => sum + (Number(a.probe && a.probe.duration) || 0), 0);
    let options = {};
    try { options = readVideoSettings($('[data-panel="merge-video"]')); } catch (_) { /* ignore */ }
    const fast = canFastConcatClient(ids, options);
    const target = options.resolution === 'source' ? (list[0].resolution || '原始尺寸') : options.resolution;
    setHint('mergeVideo', `已选 ${list.length} 个 · 总时长 ${fmtDuration(total)} · ${fast ? '参数一致，将无损拼接' : `将统一转码为 ${target}`}`);
    setRunState(name, true);
    return;
  }

  if (name === 'merge-audio') {
    const list = ids.map(assetById).filter(Boolean);
    const allAudio = list.every((a) => a.probe && a.probe.audio);
    if (!list.length) {
      setHint('mergeAudio', '尚未选择素材');
      setRunState(name, false);
      return;
    }
    if (list.length < 2) {
      setHint('mergeAudio', '再添加 1 段音频即可开始', true);
      setRunState(name, false);
      return;
    }
    if (!allAudio) {
      setHint('mergeAudio', '音频合并需要选择带音轨的文件', true);
      setRunState(name, false);
      return;
    }
    const total = list.reduce((sum, a) => sum + (Number(a.probe && a.probe.duration) || 0), 0);
    setHint('mergeAudio', `已选 ${list.length} 段 · 合并后约 ${fmtDuration(total)}`);
    setRunState(name, true);
    return;
  }

  if (name === 'extract-audio') {
    const asset = assetById(ids[0]);
    if (!asset) {
      setHint('extractHint', '尚未选择素材');
      setRunState(name, false);
      return;
    }
    if (!(asset.probe && asset.probe.audio)) {
      setHint('extractHint', '未检测到音轨，录屏可能未录音；仍可尝试提取', true);
      setRunState(name, true);
      return;
    }
    setHint('extractHint', `${asset.name} · 时长 ${asset.durationText} · 将导出 MP3`);
    setRunState(name, true);
    return;
  }

  if (name === 'trim') {
    const asset = assetById(ids[0]);
    if (!asset) {
      setHint('trimHint', '尚未选择素材');
      setRunState(name, false);
      return;
    }
    const panel = $('[data-panel="trim"]');
    const output = panel.querySelector('[name="output"]').value;
    setHint('trimHint', `${asset.name} · 时长 ${asset.durationText} · 导出 ${output.toUpperCase()}`);
    setRunState(name, true);
    return;
  }

  if (name === 'convert') {
    const asset = assetById(ids[0]);
    if (!asset) {
      setHint('convertHint', '尚未选择素材');
      setRunState(name, false);
      return;
    }
    const format = $('[data-panel="convert"]').querySelector('[name="format"]').value;
    setHint('convertHint', `${asset.name} → ${format.toUpperCase()}${format === 'mp3' ? '（提取音轨）' : ''}`);
    setRunState(name, true);
    return;
  }

  if (name === 'mux') {
    const video = assetById(state.slots.video);
    const audio = assetById(state.slots.audio);
    setRunState(name, Boolean(video && audio));
    if (!video && !audio) return setHint('muxHint', '需要选择 1 个视频和 1 个音频');
    if (!video) return setHint('muxHint', '还需要选择视频', true);
    if (!audio) return setHint('muxHint', '还需要选择背景音乐', true);
    setHint('muxHint', `${video.name} + ${audio.name}`);
    return;
  }

  if (name === 'dewatermark') {
    const asset = assetById(ids[0]);
    if (!asset) {
      setHint('dewatermarkHint', '尚未选择视频、动态照片或动图');
      setRunState(name, false);
      updateWmModeUI();
      return;
    }
    if (!asset.animated && !asset.motion && asset.kind !== 'video') {
      setHint('dewatermarkHint', '请选择视频（.mp4/.mov）、动态照片（.jpg/.livp）或 GIF', true);
      setRunState(name, false);
      return;
    }
    setHint('dewatermarkHint', wmState.box
      ? `${asset.name} · 已框选 ${wmState.box.w}×${wmState.box.h}`
      : `${asset.name} · 请先在预览上框选水印区域`);
    setRunState(name, Boolean(wmState.box));
    updateWmModeUI();
  }
}

function syncOutputSettings(name) {
  const panel = $(`[data-panel="${name}"]`);
  if (!panel) return;
  const box = panel.querySelector('[data-settings]');
  if (!box) return;
  if (name === 'trim') {
    box.style.display = panel.querySelector('[name="output"]').value === 'mp3' ? 'none' : '';
  }
  if (name === 'convert') {
    box.style.display = panel.querySelector('[name="format"]').value === 'mp3' ? 'none' : '';
  }
}

/* ============ 上传 ============ */
function bindUpload() {
  const zone = $('#dropzone');
  const input = $('#fileInput');
  const addBtn = $('#assetAdd');
  if (addBtn) addBtn.addEventListener('click', (event) => { event.stopPropagation(); input.click(); });

  $('#pickFiles').addEventListener('click', (event) => {
    event.stopPropagation();
    input.click();
  });
  zone.addEventListener('click', (event) => {
    if (event.target.closest('button')) return;
    input.click();
  });
  zone.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      input.click();
    }
  });
  input.addEventListener('change', () => {
    const files = Array.from(input.files || []);
    input.value = '';
    uploadFiles(files);
  });

  ['dragenter', 'dragover'].forEach((type) => {
    zone.addEventListener(type, (event) => {
      event.preventDefault();
      zone.classList.add('dragging');
    });
  });
  ['dragleave', 'drop'].forEach((type) => {
    zone.addEventListener(type, (event) => {
      event.preventDefault();
      if (type === 'dragleave' && zone.contains(event.relatedTarget)) return;
      zone.classList.remove('dragging');
    });
  });
  zone.addEventListener('drop', (event) => {
    const files = Array.from((event.dataTransfer && event.dataTransfer.files) || []);
    if (files.length) uploadFiles(files);
  });
  window.addEventListener('dragover', (event) => event.preventDefault());
  window.addEventListener('drop', (event) => {
    if (!event.target.closest('#dropzone')) event.preventDefault();
  });
}

async function uploadOne(file, label) {
  const wrap = $('#uploadProgress');
  const bar = wrap.querySelector('i');
  const text = wrap.querySelector('span');
  wrap.hidden = false;
  bar.style.width = '0%';
  text.textContent = `${label} 0%`;

  const asset = await localApi.upload(file, (pct, stageText) => {
    const value = Math.max(0, Math.min(100, Math.round(pct)));
    bar.style.width = `${value}%`;
    text.textContent = `${label} · ${stageText || '处理中'} ${value}%`;
  });
  return asset;
}

async function uploadFiles(files) {
  const valid = files.filter((file) => ACCEPT.test(file.name));
  const skipped = files.length - valid.length;
  const heic = files.filter((file) => !ACCEPT.test(file.name) && /\.(heic|heif)$/i.test(file.name));
  if (heic.length) {
    toast(`${heic[0].name}：HEIC 是静态照片，里面没有视频。iPhone 动态照片请用「文件」App 导入 .livp，或直接选择 .MOV 视频。`, 'err');
  } else if (skipped > 0) {
    toast(`已忽略 ${skipped} 个不支持的文件（仅支持 MP4 / MP3 / MOV / M4A / WAV / GIF / 动态照片）`, 'err');
  }
  if (!valid.length) return;

  let index = 0;
  let imported = 0;
  let decryptedCount = 0;
  for (const file of valid) {
    index += 1;
    try {
      const asset = await uploadOne(file, `上传 ${index}/${valid.length} · ${file.name}`);
      if (asset) {
        state.assets.unshift(asset);
        renderAssets();
        renderAllSelections();
        imported += 1;
        if (asset.encrypted) decryptedCount += 1;
      }
    } catch (err) {
      toast(`${file.name}：${err.message}`, 'err');
    }
  }
  $('#uploadProgress').hidden = true;
  if (imported) {
    toast(decryptedCount
      ? `成功导入 ${imported} 个文件，其中 ${decryptedCount} 个 QQ 音乐加密文件已解密`
      : `成功导入 ${imported} 个文件`, 'ok');
  }
  await loadAssets().catch(() => {});
}

/* ============ 任务 ============ */
const TASK_NAMES = {
  'merge-video': '视频拼接',
  'merge-audio': '音频合并',
  'extract-audio': '提取音频',
  mux: '视频配乐',
  trim: '片段裁剪',
  convert: '格式导出',
  dewatermark: '视频去水印',
};

function createJobCard(job) {
  const node = document.createElement('div');
  node.className = 'job';
  node.dataset.id = job.id;
  node.innerHTML = `
    <div class="job-top">
      <div class="job-name">
        <span class="title"></span>
        <span class="job-state running">处理中</span>
      </div>
      <span class="job-pct">0%</span>
    </div>
    <div class="job-bar"><i></i></div>
    <div class="job-stage"><span class="stage">准备中</span><span class="dur"></span></div>
    <div class="job-done" hidden>
      <span class="file"></span>
      <a class="primary sm" download>下载</a>
    </div>
    <div class="job-error" hidden></div>`;
  node.querySelector('.title').textContent = job.label || TASK_NAMES[job.type] || '任务';
  $('#jobList').prepend(node);
  updateJobCard(node, job);
  return node;
}

function updateJobCard(node, job) {
  const stateLabel = job.status === 'done' ? '完成' : job.status === 'error' ? '失败' : job.status === 'queued' ? '排队中' : '处理中';
  const stateNode = node.querySelector('.job-state');
  stateNode.textContent = stateLabel;
  stateNode.className = `job-state ${job.status}`;
  node.querySelector('.job-pct').textContent = `${Math.round(job.progress || 0)}%`;
  const bar = node.querySelector('.job-bar');
  bar.classList.toggle('error', job.status === 'error');
  bar.querySelector('i').style.width = `${job.status === 'error' ? 100 : Math.round(job.progress || 0)}%`;
  node.querySelector('.stage').textContent = job.stage || '';
  node.querySelector('.dur').textContent = job.duration ? `总时长 ${fmtDuration(job.duration)}` : '';

  const done = node.querySelector('.job-done');
  if (job.status === 'done' && job.output) {
    done.hidden = false;
    done.querySelector('.file').textContent = `${job.output.name} · ${fmtSize(job.output.size)}`;
    const link = done.querySelector('a');
    link.href = job.output.url;
    link.setAttribute('download', job.output.name);
  } else {
    done.hidden = true;
  }

  const err = node.querySelector('.job-error');
  if (job.status === 'error' && job.error) {
    err.hidden = false;
    err.textContent = job.error;
  } else {
    err.hidden = true;
  }
}

async function watchJob(job) {
  const card = createJobCard(job);
  for (;;) {
    await sleep(450);
    let data;
    try {
      data = await api(`/api/tasks/${job.id}`);
    } catch (err) {
      updateJobCard(card, { ...job, status: 'error', error: err.message });
      toast(err.message, 'err');
      return;
    }
    const current = data.job;
    updateJobCard(card, current);
    if (current.status === 'done') {
      toast(`完成：${current.output.name}`, 'ok');
      await loadOutputs().catch(() => {});
      return;
    }
    if (current.status === 'error') {
      toast(`任务失败：${current.error}`, 'err');
      return;
    }
  }
}

async function loadJobs() {
  const data = await api('/api/tasks');
  const jobs = data.jobs || [];
  if (!jobs.length) return;
  jobs.reverse().forEach((job) => {
    if (job.status === 'running' || job.status === 'queued') {
      watchJob(job);
      return;
    }
    const node = createJobCard(job);
    updateJobCard(node, job);
  });
}

function readRangeSafe(name) {
  return readRange(name);
}

async function submitTask(type, payload) {
  const data = await postJson('/api/tasks', { type, ...payload });
  if (data.job.status === 'queued' || data.job.status === 'running') {
    toast(`开始${TASK_NAMES[type] || '任务'}${data.mode === 'copy' ? '（无损模式）' : ''}`, 'ok');
  }
  watchJob(data.job);
}

function bindRun() {
  $$('[data-run]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const type = btn.dataset.run;
      const panel = $(`[data-panel="${type}"]`);
      btn.disabled = true;
      try {
        if (type === 'merge-video') {
          const ids = state.selection[type];
          if (ids.length < 2) throw new Error('至少选择 2 个视频片段');
          if (ids.some((id) => !(assetById(id) || {}).probe || !assetById(id).probe.video)) {
            throw new Error('视频拼接只能选择带画面的 MP4 文件');
          }
          await submitTask(type, { itemIds: ids, options: readVideoSettings(panel) });
        } else if (type === 'merge-audio') {
          const ids = state.selection[type];
          if (ids.length < 2) throw new Error('至少选择 2 段音频');
          if (ids.some((id) => !(assetById(id) || {}).probe || !assetById(id).probe.audio)) {
            throw new Error('音频合并需要选择带音轨的文件');
          }
          await submitTask(type, {
            itemIds: ids,
            options: {
              audioBitrate: Number(panel.querySelector('[name="audioBitrate"]').value) || 192,
              normalize: panel.querySelector('[name="normalize"]').checked,
            },
          });
        } else if (type === 'extract-audio') {
          const id = state.selection[type][0];
          if (!id) throw new Error('请选择要提取音轨的视频');
          const asset = assetById(id);
          if (!asset.probe || !asset.probe.audio) throw new Error('该视频没有音轨');
          const { start, end } = readRangeSafe(type);
          await submitTask(type, {
            itemId: id, start, end,
            options: { audioBitrate: Number(panel.querySelector('[name="audioBitrate"]').value) || 192 },
          });
        } else if (type === 'mux') {
          const video = assetById(state.slots.video);
          const audio = assetById(state.slots.audio);
          if (!video) throw new Error('请选择视频');
          if (!audio) throw new Error('请选择背景音乐');
          const options = {
            ...readVideoSettings(panel),
            mode: panel.querySelector('[name="mode"]').value,
            musicVolume: Number(panel.querySelector('[name="musicVolume"]').value) / 100,
            originalVolume: Number(panel.querySelector('[name="originalVolume"]').value) / 100,
            loop: panel.querySelector('[name="loop"]').checked,
          };
          await submitTask(type, { videoId: video.id, audioId: audio.id, options });
        } else if (type === 'trim') {
          const id = state.selection[type][0];
          if (!id) throw new Error('请选择要裁剪的素材');
          const output = panel.querySelector('[name="output"]').value;
          const { start, end } = readRangeSafe(type);
          if (end != null && end - start < 0.2) throw new Error('裁剪区间太短，至少 0.2 秒');
          await submitTask(type, {
            itemId: id, start, end, output,
            fastCopy: panel.querySelector('[name="fastCopy"]').checked,
            options: readVideoSettings(panel),
          });
        } else if (type === 'convert') {
          const id = state.selection[type][0];
          if (!id) throw new Error('请选择要导出的素材');
          const format = panel.querySelector('[name="format"]').value;
          await submitTask(type, { itemId: id, format, options: readVideoSettings(panel) });
        } else if (type === 'dewatermark') {
          const id = state.selection[type][0];
          if (!id) throw new Error('请选择要去水印的视频、动态照片或动图');
          const asset = assetById(id);
          if (!asset || (!asset.animated && !asset.motion && asset.kind !== 'video')) throw new Error('请选择视频、动态照片或 GIF');
          if (!wmState.box) throw new Error('请先在预览上框选水印区域');
          const fpsValue = panel.querySelector('[name="wmFps"]').value;
          await submitTask(type, {
            itemId: id,
            box: wmState.box,
            mode: panel.querySelector('[name="wmMode"]').value,
            format: panel.querySelector('[name="wmFormat"]').value,
            fps: fpsValue === 'source' ? 0 : Number(fpsValue),
            width: Number(panel.querySelector('[name="wmWidth"]').value) || 0,
            color: panel.querySelector('[name="wmColor"]').value,
          });
        }
      } catch (err) {
        toast(err.message, 'err');
      } finally {
        refreshPanel(type);
      }
    });
  });
}

/* ============ 输出文件 ============ */
function renderOutputs() {
  const list = $('#outputList');
  $('#outputCount').textContent = String(state.outputs.length);
  list.innerHTML = '';
  if (!state.outputs.length) {
    list.innerHTML = '<p class="empty">生成的视频与音频会出现在这里。</p>';
    return;
  }
  for (const output of state.outputs) {
    const node = document.createElement('div');
    node.className = 'output';
    node.innerHTML = `
      <div>
        <div class="output-name" title="${escapeHtml(output.name)}">${escapeHtml(output.name)}</div>
        <div class="output-meta">${fmtSize(output.size)} · ${new Date(output.createdAt).toLocaleString('zh-CN', { hour12: false })}</div>
      </div>
      <div class="output-actions">
        <a class="ghost sm" href="${output.url}" download="${escapeHtml(output.name)}" style="text-decoration:none">下载</a>
        <button class="ghost sm danger" type="button" data-del="${escapeHtml(output.name)}">删除</button>
      </div>`;
    list.appendChild(node);
  }
  $$('[data-del]', list).forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        await postJson('/api/outputs/delete', { name: btn.dataset.del });
        await loadOutputs();
        toast('已删除输出文件', 'ok');
      } catch (err) {
        toast(err.message, 'err');
      }
    });
  });
}

async function loadOutputs() {
  const data = await api('/api/outputs');
  state.outputs = data.outputs || [];
  renderOutputs();
}

/* ============ 其他绑定 ============ */
function bindTabs() {
  $$('.tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      const name = tab.dataset.tab;
      state.activeTab = name;
      $$('.tab').forEach((t) => t.classList.toggle('active', t === tab));
      $$('.panel').forEach((panel) => panel.classList.toggle('active', panel.dataset.panel === name));
      if (name === 'extract-audio' || name === 'trim') ensureRange(name);
      refreshPanel(name);
    });
  });
}

function bindMisc() {
  $('#openOutputs').addEventListener('click', () => {
    toast('浏览器版所有处理都在本机完成，请在成品右侧点「下载」保存', 'ok');
  });

  $('#refreshOutputs').addEventListener('click', async () => {
    await loadOutputs().catch((err) => toast(err.message, 'err'));
    toast('已刷新输出列表', 'ok');
  });

  $$('[data-slot-pick]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const key = btn.dataset.slotPick;
      const ids = await openPicker({
        title: key === 'video' ? '选择视频' : '选择背景音乐',
        multiple: false,
        filter: key === 'video' ? 'video' : 'audio',
      });
      if (!ids || !ids.length) return;
      state.slots[key] = ids[0];
      renderSlots();
      refreshPanel('mux');
    });
  });

  const muxPanel = $('[data-panel="mux"]');
  muxPanel.querySelector('[name="mode"]').addEventListener('change', (event) => {
    const disable = event.target.value === 'replace';
    const original = muxPanel.querySelector('[name="originalVolume"]');
    original.disabled = disable;
    original.closest('.field').style.opacity = disable ? '0.45' : '';
  });

  ['trim', 'convert'].forEach((name) => {
    const panel = $(`[data-panel="${name}"]`);
    const select = panel.querySelector('[name="output"], [name="format"]');
    select.addEventListener('change', () => {
      syncOutputSettings(name);
      refreshPanel(name);
    });
    syncOutputSettings(name);
  });

  // 设置变动时刷新提示（例如切换分辨率后拼接方式提示）
  $$('[data-settings]').forEach((box) => {
    box.addEventListener('change', () => {
      const name = box.dataset.settings;
      if (name) refreshPanel(name);
    });
  });
}

async function checkHealth() {
  const node = $('#ffmpegStatus');
  try {
    const data = await api('/api/health');
    node.className = 'status ok';
    node.innerHTML = '<i></i>浏览器本地处理';
    node.title = '所有转码、解密、去水印都在本机浏览器内完成，文件不会上传';
    void data;
  } catch (err) {
    node.className = 'status bad';
    node.innerHTML = '<i></i>引擎不可用';
    node.title = err.message;
  }
}

function showInAppBrowserTip() {
  const ua = navigator.userAgent || '';
  if (!/MicroMessenger|QQ\/[\d.]+/i.test(ua)) return;
  if (document.querySelector('.inapp-tip')) return;
  const tip = document.createElement('div');
  tip.className = 'inapp-tip';
  const text = document.createElement('span');
  text.textContent = '当前是微信/QQ 内置浏览器，选择文件可能无反应。请点右上角「…」→「在浏览器打开」。';
  const close = document.createElement('button');
  close.type = 'button';
  close.textContent = '知道了';
  close.addEventListener('click', () => tip.remove());
  tip.append(text, close);
  const main = document.querySelector('main');
  main.parentNode.insertBefore(tip, main);
}

async function init() {
  showInAppBrowserTip();
  mountSettings();
  bindTabs();
  bindUpload();
  bindChosen();
  bindPicker();
  bindRanges();
  bindRun();
  bindMisc();
  bindWm();

  await checkHealth();
  try {
    await loadAssets();
  } catch (err) {
    toast(`读取素材库失败：${err.message}`, 'err');
  }
  await loadOutputs().catch(() => {});
  await loadJobs().catch(() => {});
  renderAllSelections();
}

init();
window.__mw = localApi;