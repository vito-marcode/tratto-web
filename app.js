import * as drive from './drive.js?v=202612150413';
import { bounds, css, drawAll, drawInk, drawPaper, images, pageArea, shapePath, BOXED, thumbnail, FONT, LINE } from './render.js?v=202612150413';
import { CLIENT_ID } from './config.js?v=202612150413';

const $ = s => document.querySelector(s);
const el = (tag, attrs = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) k.startsWith('on') ? e.addEventListener(k.slice(2), v) : e.setAttribute(k, v);
  e.append(...kids);
  return e;
};
const icon = name => el('span', { class: 'ms' }, name);
const r2 = v => Math.round(v * 100) / 100;

// ---- pens (as on the tablet: each with its own width and colour) -----------------------

const PEN_PALETTE = [0xFF000000, 0xFF1F2A44, 0xFF757575, 0xFFFFFFFF, 0xFF1565C0, 0xFF29B6F6, 0xFF00897B,
  0xFF2E7D32, 0xFF7CB342, 0xFFFBC02D, 0xFFEF6C00, 0xFFC62828, 0xFFEC407A, 0xFF6A1B9A];
const HL_PALETTE = [0xFFFFEB3B, 0xFF76FF03, 0xFF40C4FF, 0xFFFF80AB, 0xFFFFAB40, 0xFFB388FF, 0xFF64FFDA, 0xFFFF5252];
const PENS = {
  FOUNTAIN: { label: 'Stilografica', icon: 'ink_pen', min: 1, max: 12, w: 4, color: 0xFF1F2A44 },
  BALLPOINT: { label: 'Biro', icon: 'stylus', min: 1, max: 12, w: 3, color: 0xFF1F2A44 },
  PENCIL: { label: 'Matita', icon: 'edit', min: 1, max: 12, w: 3, color: 0xFF424242 },
  HIGHLIGHTER: { label: 'Evidenziatore', icon: 'ink_highlighter', min: 8, max: 60, w: 26, color: 0xFFFFEB3B },
};
const TEXT_SIZES = [['Piccolo', 0.016], ['Medio', 0.022], ['Grande', 0.032], ['Titolo', 0.048]];
const saved = JSON.parse(localStorage.getItem('tratto.pens') || '{}');
const pens = Object.fromEntries(Object.entries(PENS).map(([k, p]) => [k, { w: saved[k]?.w ?? p.w, color: saved[k]?.color ?? p.color }]));
const settings = { tool: localStorage.getItem('tratto.tool') || 'BALLPOINT', fingerDraws: localStorage.getItem('tratto.finger') === '1',
  textColor: Number(localStorage.getItem('tratto.textColor') || 0xFF1F2A44), textSize: Number(localStorage.getItem('tratto.textSize') || 0.022) };
const savePrefs = () => {
  localStorage.setItem('tratto.pens', JSON.stringify(pens)); localStorage.setItem('tratto.tool', settings.tool);
  localStorage.setItem('tratto.finger', settings.fingerDraws ? '1' : '0');
  localStorage.setItem('tratto.textColor', settings.textColor); localStorage.setItem('tratto.textSize', settings.textSize);
};

// ---- Drive state ----------------------------------------------------------------------

/**
 * noteId → { fileId, md5, note }. Changes are detected by the file's MD5 and then by content:
 * Drive's `version` moves by itself, without edits, and must not be read as a change.
 */
const notes = new Map();
/** image name → fileId */
const imageFiles = new Map();
const imageCache = new Map();
images.get = name => {
  const c = imageCache.get(name);
  if (c instanceof HTMLImageElement) return c.complete ? c : null;
  if (c === undefined && imageFiles.has(name)) {
    imageCache.set(name, 'loading');
    drive.downloadBlob(imageFiles.get(name)).then(b => {
      const img = new Image();
      img.onload = () => { imageCache.set(name, img); editor?.invalidate(); renderList(); };
      img.src = URL.createObjectURL(b);
    }).catch(() => imageCache.delete(name));
  }
  return null;
};

/** The content that matters (no `updated`), with sorted keys and 2-decimal numbers: equal key = same note. */
function key(n) {
  const norm = v => Array.isArray(v) ? v.map(norm) : v && typeof v === 'object'
    ? Object.fromEntries(Object.keys(v).sort().map(k => [k, norm(v[k])])) : typeof v === 'number' ? r2(v) : v;
  return JSON.stringify(norm({ title: n.title, paper: n.paper, ext: !!n.ext, elements: n.elements }));
}

