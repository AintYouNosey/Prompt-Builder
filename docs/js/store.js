// Local persistence. Everything stays in this browser:
// small settings in localStorage, larger data (styles, wildcards, tags) in IndexedDB.

const DB_NAME = 'prompt-builder';
const STORE = 'kv';
let dbPromise = null;

function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (!('indexedDB' in globalThis)) { reject(new Error('IndexedDB unavailable')); return; }
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

const memory = new Map(); // fallback if IndexedDB is blocked (e.g. some private modes)

export async function idbGet(key) {
  try {
    const db = await openDB();
    return await new Promise((resolve, reject) => {
      const r = db.transaction(STORE).objectStore(STORE).get(key);
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
  } catch { return memory.get(key); }
}

export async function idbSet(key, value) {
  try {
    const db = await openDB();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put(value, key);
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
  } catch { memory.set(key, value); }
}

export async function idbClear() {
  memory.clear();
  try {
    const db = await openDB();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).clear();
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
  } catch { /* ignore */ }
}

const PREFS_KEY = 'pb.prefs.v1';

export function loadPrefs(defaults) {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    const saved = raw ? JSON.parse(raw) : {};
    return deepMerge(structuredClone(defaults), saved);
  } catch { return structuredClone(defaults); }
}

let saveTimer = null;
let pending = null;
function writePending() {
  clearTimeout(saveTimer);
  if (!pending) return;
  try { localStorage.setItem(PREFS_KEY, JSON.stringify(pending)); } catch (e) { console.warn('Could not save settings', e); }
  pending = null;
}
export function savePrefs(prefs, immediate = false) {
  pending = prefs;
  clearTimeout(saveTimer);
  if (immediate) writePending(); else saveTimer = setTimeout(writePending, 150);
}
// Flush a pending save when the tab is hidden or closed.
if (typeof addEventListener === 'function') {
  addEventListener('pagehide', writePending);
  addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') writePending(); });
}

export function clearPrefs() { pending = null; clearTimeout(saveTimer); try { localStorage.removeItem(PREFS_KEY); } catch { /* ignore */ } }

function deepMerge(base, extra) {
  for (const [k, v] of Object.entries(extra || {})) {
    if (v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object' && !Array.isArray(base[k])) deepMerge(base[k], v);
    else base[k] = v;
  }
  return base;
}
