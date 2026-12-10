/**
 * XVault — IndexedDB Persistence Layer
 * Stores downloaded media history (for deduplication & PC-reset resume),
 * persistent download queue, and profile scan checkpoints.
 */

const DB_NAME = 'XVaultDB';
const DB_VERSION = 1;

export const STORES = {
  DOWNLOADED: 'downloaded_media',
  QUEUE: 'queue_items',
  PROFILES: 'profile_checkpoints'
};

let dbPromise = null;

export function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);

    req.onupgradeneeded = (event) => {
      const db = event.target.result;

      if (!db.objectStoreNames.contains(STORES.DOWNLOADED)) {
        const store = db.createObjectStore(STORES.DOWNLOADED, { keyPath: 'mediaKey' });
        store.createIndex('tweetId', 'tweetId', { unique: false });
        store.createIndex('username', 'username', { unique: false });
        store.createIndex('mediaType', 'mediaType', { unique: false });
        store.createIndex('downloadedAt', 'downloadedAt', { unique: false });
      }

      if (!db.objectStoreNames.contains(STORES.QUEUE)) {
        const store = db.createObjectStore(STORES.QUEUE, { keyPath: 'mediaKey' });
        store.createIndex('status', 'status', { unique: false });
        store.createIndex('username', 'username', { unique: false });
        store.createIndex('addedAt', 'addedAt', { unique: false });
      }

      if (!db.objectStoreNames.contains(STORES.PROFILES)) {
        const store = db.createObjectStore(STORES.PROFILES, { keyPath: 'username' });
        store.createIndex('lastScanAt', 'lastScanAt', { unique: false });
      }
    };

    req.onsuccess = () => {
      const db = req.result;
      db.onclose = () => {
        dbPromise = null;
      };
      db.onversionchange = () => {
        try {
          db.close();
        } catch {
          // ignore
        }
        dbPromise = null;
      };
      resolve(db);
    };
    req.onerror = () => {
      dbPromise = null;
      reject(req.error);
    };
    req.onblocked = () => {
      dbPromise = null;
    };
  });
  return dbPromise;
}

function txRequest(storeName, mode, operation) {
  return openDB().then(
    (db) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction(storeName, mode);
        const store = tx.objectStore(storeName);
        const result = operation(store, tx);
        if (result && typeof result.onsuccess !== 'undefined') {
          result.onsuccess = () => resolve(result.result);
          result.onerror = () => reject(result.error);
        } else {
          tx.oncomplete = () => resolve(result);
          tx.onerror = () => reject(tx.error);
          tx.onabort = () => reject(tx.error || new Error('Transaction aborted'));
        }
      })
  );
}

// ============================================================
// DOWNLOADED MEDIA HISTORY (Deduplication Store)
// ============================================================

export async function isMediaDownloaded(mediaKey) {
  const item = await txRequest(STORES.DOWNLOADED, 'readonly', (s) => s.get(mediaKey));
  return Boolean(item);
}

export async function getDownloadedByTweetId(tweetId) {
  return txRequest(STORES.DOWNLOADED, 'readonly', (s) =>
    s.index('tweetId').getAll(String(tweetId))
  );
}

export async function markMediaDownloaded(record) {
  const entry = {
    mediaKey: record.mediaKey,
    tweetId: String(record.tweetId || ''),
    mediaId: String(record.mediaId || ''),
    mediaIndex: record.mediaIndex ?? 0,
    username: (record.username || 'unknown').toLowerCase(),
    displayName: record.displayName || record.username || 'unknown',
    mediaType: record.mediaType || 'photo',
    url: record.url || '',
    thumbnailUrl: record.thumbnailUrl || '',
    filename: record.filename || '',
    tweetDate: record.tweetDate || null,
    tweetText: record.tweetText || '',
    downloadedAt: record.downloadedAt || Date.now()
  };
  await txRequest(STORES.DOWNLOADED, 'readwrite', (s) => s.put(entry));
  return entry;
}

