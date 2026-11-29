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
  getQueueItem,
  putQueueItem,
  deleteQueueItem,
  clearQueueItems,
  upsertProfileCheckpoint,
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
    this.bulkScanState = {
      active: false,
      paused: false,
      tabId: null,
      username: null,
      mode: 'all', // 'all' | 'new_only'
      scannedCount: 0,
      queuedCount: 0,
      skippedCount: 0
    };
    this.initialized = false;
  }

  async init() {
    if (this.initialized) return;
    this.initialized = true;

    // Recover any items that were 'downloading' before service worker/browser restart
    const items = await getAllQueueItems();
    let hasPausedOrPending = false;
    for (const item of items) {
      if (item.status === 'downloading') {
        item.status = 'paused';
        item.downloadId = null;
        await putQueueItem(item);
        hasPausedOrPending = true;
      } else if (item.status === 'paused') {
        hasPausedOrPending = true;
      }
    }

    // Restore persisted pause flag, keeping it strictly in sync with actual paused items
    const hasPending = items.some((i) => i.status === 'pending');
    if (!hasPausedOrPending && !hasPending) {
      await this.setPausedFlag(false);
    } else if (hasPausedOrPending && !hasPending) {
      // Only paused items remain (e.g. after extension reload/restart mid-download) -> must show Resume!
      await this.setPausedFlag(true);
    } else if (typeof chrome !== 'undefined' && chrome.storage?.local) {
      const stored = await chrome.storage.local.get('xvault_queue_paused');
      if (typeof stored.xvault_queue_paused === 'boolean') {
        this.isPaused = stored.xvault_queue_paused;
      } else if (hasPausedOrPending) {
        this.isPaused = true;
      }
    }

    await this.checkDirectFolderHealth({ notify: false });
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
      this.filenameConflictState = { detected: false, expectedPath: null, actualPath: null, detectedAt: 0 };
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
      iconUrl: chrome.runtime.getURL('assets/icons/icon128.png'),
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
    this.notifyDirectFolderIssue(status, this.directFolderState.folderName, cfg);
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
   */
  async enqueueItems(items, { forceRedownload = false, autoStart = true } = {}) {
    await this.init();
    // If paused flag was stale while no items were actually paused, clear it so new downloads start immediately
    await this.resetPauseIfQueueEmpty();
    const settings = await getSettings();
    let added = 0;
    let skipped = 0;
    let filteredOut = 0;

    for (const raw of items) {
      if (!raw || !raw.mediaKey || !raw.url) continue;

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
        pageLang: raw.pageLang || null,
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

    if (added > 0 && autoStart && !this.isPaused) {
      this.processQueue();
    }

    this.scheduleBroadcast();
    return { added, skipped, filteredOut };
  }

  /**
   * Process pending items respecting concurrency and delay settings.
   */
  async processQueue() {
    if (this.isProcessing || this.isPaused) return;
    this.isProcessing = true;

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

      item.downloadId = downloadId;
      this.activeDownloads.set(downloadId, item.mediaKey);
      await putQueueItem(item);
    } catch (err) {
      const isTr = resolveLanguage(settings.language) === 'tr';
      item.status = 'failed';
      item.error = err?.message || (isTr ? 'İndirme hatası' : 'Download error');
      item.downloadId = null;
      this.sessionStats.sessionFailed++;
      await putQueueItem(item);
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

  async checkStandardModePathConflict(downloadId, item) {
    try {
      if (typeof chrome === 'undefined' || !chrome.downloads?.search || !item?.filename) return;
      const settings = await getSettings();
      if (settings.downloadMode === 'direct_folder') return;
      const [dlInfo] = await chrome.downloads.search({ id: downloadId });
      if (!dlInfo?.filename) return;

      if (isDownloadPathMismatched(item.filename, dlInfo.filename)) {
        this.filenameConflictState = {
          detected: true,
          expectedPath: item.filename,
          actualPath: dlInfo.filename,
          detectedAt: Date.now()
        };
        if (!this.conflictNotifiedSession && chrome.notifications?.create) {
          this.conflictNotifiedSession = true;
          const isTr = resolveLanguage(settings.language) === 'tr';
          chrome.notifications.create(`xvault_conflict_hint_${Date.now()}`, {
            type: 'basic',
            iconUrl: chrome.runtime.getURL('assets/icons/icon128.png'),
            title: isTr ? 'XVault — Klasör Çakışması Algılandı' : 'XVault — Folder Conflict Detected',
            message: isTr
              ? 'Başka bir eklenti XVault klasör yolunu ezdi. Çakışmasız indirme için "Doğrudan Klasöre Yaz" modunu açmak üzere tıklayın.'
              : 'Another extension overrode XVault\'s folder path. Click to enable "Direct Folder Write" mode for conflict-free downloads.',
            priority: 2
          });
        }
      }
    } catch {
      // ignore inspection error
    }
  }

  dismissFilenameConflictHint() {
    this.filenameConflictState = { detected: false, expectedPath: null, actualPath: null, detectedAt: 0 };
  }

  /**
   * Handle chrome.downloads.onChanged events
   */
  async handleDownloadDelta(delta) {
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

      if (reason === 'USER_CANCELED') {
        await deleteQueueItem(mediaKey);
      } else {
        const cfg = await getSettings();
        const isTr = resolveLanguage(cfg.language) === 'tr';
        item.status = 'failed';
        item.error = isTr ? `İndirme kesildi (${reason})` : `Download interrupted (${reason})`;
        item.downloadId = null;
        this.sessionStats.sessionFailed++;
        await putQueueItem(item);
      }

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

      // 1. Desktop Notification when a multi-item or bulk batch finishes
      let batchJustFinished = false;
      if (remaining === 0 && !this.bulkScanState.active && this.batchDownloadedCount > 0) {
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
            iconUrl: chrome.runtime.getURL('assets/icons/icon128.png'),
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
              iconUrl: chrome.runtime.getURL('assets/icons/icon128.png'),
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

  /**
   * Pause all active & pending downloads
   */
  async pauseQueue() {
    await this.init();
    await this.setPausedFlag(true);

    // Pause active Chrome downloads
    for (const [downloadId, mediaKey] of this.activeDownloads.entries()) {
      try {
        await chrome.downloads.pause(downloadId);
      } catch {
        // Download may already have finished or not support pause
      }
      const item = await getQueueItem(mediaKey);
      if (item && item.status === 'downloading') {
        item.status = 'paused';
        await putQueueItem(item);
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
      const item = await getQueueItem(mediaKey);
      if (item && item.status === 'downloading') {
        item.status = 'paused';
        await putQueueItem(item);
      }
    }

    // Mark pending items as paused visually
    const all = await getAllQueueItems();
    for (const item of all) {
      if (item.status === 'pending') {
        item.status = 'paused';
        await putQueueItem(item);
      }
    }

    // Also pause bulk scanner if active
    if (this.bulkScanState.active && !this.bulkScanState.paused && this.bulkScanState.tabId) {
      this.bulkScanState.paused = true;
      chrome.tabs.sendMessage(this.bulkScanState.tabId, { type: 'BULK_SCAN_PAUSE' }).catch(() => {});
    }

    this.updateKeepAliveAlarm();
    await this.broadcastState();
  }

  /**
   * Resume paused downloads and restart queue processing
   */
  async resumeQueue() {
    await this.init();
    await this.setPausedFlag(false);

    // Resume any paused Chrome downloads still tracked in memory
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
          continue;
        }
      } catch {
        // Fallback: re-queue if Chrome lost the download handle
      }
      this.activeDownloads.delete(downloadId);
      item.status = 'pending';
      item.downloadId = null;
      await putQueueItem(item);
    }

    // Convert all paused items back to pending
    const all = await getAllQueueItems();
    for (const item of all) {
      if (item.status === 'paused') {
        item.status = 'pending';
        item.downloadId = null;
        await putQueueItem(item);
      }
    }

    // Resume bulk scanner if it was paused
    if (this.bulkScanState.active && this.bulkScanState.paused && this.bulkScanState.tabId) {
      this.bulkScanState.paused = false;
      chrome.tabs.sendMessage(this.bulkScanState.tabId, { type: 'BULK_SCAN_RESUME' }).catch(() => {});
    }

    await this.broadcastState();
    this.processQueue();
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
    if (item?.downloadId && this.activeDownloads.has(item.downloadId)) {
      try {
        await chrome.downloads.cancel(item.downloadId);
      } catch {
        // ignore
      }
      this.activeDownloads.delete(item.downloadId);
    }
    await deleteQueueItem(mediaKey);
    await this.resetPauseIfQueueEmpty();
    await this.broadcastState();
  }

  async clearCompleted() {
    const removed = await clearQueueItems(['completed']);
    await this.resetPauseIfQueueEmpty();
    await this.broadcastState();
    return removed;
  }

  async clearAllQueue() {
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
    for (const downloadId of Array.from(this.activeDownloads.keys())) {
      try {
        await chrome.downloads.cancel(downloadId);
      } catch {
        // ignore
      }
    }
    this.activeDownloads.clear();
    await clearQueueItems();
    await this.setPausedFlag(false);
    await this.broadcastState();
  }

  updateBulkScanState(patch) {
    this.bulkScanState = { ...this.bulkScanState, ...patch };
    this.scheduleBroadcast();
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
    if (!this.isPaused && (this.getActiveCount() > 0 || this.bulkScanState.active)) {
      chrome.alarms.create('xvault_keepalive', { periodInMinutes: 0.4 });
    } else {
      chrome.alarms.clear('xvault_keepalive');
    }
  }

  async getSnapshot() {
    const [
      stats,
      settings,
      downloadingSlice,
      pendingSlice,
      pausedSlice,
      completedSlice,
      failedSlice,
      updateInfo,
      whatsNew
    ] = await Promise.all([
      getDatabaseStats(),
      getSettings(),
      getQueueSliceByStatus('downloading', 20, false),
      getQueueSliceByStatus('pending', 120, false),
      getQueueSliceByStatus('paused', 60, false),
      getQueueSliceByStatus('completed', 100, true),
      getQueueSliceByStatus('failed', 100, true),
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
    const qStats = stats.queueStats || {};
    const onlyPausedRemain =
      (qStats.paused || 0) > 0 && (qStats.pending || 0) === 0 && (qStats.downloading || 0) === 0;
    if (onlyPausedRemain && !this.isPaused) {
      this.isPaused = true;
    }

    const supportReminder = await getSupportReminderInfo(stats.totalDownloaded || 0);

    return {
      isPaused: this.isPaused,
      activeCount: this.getActiveCount(),
      directFolderState: { ...this.directFolderState },
      pausedForFolderIssue: this.pausedForFolderIssue,
      filenameConflictState: { ...this.filenameConflictState },
      sessionStats: { ...this.sessionStats },
      bulkScanState: { ...this.bulkScanState },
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
      queueItems: [...activeSlice, ...completedSlice.reverse(), ...failedSlice.reverse()]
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

    // Push lightweight queue status to open X/Twitter tabs for the floating HUD status indicator & progress bar
    if (typeof chrome !== 'undefined' && chrome.tabs?.query) {
      const q = snapshot.stats?.queueStats || {};
      const remaining = (q.pending || 0) + (q.downloading || 0) + (q.paused || 0);
      const completed = q.completed || 0;
      const total = remaining + completed + (q.failed || 0);
      chrome.tabs.query({ url: ['https://x.com/*', 'https://twitter.com/*'] }, (tabs) => {
        for (const tab of tabs || []) {
          chrome.tabs
            .sendMessage(tab.id, {
              type: 'QUEUE_PROGRESS_NOTIFY',
              payload: {
                remaining,
                downloading: q.downloading || 0,
                completed,
                total,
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