/** Three-way merge, as on the tablet: Drive's copy with what was added/changed/deleted here on top. */
function merge(base, ours, theirs) {
  const k = e => key({ elements: [e] });
  const b = new Map(base.elements.map(e => [e.id, e])), o = new Map(ours.elements.map(e => [e.id, e]));
  const deletedHere = new Set([...b.keys()].filter(id => !o.has(id)));
  const changedHere = new Map(ours.elements.filter(e => b.has(e.id) && k(b.get(e.id)) !== k(e)).map(e => [e.id, e]));
  const theirIds = new Set(theirs.elements.map(e => e.id));
  const elements = [...theirs.elements.filter(e => !deletedHere.has(e.id)).map(e => changedHere.get(e.id) || e),
    ...ours.elements.filter(e => (!b.has(e.id) || changedHere.has(e.id)) && !theirIds.has(e.id))];
  const pick = f => (ours[f] !== base[f] ? ours[f] : theirs[f]);
  return { ...theirs, title: pick('title'), paper: pick('paper'), ext: pick('ext'), updated: Math.max(ours.updated, theirs.updated), elements };
}

const fileName = n => `${n.title.trim() || 'Nota senza titolo'} (${n.id.slice(0, 8)}).tratto.json`;
const encode = n => JSON.stringify(n);

async function refresh() {
  setStatus('Aggiorno…');
  const files = await drive.list();
  imageFiles.clear();
  const seen = new Set();
  await Promise.all(files.map(async f => {
    const p = f.appProperties || {};
    if (p.kind === 'image' && p.image) imageFiles.set(p.image, f.id);
    if (p.kind !== 'note' || !p.noteId) return;
    seen.add(p.noteId);
    const have = notes.get(p.noteId);
    if (have && have.md5 === f.md5Checksum) return;
    if (editor?.note.id === p.noteId) return; // open here: the editor checks it itself
    const note = JSON.parse(await drive.downloadText(f.id));
    notes.set(p.noteId, { fileId: f.id, md5: f.md5Checksum, note, thumb: null });
  }));
  for (const id of [...notes.keys()]) if (!seen.has(id) && editor?.note.id !== id) notes.delete(id);
  setStatus('');
  renderList();
}

async function saveNote(note, entry) {
  const meta = { name: fileName(note), appProperties: { kind: 'note', noteId: note.id } };
  const r = await drive.upload(entry?.fileId || null, meta, encode(note), 'application/json');
  const e = { fileId: r.id, md5: r.md5Checksum, note, thumb: null };
  notes.set(note.id, e);
  return e;
}

// ---- list -----------------------------------------------------------------------------

let editor = null;
const statusEl = () => $('#status');
function setStatus(s) { const e = statusEl(); if (e) e.textContent = s; }

function renderList() {
  if (editor) return;
  const grid = $('#grid');
  if (!grid) return;
  grid.replaceChildren();
  const all = [...notes.values()].sort((a, b) => b.note.updated - a.note.updated);
  if (!all.length) grid.append(el('p', { class: 'empty' }, 'Nessuna nota. Crea una nota qui o sul tablet.'));
  for (const e of all) {
    e.thumb ??= thumbnail(e.note, 240, 312);
    const n = e.note;
    grid.append(el('div', { class: 'card', onclick: () => openNote(n.id) },
      e.thumb,
      el('div', { class: 'card-title' }, n.title.trim() || 'Nota senza titolo'),
      el('div', { class: 'card-date' }, new Date(n.updated).toLocaleString('it-IT', { dateStyle: 'medium', timeStyle: 'short' })),
      el('button', { class: 'card-menu', title: 'Elimina', onclick: ev => { ev.stopPropagation(); deleteNote(n.id); } }, icon('delete')),
    ));
  }
}

async function deleteNote(id) {
  const e = notes.get(id);
  if (!e || !confirm(`Eliminare «${e.note.title.trim() || 'Nota senza titolo'}»? Verrà spostata nel cestino di Drive e sparirà anche dal tablet.`)) return;
  await drive.trash(e.fileId);
  notes.delete(id);
  renderList();
}

async function newNote() {
  const now = Date.now();
  const note = { v: 1, id: crypto.randomUUID(), title: '', created: now, updated: now, paper: localStorage.getItem('tratto.paper') || 'LINES', pageWidth: 1440, elements: [] };
  await saveNote(note, null);
  openNote(note.id);
}

