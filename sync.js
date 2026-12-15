// Sync of one note with its Drive file. The Android app (NoteMerge.kt, DriveSync.kt) follows the
// same rules: keep the two in step. Shared test cases: test/merge-cases.json.
//
// A note file carries, besides its elements, `del`: the ids of the elements deleted so far, each
// with the time of deletion (tombstones). Element ids are never reused once deleted.
// - An element is deleted only by a tombstone, never because a copy lacks it: a copy written by
//   someone who had not seen the element yet (two saves crossing) does not delete it.
// - Deletions made here are found by comparing with the base (the note as last synced).
// - Element present on both sides but different: the side that changed it since the base wins;
//   changed on both sides (or no base) = ours.
// - An element with a tombstone but changed or drawn again after it (undo of an erase here, an
//   edit made on one side while the other erased it) is kept under a new id: nothing drawn is lost.
//   An untouched copy of it goes, and so does one only their copy has that we deleted in an earlier
//   sync (their copy is stale).
// - Title, paper, extended page: ours if we changed it since the base, else theirs.
// - Tombstones older than 90 days are dropped.
// - Copies written by older versions have no `del`: for them, elements gone from their copy and
//   untouched here are taken as deleted, as those versions meant.
// Drive v3 has no conditional write: after each upload the file's revisions are read, and if
// someone saved between our download and our upload, their revision is merged in and uploaded again.
import * as drive from './drive.js?v=202612151122';

export const KEEP_TOMBSTONES_MS = 90 * 24 * 3600 * 1000;

const r2 = v => Math.round(v * 100) / 100;
/** Sorted keys and 2-decimal numbers (as stored by the tablet): equal text = equal content. */
const norm = v => Array.isArray(v) ? v.map(norm) : v && typeof v === 'object'
  ? Object.fromEntries(Object.keys(v).sort().map(k => [k, norm(v[k])])) : typeof v === 'number' ? r2(v) : v;
const elKey = e => JSON.stringify(norm(e));
/** What is drawn and named (no `updated`, no tombstones): equal = nothing to show differently. */
export const contentKey = n => JSON.stringify(norm({ title: n.title, paper: n.paper, ext: !!n.ext, elements: n.elements }));
/** Everything the file holds that matters: equal = nothing to upload. */
const fileKey = n => contentKey(n) + JSON.stringify(norm(n.del || {}));

let lastId = 0;
const freshId = () => (lastId = Math.max(lastId + 1, Date.now() * 1000));

/** Three-way merge; `base` null if never synced, `theirs.del` null/absent if written by an older version. */
export function merge(base, ours, theirs, now = Date.now(), newId = freshId) {
  const k = elKey;
  const b = new Map((base?.elements || []).map(e => [e.id, e]));
  const o = new Map(ours.elements.map(e => [e.id, e]));
  const t = new Map(theirs.elements.map(e => [e.id, e]));
  const dead = new Map();
  const addDead = d => { if (d) for (const [id, at] of Object.entries(d)) dead.set(Number(id), Math.max(at, dead.get(Number(id)) || 0)); };
  addDead(base?.del); addDead(ours.del); addDead(theirs.del);
  for (const id of b.keys()) if (!o.has(id) && !dead.has(id)) dead.set(id, now); // deleted here
  if (theirs.del == null && base) for (const [id, e] of b) { // deleted there by an older version
    const mine = o.get(id);
    if (!t.has(id) && !dead.has(id) && mine && k(mine) === k(e)) dead.set(id, now);
  }
  const out = [], seen = new Set(), taken = new Set([...dead.keys(), ...o.keys(), ...t.keys()]);
  const put = e => {
    if (!dead.has(e.id)) { out.push(e); return; }
    const old = b.get(e.id);
    if (old ? k(old) === k(e) : !o.has(e.id)) return; // untouched copy, or a stale copy of theirs
    let n = newId(); while (taken.has(n)) n = newId();
    taken.add(n);
    out.push({ ...e, id: n });
  };
  for (const te of theirs.elements) {
    if (seen.has(te.id)) continue;
    seen.add(te.id);
    const oe = o.get(te.id), be = b.get(te.id);
    put(!oe ? te : k(oe) === k(te) ? oe : be && k(be) === k(oe) ? te : oe);
  }
  for (const oe of ours.elements) if (!seen.has(oe.id)) { seen.add(oe.id); put(oe); }
  const pick = (f, norm = v => v) => (base && norm(ours[f]) === norm(base[f]) ? theirs[f] : ours[f]);
  const del = Object.fromEntries([...dead].filter(([, at]) => at >= now - KEEP_TOMBSTONES_MS)
    .sort((x, y) => x[0] - y[0]).map(([id, at]) => [String(id), at]));
  const ext = !!pick('ext', v => !!v);
  const res = {
    ...theirs, title: !base && !ours.title.trim() ? theirs.title : pick('title'), paper: pick('paper'),
    updated: Math.max(ours.updated || 0, theirs.updated || 0), elements: out, del,
  };
  if (ext) res.ext = true; else delete res.ext;
  return res;
}

