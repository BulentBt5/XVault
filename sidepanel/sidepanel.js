import { formatCompactCount, applyThemeToDocument } from '../shared/settings.js';
import { resolveLanguage, t, applyI18nToDocument } from '../shared/i18n.js';
import { pickAndSaveFolder, requestSavedFolderPermission, openDirectFileInNewTab, buildCopyableFolderPath } from '../shared/fs-storage.js';

let activeLang = resolveLanguage('auto');
applyI18nToDocument(activeLang);
applyThemeToDocument('auto');

const elSubtitle = document.getElementById('sp-subtitle');
const elBulkBanner = document.getElementById('bulk-banner');
const elBulkTitle = document.getElementById('bulk-title');
const elBulkCounts = document.getElementById('bulk-counts');
const btnBulkPause = document.getElementById('btn-bulk-pause');
const btnBulkStop = document.getElementById('btn-bulk-stop');
const btnPauseResume = document.getElementById('btn-pause-resume');
const btnRetryFailed = document.getElementById('btn-retry-failed');
const btnClearDone = document.getElementById('btn-clear-done');
const btnDashboard = document.getElementById('btn-dashboard');
const btnQuickBackup = document.getElementById('btn-quick-backup');
const elList = document.getElementById('queue-list');
const elFooterStats = document.getElementById('footer-stats');
const elCntActive = document.getElementById('cnt-active');
const elCntCompleted = document.getElementById('cnt-completed');
const elCntFailed = document.getElementById('cnt-failed');

let currentState = null;
let activeFilter = 'active';

function sendMsg(type, payload = {}) {
  return new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage({ type, payload }, (res) => {
        if (chrome.runtime.lastError) {
          resolve({ ok: false, error: chrome.runtime.lastError.message });
          return;
        }
        resolve(res || { ok: false });
      });
    } catch (err) {
      resolve({ ok: false, error: err?.message || String(err) });
    }
  });
}

function showToast(msg, kind = 'info') {
  document.querySelectorAll('.ext-toast').forEach((el) => el.remove());
  const el = document.createElement('div');
  el.className = `ext-toast is-${kind}`;
  el.textContent = msg;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 3200);
}