function showList() {
  editor?.close(); editor = null;
  document.body.replaceChildren(
    el('header', {},
      el('h1', {}, 'Tratto'),
      el('span', { id: 'status' }),
      el('button', { title: 'Aggiorna', onclick: () => refresh().catch(fail) }, icon('refresh')),
      el('button', { class: 'primary', onclick: () => newNote().catch(fail) }, icon('add'), 'Nuova nota'),
      el('button', { title: 'Esci', onclick: () => { drive.signOut(); location.reload(); } }, icon('logout')),
    ),
    el('main', { id: 'grid' }),
  );
  renderList();
}

function openNote(id) {
  const e = notes.get(id);
  if (!e) return;
  editor = new Editor(e.note, e.md5);
}

function fail(err) {
  if (err?.message === 'auth') return;
  console.error(err);
  setStatus('Errore: ' + (err?.message || err));
}

// ---- editor ---------------------------------------------------------------------------

class Editor {
  constructor(note, md5) {
    this.note = structuredClone(note);
    this.base = structuredClone(note); // as last loaded/saved: the base for merging
    this.md5 = md5;
    this.undo = []; this.redo = [];
    this.dirty = false;
    this.nextId = Date.now() * 1000;
    this.buildUi();
    this.canvas = $('#page');
    this.ctx = this.canvas.getContext('2d');
    this.cache = document.createElement('canvas');
    this.s = 1; this.tx = 0; this.ty = 0;
    this.live = null; this.pointers = new Map();
    this.fit();
    this.bind();
    this.poll = setInterval(() => this.checkRemote(), 30000);
  }

  // UI ------------------------------------------------------------------------
  buildUi() {
    const tools = [...Object.entries(PENS).map(([k, p]) => [k, p.label, p.icon]), ['ERASER', 'Gomma', 'ink_eraser'], ['TEXT', 'Testo', 'title']];
    document.body.replaceChildren(
      el('header', { class: 'editor-bar' },
        el('button', { title: 'Torna alle note', onclick: () => this.back() }, icon('arrow_back')),
        el('input', { id: 'title', placeholder: 'Titolo', value: this.note.title, oninput: ev => { this.note.title = ev.target.value; this.changed(false); } }),
        el('button', { id: 'undo', title: 'Annulla (Ctrl+Z)', onclick: () => this.doUndo() }, icon('undo')),
        el('button', { id: 'redo', title: 'Ripeti (Ctrl+Shift+Z)', onclick: () => this.doRedo() }, icon('redo')),
        el('span', { class: 'sep' }),
        ...tools.map(([k, label, ic]) => el('button', { class: 'tool', 'data-tool': k, title: label, onclick: () => this.setTool(k) }, icon(ic))),
        el('span', { class: 'sep' }),
        el('div', { id: 'options' }),
        el('span', { class: 'grow' }),
        el('select', { id: 'paper', title: 'Carta', onchange: ev => { this.note.paper = ev.target.value; localStorage.setItem('tratto.paper', ev.target.value); this.changed(false); this.invalidate(); } },
          ...[['LINES', 'Righe'], ['GRID', 'Quadretti'], ['DOTS', 'Puntini'], ['BLANK', 'Bianca']].map(([v, t]) => el('option', { value: v }, t))),
        el('button', { id: 'finger', title: 'Scrivere anche col dito (tablet)', onclick: () => { settings.fingerDraws = !settings.fingerDraws; savePrefs(); this.syncUi(); } }, icon('touch_app')),
        el('button', { title: 'Adatta alla finestra', onclick: () => { this.fit(); this.invalidate(); } }, icon('fit_screen')),
        el('span', { id: 'status' }),
      ),
      el('div', { id: 'stage' }, el('canvas', { id: 'page' })),
    );
    $('#paper').value = this.note.paper;
    this.syncUi();
  }

