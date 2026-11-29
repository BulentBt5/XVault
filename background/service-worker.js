/**
 * XVault — Background Service Worker (Manifest V3)
 * Orchestrates download queue, IndexedDB queries, backup/restore,
 * badge updates, Side Panel, and cross-context messaging.
 */

import { QueueManager } from './queue-manager.js';
import {
  getAllDownloaded,
  getDownloadedTweetIdSet,
  getDownloadedKeySet,
  deleteDownloadedRecord,
  clearDownloadedHistory,
  getAllProfileCheckpoints,
  upsertProfileCheckpoint,
  deleteProfileCheckpoint
} from '../shared/db.js';
import { getSettings, saveSettings } from '../shared/settings.js';
import { resolveLanguage } from '../shared/i18n.js';
import {
  createBackupPayload,
  restoreBackupPayload,
  generateBackupFilename
} from '../shared/backup.js';
import {
  checkForUpdates,
  dismissUpdateVersion,
  recordWhatsNew,
  dismissWhatsNew,
  isStoreManagedExtension,
  recordSupportAction
} from '../shared/updater.js';

const queueManager = new QueueManager(updateExtensionBadge);

// Initialize queue state on startup
queueManager.init();

// Listen for Chrome download status changes
chrome.downloads.onChanged.addListener((delta) => {
  queueManager.handleDownloadDelta(delta);
});

// Enforce exact XVault/<username>/<file> subfolder path ONLY for downloads initiated by XVault itself
if (chrome.downloads?.onDeterminingFilename) {
  chrome.downloads.onDeterminingFilename.addListener((downloadItem, suggest) => {
    // Strictly ignore downloads from other extensions (e.g. IG Downloader Pro) or normal web pages
    if (!downloadItem || downloadItem.byExtensionId !== chrome.runtime.id) {
      return;
    }
    const target = queueManager.resolveDeterminingFilename(downloadItem);
    if (target) {
      suggest({
        filename: typeof target === 'string' ? target : target.filename,
        conflictAction: (typeof target === 'object' && target.conflictAction) || 'uniquify'
      });
    }
  });
}

// Track extension updates for one-time "What's New" banner & schedule delayed (7 min) + 12h GitHub release checks (non-store builds only)
chrome.runtime.onInstalled.addListener((details) => {
  if (details?.reason === 'update' && details.previousVersion) {
    recordWhatsNew(details.previousVersion).then(() => queueManager.broadcastState()).catch(() => {});
  }
  if (!isStoreManagedExtension()) {
    chrome.alarms?.create('xvault_update_check', { delayInMinutes: 7, periodInMinutes: 720 });
  }
});

chrome.runtime.onStartup.addListener(() => {
  if (!isStoreManagedExtension()) {
    // Delay first check by 7 minutes so browser startup stays lightweight and uncluttered
    chrome.alarms?.create('xvault_update_check', { delayInMinutes: 7, periodInMinutes: 720 });
  }
});

// Keep-alive & periodic update check alarm handler
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === 'xvault_keepalive') {
    queueManager.init().then(() => {
      if (!queueManager.isPaused) {
        queueManager.processQueue();
      }
    });
  } else if (alarm.name === 'xvault_update_check') {
    checkForUpdates({ force: false }).then(() => queueManager.broadcastState()).catch(() => {});
  }
});

// Update toolbar icon badge with active queue count or paused state
function updateExtensionBadge(snapshot) {
  if (!chrome.action) return;
  const remaining =
    (snapshot.stats?.queueStats?.pending || 0) +
    (snapshot.stats?.queueStats?.downloading || 0) +
    (snapshot.stats?.queueStats?.paused || 0);

  if (remaining > 0) {
    chrome.action.setBadgeText({ text: remaining > 99 ? '99+' : String(remaining) });
    chrome.action.setBadgeBackgroundColor({
      color: snapshot.isPaused ? '#d97706' : '#0284c7'
    });
    if (chrome.action.setBadgeTextColor) {
      chrome.action.setBadgeTextColor({ color: '#ffffff' });
    }
  } else {
    chrome.action.setBadgeText({ text: '' });
  }
}

