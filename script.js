/* ==========================================================================
   Pixel Forge — Offline Image Converter
   Vanilla JavaScript (ES6+). No frameworks, no backend, no build step.
   All image processing happens in-browser via Canvas / ImageBitmap / Blob.
   ========================================================================== */
'use strict';

/* --------------------------------------------------------------------------
   1. Small utilities
   -------------------------------------------------------------------------- */
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
const clamp = (n, min, max) => Math.min(max, Math.max(min, n));
const formatBytes = (b) => {
  if (b == null) return '—';
  if (b < 1024) return b + ' B';
  if (b < 1024 * 1024) return (b / 1024).toFixed(1) + ' KB';
  return (b / 1024 / 1024).toFixed(2) + ' MB';
};
const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/* OffscreenCanvas helper — uses native if available, else falls back to a real canvas. */
const makeCanvas = (w, h) => {
  if (typeof OffscreenCanvas !== 'undefined') {
    try { return new OffscreenCanvas(w, h); } catch (_) { /* fall through */ }
  }
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return c;
};

/* --------------------------------------------------------------------------
   2. Format tables
   -------------------------------------------------------------------------- */
const INPUT_EXT = ['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'tif', 'tiff', 'ico', 'svg'];

const OUTPUT_MIME_TO_EXT = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/bmp': 'bmp',
  'image/x-icon': 'ico',
};

/* --------------------------------------------------------------------------
   3. App state
   -------------------------------------------------------------------------- */
const state = {
  items: [],          // [{id, file, name, ext, srcType, naturalW, naturalH, origSize, origUrl, outBlob, outUrl, outExt, outSize, outW, outH, status, error}]
  seq: 0,
  converting: false,
};

const els = {};

/* --------------------------------------------------------------------------
   4. Toast notifications
   -------------------------------------------------------------------------- */
const ICONS = {
  success: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>',
  error: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M15 9l-6 6M9 9l6 6"/></svg>',
  info: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 7.5h.01"/></svg>',
  close: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6 6 18"/></svg>',
};

function toast({ title = '', message = '', type = 'info', timeout = 4200 } = {}) {
  const region = els.toastRegion;
  const node = document.createElement('div');
  node.className = `toast toast--${type}`;
  node.setAttribute('role', type === 'error' ? 'alert' : 'status');
  node.innerHTML =
    `<span class="toast__icon" aria-hidden="true">${ICONS[type] || ICONS.info}</span>` +
    `<div class="toast__body"><div class="toast__title">${escapeHtml(title)}</div>${message ? `<div class="toast__msg">${escapeHtml(message)}</div>` : ''}</div>` +
    `<button class="toast__close" type="button" aria-label="Dismiss notification">${ICONS.close}</button>`;
  const remove = () => {
    if (!node.parentNode) return;
    node.classList.add('is-leaving');
    node.addEventListener('animationend', () => node.remove(), { once: true });
  };
  node.querySelector('.toast__close').addEventListener('click', remove);
  region.appendChild(node);
  if (timeout) setTimeout(remove, timeout);
}

/* --------------------------------------------------------------------------
   5. Theme handling (auto-detect + persist)
   -------------------------------------------------------------------------- */
const Theme = {
  key: 'pixelforge:theme',
  init() {
    let saved = null;
    try { saved = localStorage.getItem(this.key); } catch (_) {}
    if (saved === 'light' || saved === 'dark') {
      document.documentElement.setAttribute('data-theme', saved);
    } else {
      const prefersLight = window.matchMedia('(prefers-color-scheme: light)').matches;
      document.documentElement.setAttribute('data-theme', prefersLight ? 'light' : 'dark');
    }
    els.themeToggle.addEventListener('click', () => this.toggle());
    // React to system changes only when the user hasn't explicitly chosen.
    window.matchMedia('(prefers-color-scheme: light)').addEventListener('change', (e) => {
      let saved = null; try { saved = localStorage.getItem(this.key); } catch (_) {}
      if (!saved) document.documentElement.setAttribute('data-theme', e.matches ? 'light' : 'dark');
    });
  },
  toggle() {
    const cur = document.documentElement.getAttribute('data-theme');
    const next = cur === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', next);
    try { localStorage.setItem(this.key, next); } catch (_) {}
  },
};

/* --------------------------------------------------------------------------
   6. Ripple effect (delegated)
   -------------------------------------------------------------------------- */
function initRipple() {
  document.addEventListener('pointerdown', (e) => {
    const target = e.target.closest('.ripple');
    if (!target) return;
    const rect = target.getBoundingClientRect();
    const size = Math.max(rect.width, rect.height);
    const span = document.createElement('span');
    span.className = 'rip';
    span.style.width = span.style.height = size + 'px';
    span.style.left = (e.clientX - rect.left - size / 2) + 'px';
    span.style.top = (e.clientY - rect.top - size / 2) + 'px';
    target.appendChild(span);
    span.addEventListener('animationend', () => span.remove(), { once: true });
  });
}

/* --------------------------------------------------------------------------
   7. Header scroll state
   -------------------------------------------------------------------------- */
function initHeaderScroll() {
  const header = $('.site-header');
  const onScroll = () => header.classList.toggle('is-stuck', window.scrollY > 12);
  onScroll();
  window.addEventListener('scroll', onScroll, { passive: true });
}

/* --------------------------------------------------------------------------
   8. Decode: turn any supported file into an ImageBitmap (or Image fallback)
   -------------------------------------------------------------------------- */
