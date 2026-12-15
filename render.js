// Draws Tratto notes on a 2D canvas: a port of the Android Renderer (app/tratto/ink/Renderer.kt),
// so a note looks the same in the browser as on the tablet. Coordinates are page units.

export const LINE = 1.25; // text line spacing, in multiples of the size
export const FONT = 'Roboto, "Helvetica Neue", Arial, sans-serif';

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const rgb = c => [(c >>> 16) & 255, (c >>> 8) & 255, c & 255];

/** Android ARGB int (may be negative) → CSS colour. */
export function css(c) {
  c >>>= 0;
  const [r, g, b] = rgb(c);
  return `rgba(${r},${g},${b},${((c >>> 24) / 255).toFixed(3)})`;
}

function mixWithPaper(c, k) {
  k = clamp(k, 0, 1);
  const ch = v => Math.round(255 - (255 - v) * k);
  const [r, g, b] = rgb(c >>> 0);
  return `rgb(${ch(r)},${ch(g)},${ch(b)})`;
}

export const fountainWidth = (b, p) => b * (0.25 + 0.85 * clamp(p, 0, 1));

// ---- geometry -------------------------------------------------------------------------

export const CONNECTORS = ['LINE', 'ARROW', 'DOUBLE_ARROW', 'DASHED', 'ELBOW'];
export const BOXED = ['RECT', 'ROUND_RECT', 'ELLIPSE', 'DIAMOND', 'PARALLELOGRAM', 'HEXAGON', 'CYLINDER', 'DOCUMENT', 'CALLOUT'];

function sortRect(p) {
  return { l: Math.min(p[0], p[2]), t: Math.min(p[1], p[3]), r: Math.max(p[0], p[2]), b: Math.max(p[1], p[3]) };
}

export function elbow(p) {
  const mx = (p[0] + p[2]) / 2;
  return [p[0], p[1], mx, p[1], mx, p[3], p[2], p[3]];
}

function roundRect(path, l, t, w, h, k) {
  path.moveTo(l + k, t);
  path.arcTo(l + w, t, l + w, t + h, k);
  path.arcTo(l + w, t + h, l, t + h, k);
  path.arcTo(l, t + h, l, t, k);
  path.arcTo(l, t, l + w, t, k);
  path.closePath();
}

/** The outline of a box-drawn shape (ShapeGeometry.boxPath). */
export function boxPath(kind, rc) {
  const path = new Path2D();
  const { l, t, r: rr, b } = rc;
  const w = rr - l, h = b - t, cx = (l + rr) / 2, cy = (t + b) / 2;
  const poly = (...xy) => { path.moveTo(xy[0], xy[1]); for (let i = 2; i < xy.length; i += 2) path.lineTo(xy[i], xy[i + 1]); path.closePath(); };
  switch (kind) {
    case 'ROUND_RECT': roundRect(path, l, t, w, h, Math.min(w, h) * 0.2); break;
    case 'ELLIPSE': path.ellipse(cx, cy, Math.max(w / 2, 0.01), Math.max(h / 2, 0.01), 0, 0, Math.PI * 2); break;
    case 'DIAMOND': poly(cx, t, rr, cy, cx, b, l, cy); break;
    case 'PARALLELOGRAM': { const k = Math.min(w * 0.25, h * 0.6); poly(l + k, t, rr, t, rr - k, b, l, b); break; }
    case 'HEXAGON': { const k = Math.min(w * 0.25, h * 0.5); poly(l + k, t, rr - k, t, rr, cy, rr - k, b, l + k, b, l, cy); break; }
    case 'CYLINDER': {
      const ry = Math.max(Math.min(h * 0.15, w * 0.25), 0.01);
      path.ellipse(cx, t + ry, Math.max(w / 2, 0.01), ry, 0, 0, Math.PI * 2);
      path.moveTo(l, t + ry); path.lineTo(l, b - ry);
      path.ellipse(cx, b - ry, Math.max(w / 2, 0.01), ry, 0, Math.PI, 0, true);
      path.lineTo(rr, t + ry);
      break;
    }
    case 'DOCUMENT': {
      const yb = b - h * 0.12;
      path.moveTo(l, t); path.lineTo(rr, t); path.lineTo(rr, yb);
      path.bezierCurveTo(rr - w * 0.3, yb - h * 0.14, l + w * 0.3, yb + h * 0.14, l, yb); path.closePath();
      break;
    }
    case 'CALLOUT': {
      const yb = b - h * 0.22, k = Math.min(w, h) * 0.12;
      path.moveTo(l + k, t); path.lineTo(rr - k, t); path.quadraticCurveTo(rr, t, rr, t + k); path.lineTo(rr, yb - k);
      path.quadraticCurveTo(rr, yb, rr - k, yb); path.lineTo(l + w * 0.38, yb); path.lineTo(l + w * 0.18, b);
      path.lineTo(l + w * 0.22, yb); path.lineTo(l + k, yb); path.quadraticCurveTo(l, yb, l, yb - k);
      path.lineTo(l, t + k); path.quadraticCurveTo(l, t, l + k, t); path.closePath();
      break;
    }
    default: path.rect(l, t, w, h);
  }
  return path;
}