// Configure Side Panel behavior
if (chrome.sidePanel?.setPanelBehavior) {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: false }).catch(() => {});
}

// Clean up bulk scan state if the scanned tab is closed
chrome.tabs.onRemoved.addListener((tabId) => {
  if (queueManager.bulkScanState.active && queueManager.bulkScanState.tabId === tabId) {
    queueManager.updateBulkScanState({
      active: false,
      paused: false,
      tabId: null
    });
  }
});

// Central Message Router
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  handleMessage(message, sender)
    .then((result) => {
      if (result && result.__xvaultUserError) {
        sendResponse({ ok: false, error: result.__xvaultUserError });
      } else {
        sendResponse({ ok: true, data: result });
      }
    })
    .catch((err) => {
      console.error('[XVault SW Error]', message?.type, err);
      sendResponse({ ok: false, error: err?.message || String(err) });
    });
  return true; // Async response
});

async function handleMessage(message, sender) {
  await queueManager.init();
  const { type, payload } = message || {};

  switch (type) {
    case 'GET_STATE':
      return queueManager.getSnapshot();

    case 'ENQUEUE_MEDIA': {
      const items = payload?.items || [];
      const forceRedownload = Boolean(payload?.forceRedownload);
      return queueManager.enqueueItems(items, { forceRedownload });
    }

    case 'PAUSE_QUEUE':
      await queueManager.pauseQueue();
      return queueManager.getSnapshot();

    case 'RESUME_QUEUE':
      await queueManager.resumeQueue();
      return queueManager.getSnapshot();

    case 'RETRY_ITEM':
      await queueManager.retryItem(payload?.mediaKey);
      return queueManager.getSnapshot();

    case 'RETRY_ALL_FAILED': {
      const count = await queueManager.retryAllFailed();
      return { retried: count };
    }

    case 'CANCEL_ITEM':
      await queueManager.cancelItem(payload?.mediaKey);
      return queueManager.getSnapshot();

    case 'CLEAR_COMPLETED': {
      const removed = await queueManager.clearCompleted();
      return { removed };
    }

    case 'CLEAR_ALL_QUEUE':
      await queueManager.clearAllQueue();
      return queueManager.getSnapshot();

    case 'GET_DOWNLOADED_IDS': {
      const [tweetIds, mediaKeys] = await Promise.all([
        getDownloadedTweetIdSet(),
        getDownloadedKeySet()
      ]);
      return {
        tweetIds: Array.from(tweetIds),
        mediaKeys: Array.from(mediaKeys)
      };
    }

    case 'GET_HISTORY': {
      const all = await getAllDownloaded();
      all.sort((a, b) => (b.downloadedAt || 0) - (a.downloadedAt || 0));
      return all;
    }

    case 'DELETE_HISTORY_ITEM':
      await deleteDownloadedRecord(payload?.mediaKey);
      await queueManager.broadcastState();
      return { deleted: true };

    case 'CLEAR_HISTORY':
      await clearDownloadedHistory();
      await queueManager.broadcastState();
      return { cleared: true };

    case 'GET_PROFILES':
      return getAllProfileCheckpoints();

    case 'DELETE_PROFILE':
      await deleteProfileCheckpoint(payload?.username);
      await queueManager.broadcastState();
      return { deleted: true };

    case 'GET_SETTINGS':
      return getSettings();

    case 'SAVE_SETTINGS': {
      const updated = await saveSettings(payload || {});
      await queueManager.broadcastState();
      return updated;
    }

    case 'BULK_SCAN_UPDATE': {
      const tabId = sender?.tab?.id || payload?.tabId || queueManager.bulkScanState.tabId;
      queueManager.updateBulkScanState({
        ...payload,
        tabId
      });
      if (payload?.username && payload.username !== 'bookmarks') {
        await upsertProfileCheckpoint(payload.username, {
          displayName: payload.displayName || payload.username,
          lastStatus: payload.active ? (payload.paused ? 'paused' : 'scanning') : 'completed',
          lastScanAt: Date.now()
        });
      }
      if (payload?.active === false) {
        await queueManager.checkBatchCompletionAndAutoBackup();
      }
      return { ok: true };
    }

    case 'CONTROL_BULK_SCAN': {
      const settings = await getSettings();
      const isTr = resolveLanguage(settings.language) === 'tr';
      const tabId = queueManager.bulkScanState.tabId;
      if (!tabId) {
        return { __xvaultUserError: isTr ? 'Aktif profil taraması bulunamadı.' : 'No active profile scan found.' };
      }
      const actionMap = {
        pause: 'BULK_SCAN_PAUSE',
        resume: 'BULK_SCAN_RESUME',
        stop: 'BULK_SCAN_STOP'
      };
      const msgType = actionMap[payload?.action];
      if (!msgType) {
        return { __xvaultUserError: isTr ? 'Geçersiz tarama komutu.' : 'Invalid scan command.' };
      }
      try {
        await chrome.tabs.sendMessage(tabId, { type: msgType });
      } catch {
        queueManager.updateBulkScanState({ active: false, paused: false, tabId: null });
        return {
          __xvaultUserError: isTr
            ? 'Taranan X sekmesi kapatılmış veya yenilenmiş.'
            : 'The scanned X tab was closed or refreshed.'
        };
      }
      return { sent: msgType };
    }

    case 'EXPORT_BACKUP': {
      const backup = await createBackupPayload({
        includeQueue: payload?.includeQueue !== false,
        includeSettings: payload?.includeSettings !== false
      });
      await saveSettings({
        lastBackupAt: backup.exportedAt,
        downloadsAtLastBackup: backup.stats?.downloadedCount || 0
      });
      let savedFilename = generateBackupFilename();
      if (payload?.saveToFolder) {
        const dl = await queueManager.downloadJsonBackup(backup);
        savedFilename = dl.filename;
      }
      await queueManager.broadcastState();
      return {
        filename: savedFilename,
        savedToFolder: Boolean(payload?.saveToFolder),
        backup
      };
    }

    case 'RESTORE_BACKUP': {
      const result = await restoreBackupPayload(payload?.backup, {
        mode: payload?.mode || 'merge',
        restoreQueue: payload?.restoreQueue !== false,
        restoreSettings: payload?.restoreSettings !== false
      });
      // Pause queue if restored items exist so user can review & click Resume
      if (result.queueRestored > 0) {
        await queueManager.setPausedFlag(true);
      }
      await queueManager.broadcastState();
      // Refresh badges on all open X tabs
      const tabs = await chrome.tabs.query({ url: ['https://x.com/*', 'https://twitter.com/*'] });
      for (const tab of tabs) {
        chrome.tabs.sendMessage(tab.id, { type: 'REFRESH_DOWNLOADED_STATE' }).catch(() => {});
      }
      return result;
    }

    case 'OPEN_DASHBOARD': {
      const hash = payload?.view ? `#${payload.view}` : '';
      const baseUrl = chrome.runtime.getURL('dashboard/dashboard.html');
      const existing = await chrome.tabs.query({ url: `${baseUrl}*` });
      if (existing.length > 0) {
        await chrome.tabs.update(existing[0].id, { active: true, url: hash ? `${baseUrl}${hash}` : undefined });
        await chrome.windows.update(existing[0].windowId, { focused: true });
      } else {
        await chrome.tabs.create({ url: `${baseUrl}${hash}` });
      }
      return { opened: true };
    }

    case 'CHECK_FOR_UPDATES': {
      const info = await checkForUpdates({ force: Boolean(payload?.force) });
      await queueManager.broadcastState();
      return info;
    }

    case 'DISMISS_UPDATE_BANNER': {
      await dismissUpdateVersion(payload?.version);
      await queueManager.broadcastState();
      return { dismissed: true };
    }

    case 'DISMISS_WHATS_NEW': {
      await dismissWhatsNew();
      await queueManager.broadcastState();
      return { dismissed: true };
    }

    case 'SUPPORT_REMINDER_ACTION': {
      await recordSupportAction(payload?.action || 'dismiss', payload?.milestone || 0);
      await queueManager.broadcastState();
      return { ok: true };
    }

    default:
      throw new Error(`Bilinmeyen mesaj tipi: ${type}`);
  }
}