async function decodeToDrawable(file) {
  // SVG & ICO & TIFF may not decode via createImageBitmap directly in every
  // browser, so we route through an <img> + object URL which is the most
  // broadly supported path, then convert to ImageBitmap for fast canvas draw.
  const url = URL.createObjectURL(file);
  try {
    const img = await loadImg(url);
    // Prefer ImageBitmap for drawing speed, but tolerate its absence.
    if (typeof createImageBitmap === 'function') {
      try {
        const bmp = await createImageBitmap(img);
        return { drawable: bmp, width: bmp.width, height: bmp.height, isBitmap: true };
      } catch (_) { /* fall back to <img> */ }
    }
    return { drawable: img, width: img.naturalWidth, height: img.naturalHeight, isBitmap: false };
  } finally {
    // Revoke after the image is decoded; the <img> already has its data.
    URL.revokeObjectURL(url);
  }
}

function loadImg(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Could not decode this image format in your browser.'));
    img.decoding = 'async';
    img.src = url;
  });
}

/* --------------------------------------------------------------------------
   9. Canvas encoding helpers
   -------------------------------------------------------------------------- */
function canvasToBlob(canvas, mime, quality) {
  if (canvas.convertToBlob) {
    return canvas.convertToBlob({ type: mime, quality });
  }
  return new Promise((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Encoding failed'))), mime, quality);
  });
}

function getCanvasContext2D(canvas) {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Canvas 2D context unavailable.');
  return ctx;
}

/* Flatten transparency onto a solid background (for JPEG/BMP output). */
function flattenCanvas(sourceCanvas, bg) {
  const w = sourceCanvas.width, h = sourceCanvas.height;
  const out = makeCanvas(w, h);
  const ctx = getCanvasContext2D(out);
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(sourceCanvas, 0, 0);
  return out;
}

/* Draw a drawable into a canvas of (w,h), preserving EXIF orientation via
   the browser's own decoding (createImageBitmap applies orientation). */
function drawableToCanvas(drawable, w, h) {
  const canvas = makeCanvas(w, h);
  const ctx = getCanvasContext2D(canvas);
  ctx.clearRect(0, 0, w, h);
  ctx.drawImage(drawable, 0, 0, w, h);
  return canvas;
}

/* --------------------------------------------------------------------------
   10. Custom BMP encoder (24-bit). Browsers don't expose image/bmp toBlob
        reliably, so we encode from the pixel buffer ourselves.
   -------------------------------------------------------------------------- */
function encodeBMP(canvas) {
  const w = canvas.width, h = canvas.height;
  const ctx = getCanvasContext2D(canvas);
  const { data } = ctx.getImageData(0, 0, w, h);

  const rowSize = Math.floor((24 * w + 31) / 32) * 4; // 4-byte aligned
  const pixelArraySize = rowSize * h;
  const fileHeaderSize = 14;
  const infoHeaderSize = 40;
  const fileSize = fileHeaderSize + infoHeaderSize + pixelArraySize;

  const buf = new ArrayBuffer(fileSize);
  const view = new DataView(buf);
  const bytes = new Uint8Array(buf);

  // BITMAPFILEHEADER
  view.setUint16(0, 0x4D42, true);    // 'BM'
  view.setUint32(2, fileSize, true);
  view.setUint32(6, 0, true);         // reserved
  view.setUint32(10, fileHeaderSize + infoHeaderSize, true); // pixel offset

  // BITMAPINFOHEADER
  view.setUint32(14, infoHeaderSize, true);
  view.setInt32(18, w, true);
  view.setInt32(22, h, true);         // positive => bottom-up
  view.setUint16(26, 1, true);        // planes
  view.setUint16(28, 24, true);       // bpp
  view.setUint32(30, 0, true);        // compression = BI_RGB
  view.setUint32(34, pixelArraySize, true);
  view.setInt32(38, 2835, true);      // x ppm (~72dpi)
  view.setInt32(42, 2835, true);      // y ppm
  view.setUint32(46, 0, true);        // colors used
  view.setUint32(50, 0, true);        // important colors

  // Pixel data (bottom-up, BGR, padded)
  let offset = fileHeaderSize + infoHeaderSize;
  for (let y = h - 1; y >= 0; y--) {
    const rowStart = y * w * 4;
    for (let x = 0; x < w; x++) {
      const i = rowStart + x * 4;
      bytes[offset++] = data[i + 2]; // B
      bytes[offset++] = data[i + 1]; // G
      bytes[offset++] = data[i];     // R
    }
    offset += rowSize - w * 3; // pad
  }
  return new Blob([buf], { type: 'image/bmp' });
}

/* --------------------------------------------------------------------------
   11. Custom ICO encoder (single-size, 32-bit BGRA + AND mask).
        Builds a valid .ico wrapping a 32bpp DIB so any browser/icon viewer
        can read it. We render the source drawable into the requested size.
   -------------------------------------------------------------------------- */