/** Bounding box of an element in page units (cached). */
const boundsCache = new WeakMap();
let measureCtx = null;
export function bounds(e) {
  let r = boundsCache.get(e);
  if (r) return r;
  r = { l: Infinity, t: Infinity, r: -Infinity, b: -Infinity };
  const grow = (x, y) => { if (x < r.l) r.l = x; if (y < r.t) r.t = y; if (x > r.r) r.r = x; if (y > r.b) r.b = y; };
  switch (e.type) {
    case 'ink': {
      for (let i = 0; i < e.pts.length; i += 4) grow(e.pts[i], e.pts[i + 1]);
      const pad = e.tilt ? e.w * 3 : e.w;
      r.l -= pad; r.t -= pad; r.r += pad; r.b += pad;
      break;
    }
    case 'shape': {
      const p = e.pts;
      for (let i = 0; i < p.length; i += 2) grow(p[i], p[i + 1]);
      if (e.rot && BOXED.includes(e.kind)) { // rotated box: the circle around it is enough
        const cx = (r.l + r.r) / 2, cy = (r.t + r.b) / 2, d = Math.hypot(r.r - r.l, r.b - r.t) / 2;
        r = { l: cx - d, t: cy - d, r: cx + d, b: cy + d };
      }
      if (e.kind === 'ELBOW') { const q = elbow(p); for (let i = 0; i < 8; i += 2) grow(q[i], q[i + 1]); }
      const pad = e.w * 3 + 18; r.l -= pad; r.t -= pad; r.r += pad; r.b += pad;
      break;
    }
    case 'text': {
      measureCtx ??= document.createElement('canvas').getContext('2d');
      measureCtx.font = `${e.s}px ${FONT}`;
      const lines = e.text.split('\n');
      const w = Math.max(...lines.map(s => measureCtx.measureText(s).width), e.s * 0.3);
      r = { l: e.x, t: e.b - e.s * 0.95, r: e.x + w, b: e.b + (lines.length - 1) * e.s * LINE + e.s * 0.3 };
      break;
    }
    case 'postit': r = { l: e.l, t: e.t, r: e.l + e.s, b: e.t + e.s }; break;
    case 'image': {
      r = { l: e.l, t: e.t, r: e.l + e.w, b: e.t + e.h };
      if (e.rot) { const cx = e.l + e.w / 2, cy = e.t + e.h / 2, d = Math.hypot(e.w, e.h) / 2; r = { l: cx - d, t: cy - d, r: cx + d, b: cy + d }; }
      break;
    }
    default: r = { l: 0, t: 0, r: 0, b: 0 };
  }
  boundsCache.set(e, r);
  return r;
}