export async function getAllDownloaded() {
  return txRequest(STORES.DOWNLOADED, 'readonly', (s) => s.getAll());
}

export async function getDownloadedCount() {
  return txRequest(STORES.DOWNLOADED, 'readonly', (s) => s.count());
}

export async function countDownloadedByUsername(username) {
  if (!username) return 0;
  return txRequest(STORES.DOWNLOADED, 'readonly', (s) =>
    s.index('username').count(String(username).toLowerCase())
  );
}

export async function getDownloadedTweetIdSet() {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORES.DOWNLOADED, 'readonly');
    const idx = tx.objectStore(STORES.DOWNLOADED).index('tweetId');
    const set = new Set();
    // openKeyCursor avoids deserializing record values — safe & fast even with 500,000+ history records
    const req = idx.openKeyCursor();
    req.onsuccess = (e) => {
      const cursor = e.target.result;
      if (!cursor) {
        resolve(set);
        return;
      }
      if (cursor.key) set.add(String(cursor.key));
      cursor.continue();
    };
    req.onerror = () => reject(req.error);
  });
}

/**
 * Memory-safe paginated query over downloaded_media ordered newest-first (downloadedAt DESC).
 * Uses native cursor.advance() when unfiltered, and single-record streaming cursor when filtered
 * so 500,000+ records never get loaded into an in-memory array or exceed Chrome IPC limits.
 */
export async function queryDownloadedPage({ offset = 0, limit = 100, query = '', mediaType = 'all' } = {}) {
  const safeOffset = Math.max(0, Number(offset) || 0);
  const safeLimit = Math.max(1, Math.min(500, Number(limit) || 100));
  const q = String(query || '').trim().toLowerCase();
  const type = String(mediaType || 'all');
  const hasFilter = Boolean(q || (type && type !== 'all'));

  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORES.DOWNLOADED, 'readonly');
    const store = tx.objectStore(STORES.DOWNLOADED);
    const idx = store.index('downloadedAt');
    const countReq = store.count();

    const items = [];
    let totalMatched = 0;
    let advanced = false;

    const cursorReq = idx.openCursor(null, 'prev');
    cursorReq.onsuccess = (e) => {
      const cursor = e.target.result;
      if (!cursor) return;

      if (!hasFilter) {
        if (safeOffset > 0 && !advanced) {
          advanced = true;
          cursor.advance(safeOffset);
          return;
        }
        if (items.length < safeLimit) {
          items.push(cursor.value);
          if (items.length < safeLimit) {
            cursor.continue();
          }
        }
        return;
      }

      const val = cursor.value;
      let matches = true;
      if (type !== 'all' && val.mediaType !== type) {
        matches = false;
      } else if (q) {
        const hay = `${val.username || ''} ${val.displayName || ''} ${val.tweetId || ''}`.toLowerCase();
        if (!hay.includes(q)) matches = false;
      }

      if (matches) {
        if (totalMatched >= safeOffset && items.length < safeLimit) {
          items.push(val);
        }
        totalMatched++;
      }
      cursor.continue();
    };

    tx.oncomplete = () => {
      const totalAll = countReq.result || 0;
      const finalMatched = hasFilter ? totalMatched : totalAll;
      resolve({
        items,
        offset: safeOffset,
        limit: safeLimit,
        totalMatched: finalMatched,
        totalAll,
        hasMore: safeOffset + items.length < finalMatched
      });
    };
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('History page query aborted'));
  });
}

export async function getDownloadedKeySet() {
  const keys = await txRequest(STORES.DOWNLOADED, 'readonly', (s) => s.getAllKeys());
  return new Set(keys);
}

export async function deleteDownloadedRecord(mediaKey) {
  return txRequest(STORES.DOWNLOADED, 'readwrite', (s) => s.delete(mediaKey));
}

