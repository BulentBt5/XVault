/**
 * XVault — Download Queue Engine
 * Manages concurrent downloads, true Pause/Resume, duplicate skipping,
 * persistent IndexedDB state, and real-time UI broadcasting.
 */

import {
  isMediaDownloaded,
  markMediaDownloaded,
  getAllQueueItems,
  getNextPendingQueueItem,
  getQueueSliceByStatus,
  getRecentQueueItemsByStatus,
  getActiveQueueTaskBreakdown,
  getQueueItem,
  putQueueItem,
  deleteQueueItem,
  clearQueueItems,
  bulkUpdateQueueStatus,
  deleteQueueItemsWhere,
  getProfileCheckpoint,
  upsertProfileCheckpoint,
  deleteProfileCheckpoint,
  reconcileProfileCheckpoints,
  getDatabaseStats,
  getDownloadedCount,
  countDownloadedByUsername
} from '../shared/db.js';
import { getSettings, saveSettings, buildDownloadFilename, sanitizePathSegment } from '../shared/settings.js';
import { createBackupPayload, generateBackupFilename } from '../shared/backup.js';
import { resolveLanguage, getCollectionFoldersForLang } from '../shared/i18n.js';
import { getCachedUpdateInfo, getWhatsNewInfo, getSupportReminderInfo } from '../shared/updater.js';
import {
  inspectSavedFolder,
  writeResponseToDirectFolder,
  writeTextToDirectFolder,
  isDownloadPathMismatched
} from '../shared/fs-storage.js';
import { addDiagLog } from '../shared/logger.js';

export class QueueManager {
  constructor(onStateChange) {
    this.onStateChange = onStateChange || (() => {});
    this.isPaused = false;
    this.isProcessing = false;
    this.activeDownloads = new Map(); // downloadId -> mediaKey (chrome.downloads)
    this.activeDirectDownloads = new Map(); // mediaKey -> AbortController (File System Access API)
    this.directFolderState = {
      status: 'inactive', // 'inactive' | 'not_configured' | 'granted' | 'needs_permission' | 'missing_folder'
      folderName: null,
      checkedAt: 0
    };
    this.pausedForFolderIssue = false;
    this.lastFolderNotifyAt = 0;
    this.filenameConflictState = {
      detected: false,
      expectedPath: null,
      actualPath: null,
      detectedAt: 0
    };
    this.conflictNotifiedSession = false;
    this.conflictTabNotifiedSession = false;
    this.internallyCanceledIds = new Set();
    this.sessionStats = {
      sessionDownloaded: 0,
      sessionSkipped: 0,
      sessionFailed: 0
    };
    this.batchDownloadedCount = 0;
    this.lastBatchUsername = null;
    this.autoBackupInFlight = false;
    this.lastAutoBackupAttemptAt = 0;
    this.broadcastTimer = null;
    this.lastBroadcastAt = 0;
    this.bulkScans = new Map(); // tabId -> { tabId, active, paused, username, mode, scannedCount, queuedCount, skippedCount, updatedAt }
    this.tabReportedLocalSkips = new Map(); // tabId -> last reported localSkippedCount
    this.initialized = false;
    this.initPromise = null;
    this.pendingProcessTrigger = false;
    this._enqueueChain = Promise.resolve();
    this._controlChain = Promise.resolve();
  }

  _runControlOp(fn) {
    const next = this._controlChain.then(() => fn());
    this._controlChain = next.catch(() => {});
    return next;
  }

  deriveItemTaskKey(item) {
    if (!item) return 'unknown';
    if (item.taskKey) return String(item.taskKey).toLowerCase();
    if (item.collectionType === 'bookmarks') return 'bookmarks';
    if (item.collectionType === 'likes') return 'likes';
    const ownerOrAuthor =
      item.collectionType === 'own_posts' && item.collectionOwner
        ? item.collectionOwner
        : item.username || 'unknown';
    return `profile:${String(ownerOrAuthor).toLowerCase()}`;
  }

  deriveItemTaskMeta(item) {
    const taskKey = this.deriveItemTaskKey(item);
    if (taskKey === 'bookmarks') {
      return { taskKey, kind: 'bookmarks', target: item?.collectionOwner || 'bookmarks' };
    }
    if (taskKey === 'likes') {
      return { taskKey, kind: 'likes', target: item?.collectionOwner || 'likes' };
    }
    const target = taskKey.startsWith('profile:') ? taskKey.slice('profile:'.length) : String(item?.username || 'unknown').toLowerCase();
    return { taskKey, kind: 'profile', target };
  }

  get bulkScanState() {
    return this.getBulkScanSummary();
  }

  getActiveBulkScans() {
    return Array.from(this.bulkScans.values()).filter((s) => s && s.active);
  }

  getBulkScanSummary() {
    const activeScans = this.getActiveBulkScans();
    if (activeScans.length === 0) {
      return {
        active: false,
        paused: false,
        tabId: null,
        activeCount: 0,
        username: null,
        mode: 'all',
        scannedCount: 0,
        queuedCount: 0,
        skippedCount: 0
      };
    }
    if (activeScans.length === 1) {
      return { ...activeScans[0], activeCount: 1 };
    }
    const primary = activeScans[0];
    return {
      active: true,
      paused: activeScans.every((s) => s.paused),
      tabId: primary.tabId,
      activeCount: activeScans.length,
      username: `${primary.username} (+${activeScans.length - 1})`,
      mode: primary.mode || 'all',
      scannedCount: activeScans.reduce((sum, s) => sum + (Number(s.scannedCount) || 0), 0),
      queuedCount: activeScans.reduce((sum, s) => sum + (Number(s.queuedCount) || 0), 0),
      skippedCount: activeScans.reduce((sum, s) => sum + (Number(s.skippedCount) || 0), 0)
    };
  }

  async init() {
    if (this.initialized) return;
    if (this.initPromise) return this.initPromise;
    this.initPromise = this._doInit()
      .then(() => {
        this.initialized = true;
      })
      .catch((err) => {
        this.initPromise = null;
        throw err;
      });
    return this.initPromise;
  }

  async _doInit() {
    // Recover any items that were 'downloading' before service worker/browser restart
    const items = await getAllQueueItems();
    let hasPausedOrPending = false;
    let hasLiveDownloading = false;
    const completedDuringSleep = [];

    for (const item of items) {
      if (item.status === 'downloading') {
        let recovered = false;
        if (item.downloadId && typeof chrome !== 'undefined' && chrome.downloads?.search) {
          try {
            const [dlInfo] = await chrome.downloads.search({ id: item.downloadId });
            if (dlInfo?.state === 'in_progress') {
              this.activeDownloads.set(item.downloadId, item.mediaKey);
              if (dlInfo.paused) {
                item.status = 'paused';
                await putQueueItem(item);
                hasPausedOrPending = true;
              } else {
                hasLiveDownloading = true;
              }
              recovered = true;
            } else if (dlInfo?.state === 'complete') {
              completedDuringSleep.push(item);
              recovered = true;
            }
          } catch {
            // Fall through to pause recovery
          }
        }
        if (!recovered) {
          item.status = 'paused';
          item.downloadId = null;
          await putQueueItem(item);
          hasPausedOrPending = true;
        }
      } else if (item.status === 'paused') {
        hasPausedOrPending = true;
      }
    }

    // Restore persisted pause flag, keeping it strictly in sync with actual paused items
    const hasPending = items.some((i) => i.status === 'pending');
    if (!hasPausedOrPending && !hasPending && !hasLiveDownloading) {
      await this.setPausedFlag(false);
    } else if (hasPausedOrPending && !hasPending && !hasLiveDownloading) {
      // Only paused items remain (e.g. after extension reload/restart mid-download) -> must show Resume!
      await this.setPausedFlag(true);
    } else if (typeof chrome !== 'undefined' && chrome.storage?.local) {
      const stored = await chrome.storage.local.get('xvault_queue_paused');
      if (typeof stored.xvault_queue_paused === 'boolean') {
        this.isPaused = stored.xvault_queue_paused;
      } else if (hasPausedOrPending && !hasLiveDownloading) {
        this.isPaused = true;
      }
    }

    // Restore persisted filename conflict state so MV3 Service Worker sleep never hides the warning banner
    if (typeof chrome !== 'undefined' && chrome.storage?.local) {
      try {
        const storedConflict = await chrome.storage.local.get('xvault_conflict_state');
        if (storedConflict?.xvault_conflict_state?.detected) {
          this.filenameConflictState = {
            detected: true,
            expectedPath: storedConflict.xvault_conflict_state.expectedPath || null,
            actualPath: storedConflict.xvault_conflict_state.actualPath || null,
            detectedAt: Number(storedConflict.xvault_conflict_state.detectedAt) || Date.now()
          };
        }
      } catch {
        // ignore storage read error
      }
    }

    await reconcileProfileCheckpoints().catch(() => {});
    await this.checkDirectFolderHealth({ notify: false });
    this.initialized = true;

    for (const item of completedDuringSleep) {
      await this.checkStandardModePathConflict(item.downloadId, item);
      await this.finalizeCompletedItem(item);
    }

    await this.broadcastState();
  }