function encodeICO(sourceCanvas, size) {
  const s = clamp(size, 1, 256);
  const canvas = makeCanvas(s, s);
  const ctx = getCanvasContext2D(canvas);
  // Preserve transparency; ICO stores BGRA.
  ctx.clearRect(0, 0, s, s);
  // Scale to fit (contain).
  const ratio = Math.min(s / sourceCanvas.width, s / sourceCanvas.height);
  const dw = sourceCanvas.width * ratio;
  const dh = sourceCanvas.height * ratio;
  const dx = (s - dw) / 2, dy = (s - dh) / 2;
  ctx.drawImage(sourceCanvas, dx, dy, dw, dh);
  const { data } = ctx.getImageData(0, 0, s, s);

  const headerSize = 6;
  const dirSize = 16;
  const dibHeaderSize = 40;
  const xorSize = s * s * 4;
  const andSize = s * s / 8; // 1bpp mask
  const imageSize = dibHeaderSize + xorSize + andSize;
  const fileSize = headerSize + dirSize + imageSize;

  const buf = new ArrayBuffer(fileSize);
  const view = new DataView(buf);
  const bytes = new Uint8Array(buf);

  // ICONDIR
  view.setUint16(0, 0, true);    // reserved
  view.setUint16(2, 1, true);    // type = icon
  view.setUint16(4, 1, true);    // count

  // ICONDIRENTRY
  bytes[6] = s >= 256 ? 0 : s;   // width (0 => 256)
  bytes[7] = s >= 256 ? 0 : s;   // height
  bytes[8] = 0;                  // palette
  bytes[9] = 0;                  // reserved
  view.setUint16(10, 1, true);   // planes
  view.setUint16(12, 32, true);  // bpp
  view.setUint32(14, imageSize, true);
  view.setUint32(18, headerSize + dirSize, true); // offset

  // BITMAPINFOHEADER (height = 2*s for ICO)
  const dibOff = headerSize + dirSize;
  view.setUint32(dibOff + 0, dibHeaderSize, true);
  view.setInt32(dibOff + 4, s, true);
  view.setInt32(dibOff + 8, s * 2, true);
  view.setUint16(dibOff + 12, 1, true);
  view.setUint16(dibOff + 14, 32, true);
  view.setUint32(dibOff + 16, 0, true);
  view.setUint32(dibOff + 20, xorSize, true);
  view.setInt32(dibOff + 24, 0, true);
  view.setInt32(dibOff + 28, 0, true);
  view.setUint32(dibOff + 32, 0, true);
  view.setUint32(dibOff + 36, 0, true);

  // XOR image data (BGRA, bottom-up)
  let off = dibOff + dibHeaderSize;
  for (let y = s - 1; y >= 0; y--) {
    for (let x = 0; x < s; x++) {
      const i = (y * s + x) * 4;
      bytes[off++] = data[i + 2]; // B
      bytes[off++] = data[i + 1]; // G
      bytes[off++] = data[i];     // R
      bytes[off++] = data[i + 3]; // A
    }
  }
  // AND mask (1bpp, all zeros => fully visible where alpha says so)
  // Zeroed already by ArrayBuffer init; nothing to write.

  return new Blob([buf], { type: 'image/x-icon' });
}

/* --------------------------------------------------------------------------
   12. Minimal ZIP writer (stored / no compression, CRC32 included).
        Good enough for bundling converted images (already-compressed formats
        don't benefit much from DEFLATE, and this keeps the code dependency-free).
   -------------------------------------------------------------------------- */
const ZIP = (() => {
  const crcTable = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
      t[n] = c >>> 0;
    }
    return t;
  })();
  const crc32 = (bytes) => {
    let c = 0xFFFFFFFF;
    for (let i = 0; i < bytes.length; i++) c = crcTable[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  };
  const u16 = (v, a, o) => { a[o] = v & 0xFF; a[o + 1] = (v >>> 8) & 0xFF; };
  const u32 = (v, a, o) => { a[o] = v & 0xFF; a[o + 1] = (v >>> 8) & 0xFF; a[o + 2] = (v >>> 16) & 0xFF; a[o + 3] = (v >>> 24) & 0xFF; };
  const strBytes = (s) => {
    const out = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 0xFF;
    return out;
  };

  async function zipFiles(files) {
    const chunks = [];
    const central = [];
    let offset = 0;
    for (const { name, data } of files) {
      const bytes = data instanceof Uint8Array ? data : new Uint8Array(await data.arrayBuffer());
      const nameBytes = strBytes(name);
      const crc = crc32(bytes);
      const size = bytes.length;

      // Local file header (signature, version, flags, method=store, mod time, crc, sizes, name len, extra len)
      const lh = new Uint8Array(30 + nameBytes.length);
      u32(0x04034b50, lh, 0);
      u16(20, lh, 4);          // version needed
      u16(0, lh, 6);           // flags
      u16(0, lh, 8);           // method = 0 (stored)
      u16(0, lh, 10);          // mod time
      u16(0, lh, 12);          // mod date
      u32(crc, lh, 14);
      u32(size, lh, 18);
      u32(size, lh, 22);
      u16(nameBytes.length, lh, 26);
      u16(0, lh, 28);
      lh.set(nameBytes, 30);
      chunks.push(lh, bytes);

      // Central directory entry
      const cd = new Uint8Array(46 + nameBytes.length);
      u32(0x02014b50, cd, 0);
      u16(20, cd, 4);          // version made by
      u16(20, cd, 6);          // version needed
      u16(0, cd, 8);
      u16(0, cd, 10);
      u16(0, cd, 12);
      u16(0, cd, 14);
      u32(crc, cd, 16);
      u32(size, cd, 20);
      u32(size, cd, 24);
      u16(nameBytes.length, cd, 28);
      u16(0, cd, 30);          // extra len
      u16(0, cd, 32);          // comment len
      u16(0, cd, 34);          // disk number
      u16(0, cd, 36);          // internal attrs
      u32(0, cd, 38);          // external attrs
      u32(offset, cd, 42);     // local header offset
      cd.set(nameBytes, 46);
      central.push(cd);

      offset += lh.length + bytes.length;
    }

    const cdStart = offset;
    let cdSize = 0;
    central.forEach((c) => cdSize += c.length);
    chunks.push(...central);

    // End of central directory record
    const eocd = new Uint8Array(22);
    u32(0x06054b50, eocd, 0);
    u16(0, eocd, 4);
    u16(0, eocd, 6);
    u16(central.length, eocd, 8);
    u16(central.length, eocd, 10);
    u32(cdSize, eocd, 12);
    u32(cdStart, eocd, 16);
    u16(0, eocd, 20);
    chunks.push(eocd);

    return new Blob(chunks, { type: 'application/zip' });
  }

  return { zipFiles };
})();