export async function clearDownloadedHistory() {
  return txRequest(STORES.DOWNLOADED, 'readwrite', (s) => s.clear());
}

export async function bulkPutDownloaded(records) {
  if (!records || records.length === 0) return 0;
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORES.DOWNLOADED, 'readwrite');
    const store = tx.objectStore(STORES.DOWNLOADED);
    let count = 0;
    for (const r of records) {
      if (!r || !r.mediaKey) continue;
      store.put({
        mediaKey: String(r.mediaKey),
        tweetId: String(r.tweetId || ''),
        mediaId: String(r.mediaId || ''),
        mediaIndex: Number(r.mediaIndex ?? 0),
        username: String(r.username || 'unknown').toLowerCase(),
        displayName: String(r.displayName || r.username || 'unknown'),
        mediaType: r.mediaType || 'photo',
        url: r.url || '',
        thumbnailUrl: r.thumbnailUrl || '',
        filename: r.filename || '',
        tweetDate: r.tweetDate || null,
        tweetText: r.tweetText || '',
        downloadedAt: Number(r.downloadedAt) || Date.now()
      });
      count++;
    }
    tx.oncomplete = () => resolve(count);
    tx.onerror = () => reject(tx.error);
  });
}

// ============================================================
// PERSISTENT DOWNLOAD QUEUE
// ============================================================

export async function putQueueItem(item) {
  return txRequest(STORES.QUEUE, 'readwrite', (s) => s.put(item));
}

export async function getQueueItem(mediaKey) {
  return txRequest(STORES.QUEUE, 'readonly', (s) => s.get(mediaKey));
}

export async function getAllQueueItems() {
  const items = await txRequest(STORES.QUEUE, 'readonly', (s) => s.getAll());
  return items.sort((a, b) => (a.addedAt || 0) - (b.addedAt || 0));
}

/**
 * Fetch the single next 'pending' queue item using an IndexedDB status cursor (O(1) memory).
 */
export async function getNextPendingQueueItem() {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORES.QUEUE, 'readonly');
    const idx = tx.objectStore(STORES.QUEUE).index('status');
    const req = idx.openCursor(IDBKeyRange.only('pending'));
    req.onsuccess = (e) => {
      const cursor = e.target.result;
      resolve(cursor ? cursor.value : null);
    };
    req.onerror = () => reject(req.error);
  });
}

/**
 * Fetch up to `limit` queue items matching `status` via an IndexedDB index cursor.
 */
export async function getQueueSliceByStatus(status, limit = 150, reverse = false) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORES.QUEUE, 'readonly');
    const idx = tx.objectStore(STORES.QUEUE).index('status');
    const results = [];
    const req = idx.openCursor(IDBKeyRange.only(status), reverse ? 'prev' : 'next');
    req.onsuccess = (e) => {
      const cursor = e.target.result;
      if (!cursor || results.length >= limit) {
        resolve(results);
        return;
      }
      results.push(cursor.value);
      cursor.continue();
    };
    req.onerror = () => reject(req.error);
  });
}

/**
 * Fetch the `limit` most recent queue items matching `status`, ordered chronologically
 * by `timeField` DESC (falling back to `addedAt` DESC), regardless of lexicographical mediaKey.
 */
export async function getRecentQueueItemsByStatus(status, limit = 100, timeField = 'completedAt') {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORES.QUEUE, 'readonly');
    const idx = tx.objectStore(STORES.QUEUE).index('status');
    const all = [];
    const req = idx.openCursor(IDBKeyRange.only(status));
    req.onsuccess = (e) => {
      const cursor = e.target.result;
      if (!cursor) {
        all.sort(
          (a, b) =>
            (Number(b[timeField]) || Number(b.addedAt) || 0) -
            (Number(a[timeField]) || Number(a.addedAt) || 0)
        );
        resolve(all.slice(0, limit));
        return;
      }
      all.push(cursor.value);
      cursor.continue();
    };
    req.onerror = () => reject(req.error);
  });
}