  syncUi() {
    document.querySelectorAll('.tool').forEach(b => b.classList.toggle('on', b.dataset.tool === settings.tool));
    $('#finger').classList.toggle('on', settings.fingerDraws);
    $('#undo').disabled = !this.undo.length; $('#redo').disabled = !this.redo.length;
    const o = $('#options'); o.replaceChildren();
    const t = settings.tool;
    const colorPick = (value, palette, set) => {
      const pop = el('div', { class: 'palette' }, ...palette.map(c => el('button', { class: 'sw' + (c === value ? ' on' : ''), style: `background:${css(c)}`, onclick: () => { set(c); pop.remove(); this.syncUi(); } })),
        el('label', { class: 'sw any', title: 'Altro colore' }, el('input', { type: 'color', value: '#' + (value & 0xFFFFFF).toString(16).padStart(6, '0'), onchange: ev => { set(0xFF000000 + parseInt(ev.target.value.slice(1), 16)); pop.remove(); this.syncUi(); } })));
      return el('button', { class: 'color', style: `background:${css(value)}`, title: 'Colore', onclick: ev => { ev.stopPropagation(); document.querySelector('.palette')?.remove(); o.append(pop); } });
    };
    if (PENS[t]) {
      const p = pens[t], d = PENS[t];
      o.append(colorPick(p.color, t === 'HIGHLIGHTER' ? HL_PALETTE : PEN_PALETTE, c => { p.color = c; savePrefs(); }),
        el('input', { type: 'range', min: d.min, max: d.max, step: 0.5, value: p.w, title: 'Spessore', oninput: ev => { p.w = Number(ev.target.value); savePrefs(); $('#wval').textContent = p.w; } }),
        el('span', { id: 'wval', class: 'wval' }, String(p.w)));
    } else if (t === 'TEXT') {
      const sel = el('select', { onchange: ev => { settings.textSize = Number(ev.target.value); savePrefs(); } }, ...TEXT_SIZES.map(([l, v]) => el('option', { value: v }, l)));
      sel.value = settings.textSize;
      o.append(colorPick(settings.textColor, PEN_PALETTE, c => { settings.textColor = c; savePrefs(); }), sel, el('span', { class: 'hint' }, 'Clicca sulla pagina per scrivere'));
    } else if (t === 'ERASER') o.append(el('span', { class: 'hint' }, 'Passa sopra a un tratto per cancellarlo'));
  }

  setTool(t) { settings.tool = t; savePrefs(); this.closeText(); this.syncUi(); }

  // view ----------------------------------------------------------------------
  resize() {
    const r = this.canvas.parentElement.getBoundingClientRect(), dpr = devicePixelRatio || 1;
    this.w = r.width; this.h = r.height; this.dpr = dpr;
    for (const c of [this.canvas, this.cache]) { c.width = Math.round(r.width * dpr); c.height = Math.round(r.height * dpr); }
    this.canvas.style.width = r.width + 'px'; this.canvas.style.height = r.height + 'px';
  }
  fit() {
    this.resize();
    const pw = this.note.pageWidth;
    this.s = Math.min(this.w / pw, 1.2);
    this.tx = (this.w - pw * this.s) / 2; this.ty = 0;
    if (this.note.ext && this.note.elements.length) {
      const b = this.note.elements.map(bounds).reduce((a, c) => ({ l: Math.min(a.l, c.l), t: Math.min(a.t, c.t), r: Math.max(a.r, c.r), b: Math.max(a.b, c.b) }));
      this.s = Math.min(this.w / (b.r - b.l + 96), this.h / (b.b - b.t + 96), 1.2);
      this.tx = this.w / 2 - (b.l + b.r) / 2 * this.s; this.ty = 40 - b.t * this.s;
    }
    this.cacheOk = false;
  }
  toPage(x, y) { return [(x - this.tx) / this.s, (y - this.ty) / this.s]; }
  visible() { const [l, t] = this.toPage(0, 0), [r, b] = this.toPage(this.w, this.h); return { l, t, r, b }; }
  invalidate() { this.cacheOk = false; this.frame(); }
  frame() { if (!this.raf) this.raf = requestAnimationFrame(() => { this.raf = 0; this.paint(); }); }

  paint() {
    const v = this.visible(), dpr = this.dpr;
    if (!this.cacheOk) {
      const c = this.cache.getContext('2d');
      c.setTransform(dpr * this.s, 0, 0, dpr * this.s, dpr * this.tx, dpr * this.ty);
      drawPaper(c, this.note, v, 1 / this.s);
      drawAll(c, this.note.elements, v);
      this.cacheOk = true;
    }
    const ctx = this.ctx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(this.cache, 0, 0);
    ctx.setTransform(dpr * this.s, 0, 0, dpr * this.s, dpr * this.tx, dpr * this.ty);
    if (this.live) drawInk(ctx, this.live);
    if (this.eraserAt) {
      ctx.strokeStyle = 'rgba(80,90,102,0.6)'; ctx.lineWidth = 1.5 / this.s;
      ctx.beginPath(); ctx.arc(this.eraserAt[0], this.eraserAt[1], 12 / this.s, 0, 7); ctx.stroke();
    }
  }