/* --------------------------------------------------------------------------
   13. Filename building
   -------------------------------------------------------------------------- */
function buildFilename(item) {
  const tpl = els.nameTemplate.value.trim() || '{name}.{ext}';
  const idx = String(state.items.indexOf(item) + 1);
  return tpl
    .replace(/\{name\}/g, item.name)
    .replace(/\{ext\}/g, item.outExt)
    .replace(/\{w\}/g, item.outW || item.naturalW)
    .replace(/\{h\}/g, item.outH || item.naturalH)
    .replace(/\{i\}/g, idx);
}

/* --------------------------------------------------------------------------
   14. Reading settings
   -------------------------------------------------------------------------- */
const settings = {
  get outMime() {
    const opt = els.outFormat.options[els.outFormat.selectedIndex];
    return { mime: els.outFormat.value, ext: opt.dataset.ext || OUTPUT_MIME_TO_EXT[els.outFormat.value] || 'img' };
  },
  get quality() { return parseInt(els.quality.value, 10) / 100; },
  get keepRatio() { return els.keepRatio.checked; },
  get bgFill() { return els.bgFillCheck.checked; },
  get bgColor() { return els.bgColor.value; },
  get targetW() { return parseInt(els.resizeW.value, 10) || null; },
  get targetH() { return parseInt(els.resizeH.value, 10) || null; },
};

function computeSize(natW, natH, targetW, targetH, keepRatio) {
  if (!targetW && !targetH) return { w: natW, h: natH };
  if (keepRatio) {
    if (targetW && targetH) {
      const ratio = Math.min(targetW / natW, targetH / natH);
      return { w: Math.round(natW * ratio), h: Math.round(natH * ratio) };
    }
    if (targetW) return { w: targetW, h: Math.round(natH * targetW / natW) };
    return { w: Math.round(natW * targetH / natH), h: targetH };
  }
  return { w: targetW || natW, h: targetH || natH };
}

/* --------------------------------------------------------------------------
   15. Core conversion
   -------------------------------------------------------------------------- */
async function convertItem(item) {
  const { drawable, width: natW, height: natH, isBitmap } = await decodeToDrawable(item.file);
  item.naturalW = natW;
  item.naturalH = natH;

  const { w, h } = computeSize(natW, natH, settings.targetW, settings.targetH, settings.keepRatio);
  item.outW = w;
  item.outH = h;

  const { mime, ext } = settings.outMime;
  item.outExt = ext;

  let canvas = drawableToCanvas(drawable, w, h);

  // JPEG & BMP cannot store transparency; flatten if requested (or auto for alpha outputs).
  const needsFlatten = mime === 'image/jpeg' || mime === 'image/bmp';
  if (needsFlatten) {
    canvas = flattenCanvas(canvas, settings.bgFill ? settings.bgColor : '#ffffff');
  } else if (settings.bgFill && mime !== 'image/x-icon') {
    canvas = flattenCanvas(canvas, settings.bgColor);
  }

  let blob;
  if (mime === 'image/bmp') {
    blob = encodeBMP(canvas);
  } else if (mime === 'image/x-icon') {
    // Use the largest edge as the icon size, capped at 256.
    const icoSize = Math.min(256, Math.max(w, h, 16));
    blob = encodeICO(canvas, icoSize);
  } else {
    blob = await canvasToBlob(canvas, mime, settings.quality);
  }

  if (isBitmap && drawable.close) try { drawable.close(); } catch (_) {}

  item.outBlob = blob;
  item.outSize = blob.size;
  if (item.outUrl) URL.revokeObjectURL(item.outUrl);
  item.outUrl = URL.createObjectURL(blob);
  item.status = 'done';
  return item;
}

/* --------------------------------------------------------------------------
   16. Adding files
   -------------------------------------------------------------------------- */
const ACCEPTED = new Set(INPUT_EXT);

function extOf(filename) {
  const m = /\.([a-z0-9]+)$/i.exec(filename);
  return m ? m[1].toLowerCase() : '';
}