const intersects = (a, b) => a.l <= b.r && b.l <= a.r && a.t <= b.b && b.t <= a.b;

// ---- pencil grain ---------------------------------------------------------------------

let grainMask = null;
const grainPatterns = new Map();
function grain(ctx, color) {
  const key = color & 0xFFFFFF;
  let pat = grainPatterns.get(key);
  if (pat) return pat;
  if (!grainMask) {
    const size = 96;
    grainMask = new Uint8ClampedArray(size * size);
    let s = 7; const rnd = () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
    for (let i = 0; i < grainMask.length; i++) grainMask[i] = rnd() < 0.22 ? 40 + rnd() * 60 : 170 + rnd() * 86;
  }
  const c = document.createElement('canvas'); c.width = c.height = 96;
  const g = c.getContext('2d'); const img = g.createImageData(96, 96);
  const [r, gg, b] = rgb(color >>> 0);
  for (let i = 0; i < grainMask.length; i++) { img.data[i * 4] = r; img.data[i * 4 + 1] = gg; img.data[i * 4 + 2] = b; img.data[i * 4 + 3] = grainMask[i]; }
  g.putImageData(img, 0, 0);
  pat = ctx.createPattern(c, 'repeat');
  grainPatterns.set(key, pat);
  return pat;
}

// ---- strokes --------------------------------------------------------------------------

const X = (s, i) => s.pts[i * 4], Y = (s, i) => s.pts[i * 4 + 1], P = (s, i) => s.pts[i * 4 + 2];
const tiltAt = (s, i) => (s.tilt && i < s.tilt.length ? clamp(s.tilt[i] / 1.5708, 0, 1) : 0);

function quadSegments(ctx, s, setFor) {
  const n = s.pts.length / 4;
  let mx = X(s, 0), my = Y(s, 0);
  for (let i = 1; i < n; i++) {
    const nx = i === n - 1 ? X(s, i) : (X(s, i) + X(s, i + 1)) / 2;
    const ny = i === n - 1 ? Y(s, i) : (Y(s, i) + Y(s, i + 1)) / 2;
    setFor(i);
    ctx.beginPath(); ctx.moveTo(mx, my); ctx.quadraticCurveTo(X(s, i), Y(s, i), nx, ny); ctx.stroke();
    mx = nx; my = ny;
  }
}

function smoothPath(s) {
  const p = new Path2D(); const n = s.pts.length / 4;
  for (let i = 0; i < n; i++) {
    if (i === 0) p.moveTo(X(s, 0), Y(s, 0));
    else if (i === n - 1) p.lineTo(X(s, i), Y(s, i));
    else p.quadraticCurveTo(X(s, i), Y(s, i), (X(s, i) + X(s, i + 1)) / 2, (Y(s, i) + Y(s, i + 1)) / 2);
  }
  if (n === 1) p.lineTo(X(s, 0) + 0.1, Y(s, 0));
  return p;
}

function drawBallpoint(ctx, s) {
  const n = s.pts.length / 4;
  if (n === 1) { ctx.fillStyle = css(s.color); ctx.beginPath(); ctx.arc(X(s, 0), Y(s, 0), s.w * 0.55, 0, 7); ctx.fill(); return; }
  const amount = new Float32Array(n); let a = 0;
  for (let i = 0; i < n; i++) {
    const speed = i === 0 ? 0 : Math.hypot(X(s, i) - X(s, i - 1), Y(s, i) - Y(s, i - 1)) / Math.max(1, s.pts[i * 4 + 3] - s.pts[i * 4 - 1]);
    const p = clamp(P(s, i) / 0.45, 0, 1);
    const target = clamp(0.6 + 0.4 * p - clamp((speed - 2) / 6, 0, 0.18), 0.45, 1);
    a = i === 0 ? Math.min(1, target + 0.1) : a * 0.8 + target * 0.2;
    amount[i] = a;
  }
  quadSegments(ctx, s, i => { ctx.strokeStyle = mixWithPaper(s.color, amount[i]); ctx.lineWidth = s.w * (0.78 + 0.3 * amount[i]); });
}