const fileName = n => `${n.title.trim() || 'Nota senza titolo'} (${n.id.slice(0, 8)}).tratto.json`;
const meta = n => ({ name: fileName(n), appProperties: { kind: 'note', noteId: n.id } });

/**
 * Brings a note in step with Drive and returns { note, fileId, md5 }: `note` is the merged result
 * (also the new base); or { deleted: true } if the file was deleted elsewhere and nothing changed here.
 * local: the note here; base: as last synced (null: never); fileId/md5: its file as last synced.
 */
export async function syncNote(local, base, fileId, md5) {
  let theirs = null, prevMd5 = null;
  if (fileId) {
    const m = await drive.meta(fileId);
    if (!m || m.trashed) {
      if (base && fileKey(local) === fileKey(base)) return { deleted: true };
      fileId = null; // deleted elsewhere but changed here: saved again, as a new file
    } else {
      prevMd5 = m.md5Checksum;
      theirs = prevMd5 === md5 && base ? base : JSON.parse(await drive.downloadText(fileId));
    }
  }
  let ours = local;
  for (let round = 0; ; round++) {
    const result = merge(base, ours, theirs ?? { ...ours, elements: [], del: {} });
    if (theirs && fileKey(result) === fileKey(theirs)) return { note: result, fileId, md5: prevMd5 };
    const r = await drive.upload(fileId, meta(result), JSON.stringify(result), 'application/json');
    if (!fileId || !prevMd5 || round === 2) return { note: result, fileId: r.id, md5: r.md5Checksum };
    let other = null;
    try { other = await drive.overwritten(r.id, prevMd5, r.md5Checksum); } catch (e) { console.warn('revisions', e); }
    if (!other) return { note: result, fileId: r.id, md5: r.md5Checksum };
    // someone saved between our download and our upload: merge their copy too
    base = theirs; theirs = JSON.parse(await drive.downloadRevision(r.id, other));
    ours = result; prevMd5 = r.md5Checksum;
  }
}

// ---- edits not yet on Drive, kept in the browser (IndexedDB) -------------------------------
// One entry per note: { note, base, fileId, md5 }. Written on every change, removed once synced:
// closing the tab, going offline or an expired sign-in lose nothing.

let dbp = null;
const db = () => (dbp ??= new Promise((res, rej) => {
  const r = indexedDB.open('tratto', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('pending');
  r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
}));
const tx = async (mode, f) => {
  const d = await db();
  return new Promise((res, rej) => {
    const t = d.transaction('pending', mode); const req = f(t.objectStore('pending'));
    t.oncomplete = () => res(req.result); t.onerror = () => rej(t.error);
  });
};
export const pending = {
  put: (id, v) => tx('readwrite', s => s.put(v, id)).catch(e => console.warn('pending', e)),
  get: id => tx('readonly', s => s.get(id)).catch(() => undefined),
  del: id => tx('readwrite', s => s.delete(id)).catch(() => {}),
  all: () => tx('readonly', s => s.getAll()).catch(() => []),
};