/**
 * Compute exact per-task counts across ALL active/queued items ('downloading', 'pending', 'paused')
 * in a single readonly IndexedDB transaction so Side Panel task chips always equal total remaining.
 */
export async function getActiveQueueTaskBreakdown() {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORES.QUEUE, 'readonly');
    const idx = tx.objectStore(STORES.QUEUE).index('status');
    const map = new Map();
    const statuses = ['downloading', 'pending', 'paused'];

    const deriveKey = (item) => {
      if (item.taskKey) return String(item.taskKey).toLowerCase();
      if (item.collectionType === 'bookmarks') return 'bookmarks';
      if (item.collectionType === 'likes') return 'likes';
      const target =
        item.collectionType === 'own_posts' && item.collectionOwner
          ? item.collectionOwner
          : item.username || 'unknown';
      return `profile:${String(target).toLowerCase()}`;
    };

    for (const st of statuses) {
      const req = idx.openCursor(IDBKeyRange.only(st));
      req.onsuccess = (e) => {
        const cursor = e.target.result;
        if (!cursor) return;
        const item = cursor.value;
        const tk = deriveKey(item);
        let grp = map.get(tk);
        if (!grp) {
          grp = { taskKey: tk, username: String(item.username || 'unknown').toLowerCase(), count: 0 };
          map.set(tk, grp);
        }
        grp.count++;
        cursor.continue();
      };
    }

    tx.oncomplete = () => resolve(Array.from(map.values()));
    tx.onerror = () => reject(tx.error);
  });
}

export async function deleteQueueItem(mediaKey) {
  return txRequest(STORES.QUEUE, 'readwrite', (s) => s.delete(mediaKey));
}

export async function clearQueueItems(statuses = null) {
  if (!statuses) {
    return txRequest(STORES.QUEUE, 'readwrite', (s) => s.clear());
  }
  const items = await getAllQueueItems();
  const toDelete = items.filter((i) => statuses.includes(i.status));
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORES.QUEUE, 'readwrite');
    const store = tx.objectStore(STORES.QUEUE);
    for (const item of toDelete) {
      store.delete(item.mediaKey);
    }
    tx.oncomplete = () => resolve(toDelete.length);
    tx.onerror = () => reject(tx.error);
  });
}

export async function bulkUpdateQueueStatus(fromStatuses, toStatus, { clearDownloadId = false, excludeKeys = null } = {}) {
  const items = await getAllQueueItems();
  const statusSet = new Set(fromStatuses || []);
  const skipSet = excludeKeys ? new Set(excludeKeys) : null;
  const targets = items.filter((i) => statusSet.has(i.status) && (!skipSet || !skipSet.has(i.mediaKey)));
  if (targets.length === 0) return 0;

  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORES.QUEUE, 'readwrite');
    const store = tx.objectStore(STORES.QUEUE);
    for (const item of targets) {
      store.put({
        ...item,
        status: toStatus,
        ...(clearDownloadId ? { downloadId: null } : {})
      });
    }
    tx.oncomplete = () => resolve(targets.length);
    tx.onerror = () => reject(tx.error);
  });
}

export async function deleteQueueItemsWhere(predicate) {
  const items = await getAllQueueItems();
  const toDelete = items.filter((item) => predicate(item));
  if (toDelete.length === 0) return [];

  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORES.QUEUE, 'readwrite');
    const store = tx.objectStore(STORES.QUEUE);
    for (const item of toDelete) {
      store.delete(item.mediaKey);
    }
    tx.oncomplete = () => resolve(toDelete);
    tx.onerror = () => reject(tx.error);
  });
}