function escapeHtml(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function statusBadge(status) {
  const map = {
    downloading: ['pill-running', t('statusDownloading', {}, activeLang)],
    pending: ['pill-idle', t('statusPending', {}, activeLang)],
    paused: ['pill-paused', t('statusPaused', {}, activeLang)],
    completed: ['pill-completed', t('statusCompleted', {}, activeLang)],
    failed: ['pill-failed', t('statusFailed', {}, activeLang)]
  };
  const [cls, text] = map[status] || ['pill-idle', status];
  return `<span class="pill ${cls}">${text}</span>`;
}

function mediaLabel(type) {
  if (type === 'video') return t('mediaVideo', {}, activeLang);
  if (type === 'animated_gif') return t('mediaGif', {}, activeLang);
  return t('mediaPhoto', {}, activeLang);
}

function renderThumb(url) {
  if (!url) return '<div class="q-thumb"></div>';
  return `<img class="q-thumb" src="${escapeHtml(url)}" alt="" />`;
}

document.addEventListener(
  'error',
  (e) => {
    if (e.target && e.target.tagName === 'IMG') {
      e.target.style.visibility = 'hidden';
    }
  },
  true
);

function render(state) {
  if (!state) return;
  currentState = state;
  activeLang = resolveLanguage(state.settings?.language || 'auto');
  applyI18nToDocument(activeLang);
  applyThemeToDocument(state.settings?.theme || 'auto');

  const stats = state.stats || {};
  const q = stats.queueStats || {};
  const remaining = (q.pending || 0) + (q.downloading || 0) + (q.paused || 0);

  elSubtitle.textContent = t('spTotalDownloaded', { n: formatCompactCount(stats.totalDownloaded || 0) }, activeLang);
  elSubtitle.title = String(stats.totalDownloaded || 0);
  elFooterStats.textContent = t(
    'spFooterStats',
    { q: formatCompactCount(remaining), f: formatCompactCount(q.failed || 0) },
    activeLang
  );

  if (elCntActive) elCntActive.textContent = formatCompactCount(remaining);
  if (elCntCompleted) elCntCompleted.textContent = formatCompactCount(q.completed || 0);
  if (elCntFailed) elCntFailed.textContent = formatCompactCount(q.failed || 0);

  // Direct Folder health banner
  const elSpFolderBanner = document.getElementById('sp-folder-banner');
  const elSpFolderText = document.getElementById('sp-folder-banner-text');
  const btnSpReauth = document.getElementById('btn-sp-reauth-folder');
  const dfStatus = state.directFolderState?.status;
  const hasFolderIssue =
    state.settings?.downloadMode === 'direct_folder' &&
    dfStatus &&
    dfStatus !== 'granted' &&
    dfStatus !== 'inactive';
  if (elSpFolderBanner) {
    elSpFolderBanner.style.display = hasFolderIssue ? 'flex' : 'none';
    if (hasFolderIssue) {
      const folderName = state.directFolderState?.folderName || state.settings?.directFolderName || 'XVault';
      if (dfStatus === 'needs_permission') {
        if (elSpFolderText) elSpFolderText.textContent = t('dfBannerNeedsPermDesc', { folder: folderName }, activeLang);
        if (btnSpReauth) btnSpReauth.style.display = 'inline-flex';
      } else if (dfStatus === 'missing_folder') {
        if (elSpFolderText) elSpFolderText.textContent = t('dfBannerMissingDesc', { folder: folderName }, activeLang);
        if (btnSpReauth) btnSpReauth.style.display = 'none';
      } else {
        if (elSpFolderText) elSpFolderText.textContent = t('dfBannerNotConfiguredDesc', {}, activeLang);
        if (btnSpReauth) btnSpReauth.style.display = 'none';
      }
    }
  }

  // Standard-mode extension conflict banner
  const elSpConflictBanner = document.getElementById('sp-conflict-banner');
  if (elSpConflictBanner) {
    const showConflict =
      state.settings?.downloadMode !== 'direct_folder' &&
      Boolean(state.filenameConflictState?.detected);
    elSpConflictBanner.style.display = showConflict ? 'flex' : 'none';
  }

  // Pause / Resume / Completed / Ready button states
  const isBusy = remaining > 0 || Boolean(state.bulkScanState?.active);
  const hasCompleted = (q.completed || 0) > 0;
  btnPauseResume.disabled = !isBusy;
  if (!isBusy) {
    if (hasCompleted) {
      btnPauseResume.className = 'btn btn-success btn-sm';
      btnPauseResume.innerHTML = `<span class="icon icon-check icon-sm"></span> <span>${t('statusCompleted', {}, activeLang)}</span>`;
    } else {
      btnPauseResume.className = 'btn btn-secondary btn-sm';
      btnPauseResume.innerHTML = `<span class="icon icon-check icon-sm"></span> <span>${t('statusReady', {}, activeLang)}</span>`;
    }
  } else if (state.isPaused) {
    btnPauseResume.className = 'btn btn-primary btn-sm';
    btnPauseResume.innerHTML = `<span class="icon icon-play icon-sm"></span> <span>${t('btnResume', {}, activeLang)}</span>`;
  } else {
    btnPauseResume.className = 'btn btn-warn btn-sm';
    btnPauseResume.innerHTML = `<span class="icon icon-pause icon-sm"></span> <span>${t('btnPause', {}, activeLang)}</span>`;
  }

  btnRetryFailed.disabled = (q.failed || 0) === 0;
  btnClearDone.disabled = (q.completed || 0) === 0;

  // Bulk scanner banner
  const bulk = state.bulkScanState || {};
  if (bulk.active) {
    elBulkBanner.classList.add('is-visible');
    elBulkTitle.textContent = bulk.paused
      ? `@${bulk.username} (${t('statusPaused', {}, activeLang)})`
      : `@${bulk.username} · ${t('statusScanning', {}, activeLang)}`;
    elBulkCounts.textContent = `${formatCompactCount(bulk.queuedCount)} · ${formatCompactCount(bulk.skippedCount)}`;
    btnBulkPause.innerHTML = bulk.paused
      ? `<span class="icon icon-play icon-sm"></span> ${t('btnResume', {}, activeLang)}`
      : `<span class="icon icon-pause icon-sm"></span> ${t('btnPause', {}, activeLang)}`;
  } else {
    elBulkBanner.classList.remove('is-visible');
  }

  // Queue list filtered by active tab
  const items = state.queueItems || [];
  let filtered = [];
  if (activeFilter === 'active') {
    filtered = items.filter((item) => ['downloading', 'pending', 'paused'].includes(item.status));
  } else if (activeFilter === 'completed') {
    filtered = items
      .filter((item) => item.status === 'completed')
      .slice()
      .sort((a, b) => (b.completedAt || 0) - (a.completedAt || 0));
  } else if (activeFilter === 'failed') {
    filtered = items.filter((item) => item.status === 'failed').slice().reverse();
  }

  if (filtered.length === 0) {
    const emptyMap = {
      active: [t('spEmptyQueuedTitle', {}, activeLang), t('spEmptyQueuedDesc', {}, activeLang)],
      completed: [t('spEmptyCompletedTitle', {}, activeLang), t('spEmptyCompletedDesc', {}, activeLang)],
      failed: [t('spEmptyFailedTitle', {}, activeLang), t('spEmptyFailedDesc', {}, activeLang)]
    };
    const [emptyTitle, emptyDesc] = emptyMap[activeFilter] || ['', ''];
    elList.innerHTML = `
      <div class="empty-state">
        <div class="empty-state-title">${emptyTitle}</div>
        <div>${emptyDesc}</div>
      </div>
    `;
    return;
  }

  elList.innerHTML = filtered
    .map(
      (item) => `
      <div class="q-item" data-key="${escapeHtml(item.mediaKey)}" data-dl-id="${item.downloadId ? escapeHtml(String(item.downloadId)) : ''}" data-filepath="${escapeHtml(item.filename || '')}">
        ${renderThumb(item.thumbnailUrl)}
        <div class="q-info">
          <div class="q-title">@${escapeHtml(item.username)} · ${mediaLabel(item.mediaType)}</div>
          <div class="q-sub">
            ${statusBadge(item.status)}
            <span>#${escapeHtml(item.tweetId.slice(-6))}</span>
          </div>
        </div>
        <div class="q-actions">
          ${
            item.status === 'completed' && item.downloadId
              ? `<button class="icon-btn" data-action="show-folder" title="${escapeHtml(t('spShowInFolder', {}, activeLang))}"><span class="icon icon-folder-open icon-sm"></span></button>`
              : item.status === 'completed' && item.filename
              ? `<button class="icon-btn" data-action="preview-file" title="${escapeHtml(t('tipPreviewLocalFile', {}, activeLang))}"><span class="icon icon-external-link icon-sm"></span></button>`
              : ''
          }
          ${
            item.status === 'completed' && item.filename
              ? `<button class="icon-btn" data-action="copy-path" title="${escapeHtml(t('tipCopyFilePath', {}, activeLang))}"><span class="icon icon-copy icon-sm"></span></button>`
              : ''
          }
          ${
            item.status === 'failed'
              ? `<button class="icon-btn" data-action="retry" title="${escapeHtml(t('spRetry', {}, activeLang))}"><span class="icon icon-refresh-cw icon-sm"></span></button>`
              : ''
          }
          <button class="icon-btn is-danger" data-action="cancel" title="${escapeHtml(t('spRemove', {}, activeLang))}"><span class="icon icon-x icon-sm"></span></button>
        </div>
      </div>
    `
    )
    .join('');
}

elList.addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-action]');
  if (!btn) return;
  const row = btn.closest('.q-item');
  const mediaKey = row?.dataset.key;
  if (!mediaKey) return;

  const action = btn.dataset.action;
  if (action === 'show-folder') {
    const dlId = Number(row?.dataset.dlId);
    if (dlId && chrome.downloads?.show) {
      chrome.downloads.show(dlId);
    } else {
      showToast(t('openFolderErr', {}, activeLang), 'warn');
    }
  } else if (action === 'preview-file') {
    const filepath = row?.dataset.filepath;
    if (!filepath) return;
    const res = await openDirectFileInNewTab(filepath, {
      configuredDownloadFolder: currentState?.settings?.downloadFolder || 'XVault'
    });
    if (!res.ok) showToast(t('toastFileNotFound', {}, activeLang), 'error');
  } else if (action === 'copy-path') {
    const filepath = row?.dataset.filepath;
    if (!filepath) return;
    try {
      await navigator.clipboard.writeText(buildCopyableFolderPath(filepath));
      showToast(t('toastPathCopied', {}, activeLang), 'success');
    } catch {
      // ignore
    }
  } else if (action === 'retry') {
    await sendMsg('RETRY_ITEM', { mediaKey });
  } else if (action === 'cancel') {
    await sendMsg('CANCEL_ITEM', { mediaKey });
  }
});