  getActiveCount() {
    return this.activeDownloads.size + this.activeDirectDownloads.size;
  }

  /**
   * Check saved Direct Folder handle permission and disk existence.
   * Optionally notifies the user if Direct Folder mode is active but the folder is missing or needs permission.
   */
  async checkDirectFolderHealth({ notify = false } = {}) {
    const settings = await getSettings();
    if (settings.downloadMode !== 'direct_folder') {
      this.directFolderState = {
        status: 'inactive',
        folderName: settings.directFolderName || null,
        checkedAt: Date.now()
      };
      this.pausedForFolderIssue = false;
      return this.directFolderState;
    }

    const res = await inspectSavedFolder({ verifyExists: true });
    this.directFolderState = {
      status: res.status,
      folderName: res.folderName || settings.directFolderName || null,
      checkedAt: Date.now()
    };

    if (res.status === 'granted') {
      this.pausedForFolderIssue = false;
      await this.setFilenameConflictState({ detected: false, expectedPath: null, actualPath: null, detectedAt: 0 });
      if (res.folderName && res.folderName !== settings.directFolderName) {
        await saveSettings({ directFolderName: res.folderName });
      }
    } else if (notify) {
      this.notifyDirectFolderIssue(res.status, this.directFolderState.folderName, settings);
    }

    return this.directFolderState;
  }

  notifyDirectFolderIssue(status, folderName, settings = null) {
    if (typeof chrome === 'undefined' || !chrome.notifications?.create) return;
    const now = Date.now();
    if (now - this.lastFolderNotifyAt < 25000) return;
    this.lastFolderNotifyAt = now;

    const lang = resolveLanguage(settings?.language || 'auto');
    const isTr = lang === 'tr';
    const label = folderName ? `"${folderName}"` : isTr ? 'hedef klasör' : 'target folder';

    let title;
    let message;
    if (status === 'missing_folder') {
      title = isTr ? 'XVault — Hedef Klasör Bulunamadı' : 'XVault — Target Folder Not Found';
      message = isTr
        ? `${label} taşınmış, silinmiş veya erişilemiyor. Yanlış yere indirme yapmamak için kuyruk duraklatıldı. Yeni klasör seçmek için tıklayın.`
        : `${label} was moved, deleted, or is unavailable. Downloads are paused to prevent saving to the wrong place. Click to choose a folder.`;
    } else if (status === 'needs_permission') {
      title = isTr ? 'XVault — Klasör İzni Gerekiyor' : 'XVault — Folder Permission Needed';
      message = isTr
        ? `${label} klasörüne yazma izni yenilenmeli. İndirmeler duraklatıldı; tek tıkla izin vermek için tıklayın.`
        : `Write permission for ${label} needs to be re-approved. Downloads are paused; click to re-authorize.`;
    } else {
      title = isTr ? 'XVault — Hedef Klasör Seçilmedi' : 'XVault — No Target Folder Selected';
      message = isTr
        ? 'Doğrudan Klasöre Yaz modu açık ancak hedef klasör seçili değil. Klasör seçmek için tıklayın.'
        : 'Direct Folder mode is enabled, but no target folder is selected. Click to choose a folder.';
    }

    chrome.notifications.create(`xvault_folder_issue_${now}`, {
      type: 'basic',
      iconUrl: chrome.runtime.getURL('assets/icons/128.png'),
      title,
      message,
      priority: 2
    });
  }

  async handleFolderUnavailable(status, settings = null) {
    const cfg = settings || (await getSettings());
    this.directFolderState = {
      status,
      folderName: this.directFolderState.folderName || cfg.directFolderName || null,
      checkedAt: Date.now()
    };
    this.pausedForFolderIssue = true;
    addDiagLog({
      level: 'warn',
      source: 'FS',
      code: 'FOLDER_UNAVAILABLE',
      message: `Direct folder unavailable (${status})`,
      details: { status, folderName: this.directFolderState.folderName }
    }).catch(() => {});
    this.notifyDirectFolderIssue(status, this.directFolderState.folderName, cfg);
    this.notifyTabDownloadAlert(null, {
      kind: 'folder_issue',
      status,
      folderName: this.directFolderState.folderName
    });
    await this.pauseQueue();
  }

  async setPausedFlag(paused) {
    this.isPaused = paused;
    if (typeof chrome !== 'undefined' && chrome.storage?.local) {
      await chrome.storage.local.set({ xvault_queue_paused: paused });
    }
  }

  async resetPauseIfQueueEmpty() {
    if (!this.isPaused) return;
    const stats = await getDatabaseStats();
    const q = stats.queueStats || {};
    const hasRemaining = (q.pending || 0) + (q.downloading || 0) + (q.paused || 0) > 0;
    if (!hasRemaining && !this.bulkScanState.active) {
      await this.setPausedFlag(false);
    }
  }

  /**
   * Add one or more media items to the download queue with duplicate filtering.
   * Serialized so concurrent multi-tab enqueues never race on the same mediaKey.
   */
  enqueueItems(items, options = {}) {
    const run = () => this._enqueueItemsSerial(items, options);
    const next = this._enqueueChain.then(run, run);
    this._enqueueChain = next.catch(() => {});
    return next;
  }

  async _enqueueItemsSerial(items, { forceRedownload = false, autoStart = true, sourceTabId = null } = {}) {
    await this.init();
    // If paused flag was stale while no items were actually paused, clear it so new downloads start immediately
    await this.resetPauseIfQueueEmpty();
    const settings = await getSettings();

    // Auto-recover from a previous folder-permission pause if permission was re-granted or user switched back to Standard mode
    if (this.pausedForFolderIssue) {
      if (settings.downloadMode !== 'direct_folder') {
        this.pausedForFolderIssue = false;
        await this.setPausedFlag(false);
        const queued = await getAllQueueItems();
        for (const q of queued) {
          if (q.status === 'paused') {
            q.status = 'pending';
            await putQueueItem(q);
          }
        }
      } else {
        const health = await this.checkDirectFolderHealth({ notify: false });
        if (health.status === 'granted') {
          this.pausedForFolderIssue = false;
          await this.setPausedFlag(false);
          const queued = await getAllQueueItems();
          for (const q of queued) {
            if (q.status === 'paused') {
              q.status = 'pending';
              await putQueueItem(q);
            }
          }
        }
      }
    } else if (settings.downloadMode === 'direct_folder' && !this.isPaused) {
      // Pre-check folder health right at enqueue time so caller immediately receives accurate pausedForFolderIssue status
      const health = await this.checkDirectFolderHealth({ notify: false });
      if (health.status !== 'granted') {
        await this.handleFolderUnavailable(health.status, settings);
      }
    }

    let added = 0;
    let skipped = 0;
    let filteredOut = 0;
    const seenInBatch = new Set();

    for (const raw of items) {
      if (!raw || !raw.mediaKey || !raw.url) continue;
      if (seenInBatch.has(raw.mediaKey)) {
        skipped++;
        continue;
      }
      seenInBatch.add(raw.mediaKey);

      // Filter by media type unless forced single download
      if (!forceRedownload && settings.mediaTypes && settings.mediaTypes[raw.mediaType] === false) {
        filteredOut++;
        continue;
      }

      // Check deduplication against downloaded_media
      if (!forceRedownload && settings.skipDuplicates) {
        const alreadyDone = await isMediaDownloaded(raw.mediaKey);
        if (alreadyDone) {
          skipped++;
          this.sessionStats.sessionSkipped++;
          continue;
        }
      }

      // Avoid duplicating an item already active/pending in queue
      const existingQueue = await getQueueItem(raw.mediaKey);
      if (existingQueue && ['pending', 'downloading', 'paused'].includes(existingQueue.status)) {
        skipped++;
        continue;
      }

      const queueItem = {
        mediaKey: raw.mediaKey,
        tweetId: String(raw.tweetId || ''),
        mediaId: String(raw.mediaId || ''),
        mediaIndex: Number(raw.mediaIndex ?? 0),
        username: String(raw.username || 'unknown').toLowerCase(),
        displayName: String(raw.displayName || raw.username || 'unknown'),
        avatarUrl: raw.avatarUrl || '',
        mediaType: raw.mediaType || 'photo',
        url: raw.url,
        thumbnailUrl: raw.thumbnailUrl || '',
        tweetDate: raw.tweetDate || null,
        tweetText: raw.tweetText || '',
        collectionType: raw.collectionType || null,
        collectionOwner: raw.collectionOwner || null,
        taskKey: this.deriveItemTaskKey(raw),
        pageLang: raw.pageLang || null,
        sourceTabId: typeof sourceTabId === 'number' ? sourceTabId : null,
        filename: buildDownloadFilename(raw, settings),
        status: this.isPaused ? 'paused' : 'pending',
        downloadId: null,
        error: null,
        retries: 0,
        addedAt: Date.now()
      };

      await putQueueItem(queueItem);
      added++;
    }

    if (added > 0 && this.pausedForFolderIssue) {
      this.notifyDirectFolderIssue(this.directFolderState.status, this.directFolderState.folderName, settings);
      this.notifyTabDownloadAlert(sourceTabId, {
        kind: 'folder_issue',
        status: this.directFolderState.status,
        folderName: this.directFolderState.folderName
      });
    } else if (added > 0 && autoStart && !this.isPaused) {
      this.processQueue();
    }

    this.scheduleBroadcast();
    return {
      added,
      skipped,
      filteredOut,
      isPaused: Boolean(this.isPaused),
      pausedForFolderIssue: Boolean(this.pausedForFolderIssue),
      folderStatus: this.directFolderState?.status || 'inactive'
    };
  }