  clampView() {
    const a = pageArea(this.note);
    const minS = (this.note.ext ? 0.08 : 0.4) * this.w / this.note.pageWidth, maxS = 4 * this.w / this.note.pageWidth;
    this.s = Math.min(maxS, Math.max(minS, this.s));
    if (!this.note.ext) {
      const pw = this.note.pageWidth * this.s;
      this.tx = pw <= this.w ? (this.w - pw) / 2 : Math.min(0, Math.max(this.w - pw, this.tx));
      this.ty = Math.min(0, this.ty);
    } else {
      this.tx = Math.min(-a.l * this.s + this.w / 2, Math.max(this.w / 2 - a.r * this.s, this.tx));
      this.ty = Math.min(-a.t * this.s + this.h / 2, Math.max(this.h / 2 - a.b * this.s, this.ty));
    }
  }
  zoomAt(x, y, k) {
    const [px, py] = this.toPage(x, y);
    this.s *= k; this.clampView();
    this.tx = x - px * this.s; this.ty = y - py * this.s; this.clampView();
    this.invalidate();
  }

  // input ---------------------------------------------------------------------
  bind() {
    const c = this.canvas;
    this.onResize = () => { this.resize(); this.clampView(); this.invalidate(); };
    addEventListener('resize', this.onResize);
    c.addEventListener('pointerdown', e => this.down(e));
    c.addEventListener('pointermove', e => this.move(e));
    c.addEventListener('pointerup', e => this.up(e));
    c.addEventListener('pointercancel', e => this.up(e, true));
    c.addEventListener('pointerleave', () => { if (this.eraserAt && !this.erasing) { this.eraserAt = null; this.frame(); } });
    c.addEventListener('wheel', e => {
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) this.zoomAt(e.offsetX, e.offsetY, Math.exp(-e.deltaY * 0.01));
      else { this.tx -= e.deltaX; this.ty -= e.deltaY; this.clampView(); this.invalidate(); }
    }, { passive: false });
    this.onKey = e => {
      if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? this.doRedo() : this.doUndo(); }
      if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); this.doRedo(); }
      if (e.key === ' ') this.space = e.type === 'keydown';
    };
    addEventListener('keydown', this.onKey); addEventListener('keyup', this.onKey);
    this.onDocClick = e => { if (!e.target.closest('.palette, .color')) document.querySelector('.palette')?.remove(); };
    document.addEventListener('click', this.onDocClick);
    this.onUnload = e => { if (this.dirty) { this.save(); e.preventDefault(); } };
    addEventListener('beforeunload', this.onUnload);
    this.invalidate();
  }

  toolFor(e) {
    if (e.pointerType === 'pen' && (e.buttons & 32 || e.buttons & 2)) return 'ERASER'; // eraser end or barrel button
    return settings.tool;
  }

  down(e) {
    document.querySelector('.palette')?.remove();
    try { this.canvas.setPointerCapture(e.pointerId); } catch { /* pointer already gone */ }
    const touch = e.pointerType === 'touch';
    if ((touch && !settings.fingerDraws) || e.button === 1 || (this.space && e.pointerType === 'mouse')) {
      this.pointers.set(e.pointerId, [e.offsetX, e.offsetY]);
      if (this.live) { this.live = null; this.frame(); }
      return;
    }
    if (touch && this.pointers.size) return;
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    const [x, y] = this.toPage(e.offsetX, e.offsetY);
    const tool = this.toolFor(e);
    this.active = { id: e.pointerId, tool };
    if (tool === 'ERASER') { this.erasing = true; this.before = this.note.elements; this.eraseAt(x, y); return; }
    if (tool === 'TEXT') { this.active = null; this.textAt(x, y); return; }
    const a = pageArea(this.note);
    if (x < a.l || x > a.r || y < a.t || y > a.b) { this.active = null; return; } // not outside the page
    const hl = tool === 'HIGHLIGHTER', p = pens[tool];
    this.live = { id: this.nextId++, type: 'ink', hl, color: hl ? ((p.color & 0xFFFFFF) | 0x66000000) | 0 : p.color | 0, w: p.w, t0: Date.now(), pts: [] };
    if (!hl && tool !== 'FOUNTAIN') this.live.st = tool;
    const pen = e.pointerType === 'pen';
    if (pen && (tool === 'PENCIL' || tool === 'FOUNTAIN')) this.live.tilt = [];
    if (pen && tool === 'FOUNTAIN') this.live.ori = [];
    this.t0 = e.timeStamp;
    this.addPoints(e);
  }

  addPoints(e) {
    const evs = e.getCoalescedEvents?.().length ? e.getCoalescedEvents() : [e];
    const a = pageArea(this.note), s = this.live;
    for (const ev of evs) {
      let [x, y] = this.toPage(ev.offsetX, ev.offsetY);
      x = Math.min(a.r, Math.max(a.l, x));
      const pr = ev.pointerType === 'mouse' ? 0.5 : ev.pressure || 0.5;
      s.pts.push(x, y, pr, Math.max(0, ev.timeStamp - this.t0));
      if (s.tilt || s.ori) {
        let tilt, az;
        if (ev.altitudeAngle !== undefined) { tilt = Math.PI / 2 - ev.altitudeAngle; az = ev.azimuthAngle; }
        else { const tx = Math.tan(ev.tiltX * Math.PI / 180), ty = Math.tan(ev.tiltY * Math.PI / 180); tilt = Math.atan(Math.hypot(tx, ty)); az = Math.atan2(ty, tx); }
        s.tilt?.push(tilt);
        s.ori?.push(Math.atan2(Math.cos(az), -Math.sin(az))); // Android's orientation: barrel axis = (sin o, −cos o)
      }
    }
  }

  move(e) {
    if (this.pointers.has(e.pointerId)) {
      const prev = this.pointers.get(e.pointerId), now = [e.offsetX, e.offsetY];
      if (this.pointers.size === 1) { this.tx += now[0] - prev[0]; this.ty += now[1] - prev[1]; this.clampView(); this.invalidate(); }
      else {
        const other = [...this.pointers.entries()].find(([id]) => id !== e.pointerId)[1];
        const d0 = Math.hypot(prev[0] - other[0], prev[1] - other[1]), d1 = Math.hypot(now[0] - other[0], now[1] - other[1]);
        const mx = (now[0] + other[0]) / 2, my = (now[1] + other[1]) / 2;
        this.tx += (now[0] - prev[0]) / 2; this.ty += (now[1] - prev[1]) / 2;
        if (d0 > 0) this.zoomAt(mx, my, d1 / d0); else this.invalidate();
      }
      this.pointers.set(e.pointerId, now);
      return;
    }
    const [x, y] = this.toPage(e.offsetX, e.offsetY);
    const hoverEraser = this.toolFor(e) === 'ERASER' && e.pointerType !== 'touch';
    if (this.active?.id === e.pointerId && this.active.tool === 'ERASER') { this.eraserAt = [x, y]; this.eraseAt(x, y); this.frame(); return; }
    if (hoverEraser || this.eraserAt) { this.eraserAt = hoverEraser ? [x, y] : null; this.frame(); }
    if (this.live && this.active?.id === e.pointerId) { this.addPoints(e); this.frame(); }
  }

  up(e, cancel) {
    if (this.pointers.delete(e.pointerId)) return;
    if (this.active?.id !== e.pointerId) return;
    if (this.active.tool === 'ERASER') {
      this.erasing = false;
      if (this.note.elements !== this.before) { const after = this.note.elements; this.note.elements = this.before; this.commit(after); }
    } else if (this.live && !cancel) this.commit([...this.note.elements, this.finish(this.live)]);
    this.live = null; this.active = null; this.frame();
  }

  /** At pen-up: drop near-duplicate points, light smoothing, two decimals (as the tablet does). */
  finish(s) {
    const minD = 0.6 / this.s, src = s.pts, out = [], tilt = s.tilt ? [] : null, ori = s.ori ? [] : null;
    for (let i = 0; i < src.length; i += 4) {
      const n = out.length;
      if (n && Math.hypot(src[i] - out[n - 4], src[i + 1] - out[n - 3]) < minD && i < src.length - 4) continue;
      out.push(src[i], src[i + 1], src[i + 2], src[i + 3]);
      tilt?.push(s.tilt[i / 4]); ori?.push(s.ori[i / 4]);
    }
    let p = out;
    for (let pass = 0; pass < 2; pass++) {
      const q = p.slice();
      for (let k = 1; k < p.length / 4 - 1; k++) { q[k * 4] = (p[k * 4 - 4] + 2 * p[k * 4] + p[k * 4 + 4]) / 4; q[k * 4 + 1] = (p[k * 4 - 3] + 2 * p[k * 4 + 1] + p[k * 4 + 5]) / 4; }
      p = q;
    }
    const r = { ...s, pts: p.map(r2) };
    if (tilt) r.tilt = tilt.map(r2); if (ori) r.ori = ori.map(r2);
    return r;
  }

  eraseAt(x, y) {
    const r = 12 / this.s;
    const hit = this.note.elements.filter(e => e.type !== 'postit' && e.type !== 'image' && this.hits(e, x, y, r));
    if (!hit.length) return;
    const ids = new Set(hit.map(e => e.id));
    this.note.elements = this.note.elements.filter(e => !ids.has(e.id));
    this.invalidate();
  }

  hits(e, x, y, r) {
    const b = bounds(e);
    if (x < b.l - r || x > b.r + r || y < b.t - r || y > b.b + r) return false;
    if (e.type === 'ink') {
      const p = e.pts, tol = r + e.w / 2;
      if (p.length === 4) return Math.hypot(p[0] - x, p[1] - y) < tol;
      for (let i = 4; i < p.length; i += 4) if (segDist(x, y, p[i - 4], p[i - 3], p[i], p[i + 1]) < tol) return true;
      return false;
    }
    if (e.type === 'shape') {
      let px = x, py = y;
      if (e.rot && BOXED.includes(e.kind)) {
        const cx = (e.pts[0] + e.pts[2]) / 2, cy = (e.pts[1] + e.pts[3]) / 2, a = -e.rot * Math.PI / 180;
        px = cx + (x - cx) * Math.cos(a) - (y - cy) * Math.sin(a); py = cy + (x - cx) * Math.sin(a) + (y - cy) * Math.cos(a);
      }
      const ctx = hitCtx(); ctx.lineWidth = e.w + 2 * r;
      return ctx.isPointInStroke(shapePath(e), px, py);
    }
    return true; // text: inside its box
  }

  // text ----------------------------------------------------------------------
  textAt(x, y) {
    this.closeText();
    const hit = [...this.note.elements].reverse().find(e => e.type === 'text' && this.hits(e, x, y, 0));
    const size = hit ? hit.s : settings.textSize * this.note.pageWidth;
    const color = hit ? hit.color : settings.textColor;
    const left = hit ? hit.x : x, base = hit ? hit.b : y + size * 0.35;
    const ta = el('textarea', { class: 'text-edit', placeholder: 'Scrivi…' });
    ta.value = hit ? hit.text : '';
    Object.assign(ta.style, { left: (left * this.s + this.tx) + 'px', top: ((base - size * 0.95) * this.s + this.ty) + 'px',
      font: `${size * this.s}px ${FONT}`, lineHeight: LINE, color: css(color) });
    const grow = () => { ta.style.height = 'auto'; ta.style.height = ta.scrollHeight + 'px'; ta.style.width = 'auto'; ta.style.width = Math.max(120, ta.scrollWidth + 8) + 'px'; };
    ta.addEventListener('input', grow);
    ta.addEventListener('keydown', ev => { if (ev.key === 'Escape') { ta.value = hit ? hit.text : ''; this.closeText(); } if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) this.closeText(); });
    ta.addEventListener('blur', () => this.closeText());
    this.textEdit = { ta, hit, left, base, size, color };
    if (hit) { this.note.elements = this.note.elements.filter(e => e !== hit); this.invalidate(); } // shown in the box while editing
    $('#stage').append(ta); grow(); ta.focus();
  }

  closeText() {
    const t = this.textEdit;
    if (!t) return;
    this.textEdit = null;
    t.ta.remove();
    const text = t.ta.value.replace(/\s+$/, '');
    const els = this.note.elements;
    if (t.hit) this.note.elements = [...els, t.hit]; // back as it was, then the change is one undo step
    if (t.hit && text === t.hit.text) { this.invalidate(); return; }
    const next = this.note.elements.filter(e => e !== t.hit);
    if (text) next.push({ id: t.hit?.id ?? this.nextId++, type: 'text', text, x: r2(t.left), b: r2(t.base), s: r2(t.size), color: t.color | 0, alts: [] });
    if (text || t.hit) this.commit(next); else this.invalidate();
  }

  // history & saving ---------------------------------------------------------
  commit(els) {
    this.undo.push(this.note.elements); this.redo = [];
    if (this.undo.length > 100) this.undo.shift();
    this.note.elements = els;
    this.changed(true);
  }
  doUndo() { if (!this.undo.length) return; this.redo.push(this.note.elements); this.note.elements = this.undo.pop(); this.changed(true); }
  doRedo() { if (!this.redo.length) return; this.undo.push(this.note.elements); this.note.elements = this.redo.pop(); this.changed(true); }

  changed(content) {
    this.dirty = true;
    if (content) this.invalidate();
    $('#undo').disabled = !this.undo.length; $('#redo').disabled = !this.redo.length;
    setStatus('Modificato');
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.save(), 1500);
  }

  async save() {
    clearTimeout(this.saveTimer);
    if (!this.dirty || this.saving) return;
    this.saving = true; this.dirty = false;
    setStatus('Salvataggio…');
    try {
      this.note.updated = Date.now();
      let entry = notes.get(this.note.id);
      if (entry) {
        const m = await drive.meta(entry.fileId);
        if (m.trashed) entry = null; // deleted elsewhere while open here: saved again as new
        else if (m.md5Checksum !== this.md5) {
          const remote = JSON.parse(await drive.downloadText(entry.fileId));
          if (key(remote) !== key(this.base)) {
            // really changed elsewhere too: put both sets of changes together
            this.note = merge(this.base, this.note, remote);
            this.invalidate();
          }
        }
      }
      const snapshot = structuredClone(this.note);
      const e = await saveNote(snapshot, entry);
      this.md5 = e.md5; this.base = snapshot;
      setStatus(this.dirty ? 'Modificato' : 'Salvato');
    } catch (err) {
      this.dirty = true;
      setStatus(err.message === 'auth' ? 'Da salvare: accedi di nuovo' : 'Non salvato: ' + err.message);
      if (err.message !== 'auth') this.saveTimer = setTimeout(() => this.save(), 10000);
    } finally {
      this.saving = false;
      if (this.dirty && !this.saveTimer) this.saveTimer = setTimeout(() => this.save(), 1500);
    }
  }

  load(note, md5) {
    this.closeText();
    this.note = structuredClone(note); this.base = structuredClone(note); this.md5 = md5;
    this.undo = []; this.redo = []; this.dirty = false;
    $('#title').value = note.title; $('#paper').value = note.paper;
    this.syncUi(); this.invalidate();
  }

  async checkRemote() {
    if (this.dirty || this.saving || this.live || this.textEdit) return;
    try {
      const entry = notes.get(this.note.id); if (!entry) return;
      const m = await drive.meta(entry.fileId);
      if (m.md5Checksum === this.md5 || m.trashed) return;
      const remote = JSON.parse(await drive.downloadText(entry.fileId));
      if (this.dirty || this.saving) return; // the save will merge
      if (key(remote) === key(this.base)) { this.md5 = m.md5Checksum; return; } // same content
      notes.set(remote.id, { fileId: entry.fileId, md5: m.md5Checksum, note: remote, thumb: null });
      this.load(remote, m.md5Checksum);
      setStatus('Aggiornata dal tablet');
    } catch { /* offline: try later */ }
  }

  async back() {
    this.closeText();
    await this.save();
    showList();
    refresh().catch(fail);
  }

  close() {
    clearInterval(this.poll); clearTimeout(this.saveTimer);
    removeEventListener('resize', this.onResize); removeEventListener('keydown', this.onKey); removeEventListener('keyup', this.onKey);
    removeEventListener('beforeunload', this.onUnload); document.removeEventListener('click', this.onDocClick);
    const e = notes.get(this.note.id); if (e) { e.note = this.note; e.thumb = null; }
  }
}