export async function bulkPutQueueItems(items) {
  if (!items || items.length === 0) return 0;
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORES.QUEUE, 'readwrite');
    const store = tx.objectStore(STORES.QUEUE);
    let count = 0;
    for (const item of items) {
      if (!item || !item.mediaKey || !item.url) continue;
      store.put({
        ...item,
        status: item.status === 'downloading' ? 'pending' : (item.status || 'pending'),
        downloadId: null
      });
      count++;
    }
    tx.oncomplete = () => resolve(count);
    tx.onerror = () => reject(tx.error);
  });
}

// ============================================================
// PROFILE CHECKPOINTS
// ============================================================

export async function getProfileCheckpoint(username) {
  if (!username) return null;
  return txRequest(STORES.PROFILES, 'readonly', (s) => s.get(username.toLowerCase()));
}

export async function upsertProfileCheckpoint(username, patch = {}) {
  const key = username.toLowerCase();
  const existing = (await getProfileCheckpoint(key)) || {
    username: key,
    displayName: patch.displayName || username,
    totalDownloaded: 0,
    lastScanAt: Date.now(),
    newestTweetId: null,
    oldestTweetId: null,
    lastStatus: 'idle'
  };
  const updated = {
    ...existing,
    ...patch,
    username: key,
    lastScanAt: patch.lastScanAt || Date.now()
  };
  await txRequest(STORES.PROFILES, 'readwrite', (s) => s.put(updated));
  return updated;
}

export async function getAllProfileCheckpoints() {
  const items = await txRequest(STORES.PROFILES, 'readonly', (s) => s.getAll());
  return items.sort((a, b) => (b.lastScanAt || 0) - (a.lastScanAt || 0));
}

export async function deleteProfileCheckpoint(username) {
  return txRequest(STORES.PROFILES, 'readwrite', (s) => s.delete(username.toLowerCase()));
}

export async function clearProfileCheckpoints() {
  return txRequest(STORES.PROFILES, 'readwrite', (s) => s.clear());
}

export async function bulkPutProfiles(profiles) {
  if (!profiles || profiles.length === 0) return 0;
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORES.PROFILES, 'readwrite');
    const store = tx.objectStore(STORES.PROFILES);
    let count = 0;
    for (const p of profiles) {
      if (!p || !p.username) continue;
      store.put({
        ...p,
        username: String(p.username).toLowerCase()
      });
      count++;
    }
    tx.oncomplete = () => resolve(count);
    tx.onerror = () => reject(tx.error);
  });
}

/**
 * Memory-safe paginated query over profile_checkpoints ordered most-recent-first (lastScanAt DESC).
 */
export async function queryProfilesPage({ offset = 0, limit = 60, query = '' } = {}) {
  const safeOffset = Math.max(0, Number(offset) || 0);
  const safeLimit = Math.max(1, Math.min(300, Number(limit) || 60));
  const q = String(query || '').trim().toLowerCase().replace(/^@/, '');
  const hasFilter = Boolean(q);

  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORES.PROFILES, 'readonly');
    const store = tx.objectStore(STORES.PROFILES);
    const idx = store.index('lastScanAt');
    const countReq = store.count();

    const items = [];
    let totalMatched = 0;
    let advanced = false;

    const cursorReq = idx.openCursor(null, 'prev');
    cursorReq.onsuccess = (e) => {
      const cursor = e.target.result;
      if (!cursor) return;

      if (!hasFilter) {
        if (safeOffset > 0 && !advanced) {
          advanced = true;
          cursor.advance(safeOffset);
          return;
        }
        if (items.length < safeLimit) {
          items.push(cursor.value);
          if (items.length < safeLimit) {
            cursor.continue();
          }
        }
        return;
      }

      const val = cursor.value;
      const hay = `${val.username || ''} ${val.displayName || ''}`.toLowerCase();
      if (hay.includes(q)) {
        if (totalMatched >= safeOffset && items.length < safeLimit) {
          items.push(val);
        }
        totalMatched++;
      }
      cursor.continue();
    };

    tx.oncomplete = () => {
      const totalAll = countReq.result || 0;
      const finalMatched = hasFilter ? totalMatched : totalAll;
      resolve({
        items,
        offset: safeOffset,
        limit: safeLimit,
        totalMatched: finalMatched,
        totalAll,
        hasMore: safeOffset + items.length < finalMatched
      });
    };
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('Profiles page query aborted'));
  });
}