document.querySelectorAll('.sp-tab').forEach((tab) => {
  tab.addEventListener('click', () => {
    document.querySelectorAll('.sp-tab').forEach((t) => t.classList.remove('is-active'));
    tab.classList.add('is-active');
    activeFilter = tab.dataset.filter;
    render(currentState);
  });
});

btnPauseResume.addEventListener('click', async () => {
  if (!currentState) return;
  await sendMsg(currentState.isPaused ? 'RESUME_QUEUE' : 'PAUSE_QUEUE');
});

btnRetryFailed.addEventListener('click', () => sendMsg('RETRY_ALL_FAILED'));
btnClearDone.addEventListener('click', () => sendMsg('CLEAR_COMPLETED'));
btnDashboard.addEventListener('click', () => sendMsg('OPEN_DASHBOARD'));
btnQuickBackup?.addEventListener('click', async () => {
  const res = await sendMsg('EXPORT_BACKUP', {
    includeQueue: true,
    includeSettings: true,
    saveToFolder: true
  });
  if (!res.ok) {
    showToast(t('backupCreateErr', {}, activeLang), 'error');
    return;
  }
  showToast(t('backupDownloadedToast', { n: res.data?.backup?.stats?.downloadedCount || 0 }, activeLang), 'success');
});

btnBulkPause.addEventListener('click', () => {
  const paused = currentState?.bulkScanState?.paused;
  sendMsg('CONTROL_BULK_SCAN', { action: paused ? 'resume' : 'pause' });
});
btnBulkStop.addEventListener('click', () => {
  sendMsg('CONTROL_BULK_SCAN', { action: 'stop' });
});