function segDist(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay, l = dx * dx + dy * dy;
  const t = l ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l)) : 0;
  return Math.hypot(px - ax - t * dx, py - ay - t * dy);
}
let hc = null;
const hitCtx = () => (hc ??= document.createElement('canvas').getContext('2d'));

// ---- start ----------------------------------------------------------------------------

function loginScreen(message) {
  document.body.replaceChildren(el('div', { class: 'login' },
    el('h1', {}, 'Tratto'),
    el('p', {}, 'Le tue note scritte a mano, salvate nella cartella «Tratto» del tuo Google Drive e allineate con il tablet.'),
    el('button', { class: 'primary big', onclick: () => drive.signIn().then(start).catch(e => loginScreen(e.message)) }, icon('login'), 'Accedi con Google'),
    el('p', { class: 'small' }, 'Tratto vede solo i file che crea lui, non il resto del tuo Drive.'),
    message ? el('p', { class: 'error' }, message) : '',
  ));
}

function authBanner() {
  if ($('#reauth')) return;
  document.body.append(el('div', { id: 'reauth' }, 'La sessione Google è scaduta. ',
    el('button', { class: 'primary', onclick: () => drive.signIn().then(() => { $('#reauth')?.remove(); editor?.save(); }).catch(() => {}) }, 'Accedi di nuovo')));
}

async function start() {
  if (!editor) showList();
  try { await refresh(); } catch (e) { fail(e); }
  setInterval(() => { if (!editor && drive.hasToken()) refresh().catch(fail); }, 60000);
}

window.addEventListener('load', () => {
  if (!CLIENT_ID || CLIENT_ID.startsWith('YOUR')) { loginScreen('Manca il client OAuth in config.js.'); return; }
  drive.init(CLIENT_ID);
  drive.events.onAuthNeeded = authBanner;
  loginScreen();
});
