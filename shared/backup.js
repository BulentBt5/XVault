/**
 * XVault — Backup & Restore Module (JSON Export / Import)
 * Enables full state backup and recovery after PC reset or browser reinstall,
 * preventing duplicate downloads and allowing paused queues to resume seamlessly.
 */

import {
  getAllDownloaded,
  getDownloadedKeySet,
  getAllQueueItems,
  getAllProfileCheckpoints,
  clearDownloadedHistory,
  clearQueueItems,
  clearProfileCheckpoints,
  bulkPutDownloaded,
  bulkPutQueueItems,
  bulkPutProfiles,
  reconcileProfileCheckpoints
} from './db.js';
import { getSettings, saveSettings } from './settings.js';

export const BACKUP_APP_ID = 'XVault';
export const BACKUP_SCHEMA_VERSION = 1;
export const BACKUP_FILENAME = 'xvault-database.json';

/**
 * Build a complete serializable backup object
 */
export async function createBackupPayload({ includeQueue = true, includeSettings = true } = {}) {
  const [downloadedMedia, queueItems, profileCheckpoints, settings] = await Promise.all([
    getAllDownloaded(),
    includeQueue ? getAllQueueItems() : Promise.resolve([]),
    getAllProfileCheckpoints(),
    includeSettings ? getSettings() : Promise.resolve(null)
  ]);

  // Filter queue items to only unfinished ones so backup stays lean & actionable
  const resumableQueue = queueItems
    .filter((item) => item.status !== 'completed')
    .map((item) => ({
      ...item,
      status: item.status === 'downloading' ? 'paused' : item.status,
      downloadId: null
    }));

  const exportedAt = new Date().toISOString();
  const extensionVersion =
    typeof chrome !== 'undefined' && chrome.runtime?.getManifest
      ? chrome.runtime.getManifest().version
      : null;

  return {
    app: BACKUP_APP_ID,
    schemaVersion: BACKUP_SCHEMA_VERSION,
    extensionVersion,
    browser: detectBrowserSlug() || 'unknown',
    exportedAt,
    stats: {
      downloadedCount: downloadedMedia.length,
      queueCount: resumableQueue.length,
      profileCount: profileCheckpoints.length
    },
    settings: settings,
    downloadedMedia,
    queueItems: resumableQueue,
    profileCheckpoints
  };
}

/**
 * Validate raw parsed JSON backup object and return summary or throw descriptive error
 */
export function validateBackupPayload(data) {
  if (!data || typeof data !== 'object') {
    throw new Error('Geçersiz JSON dosyası: Beklenen nesne formatı bulunamadı.');
  }
  if (data.app !== BACKUP_APP_ID) {
    throw new Error('Bu dosya geçerli bir XVault yedeği değil (app kimliği eşleşmiyor).');
  }
  if (typeof data.schemaVersion !== 'number' || data.schemaVersion > BACKUP_SCHEMA_VERSION) {
    throw new Error(`Desteklenmeyen yedek sürümü: v${data.schemaVersion}`);
  }
  if (!Array.isArray(data.downloadedMedia)) {
    throw new Error('Yedek dosyasında "downloadedMedia" listesi eksik veya bozuk.');
  }

  const downloadedCount = data.downloadedMedia.length;
  const queueCount = Array.isArray(data.queueItems) ? data.queueItems.length : 0;
  const profileCount = Array.isArray(data.profileCheckpoints) ? data.profileCheckpoints.length : 0;

  return {
    valid: true,
    exportedAt: data.exportedAt || null,
    schemaVersion: data.schemaVersion,
    downloadedCount,
    queueCount,
    profileCount,
    hasSettings: Boolean(data.settings && typeof data.settings === 'object')
  };
}

/**
 * Restore backup payload into IndexedDB and chrome.storage.
 * @param {object} data - Validated backup payload
 * @param {object} options
 * @param {'merge'|'replace'} options.mode - 'merge' keeps existing + adds missing; 'replace' wipes first
 * @param {boolean} options.restoreQueue - Whether to restore unfinished queue items
 * @param {boolean} options.restoreSettings - Whether to restore settings
 */