async function addFiles(fileList) {
  const files = Array.from(fileList || []);
  if (!files.length) return;
  const accepted = [], rejected = [];
  for (const f of files) {
    const ext = extOf(f.name);
    const okByExt = ACCEPTED.has(ext);
    const okByType = f.type && f.type.startsWith('image/');
    if (okByExt || okByType || f.type === 'image/svg+xml') accepted.push(f);
    else rejected.push(f.name);
  }
  if (rejected.length) toast({ type: 'error', title: 'Some files skipped', message: `${rejected.length} unsupported file(s): ${rejected.slice(0, 3).join(', ')}${rejected.length > 3 ? '…' : ''}` });

  for (const f of accepted) {
    const ext = extOf(f.name) || 'img';
    const id = ++state.seq;
    const item = {
      id, file: f, name: f.name.replace(/\.[a-z0-9]+$/i, '') || `image-${id}`,
      ext, srcType: f.type || 'image/*',
      origSize: f.size, origUrl: URL.createObjectURL(f),
      status: 'pending', error: null,
    };
    state.items.push(item);
  }

  renderCards();
  updateButtons();
  if (accepted.length) toast({ type: 'info', title: `${accepted.length} image(s) added`, message: 'Press "Convert all" when ready.' });
}

/* --------------------------------------------------------------------------
   17. Rendering
   -------------------------------------------------------------------------- */
function renderCards() {
  const grid = els.cardGrid;
  if (!state.items.length) {
    els.emptyState.style.display = '';
    grid.innerHTML = '';
    els.downloadAll.hidden = true;
    return;
  }
  els.emptyState.style.display = 'none';
  grid.innerHTML = '';

  // Render lazily: build a document fragment, then append once.
  const frag = document.createDocumentFragment();
  for (const item of state.items) frag.appendChild(buildCard(item));
  grid.appendChild(frag);
}

function buildCard(item) {
  const card = document.createElement('article');
  card.className = 'card';
  card.dataset.id = item.id;

  const statusLabel = item.status === 'done' ? 'Done' : item.status === 'error' ? 'Failed' : item.status === 'converting' ? 'Working' : 'Queued';
  const statusClass = item.status === 'done' ? 'is-done' : item.status === 'error' ? 'is-error' : '';
  const sizeDelta = item.outSize != null ? item.outSize - item.origSize : null;
  const deltaLabel = sizeDelta == null ? '—' : (sizeDelta <= 0 ? '−' + formatBytes(Math.abs(sizeDelta)) : '+' + formatBytes(sizeDelta));
  const deltaClass = sizeDelta == null ? '' : sizeDelta <= 0 ? 'down' : 'up';

  card.innerHTML =
    `<div class="card__preview">
      <div class="checker" aria-hidden="true"></div>
      <span class="card__badge">${escapeHtml(item.ext)}</span>
      <span class="card__status ${statusClass}">
        ${item.status === 'converting' ? '<span class="spinner" aria-hidden="true"></span>' : ''}
        ${statusLabel}
      </span>
      <img class="card__thumb" src="${item.outUrl || item.origUrl}" alt="Preview of ${escapeHtml(item.name)}" loading="lazy" />
    </div>
    <div class="card__body">
      <div class="card__name" title="${escapeHtml(item.name)}.${escapeHtml(item.outExt || item.ext)}">${escapeHtml(item.name)}.${escapeHtml(item.outExt || item.ext)}</div>
      <dl class="card__meta">
        <dt>Original</dt><dd>${formatBytes(item.origSize)}</dd>
        <dt>Converted</dt><dd>${item.outSize != null ? formatBytes(item.outSize) : '—'}</dd>
        <dt>Dimensions</dt><dd>${item.naturalW || '—'}×${item.naturalH || '—'}${item.outW ? ' → ' + item.outW + '×' + item.outH : ''}</dd>
        <dt>Change</dt><dd class="delta ${deltaClass}">${deltaLabel}</dd>
      </dl>
      ${item.status === 'error' ? `<p class="field__note" style="color:var(--c-error-400)">${escapeHtml(item.error || 'Conversion failed')}</p>` : ''}
      <div class="card__actions">
        <button class="btn btn--sm btn--primary ripple" data-act="download" ${item.status !== 'done' ? 'disabled' : ''}>Download</button>
        <button class="btn btn--sm btn--ghost ripple" data-act="convert" ${item.status === 'converting' ? 'disabled' : ''}>Convert</button>
        <button class="icon-action" data-act="copy" title="Copy converted image" aria-label="Copy converted image to clipboard" ${item.status !== 'done' ? 'disabled' : ''}>
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h8"/></svg>
        </button>
        <button class="icon-action" data-act="compare" title="Compare before/after" aria-label="Compare before and after" ${item.status !== 'done' ? 'disabled' : ''}>
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M12 5v14"/></svg>
        </button>
        <button class="icon-action" data-act="remove" title="Remove" aria-label="Remove this image">
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/></svg>
        </button>
      </div>
    </div>`;

  card.addEventListener('click', onCardAction);
  return card;
}

function onCardAction(e) {
  const btn = e.target.closest('[data-act]');
  if (!btn) return;
  const card = e.currentTarget;
  const id = parseInt(card.dataset.id, 10);
  const item = state.items.find((i) => i.id === id);
  if (!item) return;
  const act = btn.dataset.act;

  if (act === 'remove') removeItem(item);
  else if (act === 'download') downloadItem(item);
  else if (act === 'convert') convertOne(item);
  else if (act === 'copy') copyToClipboard(item);
  else if (act === 'compare') openCompare(item, card);
}

function updateCard(item) {
  const card = els.cardGrid.querySelector(`.card[data-id="${item.id}"]`);
  if (!card) return;
  const fresh = buildCard(item);
  fresh.addEventListener('click', onCardAction);
  card.replaceWith(fresh);
}

/* --------------------------------------------------------------------------
   18. Actions
   -------------------------------------------------------------------------- */
