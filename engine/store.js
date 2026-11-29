// 浏览器素材库 / 成品库（IndexedDB）
const DB_NAME = 'media-workbench';
const DB_VERSION = 1;

let dbPromise = null;

function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains('assets')) db.createObjectStore('assets', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('outputs')) db.createObjectStore('outputs', { keyPath: 'id' });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('无法打开本地数据库'));
  });
  return dbPromise;
}

async function tx(store, mode, fn) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(store, mode);
    const target = transaction.objectStore(store);
    let result;
    try {
      result = fn(target);
    } catch (err) {
      reject(err);
      return;
    }
    transaction.oncomplete = () => resolve(result);
    transaction.onerror = () => reject(transaction.error || new Error('本地数据库操作失败'));
    transaction.onabort = () => reject(transaction.error || new Error('本地数据库操作取消'));
  });
}

const getAll = (store) => tx(store, 'readonly', (s) => {
  const request = s.getAll();
  let value = [];
  request.onsuccess = () => { value = request.result; };
  return { get: () => value };
}).then((holder) => holder.get());

export async function listAssets() {
  const rows = await getAll('assets');
  return rows.sort((a, b) => b.createdAt - a.createdAt);
}

export async function putAsset(record) {
  await tx('assets', 'readwrite', (s) => s.put(record));
  return record;
}

export async function deleteAsset(id) {
  await tx('assets', 'readwrite', (s) => s.delete(id));
}

export async function listOutputs() {
  const rows = await getAll('outputs');
  return rows.sort((a, b) => b.createdAt - a.createdAt);
}

export async function putOutput(record) {
  await tx('outputs', 'readwrite', (s) => s.put(record));
  return record;
}

export async function deleteOutput(id) {
  await tx('outputs', 'readwrite', (s) => s.delete(id));
}

export async function clearOutputs() {
  await tx('outputs', 'readwrite', (s) => s.clear());
}