  /**
   * Process pending items respecting concurrency and delay settings.
   */
  async processQueue() {
    if (this.isPaused) return;
    if (this.isProcessing) {
      this.pendingProcessTrigger = true;
      return;
    }
    this.isProcessing = true;
    this.pendingProcessTrigger = false;

    try {
      while (!this.isPaused) {
        const settings = await getSettings();
        const maxConcurrency = Math.max(1, Math.min(5, Number(settings.concurrency) || 2));

        if (this.getActiveCount() >= maxConcurrency) {
          break;
        }

        const nextItem = await getNextPendingQueueItem();
        if (!nextItem) {
          break;
        }

        // Strict safety guard: if Direct Folder mode is enabled, verify folder permission & existence
        // BEFORE starting any download so files can NEVER be written to the wrong location.
        if (settings.downloadMode === 'direct_folder') {
          const health = await this.checkDirectFolderHealth({ notify: false });
          if (health.status !== 'granted') {
            await this.handleFolderUnavailable(health.status, settings);
            break;
          }
        }

        await this.startDownloadItem(nextItem, settings);

        // Gentle rate-limit delay between kicking off downloads
        const delayMs = Math.max(0, Number(settings.delayMs) || 400);
        if (delayMs > 0 && !this.isPaused) {
          await new Promise((r) => setTimeout(r, delayMs));
        }
      }
    } finally {
      this.isProcessing = false;
      this.updateKeepAliveAlarm();
      await this.broadcastState();
      if (this.pendingProcessTrigger && !this.isPaused) {
        this.pendingProcessTrigger = false;
        this.processQueue();
      }
    }
  }

  async startDownloadItem(item, cachedSettings = null) {
    const settings = cachedSettings || (await getSettings());
    // Always compute fresh target path right before download so folder/username rules apply
    const targetFilename = buildDownloadFilename(item, settings);
    item.filename = targetFilename;
    item.status = 'downloading';
    item.error = null;
    await putQueueItem(item);

    if (settings.downloadMode === 'direct_folder') {
      // Run asynchronously so processQueue() can fill up to maxConcurrency slots cleanly
      this.startDirectDownloadItem(item, targetFilename, settings);
      return;
    }

    try {
      const downloadId = await chrome.downloads.download({
        url: item.url,
        filename: targetFilename,
        conflictAction: 'uniquify',
        saveAs: false
      });

      if (typeof downloadId !== 'number') {
        const isTr = resolveLanguage(settings.language) === 'tr';
        throw new Error(isTr ? 'İndirme başlatılamadı.' : 'Could not start download.');
      }

      this.activeDownloads.set(downloadId, item.mediaKey);
      // Guard against ultra-fast completion/cancellation having already updated IndexedDB
      const latest = await getQueueItem(item.mediaKey);
      if (latest && latest.status === 'downloading') {
        latest.downloadId = downloadId;
        await putQueueItem(latest);
      }
    } catch (err) {
      const isTr = resolveLanguage(settings.language) === 'tr';
      item.status = 'failed';
      item.error = err?.message || (isTr ? 'İndirme hatası' : 'Download error');
      item.downloadId = null;
      this.sessionStats.sessionFailed++;
      await putQueueItem(item);
      addDiagLog({
        level: 'error',
        source: 'QUEUE',
        code: 'DOWNLOAD_START_FAILED',
        message: item.error,
        tabId: item.sourceTabId ?? null,
        details: { mediaKey: item.mediaKey, mediaType: item.mediaType, username: item.username, filename: targetFilename }
      }).catch(() => {});
      this.notifyTabDownloadAlert(item.sourceTabId, {
        kind: 'download_failed',
        reason: item.error,
        username: item.username
      });
    }
  }