function drawFountain(ctx, s) {
  const n = s.pts.length / 4;
  ctx.strokeStyle = css(s.color); ctx.fillStyle = css(s.color);
  if (n === 1) { ctx.beginPath(); ctx.arc(X(s, 0), Y(s, 0), fountainWidth(s.w, P(s, 0)) / 2, 0, 7); ctx.fill(); return; }
  if (n === 2) { ctx.lineWidth = fountainWidth(s.w, (P(s, 0) + P(s, 1)) / 2); ctx.beginPath(); ctx.moveTo(X(s, 0), Y(s, 0)); ctx.lineTo(X(s, 1), Y(s, 1)); ctx.stroke(); return; }
  const ori = s.ori; let nibF = -1;
  quadSegments(ctx, s, i => {
    let w = fountainWidth(s.w, P(s, i));
    if (ori && i < ori.length) {
      const o = ori[i], j = Math.min(i + 1, n - 1);
      const dx = X(s, j) - X(s, i - 1), dy = Y(s, j) - Y(s, i - 1), len = Math.hypot(dx, dy);
      if (len > 0) { const f = Math.abs(dx * Math.sin(o) - dy * Math.cos(o)) / len; nibF = nibF < 0 ? f : nibF * 0.6 + f * 0.4; }
      const x = clamp((tiltAt(s, i) * 90 - 10) / 35, 0, 1), k = x * x * (3 - 2 * x), f = nibF < 0 ? 0.5 : nibF;
      w *= (1 + 0.25 * k) * (1 - k + k * (0.3 + 1.4 * f));
    }
    ctx.lineWidth = w;
  });
}

function drawPencil(ctx, s) {
  const n = s.pts.length / 4;
  ctx.save();
  ctx.strokeStyle = grain(ctx, s.color); ctx.fillStyle = ctx.strokeStyle; ctx.lineCap = 'butt';
  const setFor = i => {
    const p = clamp(P(s, i) / 0.45, 0, 1), x = clamp((tiltAt(s, i) - 0.511) / 0.156, 0, 1), side = x * x * (3 - 2 * x);
    ctx.lineWidth = s.w * (0.75 + 0.25 * p) * (1 + 3.2 * side);
    ctx.globalAlpha = clamp((0.45 + 0.5 * p) * (1 - 0.55 * side), 20 / 255, 1) * (((s.color >>> 24) & 255) / 255);
  };
  if (n === 1) { setFor(0); ctx.fillRect(X(s, 0) - s.w / 2, Y(s, 0) - s.w / 2, s.w, s.w); }
  for (let i = 1; i < n; i++) { setFor(i); ctx.beginPath(); ctx.moveTo(X(s, i - 1), Y(s, i - 1)); ctx.lineTo(X(s, i), Y(s, i)); ctx.stroke(); }
  ctx.restore();
}

export function drawInk(ctx, s) {
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  if (s.hl) { ctx.strokeStyle = css(s.color); ctx.lineWidth = s.w; ctx.stroke(smoothPath(s)); return; }
  switch (s.st || 'FOUNTAIN') {
    case 'BALLPOINT': return drawBallpoint(ctx, s);
    case 'PENCIL': return drawPencil(ctx, s);
    case 'MARKER': ctx.strokeStyle = css(s.color); ctx.lineWidth = s.w * 1.3; ctx.stroke(smoothPath(s)); return;
    default: return drawFountain(ctx, s);
  }
}

// ---- shapes, text, post-its, pictures -------------------------------------------------

function arrowHead(ctx, x0, y0, x1, y1, head) {
  const a = Math.atan2(y1 - y0, x1 - x0);
  for (const d of [2.6, -2.6]) { ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x1 + head * Math.cos(a + d), y1 + head * Math.sin(a + d)); ctx.stroke(); }
}