function removeItem(item) {
  state.items = state.items.filter((i) => i.id !== item.id);
  if (item.origUrl) URL.revokeObjectURL(item.origUrl);
  if (item.outUrl) URL.revokeObjectURL(item.outUrl);
  renderCards();
  updateButtons();
}

function downloadItem(item) {
  if (!item.outBlob) return;
  const a = document.createElement('a');
  a.href = item.outUrl;
  a.download = buildFilename(item);
  document.body.appendChild(a);
  a.click();
  a.remove();
}

async function convertOne(item) {
  if (state.converting) { toast({ type: 'info', title: 'A batch is running', message: 'Please wait for it to finish.' }); return; }
  item.status = 'converting'; item.error = null; updateCard(item);
  try {
    await convertItem(item);
    updateCard(item);
    toast({ type: 'success', title: 'Converted', message: `${item.name}.${item.outExt} · ${formatBytes(item.outSize)}` });
  } catch (err) {
    item.status = 'error'; item.error = err.message; updateCard(item);
    toast({ type: 'error', title: 'Conversion failed', message: err.message });
  }
  updateButtons();
}

async function copyToClipboard(item) {
  if (!item.outBlob) return;
  try {
    if (navigator.clipboard && window.ClipboardItem) {
      await navigator.clipboard.write([new ClipboardItem({ [item.outBlob.type]: item.outBlob })]);
      toast({ type: 'success', title: 'Copied', message: 'Image copied to clipboard.' });
    } else {
      toast({ type: 'error', title: 'Not supported', message: 'Your browser cannot copy images to the clipboard.' });
    }
  } catch (err) {
    toast({ type: 'error', title: 'Copy failed', message: err.message });
  }
}

/* --------------------------------------------------------------------------
   19. Batch conversion + progress
   -------------------------------------------------------------------------- */
async function convertAll() {
  if (state.converting) return;
  const pending = state.items.filter((i) => i.status !== 'done');
  if (!pending.length) { toast({ type: 'info', title: 'Nothing to convert' }); return; }

  state.converting = true;
  els.convertAllBtn.disabled = true;
  els.clearAllBtn.disabled = true;
  showProgress(pending.length);

  let done = 0, failed = 0;
  for (const item of pending) {
    item.status = 'converting'; item.error = null; updateCard(item);
    try {
      await convertItem(item);
      done++;
    } catch (err) {
      item.status = 'error'; item.error = err.message; failed++;
    }
    updateCard(item);
    updateProgress(++done + failed, pending.length);
    // Yield to the event loop so the UI stays responsive.
    await new Promise((r) => setTimeout(r, 0));
  }

  state.converting = false;
  hideProgress();
  updateButtons();

  if (failed) toast({ type: 'error', title: 'Batch complete with issues', message: `${done} converted, ${failed} failed.` });
  else toast({ type: 'success', title: 'Batch complete', message: `${done} image(s) converted.` });

  if (done) {
    els.downloadAll.hidden = false;
    updateZipInfo();
  }
}

function showProgress(total) {
  els.progressBar.hidden = false;
  els.progressFill.style.width = '0%';
  els.progressCount.textContent = `0 / ${total}`;
  els.progressText.textContent = 'Converting…';
}
function updateProgress(done, total) {
  els.progressFill.style.width = Math.round((done / total) * 100) + '%';
  els.progressCount.textContent = `${done} / ${total}`;
}
function hideProgress() {
  els.progressText.textContent = 'Done';
  setTimeout(() => { els.progressBar.hidden = true; }, 900);
}

function updateZipInfo() {
  const done = state.items.filter((i) => i.status === 'done');
  const total = done.reduce((s, i) => s + (i.outSize || 0), 0);
  els.zipInfo.textContent = `${done.length} file${done.length === 1 ? '' : 's'} · ~${formatBytes(total)}`;
}

/* --------------------------------------------------------------------------
   20. Download all as ZIP
   -------------------------------------------------------------------------- */
async function downloadZip() {
  const done = state.items.filter((i) => i.status === 'done');
  if (!done.length) return;
  toast({ type: 'info', title: 'Packaging ZIP…' });
  try {
    const files = await Promise.all(done.map(async (i) => ({ name: buildFilename(i), data: await i.outBlob.arrayBuffer().then((b) => new Uint8Array(b)) })));
    // Avoid filename collisions.
    const seen = new Set();
    files.forEach((f) => {
      if (seen.has(f.name)) {
        const dot = f.name.lastIndexOf('.');
        const base = dot > 0 ? f.name.slice(0, dot) : f.name;
        const ext = dot > 0 ? f.name.slice(dot) : '';
        let n = 1; let next = `${base} (${n})${ext}`;
        while (seen.has(next)) { n++; next = `${base} (${n})${ext}`; }
        f.name = next;
      }
      seen.add(f.name);
    });
    const zip = await ZIP.zipFiles(files);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(zip);
    a.download = 'pixelforge-converted.zip';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    toast({ type: 'success', title: 'ZIP ready', message: `${files.length} files downloaded.` });
  } catch (err) {
    toast({ type: 'error', title: 'ZIP failed', message: err.message });
  }
}

/* --------------------------------------------------------------------------
   21. Before/After compare modal
   -------------------------------------------------------------------------- */
