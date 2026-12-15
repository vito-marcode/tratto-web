// Google Drive access from the browser: Google Identity Services for the token, Drive REST v3.
// Only the `drive.file` permission: the app sees just the files Tratto created (same Google Cloud
// project as the tablet app), in the "Tratto" folder.

const SCOPE = 'https://www.googleapis.com/auth/drive.file';
const API = 'https://www.googleapis.com/drive/v3';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
const FOLDER_MIME = 'application/vnd.google-apps.folder';

let tokenClient = null;
let pending = null;
// The session is kept in this browser until it expires (about an hour, Google's limit for web apps
// without a server): reloading or reopening the page within that time needs no new sign-in.
const saved = globalThis.localStorage ? JSON.parse(localStorage.getItem('tratto.session') || 'null') : null; // none outside a browser (node tests)
let token = saved?.token || null;
let tokenExpires = saved?.expires || 0;
const keep = () => localStorage.setItem('tratto.session', JSON.stringify({ token, expires: tokenExpires }));

/** The Google account last used here, { name, email }, to offer "continue as". */
export const account = () => JSON.parse(localStorage.getItem('tratto.account') || 'null');

/** Called when a token is needed but cannot be got without a click (popup). */
export const events = { onAuthNeeded: () => {} };

export function init(clientId) {
  tokenClient = google.accounts.oauth2.initTokenClient({
    client_id: clientId,
    scope: SCOPE,
    callback: r => {
      const p = pending; pending = null;
      if (r.error) { p?.reject(new Error(r.error_description || r.error)); return; }
      token = r.access_token;
      tokenExpires = Date.now() + (Number(r.expires_in) - 60) * 1000;
      keep();
      localStorage.setItem('tratto.signedIn', '1');
      // who it is, to greet them next time (Drive tells it with the same permission)
      call(`${API}/about?fields=user(displayName,emailAddress)`).then(a =>
        localStorage.setItem('tratto.account', JSON.stringify({ name: a.user.displayName, email: a.user.emailAddress }))).catch(() => {});
      p?.resolve(token);
    },
    error_callback: e => { const p = pending; pending = null; p?.reject(new Error(e.message || e.type || 'login')); },
  });
}

export const signedInBefore = () => localStorage.getItem('tratto.signedIn') === '1';
export const hasToken = () => !!token && Date.now() < tokenExpires;

/** Opens Google's popup: call it from a click. */
export function signIn() {
  return new Promise((resolve, reject) => {
    pending = { resolve, reject };
    // same account as last time: Google's window closes by itself, without asking again
    tokenClient.requestAccessToken({ prompt: signedInBefore() ? '' : 'consent', login_hint: account()?.email || '' });
  });
}

export function signOut() {
  if (token) google.accounts.oauth2.revoke(token, () => {});
  token = null; tokenExpires = 0;
  localStorage.removeItem('tratto.signedIn');
  localStorage.removeItem('tratto.session');
  localStorage.removeItem('tratto.account');
}

async function call(url, opts = {}, as = 'json') {
  if (!hasToken()) { events.onAuthNeeded(); throw new Error('auth'); }
  const res = await fetch(url, { ...opts, headers: { ...(opts.headers || {}), Authorization: `Bearer ${token}` } });
  if (res.status === 401) { token = null; tokenExpires = 0; localStorage.removeItem('tratto.session'); events.onAuthNeeded(); throw new Error('auth'); }
  if (res.status === 404 && opts.missingOk) return null;
  if (!res.ok) throw new Error(`Drive ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return as === 'json' ? res.json() : as === 'blob' ? res.blob() : res.text();
}

const q = s => encodeURIComponent(s);

let folderId = null;
export async function folder() {
  if (folderId) return folderId;
  const found = await call(`${API}/files?q=${q(`mimeType='${FOLDER_MIME}' and name='Tratto' and trashed=false`)}&fields=files(id)`);
  if (found.files.length) return (folderId = found.files[0].id);
  const made = await call(`${API}/files?fields=id`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Tratto', mimeType: FOLDER_MIME }),
  });
  return (folderId = made.id);
}

/** Every file in the folder: { id, md5Checksum, createdTime, modifiedTime, appProperties }. */
export async function list() {
  const f = await folder();
  const out = []; let page = '';
  do {
    const r = await call(`${API}/files?pageSize=1000&q=${q(`'${f}' in parents and trashed=false`)}` +
      `&fields=${q('nextPageToken,files(id,md5Checksum,createdTime,modifiedTime,appProperties)')}` + (page ? `&pageToken=${q(page)}` : ''));
    out.push(...r.files); page = r.nextPageToken || '';
  } while (page);
  return out;
}

/** { id, md5Checksum, trashed }, or null if the file does not exist (any more) for us. */
export const meta = id => call(`${API}/files/${id}?fields=id,md5Checksum,trashed`, { missingOk: true });
export const downloadText = id => call(`${API}/files/${id}?alt=media`, {}, 'text');
export const downloadBlob = id => call(`${API}/files/${id}?alt=media`, {}, 'blob');

/** Creates (id null) or replaces a file; returns { id, md5Checksum }. */
export async function upload(id, metadata, body, mime) {
  if (!id) metadata = { ...metadata, parents: [await folder()] };
  const boundary = 'tratto' + Math.random().toString(36).slice(2);
  const blob = new Blob([
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n`,
    `--${boundary}\r\nContent-Type: ${mime}\r\n\r\n`, body, `\r\n--${boundary}--\r\n`,
  ]);
  return call(`${UPLOAD}/files${id ? '/' + id : ''}?uploadType=multipart&fields=id,md5Checksum`, {
    method: id ? 'PATCH' : 'POST', headers: { 'Content-Type': `multipart/related; boundary=${boundary}` }, body: blob,
  });
}

/**
 * After our upload (MD5 `ours`) of a file whose MD5 was `before` when we read it: the id of the
 * revision someone else saved in between, or null if the one just before ours is the one we read.
 */
export async function overwritten(id, before, ours) {
  const r = await call(`${API}/files/${id}/revisions?pageSize=1000&fields=${q('revisions(id,md5Checksum)')}`);
  const list = r.revisions || [];
  let i = list.length - 1;
  while (i >= 0 && list[i].md5Checksum !== ours) i--;
  if (i < 1) return null;
  return list[i - 1].md5Checksum === before ? null : list[i - 1].id;
}

export const downloadRevision = (id, rev) => call(`${API}/files/${id}/revisions/${rev}?alt=media`, {}, 'text');

export const trash = id => call(`${API}/files/${id}?fields=id`, {
  method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ trashed: true }),
});