export async function reconcileProfileCheckpoints() {
  const profiles = await getAllProfileCheckpoints();
  if (profiles.length === 0) return 0;

  const db = await openDB();
  // Count per-profile records directly via B-tree index count() without loading downloaded_media into memory!
  const counts = await new Promise((resolve, reject) => {
    const tx = db.transaction(STORES.DOWNLOADED, 'readonly');
    const userIdx = tx.objectStore(STORES.DOWNLOADED).index('username');
    const map = new Map();
    for (const p of profiles) {
      const key = String(p?.username || '').toLowerCase();
      if (!key) continue;
      const req = userIdx.count(IDBKeyRange.only(key));
      req.onsuccess = () => {
        map.set(key, req.result || 0);
      };
    }
    tx.oncomplete = () => resolve(map);
    tx.onerror = () => reject(tx.error);
  });

  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORES.PROFILES, 'readwrite');
    const store = tx.objectStore(STORES.PROFILES);
    let updated = 0;
    for (const p of profiles) {
      const key = String(p?.username || '').toLowerCase();
      if (!key) continue;
      const actual = counts.get(key) || 0;
      if (actual <= 0) {
        store.delete(key);
        updated++;
      } else if (p.totalDownloaded !== actual) {
        store.put({ ...p, username: key, totalDownloaded: actual });
        updated++;
      }
    }
    tx.oncomplete = () => resolve(updated);
    tx.onerror = () => reject(tx.error);
  });
}

// ============================================================
// AGGREGATE STATS
// ============================================================

export async function getDatabaseStats() {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction([STORES.DOWNLOADED, STORES.QUEUE, STORES.PROFILES], 'readonly');
    const dlStore = tx.objectStore(STORES.DOWNLOADED);
    const dlTypeIdx = dlStore.index('mediaType');
    const qStore = tx.objectStore(STORES.QUEUE);
    const qStatusIdx = qStore.index('status');
    const profStore = tx.objectStore(STORES.PROFILES);

    const rTotalDl = dlStore.count();
    const rPhoto = dlTypeIdx.count(IDBKeyRange.only('photo'));
    const rVideo = dlTypeIdx.count(IDBKeyRange.only('video'));
    const rGif = dlTypeIdx.count(IDBKeyRange.only('animated_gif'));
    const rProfiles = profStore.count();

    const rQTotal = qStore.count();
    const rQPending = qStatusIdx.count(IDBKeyRange.only('pending'));
    const rQDownloading = qStatusIdx.count(IDBKeyRange.only('downloading'));
    const rQPaused = qStatusIdx.count(IDBKeyRange.only('paused'));
    const rQCompleted = qStatusIdx.count(IDBKeyRange.only('completed'));
    const rQFailed = qStatusIdx.count(IDBKeyRange.only('failed'));

    tx.oncomplete = () => {
      const totalDl = rTotalDl.result || 0;
      const videoDl = rVideo.result || 0;
      const gifDl = rGif.result || 0;
      const photoDl = Math.max(rPhoto.result || 0, totalDl - videoDl - gifDl);
      resolve({
        totalDownloaded: totalDl,
        uniqueProfilesDownloaded: rProfiles.result || 0,
        trackedProfiles: rProfiles.result || 0,
        byType: {
          photo: photoDl,
          video: videoDl,
          animated_gif: gifDl
        },
        queueStats: {
          pending: rQPending.result || 0,
          downloading: rQDownloading.result || 0,
          paused: rQPaused.result || 0,
          completed: rQCompleted.result || 0,
          failed: rQFailed.result || 0,
          total: rQTotal.result || 0
        }
      });
    };
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('Stats transaction aborted'));
  });
}
