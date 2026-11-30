/* ==========================================================================
   moji: project library (0.0.5)

   every project lives on this device, in the browser's indexeddb. nothing is
   sent anywhere. four object stores:

     projects  { id, name, createdAt, updatedAt }       one per project (small,
                                                          so the gallery lists
                                                          quickly)
     data      { id, json }                              the whole project:
                                                          history, branches,
                                                          artwork (the format
                                                          js/history.js saves)
     thumbs    { id, blob, updatedAt }                   a small png preview
     meta      { key, value }                            library state, such as
                                                          the active project

   a project's record and its data are always written in one transaction, so
   a project can never exist without its data (or the other way round).
   every call returns a promise that rejects if the browser refuses (no
   indexeddb, private mode limits, storage full); callers must not report a
   save until it resolves.

   this file has no access to the interface and loads before js/main.js.
   ========================================================================== */

(function () {
  'use strict';

  const DB_NAME = 'moji';
  const DB_VERSION = 1;
  const STORES = ['projects', 'data', 'thumbs', 'meta'];

  let dbPromise = null;

  function open() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      let request;
      try {
        request = window.indexedDB && window.indexedDB.open(DB_NAME, DB_VERSION);
      } catch (error) {
        reject(error);
        return;
      }
      if (!request) {
        reject(new Error('indexeddb is unavailable'));
        return;
      }
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains('projects')) db.createObjectStore('projects', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('data')) db.createObjectStore('data', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('thumbs')) db.createObjectStore('thumbs', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'key' });
      };
      request.onsuccess = () => {
        const db = request.result;
        // another tab upgraded the database: let it, and reopen next time
        db.onversionchange = () => { db.close(); dbPromise = null; };
        resolve(db);
      };
      request.onerror = () => reject(request.error || new Error('indexeddb could not be opened'));
      request.onblocked = () => reject(new Error('indexeddb is blocked by another tab'));
    });
    dbPromise.catch(() => { dbPromise = null; });
    return dbPromise;
  }

  // runs fn(stores) in one transaction; resolves with fn's result once the
  // transaction has committed (not merely when the requests succeeded)
  function transaction(names, mode, fn) {
    return open().then((db) => new Promise((resolve, reject) => {
      let tx;
      try {
        tx = db.transaction(names, mode);
      } catch (error) {
        reject(error);
        return;
      }
      const stores = {};
      names.forEach((name) => { stores[name] = tx.objectStore(name); });
      let result;
      try {
        result = fn(stores);
      } catch (error) {
        try { tx.abort(); } catch (e) { /* already finished */ }
        reject(error);
        return;
      }
      tx.oncomplete = () => resolve(result && result.value !== undefined ? result.value : result);
      tx.onerror = () => reject(tx.error || new Error('storage error'));
      tx.onabort = () => reject(tx.error || new Error('storage was aborted (it may be full)'));
    }));
  }

  // a request whose value is read after the transaction commits
  function read(request) {
    const box = { value: undefined };
    request.onsuccess = () => { box.value = request.result; };
    return box;
  }

  function createId() {
    const random = (window.crypto && window.crypto.randomUUID)
      ? window.crypto.randomUUID()
      : Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
    return 'project-' + random;
  }

  function listProjects() {
    return transaction(['projects'], 'readonly', (s) => read(s.projects.getAll()))
      .then((list) => (list || []).sort((a, b) => b.updatedAt - a.updatedAt));
  }

  function getProject(id) {
    return transaction(['projects', 'data'], 'readonly', (s) => {
      const meta = read(s.projects.get(id));
      const data = read(s.data.get(id));
      return { get value() { return meta.value && data.value ? { meta: meta.value, json: data.value.json } : null; } };
    });
  }

  // writes the record and its data together; refuses to replace a
  // different project's record unless `replace` is set (imports and new
  // projects never overwrite)
  function saveProject(meta, json, options = {}) {
    return transaction(['projects', 'data'], 'readwrite', (s) => {
      if (options.create) {
        s.projects.add(meta);       // add() fails if the id already exists
        s.data.add({ id: meta.id, json });
      } else {
        s.projects.put(meta);
        s.data.put({ id: meta.id, json });
      }
    });
  }

  function renameProject(id, name) {
    return transaction(['projects'], 'readwrite', (s) => {
      const request = s.projects.get(id);
      request.onsuccess = () => {
        if (request.result) s.projects.put({ ...request.result, name });
      };
    });
  }

  function deleteProject(id) {
    return transaction(['projects', 'data', 'thumbs'], 'readwrite', (s) => {
      s.projects.delete(id);
      s.data.delete(id);
      s.thumbs.delete(id);
    });
  }

  function putThumb(id, blob) {
    return transaction(['thumbs'], 'readwrite', (s) => {
      s.thumbs.put({ id, blob, updatedAt: Date.now() });
    });
  }

  function getThumbs() {
    return transaction(['thumbs'], 'readonly', (s) => read(s.thumbs.getAll()))
      .then((list) => new Map((list || []).map((t) => [t.id, t.blob])));
  }

  function getMeta(key) {
    return transaction(['meta'], 'readonly', (s) => read(s.meta.get(key)))
      .then((entry) => (entry ? entry.value : undefined));
  }

  function setMeta(key, value) {
    return transaction(['meta'], 'readwrite', (s) => { s.meta.put({ key, value }); });
  }

  // "untitled n": one past the highest number ever handed out (`counter`,
  // kept in meta) or still in use, so numbering keeps counting up
  function nextUntitled(list, counter = 0) {
    let max = counter;
    list.forEach((p) => {
      const m = /^untitled (\d+)$/.exec(p.name || '');
      if (m) max = Math.max(max, Number(m[1]));
    });
    return 'untitled ' + (max + 1);
  }

  window.MojiLibrary = {
    STORES,
    open,
    createId,
    listProjects,
    getProject,
    saveProject,
    renameProject,
    deleteProject,
    putThumb,
    getThumbs,
    getMeta,
    setMeta,
    nextUntitled,
  };
})();
