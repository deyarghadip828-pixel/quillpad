/**
 * QuillPad Persistence Layer
 * Uses IndexedDB for large multi-page handwriting notebooks, with localStorage fallback.
 */

const DB_NAME = 'quillpad_db';
const DB_VERSION = 1;
const STORE_NAME = 'state';
const STATE_KEY = 'workspace_v1';
const FALLBACK_KEY = 'quillpad_workspace_v1';

let dbPromise = null;

function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (!('indexedDB' in window)) {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

export async function loadWorkspace() {
  try {
    const db = await openDB();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(STATE_KEY);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
  } catch {
    try {
      const raw = localStorage.getItem(FALLBACK_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }
}

export async function saveWorkspace(data) {
  try {
    const db = await openDB();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const req = store.put(data, STATE_KEY);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  } catch {
    try {
      localStorage.setItem(FALLBACK_KEY, JSON.stringify(data));
    } catch {
      // Storage quota full — silently keep in memory
    }
  }
}

export function createId(prefix = 'id') {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

export function createDefaultPage(template = 'ruled', theme = 'light', sizeKey = 'portrait') {
  return {
    id: createId('pg'),
    template,
    theme,
    sizeKey,
    strokes: [],
    createdAt: Date.now(),
  };
}

export function createDefaultNotebook(title = 'Quick Notes') {
  return {
    id: createId('nb'),
    title,
    updatedAt: Date.now(),
    pages: [createDefaultPage('ruled', 'light', 'portrait')],
  };
}