export async function restoreBackupPayload(
  data,
  { mode = 'merge', restoreQueue = true, restoreSettings = true } = {}
) {
  validateBackupPayload(data);

  if (mode === 'replace') {
    await Promise.all([
      clearDownloadedHistory(),
      restoreQueue ? clearQueueItems() : Promise.resolve(),
      clearProfileCheckpoints()
    ]);
  }

  const downloadedRestored = await bulkPutDownloaded(data.downloadedMedia || []);

  let queueRestored = 0;
  if (restoreQueue && Array.isArray(data.queueItems) && data.queueItems.length > 0) {
    // Exclude items already present in BOTH local history and restored backup history
    const downloadedSet = await getDownloadedKeySet();
    const filteredQueue = data.queueItems.filter((q) => !downloadedSet.has(q.mediaKey));
    queueRestored = await bulkPutQueueItems(filteredQueue);
  }

  let profilesRestored = 0;
  if (Array.isArray(data.profileCheckpoints) && data.profileCheckpoints.length > 0) {
    if (mode === 'merge') {
      const existingProfiles = await getAllProfileCheckpoints();
      const map = new Map(existingProfiles.map((p) => [p.username.toLowerCase(), p]));
      const merged = data.profileCheckpoints.map((incoming) => {
        const key = String(incoming.username || '').toLowerCase();
        const prev = map.get(key);
        if (!prev) return incoming;
        return {
          ...prev,
          ...incoming,
          totalDownloaded: Math.max(prev.totalDownloaded || 0, incoming.totalDownloaded || 0),
          lastScanAt: Math.max(prev.lastScanAt || 0, incoming.lastScanAt || 0)
        };
      });
      profilesRestored = await bulkPutProfiles(merged);
    } else {
      profilesRestored = await bulkPutProfiles(data.profileCheckpoints);
    }
  }

  if (restoreSettings && data.settings && typeof data.settings === 'object') {
    await saveSettings(data.settings);
  }

  // Ensure every profile card's totalDownloaded badge matches the actual merged downloaded_media records
  await reconcileProfileCheckpoints();

  return {
    mode,
    downloadedRestored,
    queueRestored,
    profilesRestored
  };
}

/**
 * Detect current Chromium browser slug ('edge' | 'opera' | 'vivaldi' | 'brave' | 'chrome' | '')
 * so Chrome and Edge on the same PC never overwrite each other's single live backup file.
 */
export function detectBrowserSlug(uaOverride = null, brandsOverride = null) {
  try {
    const brands =
      brandsOverride ??
      (typeof navigator !== 'undefined' && Array.isArray(navigator.userAgentData?.brands)
        ? navigator.userAgentData.brands.map((b) => String(b.brand || '').toLowerCase())
        : []);
    const ua = String(
      uaOverride ?? (typeof navigator !== 'undefined' ? navigator.userAgent || '' : '')
    );

    if (brands.some((b) => b.includes('edge')) || /\bEdg\//i.test(ua)) return 'edge';
    if (brands.some((b) => b.includes('opera')) || /\bOPR\//i.test(ua)) return 'opera';
    if (brands.some((b) => b.includes('vivaldi')) || /\bVivaldi\//i.test(ua)) return 'vivaldi';
    if (brands.some((b) => b.includes('brave')) || (typeof navigator !== 'undefined' && navigator.brave)) {
      return 'brave';
    }
    if (brands.some((b) => b.includes('chrome') || b.includes('chromium')) || /\bChrome\//i.test(ua)) {
      return 'chrome';
    }
  } catch {
    // ignore
  }
  return '';
}

/**
 * Return the per-browser single-file database backup filename.
 * e.g. 'xvault-database-chrome.json', 'xvault-database-edge.json', or 'xvault-database.json'.
 */
export function generateBackupFilename(browserOverride = null) {
  const slug = browserOverride !== null ? String(browserOverride).toLowerCase().trim() : detectBrowserSlug();
  return slug ? `xvault-database-${slug}.json` : BACKUP_FILENAME;
}