  /**
   * Direct Folder Mode download: fetches media using host_permissions and streams directly
   * to the user's FileSystemDirectoryHandle, completely isolated from chrome.downloads.
   */
  async startDirectDownloadItem(item, targetFilename, settings) {
    const controller = new AbortController();
    this.activeDirectDownloads.set(item.mediaKey, controller);
    this.updateKeepAliveAlarm();

    try {
      const response = await fetch(item.url, {
        signal: controller.signal,
        credentials: 'omit'
      });

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }

      const written = await writeResponseToDirectFolder(targetFilename, response, {
        conflictAction: 'uniquify',
        configuredDownloadFolder: settings.downloadFolder || 'XVault',
        signal: controller.signal
      });

      this.activeDirectDownloads.delete(item.mediaKey);
      if (controller.signal.aborted) {
        this.updateKeepAliveAlarm();
        return;
      }
      const existing = await getQueueItem(item.mediaKey);
      if (!existing) {
        this.updateKeepAliveAlarm();
        return;
      }
      item.filename = written.writtenPath || targetFilename;
      item.downloadId = null;
      await this.finalizeCompletedItem(item);
    } catch (err) {
      this.activeDirectDownloads.delete(item.mediaKey);

      if (err?.folderErrorCode) {
        // Folder missing or permission lost: revert item to paused (never lose or write to wrong folder)
        const latest = await getQueueItem(item.mediaKey);
        if (latest) {
          latest.status = 'paused';
          latest.downloadId = null;
          await putQueueItem(latest);
        }
        await this.handleFolderUnavailable(err.folderErrorCode, settings);
        return;
      }

      if (err?.name === 'AbortError') {
        // Aborted by pauseQueue / cancelItem / clearAllQueue — state is already handled by caller
        this.updateKeepAliveAlarm();
        return;
      }

      const isTr = resolveLanguage(settings.language) === 'tr';
      const latest = await getQueueItem(item.mediaKey);
      if (latest) {
        latest.status = 'failed';
        latest.error = err?.message || (isTr ? 'İndirme hatası' : 'Download error');
        latest.downloadId = null;
        this.sessionStats.sessionFailed++;
        await putQueueItem(latest);
        addDiagLog({
          level: 'error',
          source: 'FS',
          code: 'DIRECT_DOWNLOAD_FAILED',
          message: latest.error,
          tabId: latest.sourceTabId ?? null,
          details: { mediaKey: latest.mediaKey, mediaType: latest.mediaType, username: latest.username }
        }).catch(() => {});
        this.notifyTabDownloadAlert(latest.sourceTabId, {
          kind: 'download_failed',
          reason: latest.error,
          username: latest.username
        });
      }

      await this.resetPauseIfQueueEmpty();
      this.updateKeepAliveAlarm();
      await this.broadcastState();
      if (!this.isPaused) {
        this.processQueue();
      }
    }
  }

  async finalizeCompletedItem(item) {
    item.status = 'completed';
    item.completedAt = Date.now();
    await putQueueItem(item);

    // Persist permanently to downloaded_media for deduplication & PC-reset resume
    await markMediaDownloaded(item);
    this.sessionStats.sessionDownloaded++;
    this.batchDownloadedCount++;
    if (item.username && item.username !== 'unknown') {
      this.lastBatchUsername = item.username;
    }

    // Update profile checkpoint counter & avatar immediately using O(log N) index count
    if (item.username && item.username !== 'unknown') {
      const profCount = await countDownloadedByUsername(item.username);
      await upsertProfileCheckpoint(item.username, {
        displayName: item.displayName,
        ...(item.avatarUrl ? { avatarUrl: item.avatarUrl } : {}),
        totalDownloaded: profCount,
        lastScanAt: Date.now(),
        newestTweetId: item.tweetId
      });
    }

    // Notify X tabs that this tweet/media is now downloaded
    this.notifyTabsMediaDownloaded(item.tweetId, item.mediaKey);

    await this.resetPauseIfQueueEmpty();
    await this.checkBatchCompletionAndAutoBackup();
    this.updateKeepAliveAlarm();
    this.scheduleBroadcast();
    if (!this.isPaused) {
      this.processQueue();
    }
  }

  /**
   * Encode UTF-8 text to Base64 safely inside MV3 Service Worker without huge URL-encoding overhead.
   */
  encodeUtf8ToBase64(text) {
    const bytes = new TextEncoder().encode(text);
    const chunkSize = 0x8000;
    let binary = '';
    for (let i = 0; i < bytes.length; i += chunkSize) {
      const chunk = bytes.subarray(i, i + chunkSize);
      binary += String.fromCharCode(...chunk);
    }
    return btoa(binary);
  }

  /**
   * Save JSON database backup directly into <downloadFolder>/_Backups/xvault-database.json
   * using overwrite mode so both automatic and manual backups keep a single always-current file.
   */
  async downloadJsonBackup(backup, settings = null) {
    const cfg = settings || (await getSettings());
    const folder = sanitizePathSegment(cfg.downloadFolder || 'XVault', 'XVault');
    const backupFilename = `${folder}/_Backups/${generateBackupFilename()}`;
    const jsonStr = JSON.stringify(backup, null, 2);

    if (cfg.downloadMode === 'direct_folder') {
      try {
        const res = await writeTextToDirectFolder(backupFilename, jsonStr, {
          conflictAction: 'overwrite',
          configuredDownloadFolder: cfg.downloadFolder || 'XVault'
        });
        return { downloadId: null, filename: res.writtenPath || backupFilename };
      } catch (err) {
        if (err?.folderErrorCode) {
          this.directFolderState = {
            status: err.folderErrorCode,
            folderName: this.directFolderState.folderName || cfg.directFolderName || null,
            checkedAt: Date.now()
          };
          this.notifyDirectFolderIssue(err.folderErrorCode, this.directFolderState.folderName, cfg);
          await this.broadcastState();
        }
        throw err;
      }
    }

    const base64 = this.encodeUtf8ToBase64(jsonStr);
    const dataUrl = `data:application/json;base64,${base64}`;
    const downloadId = await chrome.downloads.download({
      url: dataUrl,
      filename: backupFilename,
      conflictAction: 'overwrite',
      saveAs: false
    });
    return { downloadId, filename: backupFilename };
  }

  async setFilenameConflictState(nextState) {
    this.filenameConflictState = {
      detected: Boolean(nextState?.detected),
      expectedPath: nextState?.expectedPath || null,
      actualPath: nextState?.actualPath || null,
      detectedAt: Number(nextState?.detectedAt) || 0
    };
    if (typeof chrome !== 'undefined' && chrome.storage?.local) {
      try {
        if (this.filenameConflictState.detected) {
          await chrome.storage.local.set({ xvault_conflict_state: this.filenameConflictState });
        } else {
          await chrome.storage.local.remove('xvault_conflict_state');
        }
      } catch {
        // ignore storage error
      }
    }
  }

  notifyTabDownloadAlert(tabId, payload) {
    if (typeof chrome === 'undefined' || !chrome.tabs?.sendMessage) return;
    if (typeof tabId === 'number') {
      chrome.tabs.sendMessage(tabId, { type: 'MEDIA_DOWNLOAD_ALERT', payload }).catch(() => {});
      return;
    }
    if (chrome.tabs?.query) {
      chrome.tabs.query({ active: true, url: ['https://x.com/*', 'https://twitter.com/*'] }, (tabs) => {
        for (const tab of tabs || []) {
          chrome.tabs.sendMessage(tab.id, { type: 'MEDIA_DOWNLOAD_ALERT', payload }).catch(() => {});
        }
      });
    }
  }

  async checkStandardModePathConflict(downloadId, item) {
    try {
      if (typeof chrome === 'undefined' || !chrome.downloads?.search || !item?.filename) return;
      const settings = await getSettings();
      if (settings.downloadMode === 'direct_folder') return;
      const [dlInfo] = await chrome.downloads.search({ id: downloadId });
      if (!dlInfo?.filename) return;

      item.actualSavedPath = dlInfo.filename;

      if (isDownloadPathMismatched(item.filename, dlInfo.filename)) {
        const expectedRel = item.filename;
        item.pathOverridden = true;
        // Store actual path so Copy Folder Path points to the real folder on disk instead of a non-existent XVault subfolder
        item.filename = dlInfo.filename;

        await this.setFilenameConflictState({
          detected: true,
          expectedPath: expectedRel,
          actualPath: dlInfo.filename,
          detectedAt: Date.now()
        });
        addDiagLog({
          level: 'warn',
          source: 'QUEUE',
          code: 'PATH_CONFLICT',
          message: 'Another extension overrode download folder path',
          details: { expectedPath: expectedRel, actualPath: dlInfo.filename }
        }).catch(() => {});

        if (!this.conflictTabNotifiedSession) {
          this.conflictTabNotifiedSession = true;
          this.notifyTabDownloadAlert(item.sourceTabId, {
            kind: 'path_conflict',
            actualPath: dlInfo.filename
          });
        }

        if (!this.conflictNotifiedSession && chrome.notifications?.create) {
          this.conflictNotifiedSession = true;
          const isTr = resolveLanguage(settings.language) === 'tr';
          chrome.notifications.create(`xvault_conflict_hint_${Date.now()}`, {
            type: 'basic',
            iconUrl: chrome.runtime.getURL('assets/icons/128.png'),
            title: isTr ? 'XVault — Klasör Çakışması Algılandı' : 'XVault — Folder Conflict Detected',
            message: isTr
              ? 'Başka bir eklenti XVault klasör yolunu ezdi ve dosyayı doğrudan İndirilenler klasörüne kaydetti. Kalıcı klasör seçmek için tıklayın.'
              : 'Another extension overrode XVault\'s folder path and saved straight to Downloads. Click to enable Direct Folder Write.',
            priority: 2
          });
        }
      }
    } catch {
      // ignore inspection error
    }
  }

  async dismissFilenameConflictHint() {
    await this.setFilenameConflictState({ detected: false, expectedPath: null, actualPath: null, detectedAt: 0 });
  }

  /**
   * Handle chrome.downloads.onChanged events
   */
  async handleDownloadDelta(delta) {
    await this.init();

    if (this.internallyCanceledIds.has(delta.id)) {
      if (delta.state?.current === 'interrupted' || delta.state?.current === 'complete') {
        this.internallyCanceledIds.delete(delta.id);
        this.activeDownloads.delete(delta.id);
      }
      return;
    }

    let mediaKey = this.activeDownloads.get(delta.id);
    let item = mediaKey ? await getQueueItem(mediaKey) : null;

    // Resilience: if Service Worker restarted mid-download, recover tracking from IndexedDB by downloadId
    if (!item) {
      const all = await getAllQueueItems();
      const found = all.find((q) => q.downloadId === delta.id);
      if (!found) {
        this.activeDownloads.delete(delta.id);
        return;
      }
      item = found;
      mediaKey = found.mediaKey;
    }

    if (delta.state?.current === 'complete') {
      this.activeDownloads.delete(delta.id);
      await this.checkStandardModePathConflict(delta.id, item);
      await this.finalizeCompletedItem(item);
    } else if (delta.state?.current === 'interrupted') {
      this.activeDownloads.delete(delta.id);
      const reason = delta.error?.current || 'INTERRUPTED';
      const cfg = await getSettings();
      const isTr = resolveLanguage(cfg.language) === 'tr';

      item.status = 'failed';
      if (reason === 'USER_CANCELED') {
        item.error = isTr
          ? 'Tarayıcı veya başka bir eklenti indirmeyi iptal etti — Kalıcı Klasör seçerek çakışmasız indirebilirsiniz.'
          : 'Download canceled by browser or another extension — enable Direct Folder for conflict-free downloads.';
      } else {
        item.error = isTr ? `İndirme kesildi (${reason})` : `Download interrupted (${reason})`;
      }
      item.downloadId = null;
      this.sessionStats.sessionFailed++;
      await putQueueItem(item);

      addDiagLog({
        level: reason === 'USER_CANCELED' ? 'warn' : 'error',
        source: 'QUEUE',
        code: reason === 'USER_CANCELED' ? 'DOWNLOAD_CANCELED_EXTERNAL' : 'DOWNLOAD_INTERRUPTED',
        message: `Chrome download interrupted: ${reason}`,
        tabId: item.sourceTabId ?? null,
        details: { mediaKey, mediaType: item.mediaType, username: item.username, reason }
      }).catch(() => {});

      this.notifyTabDownloadAlert(item.sourceTabId, {
        kind: 'download_failed',
        reason: item.error,
        code: reason,
        username: item.username
      });

      await this.resetPauseIfQueueEmpty();
      await this.broadcastState();
      if (!this.isPaused) {
        this.processQueue();
      }
    }
  }

  async syncProfileCount(username) {
    try {
      const lower = username.toLowerCase();
      const count = await countDownloadedByUsername(lower);
      await upsertProfileCheckpoint(lower, { totalDownloaded: count });
    } catch {
      // ignore
    }
  }

  /**
   * Checks if the active download batch has finished to trigger optional desktop
   * notification, and triggers automatic JSON backup if the configured threshold is met.
   */
  async checkBatchCompletionAndAutoBackup() {
    try {
      const [settings, stats] = await Promise.all([
        getSettings(),
        getDatabaseStats()
      ]);

      const q = stats.queueStats || {};
      const remaining = (q.pending || 0) + (q.downloading || 0) + (q.paused || 0);
      const totalDownloaded = stats.totalDownloaded || 0;

      // 1. Desktop Notification when a multi-item or bulk batch finishes (including when scan is paused & queue drains to 0)
      let batchJustFinished = false;
      const scanActivelyRunning = Boolean(this.bulkScanState.active && !this.bulkScanState.paused);
      if (remaining === 0 && !scanActivelyRunning && this.batchDownloadedCount > 0) {
        const count = this.batchDownloadedCount;
        const user = this.bulkScanState.username || this.lastBatchUsername;
        this.batchDownloadedCount = 0;
        if (count >= 2) batchJustFinished = true;

        if (settings.showNotifications && count >= 2 && typeof chrome !== 'undefined' && chrome.notifications?.create) {
          const lang = resolveLanguage(settings.language);
          const msg =
            user && user !== 'unknown' && user !== 'bookmarks'
              ? lang === 'tr'
                ? `@${user} için ${count} medya indirildi ✓`
                : `Downloaded ${count} media items for @${user} ✓`
              : lang === 'tr'
              ? `${count} medya başarıyla indirildi ✓`
              : `Successfully downloaded ${count} media items ✓`;
          chrome.notifications.create(`xvault_done_${Date.now()}`, {
            type: 'basic',
            iconUrl: chrome.runtime.getURL('assets/icons/128.png'),
            title: lang === 'tr' ? 'XVault — İndirme Tamamlandı' : 'XVault — Download Complete',
            message: msg
          });
        }
      }

      // 2. Automatic Single-File JSON Database Sync (on batch completion OR every N new downloads)
      const everyN = Math.max(50, Number(settings.autoBackupEveryCount) || 500);
      const lastCount = Number(settings.downloadsAtLastBackup) || 0;
      const newSinceBackup = Math.max(0, totalDownloaded - lastCount);
      const now = Date.now();
      const shouldSyncNow = (batchJustFinished && newSinceBackup > 0) || newSinceBackup >= everyN;

      if (
        settings.autoBackupEnabled &&
        !this.autoBackupInFlight &&
        now - this.lastAutoBackupAttemptAt > 15000 &&
        shouldSyncNow
      ) {
        this.autoBackupInFlight = true;
        this.lastAutoBackupAttemptAt = now;
        try {
          const backup = await createBackupPayload({ includeQueue: true, includeSettings: true });
          // Persist checkpoint BEFORE downloading so concurrent completions can never double-trigger
          await saveSettings({
            lastBackupAt: backup.exportedAt,
            downloadsAtLastBackup: totalDownloaded
          });

          const saved = await this.downloadJsonBackup(backup, settings);

          if (settings.showNotifications && !batchJustFinished && chrome.notifications?.create) {
            const lang = resolveLanguage(settings.language);
            chrome.notifications.create(`xvault_autobackup_${Date.now()}`, {
              type: 'basic',
              iconUrl: chrome.runtime.getURL('assets/icons/128.png'),
              title: lang === 'tr' ? 'XVault — Veritabanı Yedeği Güncellendi' : 'XVault — Database Backup Updated',
              message:
                lang === 'tr'
                  ? `${totalDownloaded} indirme kaydı ${saved.filename} dosyasına güncellendi.`
                  : `${totalDownloaded} download records synced to ${saved.filename}.`
            });
          }
        } finally {
          this.autoBackupInFlight = false;
        }
      }
    } catch {
      // Never disrupt download flow
    }
  }

  async _pauseQueueInternal() {
    await this.init();
    await this.setPausedFlag(true);

    // Pause active Chrome downloads
    for (const [downloadId] of Array.from(this.activeDownloads.entries())) {
      try {
        await chrome.downloads.pause(downloadId);
      } catch {
        // Download may already have finished or not support pause
      }
    }

    // Abort active direct-folder downloads so they resume cleanly when unpaused
    for (const [mediaKey, controller] of Array.from(this.activeDirectDownloads.entries())) {
      try {
        controller.abort();
      } catch {
        // ignore
      }
      this.activeDirectDownloads.delete(mediaKey);
    }

    // Atomically mark all pending & downloading items as paused in a single IndexedDB transaction
    await bulkUpdateQueueStatus(['pending', 'downloading'], 'paused');

    // Also pause all active bulk scanners
    for (const scan of this.bulkScans.values()) {
      if (scan.active) {
        scan.paused = true;
        if (scan.tabId && typeof chrome !== 'undefined' && chrome.tabs?.sendMessage) {
          chrome.tabs.sendMessage(scan.tabId, { type: 'BULK_SCAN_PAUSE' }).catch(() => {});
        }
      }
    }

    if (this.broadcastTimer) {
      clearTimeout(this.broadcastTimer);
      this.broadcastTimer = null;
    }
    this.updateKeepAliveAlarm();
    await this.broadcastState();
  }

  /**
   * Two-stage pause:
   * - Stage 1 (Active unpaused bulk scan exists): pauses ONLY the profile scanner while letting
   *   already-queued items keep downloading in the background until the queue drains to 0.
   * - Stage 2 (No active unpaused scan): pauses the download queue itself.
   */
  async pauseWork({ tabId = null } = {}) {
    return this._runControlOp(async () => {
      await this.init();
      const unpausedScans = this.getActiveBulkScans().filter(
        (s) => !s.paused && (tabId === null || s.tabId === tabId)
      );

      if (unpausedScans.length > 0) {
        for (const scan of unpausedScans) {
          scan.paused = true;
          scan.updatedAt = Date.now();
          if (scan.tabId && typeof chrome !== 'undefined' && chrome.tabs?.sendMessage) {
            chrome.tabs.sendMessage(scan.tabId, { type: 'BULK_SCAN_PAUSE' }).catch(() => {});
          }
        }
        if (this.broadcastTimer) {
          clearTimeout(this.broadcastTimer);
          this.broadcastTimer = null;
        }
        this.updateKeepAliveAlarm();
        await this.broadcastState();
        if (!this.isPaused) {
          this.processQueue();
        }
        return 'scan_paused';
      }

      await this._pauseQueueInternal();
      return 'queue_paused';
    });
  }

  /**
   * Pause all active & pending downloads atomically (used by folder-issue guard or direct queue pause)
   */
  async pauseQueue() {
    return this._runControlOp(async () => {
      await this._pauseQueueInternal();
    });
  }

  /**
   * Resume paused bulk scans and/or paused downloads atomically
   */
  async resumeQueue({ tabId = null } = {}) {
    return this._runControlOp(async () => {
      await this.init();
      const settings = await getSettings();
      if (settings.downloadMode === 'direct_folder') {
        const health = await this.checkDirectFolderHealth({ notify: false });
        if (health.status !== 'granted') {
          await this.handleFolderUnavailable(health.status, settings);
          return;
        }
      }

      if (this.isPaused || this.pausedForFolderIssue) {
        this.pausedForFolderIssue = false;
        await this.setPausedFlag(false);

        // Resume any paused Chrome downloads still tracked in memory
        const resumedKeys = new Set();
        for (const [downloadId, mediaKey] of Array.from(this.activeDownloads.entries())) {
          const item = await getQueueItem(mediaKey);
          if (!item) {
            this.activeDownloads.delete(downloadId);
            continue;
          }
          try {
            const [dlInfo] = await chrome.downloads.search({ id: downloadId });
            if (dlInfo && dlInfo.canResume) {
              await chrome.downloads.resume(downloadId);
              item.status = 'downloading';
              await putQueueItem(item);
              resumedKeys.add(mediaKey);
              continue;
            }
          } catch {
            // Fallback: re-queue if Chrome lost the download handle
          }
          this.activeDownloads.delete(downloadId);
        }

        // Atomically convert all remaining paused items back to pending in a single IndexedDB transaction
        await bulkUpdateQueueStatus(['paused'], 'pending', {
          clearDownloadId: true,
          excludeKeys: resumedKeys
        });
      }

      // Resume paused bulk scanners
      for (const scan of this.bulkScans.values()) {
        if (scan.active && (tabId === null || scan.tabId === tabId)) {
          scan.paused = false;
          scan.updatedAt = Date.now();
          if (scan.tabId && typeof chrome !== 'undefined' && chrome.tabs?.sendMessage) {
            chrome.tabs.sendMessage(scan.tabId, { type: 'BULK_SCAN_RESUME' }).catch(() => {});
          }
        }
      }

      if (this.broadcastTimer) {
        clearTimeout(this.broadcastTimer);
        this.broadcastTimer = null;
      }
      this.updateKeepAliveAlarm();
      await this.broadcastState();
      this.processQueue();
    });
  }

  async retryItem(mediaKey) {
    const item = await getQueueItem(mediaKey);
    if (!item) return;
    item.status = this.isPaused ? 'paused' : 'pending';
    item.error = null;
    item.downloadId = null;
    item.retries = (item.retries || 0) + 1;
    await putQueueItem(item);
    await this.broadcastState();
    if (!this.isPaused) {
      this.processQueue();
    }
  }

  async retryAllFailed() {
    const all = await getAllQueueItems();
    let count = 0;
    for (const item of all) {
      if (item.status === 'failed') {
        item.status = this.isPaused ? 'paused' : 'pending';
        item.error = null;
        item.downloadId = null;
        item.retries = (item.retries || 0) + 1;
        await putQueueItem(item);
        count++;
      }
    }
    await this.broadcastState();
    if (count > 0 && !this.isPaused) {
      this.processQueue();
    }
    return count;
  }

  async cancelItem(mediaKey) {
    const item = await getQueueItem(mediaKey);
    if (this.activeDirectDownloads.has(mediaKey)) {
      try {
        this.activeDirectDownloads.get(mediaKey).abort();
      } catch {
        // ignore
      }
      this.activeDirectDownloads.delete(mediaKey);
    }
    const dlId = item?.downloadId;
    if (dlId) {
      this.internallyCanceledIds.add(dlId);
      this.activeDownloads.delete(dlId);
    }
    await deleteQueueItem(mediaKey);
    if (dlId && typeof chrome !== 'undefined' && chrome.downloads?.cancel) {
      try {
        await chrome.downloads.cancel(dlId);
      } catch {
        this.internallyCanceledIds.delete(dlId);
      }
    }
    await this.resetPauseIfQueueEmpty();
    await this.broadcastState();
  }

  async clearCompleted() {
    const removed = await clearQueueItems(['completed']);
    await this.resetPauseIfQueueEmpty();
    await this.broadcastState();
    return removed;
  }

  async clearFailed() {
    const removed = await clearQueueItems(['failed']);
    await this.resetPauseIfQueueEmpty();
    await this.broadcastState();
    return removed;
  }

  async cancelActiveQueue() {
    this.bulkScans.clear();

    // Abort active direct-folder downloads
    for (const controller of this.activeDirectDownloads.values()) {
      try {
        controller.abort();
      } catch {
        // ignore
      }
    }
    this.activeDirectDownloads.clear();

    // Cancel active Chrome downloads cleanly
    const activeIds = Array.from(this.activeDownloads.keys());
    this.activeDownloads.clear();
    for (const downloadId of activeIds) {
      this.internallyCanceledIds.add(downloadId);
    }

    const removed = await clearQueueItems(['pending', 'downloading', 'paused']);

    if (typeof chrome !== 'undefined' && chrome.downloads?.cancel) {
      for (const downloadId of activeIds) {
        try {
          await chrome.downloads.cancel(downloadId);
        } catch {
          this.internallyCanceledIds.delete(downloadId);
        }
      }
    }

    this.pausedForFolderIssue = false;
    await this.setPausedFlag(false);
    this.updateKeepAliveAlarm();
    await this.broadcastState();

    if (typeof chrome !== 'undefined' && chrome.tabs?.query) {
      chrome.tabs.query({ url: ['https://x.com/*', 'https://twitter.com/*'] }, (tabs) => {
        for (const tab of tabs || []) {
          chrome.tabs.sendMessage(tab.id, { type: 'QUEUE_CANCELED_NOTIFY', payload: { removed } }).catch(() => {});
        }
      });
    }

    return removed;
  }

  async cancelTaskQueue(targetTaskKey) {
    const cleanKey = String(targetTaskKey || '').trim().toLowerCase();
    if (!cleanKey) return 0;

    // Stop any active bulk scan matching this taskKey
    for (const [tabId, scan] of Array.from(this.bulkScans.entries())) {
      const scanKey = scan?.taskKey || (scan?.username ? `profile:${String(scan.username).toLowerCase()}` : '');
      if (scanKey === cleanKey) {
        this.bulkScans.delete(tabId);
        this.tabReportedLocalSkips.delete(tabId);
        if (typeof chrome !== 'undefined' && chrome.tabs?.sendMessage) {
          chrome.tabs.sendMessage(tabId, { type: 'BULK_SCAN_STOP' }).catch(() => {});
        }
      }
    }

    const activeStatuses = new Set(['pending', 'downloading', 'paused']);
    const deletedItems = await deleteQueueItemsWhere(
      (item) => activeStatuses.has(item.status) && this.deriveItemTaskKey(item) === cleanKey
    );

    for (const item of deletedItems) {
      if (this.activeDirectDownloads.has(item.mediaKey)) {
        try {
          this.activeDirectDownloads.get(item.mediaKey).abort();
        } catch {
          // ignore
        }
        this.activeDirectDownloads.delete(item.mediaKey);
      }
      if (item.downloadId) {
        this.internallyCanceledIds.add(item.downloadId);
        this.activeDownloads.delete(item.downloadId);
        if (typeof chrome !== 'undefined' && chrome.downloads?.cancel) {
          try {
            await chrome.downloads.cancel(item.downloadId);
          } catch {
            this.internallyCanceledIds.delete(item.downloadId);
          }
        }
      }
    }

    await this.resetPauseIfQueueEmpty();
    this.updateKeepAliveAlarm();
    await this.broadcastState();
    return deletedItems.length;
  }

  async stopScanAndResumeQueue() {
    let hasRemaining = true;
    try {
      const all = await getAllQueueItems();
      hasRemaining = all.some((i) => i.status === 'pending' || i.status === 'downloading' || i.status === 'paused');
    } catch {
      hasRemaining = true;
    }
    const reasonKey = hasRemaining ? 'toastScanFinishedDownloading' : 'toastDoneDefault';
    for (const scan of Array.from(this.bulkScans.values())) {
      if (scan?.tabId && typeof chrome !== 'undefined' && chrome.tabs?.sendMessage) {
        chrome.tabs
          .sendMessage(scan.tabId, { type: 'BULK_SCAN_STOP', payload: { reasonKey } })
          .catch(() => {});
      }
    }
    this.bulkScans.clear();
    this.updateKeepAliveAlarm();
    await this.resumeQueue();
  }

  async clearAllQueue() {
    this.bulkScans.clear();
    // Abort active direct downloads
    for (const controller of this.activeDirectDownloads.values()) {
      try {
        controller.abort();
      } catch {
        // ignore
      }
    }
    this.activeDirectDownloads.clear();
    // Cancel active Chrome downloads
    const activeIds = Array.from(this.activeDownloads.keys());
    this.activeDownloads.clear();
    for (const downloadId of activeIds) {
      this.internallyCanceledIds.add(downloadId);
    }
    await clearQueueItems();
    for (const downloadId of activeIds) {
      try {
        await chrome.downloads.cancel(downloadId);
      } catch {
        this.internallyCanceledIds.delete(downloadId);
      }
    }
    this.pausedForFolderIssue = false;
    await this.setPausedFlag(false);
    this.updateKeepAliveAlarm();
    await this.broadcastState();
    if (typeof chrome !== 'undefined' && chrome.tabs?.query) {
      chrome.tabs.query({ url: ['https://x.com/*', 'https://twitter.com/*'] }, (tabs) => {
        for (const tab of tabs || []) {
          chrome.tabs.sendMessage(tab.id, { type: 'QUEUE_CANCELED_NOTIFY', payload: { resetAll: true } }).catch(() => {});
        }
      });
    }
  }

  async syncProfileCount(username) {
    const key = String(username || '').trim().toLowerCase();
    if (!key || key === 'unknown' || key === 'bookmarks') return;
    const count = await countDownloadedByUsername(key);
    if (count <= 0) {
      await deleteProfileCheckpoint(key);
    } else {
      const existing = await getProfileCheckpoint(key);
      if (existing) {
        await upsertProfileCheckpoint(key, { totalDownloaded: count });
      }
    }
  }

  updateBulkScanState(patch, tabId = null) {
    const resolvedTabId =
      typeof tabId === 'number'
        ? tabId
        : typeof patch?.tabId === 'number'
        ? patch.tabId
        : null;

    if (resolvedTabId !== null && typeof patch?.localSkippedCount === 'number') {
      const nextLocal = Math.max(0, Number(patch.localSkippedCount) || 0);
      let prevLocal = this.tabReportedLocalSkips.get(resolvedTabId) || 0;
      if (nextLocal < prevLocal) prevLocal = 0;
      const delta = nextLocal - prevLocal;
      if (delta > 0) {
        this.sessionStats.sessionSkipped += delta;
      }
      this.tabReportedLocalSkips.set(resolvedTabId, nextLocal);
    }

    if (patch?.active === false) {
      if (resolvedTabId !== null) {
        this.bulkScans.delete(resolvedTabId);
        this.tabReportedLocalSkips.delete(resolvedTabId);
      } else {
        this.bulkScans.clear();
        this.tabReportedLocalSkips.clear();
      }
    } else if (resolvedTabId !== null) {
      const existing = this.bulkScans.get(resolvedTabId);
      const prev = existing || {
        tabId: resolvedTabId,
        active: true,
        paused: false,
        username: null,
        taskKey: null,
        mode: 'all',
        scannedCount: 0,
        queuedCount: 0,
        skippedCount: 0
      };
      // Preserve QueueManager's authoritative scan.paused across throttled 300ms counter updates
      // so scan-only pause (scan.paused=true while queue drains with isPaused=false) never desyncs.
      const authoritativePaused = existing ? Boolean(existing.paused) : Boolean(patch?.paused);
      this.bulkScans.set(resolvedTabId, {
        ...prev,
        ...patch,
        paused: authoritativePaused,
        tabId: resolvedTabId,
        active: true,
        updatedAt: Date.now()
      });
    }

    this.updateKeepAliveAlarm();
    this.scheduleBroadcast();
  }

  handleTabRemoved(tabId) {
    if (typeof tabId !== 'number') return;
    this.tabReportedLocalSkips.delete(tabId);
    if (this.bulkScans.delete(tabId)) {
      this.updateKeepAliveAlarm();
      this.scheduleBroadcast();
    }
  }

  handleTabContentInit(tabId) {
    if (typeof tabId !== 'number') return;
    this.tabReportedLocalSkips.delete(tabId);
    if (this.bulkScans.delete(tabId)) {
      this.updateKeepAliveAlarm();
      this.scheduleBroadcast();
    }
  }

  async hasOtherActiveWork(excludeTabId) {
    for (const scan of this.bulkScans.values()) {
      if (scan.active && !scan.paused && scan.tabId !== excludeTabId) {
        return true;
      }
    }
    const items = await getAllQueueItems();
    for (const item of items) {
      if (['pending', 'downloading'].includes(item.status) && item.sourceTabId !== excludeTabId) {
        return true;
      }
    }
    return false;
  }

  extractTaskKeyFromXUrl(rawUrl) {
    if (!rawUrl || typeof rawUrl !== 'string') return null;
    try {
      const u = new URL(rawUrl);
      const parts = u.pathname.split('/').filter(Boolean);
      if (parts.length === 0) return null;
      const p0 = (parts[0] || '').toLowerCase();
      const p1 = (parts[1] || '').toLowerCase();
      const p2 = (parts[2] || '').toLowerCase();

      if (p0 === 'i' && p1 === 'history') {
        return p2 === 'likes' ? 'likes' : 'bookmarks';
      }
      if (p0 === 'i' && p1 === 'bookmarks') {
        return 'bookmarks';
      }

      const reserved = new Set([
        'home', 'explore', 'notifications', 'messages', 'i', 'settings',
        'search', 'compose', 'intent', 'tos', 'privacy', 'jobs', 'lists', 'communities', 'grok'
      ]);
      if (reserved.has(p0) || p1 === 'status') return null;
      if (p1 === 'likes') return 'likes';
      return `profile:${p0}`;
    } catch {
      return null;
    }
  }

  summarizeTabQueueItems(items, openXTabIds, tabId, tabUrl = null) {
    const entry = {
      taskKey: null,
      remaining: 0,
      downloading: 0,
      completed: 0,
      failed: 0,
      total: 0,
      otherRemaining: 0,
      otherTasks: []
    };
    const tabTaskKey = this.extractTaskKeyFromXUrl(tabUrl);
    entry.taskKey = tabTaskKey;

    const otherMap = new Map();

    for (const item of items) {
      const itemTaskMeta = this.deriveItemTaskMeta(item);
      const itemTaskKey = itemTaskMeta.taskKey;
      const isUnfinished = item.status === 'downloading' || item.status === 'pending' || item.status === 'paused';

      let matchesCurrentContext = false;
      if (tabTaskKey) {
        // Strict task isolation: only count items belonging to the current page's taskKey
        // (e.g. 'profile:lunaaestt' vs 'bookmarks' vs 'likes') so switching pages never mixes tasks!
        if (itemTaskKey === tabTaskKey) {
          const matchesOwnTab = typeof tabId === 'number' && item.sourceTabId === tabId;
          const isOrphanSource = item.sourceTabId === null || !openXTabIds.has(item.sourceTabId);
          matchesCurrentContext = matchesOwnTab || isOrphanSource;
        }
      } else if (typeof tabId === 'number' && item.sourceTabId === tabId) {
        // Non-bulk route (e.g. /home or single tweet page): track only items initiated directly on this tab
        matchesCurrentContext = true;
      }

      if (matchesCurrentContext) {
        if (item.status === 'downloading') {
          entry.downloading++;
          entry.remaining++;
        } else if (item.status === 'pending' || item.status === 'paused') {
          entry.remaining++;
        } else if (item.status === 'completed') {
          entry.completed++;
        } else if (item.status === 'failed') {
          entry.failed++;
        }
        entry.total++;
      } else if (isUnfinished) {
        entry.otherRemaining++;
        let grp = otherMap.get(itemTaskKey);
        if (!grp) {
          grp = {
            taskKey: itemTaskKey,
            kind: itemTaskMeta.kind,
            target: itemTaskMeta.target,
            remaining: 0
          };
          otherMap.set(itemTaskKey, grp);
        }
        grp.remaining++;
      }
    }

    entry.otherTasks = Array.from(otherMap.values());
    return entry;
  }

  async getTabQueueStatus(tabId, tabUrl = null) {
    if (typeof tabId !== 'number') {
      return {
        taskKey: null,
        remaining: 0,
        downloading: 0,
        completed: 0,
        failed: 0,
        total: 0,
        otherRemaining: 0,
        otherTasks: [],
        isPaused: Boolean(this.isPaused)
      };
    }
    const items = await getAllQueueItems();
    let openXTabIds = new Set([tabId]);
    if (typeof chrome !== 'undefined' && chrome.tabs?.query) {
      try {
        const tabs = await chrome.tabs.query({ url: ['https://x.com/*', 'https://twitter.com/*'] });
        openXTabIds = new Set((tabs || []).map((t) => t.id));
        openXTabIds.add(tabId);
      } catch {
        // fallback to tabId only
      }
    }
    const entry = this.summarizeTabQueueItems(items, openXTabIds, tabId, tabUrl);
    const ownScan = this.bulkScans.get(tabId);
    return {
      ...entry,
      scanActive: Boolean(ownScan?.active),
      scanPaused: Boolean(ownScan?.paused),
      isPaused: Boolean(this.isPaused)
    };
  }

  scheduleBroadcast(delayMs = 250) {
    const now = Date.now();
    if (!this.broadcastTimer && now - this.lastBroadcastAt >= delayMs) {
      this.lastBroadcastAt = now;
      this.broadcastState();
      return;
    }
    if (this.broadcastTimer) return;
    this.broadcastTimer = setTimeout(() => {
      this.broadcastTimer = null;
      this.lastBroadcastAt = Date.now();
      this.broadcastState();
    }, delayMs);
  }

  updateKeepAliveAlarm() {
    if (typeof chrome === 'undefined' || !chrome.alarms) return;
    const hasActiveScan = this.getActiveBulkScans().some((s) => !s.paused);
    if (!this.isPaused && (this.getActiveCount() > 0 || hasActiveScan)) {
      chrome.alarms.create('xvault_keepalive', { periodInMinutes: 0.4 });
    } else {
      chrome.alarms.clear('xvault_keepalive');
    }
  }

  async getSnapshot({ forTabId = null, forTabUrl = null } = {}) {
    const [
      stats,
      settings,
      downloadingSlice,
      pendingSlice,
      pausedSlice,
      completedSlice,
      failedSlice,
      activeTaskGroups,
      updateInfo,
      whatsNew
    ] = await Promise.all([
      getDatabaseStats(),
      getSettings(),
      getQueueSliceByStatus('downloading', 20, false),
      getQueueSliceByStatus('pending', 120, false),
      getQueueSliceByStatus('paused', 120, false),
      getRecentQueueItemsByStatus('completed', 100, 'completedAt'),
      getRecentQueueItemsByStatus('failed', 100, 'addedAt'),
      getActiveQueueTaskBreakdown(),
      getCachedUpdateInfo(),
      getWhatsNewInfo()
    ]);

    const newSinceLastBackup = Math.max(
      0,
      (stats.totalDownloaded || 0) - (Number(settings.downloadsAtLastBackup) || 0)
    );
    const daysSinceBackup = settings.lastBackupAt
      ? (Date.now() - new Date(settings.lastBackupAt).getTime()) / (1000 * 60 * 60 * 24)
      : Infinity;
    const reminderDays = Math.max(1, Number(settings.backupReminderDays) || 7);
    const everyN = Math.max(50, Number(settings.autoBackupEveryCount) || 500);
    const needsBackupReminder =
      (stats.totalDownloaded || 0) >= 20 &&
      newSinceLastBackup > 0 &&
      (daysSinceBackup >= reminderDays || newSinceLastBackup >= everyN);

    // Slice per-category so Kuyruktakiler, Tamamlandı, and Başarısız tabs always have their items even with large batches
    const activeSlice = [...downloadingSlice, ...pendingSlice, ...pausedSlice].slice(0, 150);

    const supportReminder = await getSupportReminderInfo(stats.totalDownloaded || 0);
    const tabQueue = typeof forTabId === 'number' ? await this.getTabQueueStatus(forTabId, forTabUrl) : null;

    return {
      isPaused: this.isPaused,
      activeCount: this.getActiveCount(),
      directFolderState: { ...this.directFolderState },
      pausedForFolderIssue: this.pausedForFolderIssue,
      filenameConflictState: { ...this.filenameConflictState },
      sessionStats: { ...this.sessionStats },
      bulkScanState: this.getBulkScanSummary(),
      bulkScans: this.getActiveBulkScans(),
      ...(tabQueue ? { tabQueue } : {}),
      backupReminder: {
        needed: needsBackupReminder,
        newSinceLastBackup,
        daysSinceBackup: Number.isFinite(daysSinceBackup) ? Math.floor(daysSinceBackup) : null
      },
      supportReminder,
      stats,
      settings,
      updateInfo,
      whatsNew,
      activeTaskGroups,
      queueItems: [...activeSlice, ...completedSlice, ...failedSlice]
    };
  }

  async broadcastState() {
    const snapshot = await this.getSnapshot();
    this.onStateChange(snapshot);
    if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
      chrome.runtime.sendMessage({ type: 'STATE_UPDATED', payload: snapshot }).catch(() => {
        // No open extension UI pages listening — safe to ignore
      });
    }

    // Push per-tab isolated queue status to open X/Twitter tabs so an active download
    // in Tab A never hijacks or locks the HUD / profile button in idle Tab B.
    if (typeof chrome !== 'undefined' && chrome.tabs?.query) {
      const q = snapshot.stats?.queueStats || {};
      const globalRemaining = (q.pending || 0) + (q.downloading || 0) + (q.paused || 0);
      const globalCompleted = q.completed || 0;
      const globalTotal = globalRemaining + globalCompleted + (q.failed || 0);
      const allQueueItems = await getAllQueueItems();

      chrome.tabs.query({ url: ['https://x.com/*', 'https://twitter.com/*'] }, (tabs) => {
        const openXTabIds = new Set((tabs || []).map((t) => t.id));
        for (const tab of tabs || []) {
          const own = this.summarizeTabQueueItems(allQueueItems, openXTabIds, tab.id, tab.url);
          const ownScan = this.bulkScans.get(tab.id);
          chrome.tabs
            .sendMessage(tab.id, {
              type: 'QUEUE_PROGRESS_NOTIFY',
              payload: {
                taskKey: own.taskKey,
                remaining: own.remaining,
                downloading: own.downloading,
                completed: own.completed,
                failed: own.failed,
                total: own.total,
                otherRemaining: own.otherRemaining,
                otherTasks: own.otherTasks,
                globalRemaining,
                globalCompleted,
                globalFailed: q.failed || 0,
                globalTotal,
                scanActive: Boolean(ownScan?.active),
                scanPaused: Boolean(ownScan?.paused),
                isPaused: Boolean(snapshot.isPaused)
              }
            })
            .catch(() => {});
        }
      });
    }
  }

  notifyTabsMediaDownloaded(tweetId, mediaKey) {
    if (typeof chrome === 'undefined' || !chrome.tabs?.query) return;
    chrome.tabs.query({ url: ['https://x.com/*', 'https://twitter.com/*'] }, (tabs) => {
      for (const tab of tabs || []) {
        chrome.tabs
          .sendMessage(tab.id, {
            type: 'MEDIA_DOWNLOADED_NOTIFY',
            payload: { tweetId, mediaKey }
          })
          .catch(() => {});
      }
    });
  }
}