document.getElementById('btn-sp-reauth-folder')?.addEventListener('click', async () => {
  const res = await requestSavedFolderPermission();
  if (res.ok) {
    await sendMsg('DIRECT_FOLDER_UPDATED', {
      downloadMode: 'direct_folder',
      directFolderName: res.folderName || '',
      autoResume: true
    });
    showToast(t('dfToastReauthed', { folder: res.folderName || 'XVault' }, activeLang), 'success');
  } else if (res.status === 'missing_folder') {
    await sendMsg('CHECK_DIRECT_FOLDER', { notify: false });
    showToast(t('dfToastMissing', {}, activeLang), 'error');
  } else {
    showToast(t('dfToastDenied', {}, activeLang), 'error');
  }
});

document.getElementById('btn-sp-pick-folder')?.addEventListener('click', async () => {
  const res = await pickAndSaveFolder();
  if (res.aborted) return;
  if (!res.ok) {
    showToast(t('dfToastDenied', {}, activeLang), 'error');
    return;
  }
  await sendMsg('DIRECT_FOLDER_UPDATED', {
    downloadMode: 'direct_folder',
    directFolderName: res.folderName || '',
    autoResume: true
  });
  showToast(t('dfToastConnected', { folder: res.folderName || 'XVault' }, activeLang), 'success');
});

document.getElementById('btn-sp-enable-direct')?.addEventListener('click', async () => {
  const res = await pickAndSaveFolder();
  if (res.aborted) return;
  if (!res.ok) {
    showToast(t('dfToastDenied', {}, activeLang), 'error');
    return;
  }
  await sendMsg('DIRECT_FOLDER_UPDATED', {
    downloadMode: 'direct_folder',
    directFolderName: res.folderName || '',
    autoResume: true
  });
  showToast(t('dfToastConnected', { folder: res.folderName || 'XVault' }, activeLang), 'success');
});

document.getElementById('btn-sp-dismiss-conflict')?.addEventListener('click', () => {
  sendMsg('DISMISS_CONFLICT_HINT');
});

chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type === 'STATE_UPDATED') render(msg.payload);
});

sendMsg('GET_STATE').then((res) => {
  if (res.ok) render(res.data);
});