/** Path of a shape's drawn outline (no arrow heads), for drawing and hit testing. */
export function shapePath(e) {
  const p = e.pts;
  if (e.kind === 'ELBOW') { const q = elbow(p); const path = new Path2D(); path.moveTo(q[0], q[1]); for (let i = 2; i < 8; i += 2) path.lineTo(q[i], q[i + 1]); return path; }
  if (CONNECTORS.includes(e.kind)) { const path = new Path2D(); path.moveTo(p[0], p[1]); path.lineTo(p[2], p[3]); return path; }
  if (BOXED.includes(e.kind)) return boxPath(e.kind, sortRect(p));
  const path = new Path2D(); path.moveTo(p[0], p[1]); for (let i = 2; i < p.length; i += 2) path.lineTo(p[i], p[i + 1]); path.closePath(); return path;
}

function drawShape(ctx, e) {
  ctx.strokeStyle = css(e.color); ctx.lineWidth = e.w; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  const p = e.pts, head = 18 + e.w * 3;
  ctx.save();
  if (e.rot && BOXED.includes(e.kind)) { const r = sortRect(p), cx = (r.l + r.r) / 2, cy = (r.t + r.b) / 2; ctx.translate(cx, cy); ctx.rotate(e.rot * Math.PI / 180); ctx.translate(-cx, -cy); }
  if (e.kind === 'DASHED') ctx.setLineDash([e.w * 4 + 8, e.w * 3 + 6]);
  ctx.stroke(shapePath(e));
  ctx.setLineDash([]);
  if (e.kind === 'ELBOW') { const q = elbow(p); arrowHead(ctx, q[4], q[5], q[6], q[7], head); }
  if (e.kind === 'ARROW' || e.kind === 'DOUBLE_ARROW') arrowHead(ctx, p[0], p[1], p[2], p[3], head);
  if (e.kind === 'DOUBLE_ARROW') arrowHead(ctx, p[2], p[3], p[0], p[1], head);
  ctx.restore();
}

function drawText(ctx, e) {
  ctx.fillStyle = css(e.color); ctx.font = `${e.s}px ${FONT}`; ctx.textBaseline = 'alphabetic';
  e.text.split('\n').forEach((line, i) => ctx.fillText(line, e.x, e.b + i * e.s * LINE));
}

function drawPostIt(ctx, e) {
  ctx.fillStyle = 'rgba(0,0,0,0.133)';
  ctx.beginPath(); ctx.roundRect(e.l + 4, e.t + 6, e.s, e.s, 6); ctx.fill();
  ctx.fillStyle = css(e.color);
  ctx.beginPath(); ctx.roundRect(e.l, e.t, e.s, e.s, 6); ctx.fill();
}

/** Pictures: the app supplies them by file name (downloaded from Drive). */
export const images = { get: () => null };

function drawImage(ctx, e) {
  ctx.save();
  if (e.rot) { const cx = e.l + e.w / 2, cy = e.t + e.h / 2; ctx.translate(cx, cy); ctx.rotate(e.rot * Math.PI / 180); ctx.translate(-cx, -cy); }
  const img = images.get(e.file);
  if (img) ctx.drawImage(img, e.l, e.t, e.w, e.h);
  else { ctx.fillStyle = '#e0e0e0'; ctx.fillRect(e.l, e.t, e.w, e.h); }
  ctx.restore();
}

export function draw(ctx, e) {
  switch (e.type) {
    case 'ink': return drawInk(ctx, e);
    case 'shape': return drawShape(ctx, e);
    case 'text': return drawText(ctx, e);
    case 'postit': return drawPostIt(ctx, e);
    case 'image': return drawImage(ctx, e);
  }
}