function openCompare(item, anchor) {
  const overlay = document.createElement('div');
  overlay.className = 'compare-modal';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-label', 'Before and after comparison');
  overlay.innerHTML =
    `<div class="compare-modal__panel glass">
      <div class="compare-modal__head">
        <h3>Before / After</h3>
        <button class="icon-action" data-act="close" aria-label="Close comparison">
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6 6 18"/></svg>
        </button>
      </div>
      <div class="compare" id="cmp">
        <div class="compare__layer compare__before"><img src="${item.origUrl}" alt="Original image" /></div>
        <div class="compare__layer compare__after"><img src="${item.outUrl}" alt="Converted image" /></div>
        <span class="compare__tag compare__tag--before">Before</span>
        <span class="compare__tag compare__tag--after">After</span>
        <div class="compare__handle" id="cmpHandle" tabindex="0" role="slider" aria-label="Comparison slider" aria-valuemin="0" aria-valuemax="100" aria-valuenow="50"></div>
      </div>
      <p class="field__note">Drag the handle, or use left/right arrow keys.</p>
    </div>`;
  document.body.appendChild(overlay);

  const cmp = overlay.querySelector('#cmp');
  const handle = overlay.querySelector('#cmpHandle');
  const before = cmp.querySelector('.compare__before');
  const after = cmp.querySelector('.compare__after');

  const setPos = (pct) => {
    pct = clamp(pct, 0, 100);
    handle.style.left = pct + '%';
    before.style.clipPath = `inset(0 ${100 - pct}% 0 0)`;
    after.style.clipPath = `inset(0 0 0 ${pct}%)`;
    handle.setAttribute('aria-valuenow', Math.round(pct));
  };
  setPos(50);

  let dragging = false;
  const onMove = (e) => {
    if (!dragging) return;
    const rect = cmp.getBoundingClientRect();
    const x = (e.touches ? e.touches[0].clientX : e.clientX) - rect.left;
    setPos((x / rect.width) * 100);
  };
  handle.addEventListener('pointerdown', (e) => { dragging = true; try { handle.setPointerCapture(e.pointerId); } catch (_) {} });
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', () => { dragging = false; });
  handle.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowLeft') setPos(parseFloat(handle.style.left || '50') - 2);
    if (e.key === 'ArrowRight') setPos(parseFloat(handle.style.left || '50') + 2);
  });

  const close = () => {
    window.removeEventListener('pointermove', onMove);
    overlay.remove();
  };
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay || e.target.closest('[data-act="close"]')) close();
  });
  document.addEventListener('keydown', function esc(e) {
    if (e.key === 'Escape') { close(); document.removeEventListener('keydown', esc); }
  });
}

/* --------------------------------------------------------------------------
   22. Clear all / reset settings
   -------------------------------------------------------------------------- */
function clearAll() {
  if (!state.items.length) return;
  if (!confirm('Remove all images? This cannot be undone.')) return;
  state.items.forEach((i) => { if (i.origUrl) URL.revokeObjectURL(i.origUrl); if (i.outUrl) URL.revokeObjectURL(i.outUrl); });
  state.items = [];
  renderCards();
  updateButtons();
  els.downloadAll.hidden = true;
  toast({ type: 'info', title: 'Cleared', message: 'All images removed.' });
}

const DEFAULT_SETTINGS = { outFormat: 'image/png', quality: '92', resizeW: '', resizeH: '', keepRatio: true, nameTemplate: '{name}.{ext}', bgFillCheck: false, bgColor: '#ffffff' };
function resetSettings() {
  els.outFormat.value = DEFAULT_SETTINGS.outFormat;
  els.quality.value = DEFAULT_SETTINGS.quality;
  els.resizeW.value = DEFAULT_SETTINGS.resizeW;
  els.resizeH.value = DEFAULT_SETTINGS.resizeH;
  els.keepRatio.checked = DEFAULT_SETTINGS.keepRatio;
  els.nameTemplate.value = DEFAULT_SETTINGS.nameTemplate;
  els.bgFillCheck.checked = DEFAULT_SETTINGS.bgFillCheck;
  els.bgColor.value = DEFAULT_SETTINGS.bgColor;
  syncQualityFill();
  syncQualityVisibility();
  syncBgVisibility();
  toast({ type: 'info', title: 'Settings reset' });
}

/* --------------------------------------------------------------------------
   23. Settings UI wiring
   -------------------------------------------------------------------------- */
function syncQualityFill() {
  const v = els.quality.value;
  els.qualityValue.textContent = v;
  const pct = ((v - els.quality.min) / (els.quality.max - els.quality.min)) * 100;
  els.quality.style.setProperty('--fill', pct + '%');
}
function syncQualityVisibility() {
  const mime = els.outFormat.value;
  const show = mime === 'image/jpeg' || mime === 'image/webp';
  els.qualityField.style.display = show ? '' : 'none';
}
function syncBgVisibility() {
  els.bgField.hidden = !els.bgFillCheck.checked;
}

/* Aspect ratio sync: editing one dimension updates the other when locked. */
let ratioLockNat = null;
function onResizeInput(which) {
  if (!settings.keepRatio) return;
  // Use the first item's natural size as a reference if present.
  if (!ratioLockNat) {
    const ref = state.items.find((i) => i.naturalW);
    if (ref) ratioLockNat = { w: ref.naturalW, h: ref.naturalH };
  }
  if (!ratioLockNat) return;
  if (which === 'w' && settings.targetW) els.resizeH.value = Math.round(ratioLockNat.h * settings.targetW / ratioLockNat.w);
  if (which === 'h' && settings.targetH) els.resizeW.value = Math.round(ratioLockNat.w * settings.targetH / ratioLockNat.h);
}

