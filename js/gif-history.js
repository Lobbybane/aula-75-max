// The GIFs sent to the keyboard's screen from this browser, so you can switch back to one. The
// keyboard holds only one picture and can't send it back, so the history lives in the browser
// (IndexedDB) and never leaves it. Each entry keeps the exact upload buffer that was sent; sending
// it again goes through the same checks as any upload (screen.js checkBuffer, max 255 frames).
//
// Stores: 'gifs' holds the small details shown in the list (with a first-frame thumbnail);
// 'buffers' holds the upload buffers, read only when one is previewed or sent; 'sources' holds the
// original file and the editor settings it was sent with, to open it for editing again. Identical
// buffers share one entry (keyed by their SHA-256), so sending the same GIF twice just moves it to
// the top.

import { framesFromBuffer, PAGE_SIZE, DELAY_UNIT } from './screen.js?v=2026.12.25-1';

const DB = 'f75max';
const GIFS = 'gifs';
const BUFFERS = 'buffers';
const SOURCES = 'sources';

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(GIFS)) db.createObjectStore(GIFS, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(BUFFERS)) db.createObjectStore(BUFFERS);
      if (!db.objectStoreNames.contains(SOURCES)) db.createObjectStore(SOURCES);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/** Run `work(stores)` in one transaction and resolve with its return value once it commits. */
async function run(names, mode, work) {
  const db = await openDb();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(names, mode);
      const stores = Object.fromEntries(names.map((n) => [n, tx.objectStore(n)]));
      let out;
      Promise.resolve(work(stores, tx)).then((v) => { out = v; }, (err) => { tx.abort(); reject(err); });
      tx.oncomplete = () => resolve(out instanceof IDBRequest ? out.result : out);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error ?? new Error('storage transaction aborted'));
    });
  } finally {
    db.close();
  }
}

const req = (r) => new Promise((resolve, reject) => { r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });

async function idOf(buffer) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', buffer));
  return [...digest.slice(0, 12)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Remember a buffer that was just sent. Returns its entry.
 * `source` (optional) is how it was made, to edit it again: {kind: 'file', blob, name, opts, crop},
 * {kind: 'timing-test', name, opts, crop}. Without one, an existing entry keeps its source.
 * @param {{name: string, buffer: Uint8Array, sentAt?: number, source?: object}} sent
 */
export async function addSent({ name, buffer, sentAt = Date.now(), source = null }) {
  const id = await idOf(buffer);
  let ms = 0;
  for (let i = 1; i <= buffer[0]; i++) ms += buffer[i] * DELAY_UNIT;
  const entry = {
    id, name, sentAt, ms,
    frames: buffer[0],
    bytes: buffer.length,
    thumb: framesFromBuffer(buffer, 1)[0].image,
  };
  await run([GIFS, BUFFERS, SOURCES], 'readwrite', async ({ gifs, buffers, sources }) => {
    const old = await req(gifs.get(id));
    gifs.put(old ? { ...old, name, sentAt } : entry);
    if (!old) buffers.put(buffer, id);
    if (source) sources.put(source, id);
  });
  navigator.storage?.persist?.().catch(() => {}); // ask the browser not to clear it when space runs low
  return { ...entry, ...(await getEntry(id)) };
}

/** Every remembered GIF, most recently sent first. */
export async function listGifs() {
  const all = await run([GIFS], 'readonly', ({ gifs }) => gifs.getAll());
  return all.sort((a, b) => b.sentAt - a.sentAt);
}

export function getEntry(id) {
  return run([GIFS], 'readonly', ({ gifs }) => gifs.get(id));
}

/** The exact buffer that was sent, or undefined. */
export async function getBuffer(id) {
  const b = await run([BUFFERS], 'readonly', ({ buffers }) => buffers.get(id));
  return b instanceof Uint8Array && b.length % PAGE_SIZE === 0 ? b : undefined;
}

/** How a GIF was made (original file and editor settings), or undefined. */
export function getSource(id) {
  return run([SOURCES], 'readonly', ({ sources }) => sources.get(id));
}

export function deleteGif(id) {
  return run([GIFS, BUFFERS, SOURCES], 'readwrite', ({ gifs, buffers, sources }) => { gifs.delete(id); buffers.delete(id); sources.delete(id); });
}

export function renameGif(id, name) {
  return run([GIFS], 'readwrite', async ({ gifs }) => {
    const e = await req(gifs.get(id));
    if (e) gifs.put({ ...e, name });
  });
}

/** How much the browser holds for this site, in bytes (all of it, not only GIFs), if it says. */
export async function storageUsed() {
  try { return (await navigator.storage.estimate()).usage; } catch { return undefined; }
}