/** Post-its and pictures first, then highlighter, then ink, shapes and text (as on the tablet). */
export function drawAll(ctx, els, visible) {
  const pass = e => (e.type === 'postit' || e.type === 'image' ? 0 : e.type === 'ink' && e.hl ? 1 : 2);
  for (let k = 0; k <= 2; k++) for (const e of els) {
    if (pass(e) !== k) continue;
    if (visible && !intersects(visible, bounds(e))) continue;
    draw(ctx, e);
  }
}

// ---- paper ----------------------------------------------------------------------------

export function pageArea(note) {
  const w = note.pageWidth;
  if (!note.ext) return { l: 0, t: 0, r: w, b: 1e7 };
  const e = w * 6;
  return { l: -e, t: -e, r: w + e, b: w * 24 };
}

export function drawPaper(ctx, note, v, unit) {
  const step = 48, area = pageArea(note);
  ctx.fillStyle = '#fff'; ctx.fillRect(v.l, v.t, v.r - v.l, v.b - v.t);
  const paper = (v.r - v.l) / step > 300 ? 'BLANK' : note.paper;
  ctx.lineWidth = 1.2;
  const line = (x0, y0, x1, y1) => { ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke(); };
  if (paper === 'LINES') {
    ctx.strokeStyle = '#CFDCEB';
    for (let y = Math.floor(v.t / step) * step; y <= v.b; y += step) if (y > step) line(v.l, y, v.r, y);
    if (!note.ext) { ctx.strokeStyle = 'rgba(229,115,115,0.333)'; line(72, v.t, 72, v.b); }
  } else if (paper === 'GRID') {
    ctx.strokeStyle = '#DCE6F0';
    for (let y = Math.floor(v.t / step) * step; y <= v.b; y += step) line(v.l, y, v.r, y);
    for (let x = Math.floor(v.l / step) * step; x <= v.r; x += step) line(x, v.t, x, v.b);
  } else if (paper === 'DOTS') {
    ctx.fillStyle = '#B8C4D2';
    for (let y = Math.floor(v.t / step) * step; y <= v.b; y += step)
      for (let x = Math.floor(v.l / step) * step; x <= v.r; x += step) { ctx.beginPath(); ctx.arc(x, y, 2, 0, 7); ctx.fill(); }
  }
  ctx.fillStyle = '#EDEFF2';
  if (v.l < area.l) ctx.fillRect(v.l, v.t, area.l - v.l, v.b - v.t);
  if (v.r > area.r) ctx.fillRect(area.r, v.t, v.r - area.r, v.b - v.t);
  if (v.t < area.t) ctx.fillRect(v.l, v.t, v.r - v.l, area.t - v.t);
  if (v.b > area.b) ctx.fillRect(v.l, area.b, v.r - v.l, v.b - area.b);
  ctx.strokeStyle = 'rgba(0,0,0,0.133)'; ctx.lineWidth = unit || 1.2;
  line(area.l, v.t, area.l, v.b); line(area.r, v.t, area.r, v.b);
}

/** A small picture of a note (top of a normal page, the content of an extended one). */
export function thumbnail(note, w, h) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const ctx = c.getContext('2d');
  let from = { l: 0, t: 0, r: note.pageWidth, b: note.pageWidth * 1.3 };
  if (note.ext && note.elements.length) {
    from = { l: Infinity, t: Infinity, r: -Infinity, b: -Infinity };
    for (const e of note.elements) { const b = bounds(e); from.l = Math.min(from.l, b.l); from.t = Math.min(from.t, b.t); from.r = Math.max(from.r, b.r); from.b = Math.max(from.b, b.b); }
    from.l -= 48; from.t -= 48; from.r += 48; from.b += 48;
  }
  const s = Math.min(w / (from.r - from.l), h / (from.b - from.t));
  ctx.scale(s, s); ctx.translate(-from.l, -from.t);
  const v = { l: from.l, t: from.t, r: from.l + w / s, b: from.t + h / s };
  drawPaper(ctx, note, v);
  drawAll(ctx, note.elements, v);
  return c;
}