/* --------------------------------------------------------------------------
   24. Drag & drop + paste + file picker
   -------------------------------------------------------------------------- */
function initFileEntry() {
  const dz = els.dropzone;
  const input = els.fileInput;
  const browse = els.browseBtn;

  dz.addEventListener('click', (e) => { if (e.target !== browse) input.click(); });
  browse.addEventListener('click', (e) => { e.stopPropagation(); input.click(); });
  dz.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); } });
  input.addEventListener('change', () => { addFiles(input.files); input.value = ''; });

  ['dragenter', 'dragover'].forEach((ev) =>
    dz.addEventListener(ev, (e) => { e.preventDefault(); e.stopPropagation(); dz.classList.add('is-dragover'); els.dropOverlay.hidden = false; })
  );
  ['dragleave', 'dragend'].forEach((ev) =>
    dz.addEventListener(ev, (e) => { e.preventDefault(); e.stopPropagation(); if (e.target === dz) { dz.classList.remove('is-dragover'); els.dropOverlay.hidden = true; } })
  );
  dz.addEventListener('drop', (e) => {
    e.preventDefault(); e.stopPropagation();
    dz.classList.remove('is-dragover'); els.dropOverlay.hidden = true;
    if (e.dataTransfer?.files?.length) addFiles(e.dataTransfer.files);
  });

  // Whole-page drop
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', (e) => {
    e.preventDefault();
    if (e.dataTransfer?.files?.length && !e.target.closest('#dropzone')) addFiles(e.dataTransfer.files);
  });

  // Paste from clipboard
  window.addEventListener('paste', (e) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    const files = [];
    for (const it of items) {
      if (it.kind === 'file' && it.type.startsWith('image/')) {
        const f = it.getAsFile();
        if (f) files.push(new File([f], f.name || `pasted-${Date.now()}.png`, { type: f.type }));
      }
    }
    if (files.length) { addFiles(files); toast({ type: 'info', title: 'Pasted', message: `${files.length} image(s) from clipboard.` }); }
  });
}

/* --------------------------------------------------------------------------
   25. Button states
   -------------------------------------------------------------------------- */
function updateButtons() {
  const has = state.items.length > 0;
  els.convertAllBtn.disabled = !has || state.converting;
  els.clearAllBtn.disabled = !has || state.converting;
  const anyDone = state.items.some((i) => i.status === 'done');
  els.downloadAll.hidden = !anyDone;
  if (anyDone) updateZipInfo();
}

/* --------------------------------------------------------------------------
   26. Output size estimation (rough, based on a downsampled sample)
   -------------------------------------------------------------------------- */
function estimateOutputSize() {
  // Lightweight: estimate using a small sample render. Runs lazily and only
  // updates an info line if present. (Hook available for future use.)
}

/* --------------------------------------------------------------------------
   27. Init
   -------------------------------------------------------------------------- */
function cacheEls() {
  els.themeToggle = $('#themeToggle');
  els.toastRegion = $('#toastRegion');
  els.dropzone = $('#dropzone');
  els.dropOverlay = $('#dropOverlay');
  els.fileInput = $('#fileInput');
  els.browseBtn = $('#browseBtn');
  els.convertAllBtn = $('#convertAllBtn');
  els.clearAllBtn = $('#clearAllBtn');
  els.outFormat = $('#outFormat');
  els.quality = $('#quality');
  els.qualityValue = $('#qualityValue');
  els.qualityField = $('#qualityField');
  els.qualityNote = $('#qualityNote');
  els.resizeW = $('#resizeW');
  els.resizeH = $('#resizeH');
  els.keepRatio = $('#keepRatio');
  els.nameTemplate = $('#nameTemplate');
  els.bgFillCheck = $('#bgFillCheck');
  els.bgField = $('#bgField');
  els.bgColor = $('#bgColor');
  els.resetSettingsBtn = $('#resetSettingsBtn');
  els.cardGrid = $('#cardGrid');
  els.emptyState = $('#emptyState');
  els.progressBar = $('#progressBar');
  els.progressFill = $('#progressFill');
  els.progressText = $('#progressText');
  els.progressCount = $('#progressCount');
  els.downloadAll = $('#downloadAll');
  els.downloadZipBtn = $('#downloadZipBtn');
  els.zipInfo = $('#zipInfo');
}

function init() {
  cacheEls();
  Theme.init();
  initRipple();
  initHeaderScroll();
  initFileEntry();

  els.convertAllBtn.addEventListener('click', convertAll);
  els.clearAllBtn.addEventListener('click', clearAll);
  els.resetSettingsBtn.addEventListener('click', resetSettings);
  els.downloadZipBtn.addEventListener('click', downloadZip);

  els.outFormat.addEventListener('change', syncQualityVisibility);
  els.quality.addEventListener('input', syncQualityFill);
  els.bgFillCheck.addEventListener('change', syncBgVisibility);
  els.resizeW.addEventListener('input', () => onResizeInput('w'));
  els.resizeH.addEventListener('input', () => onResizeInput('h'));

  syncQualityFill();
  syncQualityVisibility();
  syncBgVisibility();

  renderCards();
  toast({ type: 'info', title: 'Welcome to Pixel Forge', message: 'Everything runs locally — your images never leave this device.', timeout: 5000 });
}

document.addEventListener('DOMContentLoaded', init);
