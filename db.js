/* IndexedDB Persistence Layer for دفتر الأقساط */
(function (global) {
  const DB_NAME = 'qist_shop_db';
  const DB_VERSION = 1;
  const STORE_CONTRACTS = 'contracts';
  const STORE_META = 'meta';
  const LEGACY_LS_KEY = 'qist_shop_v1';

  let dbInstance = null;
  let storageMode = 'indexeddb'; // 'indexeddb' | 'localstorage' | 'memory'
  let memoryFallback = { meta: {}, contracts: [] };

  function requestToPromise(req) {
    return new Promise((resolve, reject) => {
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('IndexedDB request failed'));
    });
  }

  function txDone(tx) {
    return new Promise((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('IndexedDB transaction failed'));
      tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
    });
  }

  function openDB() {
    if (dbInstance) return Promise.resolve(dbInstance);
    return new Promise((resolve, reject) => {
      if (typeof indexedDB === 'undefined') {
        reject(new Error('IndexedDB not supported'));
        return;
      }
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = (event) => {
        const db = event.target.result;
        if (!db.objectStoreNames.contains(STORE_CONTRACTS)) {
          const store = db.createObjectStore(STORE_CONTRACTS, { keyPath: 'id' });
          store.createIndex('by_accountNumber', 'accountNumber', { unique: false });
          store.createIndex('by_customerName', 'customerName', { unique: false });
          store.createIndex('by_phone', 'phone', { unique: false });
          store.createIndex('by_createdAt', 'createdAt', { unique: false });
        }
        if (!db.objectStoreNames.contains(STORE_META)) {
          db.createObjectStore(STORE_META, { keyPath: 'key' });
        }
      };
      req.onsuccess = () => {
        dbInstance = req.result;
        dbInstance.onversionchange = () => {
          dbInstance.close();
          dbInstance = null;
        };
        resolve(dbInstance);
      };
      req.onerror = () => reject(req.error || new Error('Failed to open IndexedDB'));
      req.onblocked = () => reject(new Error('IndexedDB open blocked'));
    });
  }

  async function init() {
    try {
      await openDB();
      storageMode = 'indexeddb';
      return { mode: storageMode, ok: true };
    } catch (err) {
      try {
        const testKey = '__qist_test__';
        localStorage.setItem(testKey, '1');
        localStorage.removeItem(testKey);
        storageMode = 'localstorage';
      } catch (e2) {
        storageMode = 'memory';
      }
      return { mode: storageMode, ok: false, error: err && err.message ? err.message : String(err) };
    }
  }

  async function getAllContracts() {
    if (storageMode === 'indexeddb') {
      const db = await openDB();
      const tx = db.transaction(STORE_CONTRACTS, 'readonly');
      const all = await requestToPromise(tx.objectStore(STORE_CONTRACTS).getAll());
      all.sort((a, b) => (b.sortOrder || 0) - (a.sortOrder || 0) || String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
      return all;
    }
    if (storageMode === 'localstorage') {
      try {
        const raw = localStorage.getItem(LEGACY_LS_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          return Array.isArray(parsed.contracts) ? parsed.contracts : [];
        }
      } catch (e) { /* ignore */ }
      return [];
    }
    return [...memoryFallback.contracts];
  }

  async function getMetaMap() {
    if (storageMode === 'indexeddb') {
      const db = await openDB();
      const tx = db.transaction(STORE_META, 'readonly');
      const rows = await requestToPromise(tx.objectStore(STORE_META).getAll());
      const map = {};
      rows.forEach((r) => { map[r.key] = r.value; });
      return map;
    }
    if (storageMode === 'localstorage') {
      try {
        const raw = localStorage.getItem(LEGACY_LS_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          return {
            shopName: parsed.shopName,
            currency: parsed.currency,
            nextAccNum: parsed.nextAccNum,
            lastSavedAt: parsed.lastSavedAt
          };
        }
      } catch (e) { /* ignore */ }
      return {};
    }
    return { ...memoryFallback.meta };
  }

  async function saveMeta(entries) {
    const now = new Date().toISOString();
    const fullEntries = { ...entries, lastSavedAt: now };
    if (storageMode === 'indexeddb') {
      const db = await openDB();
      const tx = db.transaction(STORE_META, 'readwrite');
      const store = tx.objectStore(STORE_META);
      Object.entries(fullEntries).forEach(([key, value]) => {
        store.put({ key, value });
      });
      await txDone(tx);
      return now;
    }
    Object.assign(memoryFallback.meta, fullEntries);
    if (storageMode === 'localstorage') {
      syncLocalStorageSnapshot(fullEntries, null);
    }
    return now;
  }

  async function putContract(contract) {
    const now = new Date().toISOString();
    if (storageMode === 'indexeddb') {
      const db = await openDB();
      const tx = db.transaction([STORE_CONTRACTS, STORE_META], 'readwrite');
      tx.objectStore(STORE_CONTRACTS).put(contract);
      tx.objectStore(STORE_META).put({ key: 'lastSavedAt', value: now });
      await txDone(tx);
      return now;
    }
    const idx = memoryFallback.contracts.findIndex((c) => c.id === contract.id);
    if (idx >= 0) memoryFallback.contracts[idx] = contract;
    else memoryFallback.contracts.unshift(contract);
    if (storageMode === 'localstorage') {
      syncLocalStorageSnapshot({ lastSavedAt: now }, memoryFallback.contracts);
    }
    return now;
  }

  async function deleteContract(id) {
    const now = new Date().toISOString();
    if (storageMode === 'indexeddb') {
      const db = await openDB();
      const tx = db.transaction([STORE_CONTRACTS, STORE_META], 'readwrite');
      tx.objectStore(STORE_CONTRACTS).delete(id);
      tx.objectStore(STORE_META).put({ key: 'lastSavedAt', value: now });
      await txDone(tx);
      return now;
    }
    memoryFallback.contracts = memoryFallback.contracts.filter((c) => c.id !== id);
    if (storageMode === 'localstorage') {
      syncLocalStorageSnapshot({ lastSavedAt: now }, memoryFallback.contracts);
    }
    return now;
  }

  async function replaceAllData(stateObj) {
    const now = new Date().toISOString();
    const contracts = Array.isArray(stateObj.contracts) ? stateObj.contracts : [];
    const meta = {
      shopName: stateObj.shopName || 'دفتر الأقساط',
      currency: stateObj.currency || 'د.ل',
      nextAccNum: stateObj.nextAccNum || 1001,
      schemaVersion: 1,
      lastSavedAt: now
    };

    if (storageMode === 'indexeddb') {
      const db = await openDB();
      const tx = db.transaction([STORE_CONTRACTS, STORE_META], 'readwrite');
      const cStore = tx.objectStore(STORE_CONTRACTS);
      const mStore = tx.objectStore(STORE_META);
      cStore.clear();
      contracts.forEach((c, idx) => {
        cStore.put({ ...c, sortOrder: c.sortOrder || (Date.now() - idx) });
      });
      Object.entries(meta).forEach(([key, value]) => {
        mStore.put({ key, value });
      });
      await txDone(tx);
      return now;
    }

    memoryFallback = { meta: { ...meta }, contracts: contracts.map((c) => ({ ...c })) };
    if (storageMode === 'localstorage') {
      try {
        localStorage.setItem(LEGACY_LS_KEY, JSON.stringify({ ...meta, contracts }));
      } catch (e) { /* ignore */ }
    }
    return now;
  }

  function syncLocalStorageSnapshot(metaPatch, contracts) {
    try {
      const raw = localStorage.getItem(LEGACY_LS_KEY);
      const prev = raw ? JSON.parse(raw) : { shopName: 'دفتر الأقساط', currency: 'د.ل', nextAccNum: 1001, contracts: [] };
      const next = {
        ...prev,
        ...metaPatch,
        contracts: contracts !== null ? contracts : prev.contracts
      };
      localStorage.setItem(LEGACY_LS_KEY, JSON.stringify(next));
    } catch (e) { /* ignore */ }
  }

  async function migrateFromLocalStorageIfNeeded() {
    if (storageMode !== 'indexeddb') return { migrated: false, count: 0 };
    try {
      const existingMeta = await getMetaMap();
      if (existingMeta.initialized) return { migrated: false, count: 0 };

      const raw = localStorage.getItem(LEGACY_LS_KEY);
      if (!raw) return { migrated: false, count: 0 };

      const parsed = JSON.parse(raw);
      if (!parsed || !Array.isArray(parsed.contracts) || parsed.contracts.length === 0) {
        return { migrated: false, count: 0 };
      }

      await replaceAllData(parsed);
      await saveMeta({ initialized: true, migratedFromLocalStorage: true });
      return { migrated: true, count: parsed.contracts.length };
    } catch (err) {
      return { migrated: false, count: 0 };
    }
  }

  async function requestPersistentStorage() {
    try {
      if (navigator.storage && navigator.storage.persisted) {
        const already = await navigator.storage.persisted();
        if (already) return true;
        if (navigator.storage.persist) {
          return await navigator.storage.persist();
        }
      }
    } catch (e) { /* ignore */ }
    return false;
  }

  async function getStorageInfo() {
    let persisted = false;
    let usageBytes = null;
    let quotaBytes = null;
    try {
      if (navigator.storage && navigator.storage.persisted) {
        persisted = await navigator.storage.persisted();
      }
      if (navigator.storage && navigator.storage.estimate) {
        const est = await navigator.storage.estimate();
        usageBytes = typeof est.usage === 'number' ? est.usage : null;
        quotaBytes = typeof est.quota === 'number' ? est.quota : null;
      }
    } catch (e) { /* ignore */ }

    const meta = await getMetaMap();
    return {
      mode: storageMode,
      dbName: DB_NAME,
      persisted,
      usageBytes,
      quotaBytes,
      lastSavedAt: meta.lastSavedAt || null
    };
  }

  global.QistDB = {
    init,
    getMode: () => storageMode,
    getAllContracts,
    getMetaMap,
    saveMeta,
    putContract,
    deleteContract,
    replaceAllData,
    migrateFromLocalStorageIfNeeded,
    requestPersistentStorage,
    getStorageInfo
  };
})(window);
