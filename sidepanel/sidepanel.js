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
const btnSpPrimary = document.getElementById('btn-sp-primary');
const btnSpSecondary = document.getElementById('btn-sp-secondary');
const elSpConfirmModal = document.getElementById('sp-confirm-modal');
const btnDashboard = document.getElementById('btn-dashboard');
const btnQuickBackup = document.getElementById('btn-quick-backup');
const elList = document.getElementById('queue-list');
const elTaskGroups = document.getElementById('sp-task-groups');
const elFooterStats = document.getElementById('footer-stats');
const elCntActive = document.getElementById('cnt-active');
const elCntCompleted = document.getElementById('cnt-completed');
const elCntFailed = document.getElementById('cnt-failed');

let currentState = null;
let activeFilter = 'active';
let selectedTaskKey = 'all';
let pendingTaskCancel = null; // { taskKey, label, count } when canceling a single task
let tabInitialized = false;
let prevIsBusy = false;
let prevRemainingCount = 0;
let prevCompletedCount = 0;
let prevFailedCount = 0;

function setActiveTab(nextFilter) {
  activeFilter = nextFilter;
  document.querySelectorAll('.sp-tab').forEach((tabEl) => {
    tabEl.classList.toggle('is-active', tabEl.dataset.filter === nextFilter);
  });
}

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

function formatShortSavedPath(rawPath) {
  if (!rawPath) return '';
  const norm = String(rawPath).replace(/\\/g, '/').replace(/^\/+/, '');
  // Strip OS user prefix up to Downloads / İndirilenler if absolute
  const dlIdx = norm.toLowerCase().lastIndexOf('/downloads/');
  if (dlIdx >= 0) return norm.slice(dlIdx + 1);
  const parts = norm.split('/').filter(Boolean);
  if (parts.length <= 3) return parts.join('/');
  return `${parts[parts.length - 3]}/${parts[parts.length - 2]}/${parts[parts.length - 1]}`;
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

function getItemTaskKey(item) {
  if (!item) return 'unknown';
  if (item.taskKey) return String(item.taskKey).toLowerCase();
  if (item.collectionType === 'bookmarks') return 'bookmarks';
  if (item.collectionType === 'likes') return 'likes';
  const target =
    item.collectionType === 'own_posts' && item.collectionOwner
      ? item.collectionOwner
      : item.username || 'unknown';
  return `profile:${String(target).toLowerCase()}`;
}

function getTaskDisplayLabel(taskKey, fallbackUser = '') {
  if (taskKey === 'bookmarks') return t('spTaskBookmarks', {}, activeLang);
  if (taskKey === 'likes') return t('spTaskLikes', {}, activeLang);
  if (taskKey && taskKey.startsWith('profile:')) return `@${taskKey.slice('profile:'.length)}`;
  return fallbackUser ? `@${fallbackUser}` : taskKey;
}

function getCollectionTagHtml(item) {
  if (!item?.collectionType) return '';
  if (item.collectionType === 'bookmarks') {
    return `<span class="q-src-tag">${escapeHtml(t('spTaskBookmarks', {}, activeLang))}</span>`;
  }
  if (item.collectionType === 'likes') {
    return `<span class="q-src-tag">${escapeHtml(t('spTaskLikes', {}, activeLang))}</span>`;
  }
  if (item.collectionType === 'own_posts') {
    return `<span class="q-src-tag">${escapeHtml(t('spTaskOwnPosts', {}, activeLang))}</span>`;
  }
  return '';
}

function getBulkBannerTargetLabel(bulk) {
  if (!bulk) return '';
  if (bulk.taskKey === 'bookmarks' || bulk.username === 'bookmarks') {
    return t('spTaskBookmarks', {}, activeLang);
  }
  if (bulk.taskKey === 'likes') {
    return t('spTaskLikes', {}, activeLang);
  }
  return `@${bulk.username || ''}`;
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
  const elSpConflictActual = document.getElementById('sp-conflict-actual');
  const showConflict =
    state.settings?.downloadMode !== 'direct_folder' &&
    Boolean(state.filenameConflictState?.detected);
  if (elSpConflictBanner) {
    elSpConflictBanner.style.display = showConflict ? 'flex' : 'none';
    if (elSpConflictActual) {
      const shortActual = formatShortSavedPath(state.filenameConflictState?.actualPath);
      if (showConflict && shortActual) {
        elSpConflictActual.style.display = 'block';
        elSpConflictActual.textContent = t('dfConflictActualPath', { path: shortActual }, activeLang);
      } else {
        elSpConflictActual.style.display = 'none';
      }
    }
  }

  // First-install Permanent Folder recommendation banner (shown until Direct Folder is configured or dismissed)
  const elSpSetupBanner = document.getElementById('sp-setup-banner');
  if (elSpSetupBanner) {
    const showSetup =
      state.settings?.downloadMode !== 'direct_folder' &&
      !state.settings?.directFolderName &&
      !state.settings?.setupBannerDismissed &&
      !showConflict &&
      !hasFolderIssue;
    elSpSetupBanner.style.display = showSetup ? 'flex' : 'none';
  }

  const isBusy = remaining > 0 || Boolean(state.bulkScanState?.active);
  const completedCount = q.completed || 0;
  const failedCount = q.failed || 0;
  const bulk = state.bulkScanState || {};
  const isEffectivelyPaused = Boolean(state.isPaused || (bulk.active && bulk.paused));

  // Compact read-only bulk scanner status strip (controlled by the single primary/secondary button row below)
  if (bulk.active) {
    const bulkTargetLabel = getBulkBannerTargetLabel(bulk);
    const stripStatusKey = state.isPaused
      ? 'statusPaused'
      : bulk.paused
      ? 'statusScanPaused'
      : 'statusScanning';
    elBulkBanner.classList.add('is-visible');
    elBulkBanner.classList.toggle('is-paused', isEffectivelyPaused);
    elBulkTitle.textContent = `${bulkTargetLabel} · ${t(stripStatusKey, {}, activeLang)}`;
    elBulkCounts.textContent = t(
      'spScanStripCounts',
      {
        s: formatCompactCount(bulk.scannedCount || 0),
        q: formatCompactCount(remaining)
      },
      activeLang
    );
  } else {
    elBulkBanner.classList.remove('is-visible', 'is-paused');
  }

  // Smart tab state machine: keep each tab strictly pure while auto-switching on start/finish transitions
  if (!tabInitialized) {
    tabInitialized = true;
    if (isBusy) {
      setActiveTab('active');
    } else if (failedCount > 0) {
      setActiveTab('failed');
    } else if (completedCount > 0) {
      setActiveTab('completed');
    } else {
      setActiveTab('active');
    }
  } else if (!prevIsBusy && isBusy) {
    // New download or bulk scan started -> focus Queued tab
    setActiveTab('active');
  } else if (((prevIsBusy && !isBusy) || (prevRemainingCount > 0 && remaining === 0 && !bulk.active)) && activeFilter === 'active') {
    // Active work drained -> transition cleanly to Failed (if new failure) or Completed
    if (failedCount > prevFailedCount && completedCount <= prevCompletedCount) {
      setActiveTab('failed');
    } else if (completedCount > 0) {
      setActiveTab('completed');
    } else if (failedCount > 0) {
      setActiveTab('failed');
    }
  } else if (!isBusy && activeFilter === 'active') {
    // Handle ultra-fast single downloads (<250ms) that started & completed within one broadcast tick
    if (failedCount > prevFailedCount) {
      setActiveTab('failed');
    } else if (completedCount > prevCompletedCount) {
      setActiveTab('completed');
    }
  }
  prevIsBusy = isBusy;
  prevRemainingCount = remaining;
  prevCompletedCount = completedCount;
  prevFailedCount = failedCount;

  // Render context-aware top action buttons strictly matched to activeFilter & on-page HUD card
  renderTabActionControls({
    isBusy,
    isEffectivelyPaused,
    scanActive: Boolean(bulk.active),
    remaining,
    completedCount,
    failedCount
  });

  // Queue list strictly filtered by active tab (never mix completed items into Queued!)
  const items = state.queueItems || [];
  const activeItems = items.filter((item) => ['downloading', 'pending', 'paused'].includes(item.status));

  // Build exact per-task breakdown when multiple tasks exist in Queued tab (e.g. Profile + Bookmarks)
  const taskMap = new Map();
  if (Array.isArray(state.activeTaskGroups) && state.activeTaskGroups.length > 0) {
    for (const g of state.activeTaskGroups) {
      if (!g || !g.taskKey || !g.count) continue;
      taskMap.set(g.taskKey, {
        taskKey: g.taskKey,
        label: getTaskDisplayLabel(g.taskKey, g.username),
        count: g.count
      });
    }
  } else {
    for (const item of activeItems) {
      const tk = getItemTaskKey(item);
      let grp = taskMap.get(tk);
      if (!grp) {
        grp = { taskKey: tk, label: getTaskDisplayLabel(tk, item.username), count: 0 };
        taskMap.set(tk, grp);
      }
      grp.count++;
    }
  }
  const taskGroups = Array.from(taskMap.values());
  if (selectedTaskKey !== 'all' && !taskMap.has(selectedTaskKey)) {
    selectedTaskKey = 'all';
  }
  if (elTaskGroups) {
    if (activeFilter === 'active' && taskGroups.length >= 2) {
      elTaskGroups.classList.add('is-visible');
      const allChip = `<button type="button" class="sp-task-chip ${selectedTaskKey === 'all' ? 'is-active' : ''}" data-task-select="all">${escapeHtml(t('spTaskAll', { n: formatCompactCount(remaining) }, activeLang))}</button>`;
      const groupChips = taskGroups
        .map(
          (g) => `
          <div class="sp-task-chip ${selectedTaskKey === g.taskKey ? 'is-active' : ''}" data-task-select="${escapeHtml(g.taskKey)}">
            <span>${escapeHtml(g.label)} (${formatCompactCount(g.count)})</span>
            <button type="button" class="sp-task-chip-del" data-task-cancel="${escapeHtml(g.taskKey)}" data-task-label="${escapeHtml(g.label)}" data-task-count="${g.count}" title="${escapeHtml(t('spCancelTaskTip', { n: formatCompactCount(g.count) }, activeLang))}">×</button>
          </div>`
        )
        .join('');
      elTaskGroups.innerHTML = allChip + groupChips;
    } else {
      elTaskGroups.classList.remove('is-visible');
      elTaskGroups.innerHTML = '';
    }
  }

  let filtered = [];
  if (activeFilter === 'active') {
    filtered =
      selectedTaskKey === 'all'
        ? activeItems
        : activeItems.filter((item) => getItemTaskKey(item) === selectedTaskKey);
  } else if (activeFilter === 'completed') {
    filtered = items
      .filter((item) => item.status === 'completed')
      .slice()
      .sort((a, b) => (b.completedAt || 0) - (a.completedAt || 0));
  } else if (activeFilter === 'failed') {
    filtered = items
      .filter((item) => item.status === 'failed')
      .slice()
      .sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0));
  }

  if (filtered.length === 0) {
    const emptyMap = {
      active: [t('spEmptyQueuedTitle', {}, activeLang), t('spEmptyQueuedDesc', {}, activeLang)],
      completed: [t('spEmptyCompletedTitle', {}, activeLang), t('spEmptyCompletedDesc', {}, activeLang)],
      failed: [t('spEmptyFailedTitle', {}, activeLang), t('spEmptyFailedDesc', {}, activeLang)]
    };
    const [emptyTitle, emptyDesc] = emptyMap[activeFilter] || ['', ''];
    let jumpBtnHtml = '';
    if (activeFilter === 'active' && failedCount > 0) {
      jumpBtnHtml = `<button type="button" class="btn btn-secondary btn-sm" data-jump-tab="failed" style="margin-top:10px;">${escapeHtml(t('spGotoFailedBtn', { n: formatCompactCount(failedCount) }, activeLang))}</button>`;
    } else if (activeFilter === 'active' && completedCount > 0) {
      jumpBtnHtml = `<button type="button" class="btn btn-secondary btn-sm" data-jump-tab="completed" style="margin-top:10px;">${escapeHtml(t('spGotoCompletedBtn', { n: formatCompactCount(completedCount) }, activeLang))}</button>`;
    }
    elList.innerHTML = `
      <div class="empty-state">
        <div class="empty-state-title">${emptyTitle}</div>
        <div>${emptyDesc}</div>
        ${jumpBtnHtml}
      </div>
    `;
    return;
  }

  elList.innerHTML = filtered
    .map((item) => {
        const shortSaved = item.status === 'completed' ? formatShortSavedPath(item.actualSavedPath || item.filename) : '';
        return `
      <div class="q-item" data-key="${escapeHtml(item.mediaKey)}" data-dl-id="${item.downloadId ? escapeHtml(String(item.downloadId)) : ''}" data-filepath="${escapeHtml(item.actualSavedPath || item.filename || '')}">
        ${renderThumb(item.thumbnailUrl)}
        <div class="q-info">
          <div class="q-title">@${escapeHtml(item.username)} · ${mediaLabel(item.mediaType)}</div>
          <div class="q-sub">
            ${statusBadge(item.status)}
            ${getCollectionTagHtml(item)}
            <span class="q-id">#${escapeHtml(item.tweetId.slice(-6))}</span>
          </div>
          ${
            item.status === 'failed' && item.error
              ? `<div style="font-size:10.5px; color:#f87171; margin-top:3px; line-height:1.3; word-break:break-word;">${escapeHtml(item.error)}</div>`
              : ''
          }
          ${
            item.status === 'completed' && item.pathOverridden
              ? `<div style="font-size:10px; color:#fbbf24; margin-top:3px; font-weight:600;">⚠ ${escapeHtml(t('spPathOverriddenTag', {}, activeLang))}</div>`
              : ''
          }
          ${
            shortSaved
              ? `<div style="font-size:10px; color:var(--text-muted); margin-top:2px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;" title="${escapeHtml(item.actualSavedPath || item.filename || '')}">${escapeHtml(shortSaved)}</div>`
              : ''
          }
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
    `;
      })
      .join('');
}

elList.addEventListener('click', async (e) => {
  const jumpBtn = e.target.closest('button[data-jump-tab]');
  if (jumpBtn) {
    setActiveTab(jumpBtn.dataset.jumpTab);
    render(currentState);
    return;
  }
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

function renderTabActionControls({ isBusy, isEffectivelyPaused, scanActive, completedCount, failedCount }) {
  if (!btnSpPrimary || !btnSpSecondary) return;
  const resumeTipKey = scanActive ? 'tipResumeScan' : 'tipResumeDownloads';
  const pauseTipKey = scanActive ? 'tipPauseScan' : 'tipPauseDownloads';

  if (activeFilter === 'failed') {
    // Failed tab: [ Retry All ] + [ Clear Failed ]
    btnSpPrimary.disabled = failedCount === 0;
    btnSpPrimary.dataset.role = 'retry-failed';
    btnSpPrimary.className = `btn ${failedCount > 0 ? 'btn-primary' : 'btn-secondary'} btn-sm`;
    btnSpPrimary.title = t('tipRetryFailed', {}, activeLang);
    btnSpPrimary.innerHTML = `<span class="icon icon-refresh-cw icon-sm"></span> <span>${t('btnRetryAll', {}, activeLang)}</span>`;

    btnSpSecondary.disabled = failedCount === 0;
    btnSpSecondary.removeAttribute('aria-disabled');
    btnSpSecondary.dataset.role = 'clear-failed';
    btnSpSecondary.className = 'btn btn-secondary btn-sm';
    btnSpSecondary.title = t('tipClearFailed', {}, activeLang);
    btnSpSecondary.innerHTML = `<span class="icon icon-trash-2 icon-sm"></span> <span>${t('btnClear', {}, activeLang)}</span>`;
    return;
  }

  if (activeFilter === 'completed') {
    // Completed tab: [ Pause/Resume (if busy) or Completed/Ready ] + [ Clear Completed ]
    btnSpPrimary.dataset.role = 'toggle-pause';
    btnSpPrimary.disabled = !isBusy;
    if (!isBusy) {
      if (completedCount > 0) {
        btnSpPrimary.className = 'btn btn-success btn-sm';
        btnSpPrimary.title = '';
        btnSpPrimary.innerHTML = `<span class="icon icon-check icon-sm"></span> <span>${t('statusCompleted', {}, activeLang)}</span>`;
      } else {
        btnSpPrimary.className = 'btn btn-secondary btn-sm';
        btnSpPrimary.title = '';
        btnSpPrimary.innerHTML = `<span class="icon icon-check icon-sm"></span> <span>${t('statusReady', {}, activeLang)}</span>`;
      }
    } else if (isEffectivelyPaused) {
      btnSpPrimary.className = 'btn btn-primary btn-sm';
      btnSpPrimary.title = t(resumeTipKey, {}, activeLang);
      btnSpPrimary.innerHTML = `<span class="icon icon-download icon-sm is-resume-anim"></span> <span>${t('btnResume', {}, activeLang)}</span>`;
    } else {
      btnSpPrimary.className = 'btn btn-warn btn-sm';
      btnSpPrimary.title = t(pauseTipKey, {}, activeLang);
      btnSpPrimary.innerHTML = `<span class="icon icon-pause icon-sm"></span> <span>${t('btnPause', {}, activeLang)}</span>`;
    }

    btnSpSecondary.disabled = completedCount === 0;
    btnSpSecondary.removeAttribute('aria-disabled');
    btnSpSecondary.dataset.role = 'clear-completed';
    btnSpSecondary.className = 'btn btn-secondary btn-sm';
    btnSpSecondary.title = t('tipClearDone', {}, activeLang);
    btnSpSecondary.innerHTML = `<span class="icon icon-trash-2 icon-sm"></span> <span>${t('btnClear', {}, activeLang)}</span>`;
    return;
  }

  // Queued ('active') tab: [ Pause / Resume ] + [ Cancel (locked until paused, asks confirmation) ] — 100% matched with HUD Card!
  btnSpPrimary.dataset.role = 'toggle-pause';
  btnSpPrimary.disabled = !isBusy;
  if (!isBusy) {
    btnSpPrimary.title = '';
    if (completedCount > 0) {
      btnSpPrimary.className = 'btn btn-success btn-sm';
      btnSpPrimary.innerHTML = `<span class="icon icon-check icon-sm"></span> <span>${t('statusCompleted', {}, activeLang)}</span>`;
    } else {
      btnSpPrimary.className = 'btn btn-secondary btn-sm';
      btnSpPrimary.innerHTML = `<span class="icon icon-check icon-sm"></span> <span>${t('statusReady', {}, activeLang)}</span>`;
    }
  } else if (isEffectivelyPaused) {
    btnSpPrimary.className = 'btn btn-primary btn-sm';
    btnSpPrimary.title = t('tipResumeDownloads', {}, activeLang);
    btnSpPrimary.innerHTML = `<span class="icon icon-download icon-sm is-resume-anim"></span> <span>${t('btnResume', {}, activeLang)}</span>`;
  } else {
    btnSpPrimary.className = 'btn btn-warn btn-sm';
    btnSpPrimary.title = t('tipPauseDownloads', {}, activeLang);
    btnSpPrimary.innerHTML = `<span class="icon icon-pause icon-sm"></span> <span>${t('btnPause', {}, activeLang)}</span>`;
  }

  btnSpSecondary.dataset.role = 'cancel-queue';
  if (!isBusy) {
    btnSpSecondary.disabled = true;
    btnSpSecondary.removeAttribute('aria-disabled');
    btnSpSecondary.className = 'btn btn-secondary btn-sm';
    btnSpSecondary.title = t('tipCancelIdle', {}, activeLang);
  } else if (isEffectivelyPaused) {
    btnSpSecondary.disabled = false;
    btnSpSecondary.setAttribute('aria-disabled', 'false');
    btnSpSecondary.className = 'btn btn-danger btn-sm';
    btnSpSecondary.title = t('tipCancelQueue', {}, activeLang);
  } else {
    // Keep clickable so hover tooltip always renders and click shows helpful "Pause first" toast
    btnSpSecondary.disabled = false;
    btnSpSecondary.setAttribute('aria-disabled', 'true');
    btnSpSecondary.className = 'btn btn-danger btn-sm is-locked';
    btnSpSecondary.title = t('tipCancelLocked', {}, activeLang);
  }
  btnSpSecondary.innerHTML = `<span class="icon icon-x icon-sm"></span> <span>${t('btnCancel', {}, activeLang)}</span>`;
}

function openSpCancelModal({ scanActive = false, remainingCount = 0, singleTask = null } = {}) {
  if (!elSpConfirmModal) return;
  pendingTaskCancel = singleTask || null;
  const numRemaining = Math.max(0, Number(singleTask ? singleTask.count : remainingCount) || 0);
  const countLabel = formatCompactCount(Math.max(1, numRemaining));
  const hasScanAndQueue = Boolean(!singleTask && scanActive && numRemaining > 0);
  const hasScanOnly = Boolean(!singleTask && scanActive && numRemaining === 0);

  const titleEl = document.getElementById('sp-confirm-title');
  const bodyEl = document.getElementById('sp-confirm-body');
  const actionsEl = document.getElementById('sp-confirm-actions');
  const finishScanBtn = document.getElementById('btn-sp-confirm-finish-scan');
  const keepBtn = document.getElementById('btn-sp-confirm-keep');
  const confirmBtn = document.getElementById('btn-sp-confirm-cancel');

  if (titleEl) {
    titleEl.textContent = t(singleTask ? 'spConfirmCancelTaskTitle' : 'confirmCancelQueueTitle', {}, activeLang);
  }
  if (bodyEl) {
    if (singleTask) {
      bodyEl.textContent = t(
        'spConfirmCancelTaskBody',
        { task: singleTask.label, n: countLabel },
        activeLang
      );
    } else if (hasScanAndQueue) {
      bodyEl.textContent = t('confirmScanAndQueueBody', { n: countLabel }, activeLang);
    } else if (hasScanOnly) {
      bodyEl.textContent = t('confirmScanOnlyBody', {}, activeLang);
    } else {
      bodyEl.textContent = t('confirmCancelQueueBody', { n: countLabel }, activeLang);
    }
  }
  if (actionsEl) {
    actionsEl.classList.toggle('is-stacked', hasScanAndQueue);
    if (hasScanAndQueue && finishScanBtn && confirmBtn && keepBtn) {
      actionsEl.append(finishScanBtn, confirmBtn, keepBtn);
    } else if (hasScanOnly && finishScanBtn && keepBtn && confirmBtn) {
      actionsEl.append(keepBtn, finishScanBtn, confirmBtn);
    } else if (keepBtn && confirmBtn && finishScanBtn) {
      actionsEl.append(finishScanBtn, keepBtn, confirmBtn);
    }
  }
  if (finishScanBtn) {
    finishScanBtn.style.display = hasScanAndQueue || hasScanOnly ? 'inline-flex' : 'none';
    finishScanBtn.dataset.mode = hasScanOnly ? 'scan-only' : 'scan-and-queue';
    finishScanBtn.innerHTML = hasScanOnly
      ? `<span class="icon icon-check icon-sm"></span> <span>${escapeHtml(t('btnFinishPausedScan', {}, activeLang))}</span>`
      : `<span class="icon icon-download icon-sm is-resume-anim"></span> <span>${escapeHtml(t('btnFinishScanKeepQueue', { n: countLabel }, activeLang))}</span>`;
  }
  if (keepBtn) keepBtn.textContent = t('btnKeepQueue', {}, activeLang);
  if (confirmBtn) {
    confirmBtn.style.display = hasScanOnly ? 'none' : 'inline-flex';
    const cancelText = t(hasScanAndQueue ? 'btnCancelAllAndClear' : 'btnConfirmCancelQueue', {}, activeLang);
    confirmBtn.innerHTML = `<span class="icon icon-x icon-sm"></span> <span>${escapeHtml(cancelText)}</span>`;
  }
  elSpConfirmModal.classList.add('is-open');
}

elTaskGroups?.addEventListener('click', (e) => {
  const cancelBtn = e.target.closest('button[data-task-cancel]');
  if (cancelBtn) {
    e.stopPropagation();
    const bulk = currentState?.bulkScanState || {};
    const isPaused = Boolean(currentState?.isPaused || (bulk.active && bulk.paused));
    if (!isPaused) {
      showToast(t('toastPauseFirstToCancel', {}, activeLang), 'warn');
      return;
    }
    openSpCancelModal({
      singleTask: {
        taskKey: cancelBtn.dataset.taskCancel,
        label: cancelBtn.dataset.taskLabel || cancelBtn.dataset.taskCancel,
        count: Number(cancelBtn.dataset.taskCount) || 1
      }
    });
    return;
  }
  const chip = e.target.closest('[data-task-select]');
  if (chip) {
    selectedTaskKey = chip.dataset.taskSelect || 'all';
    render(currentState);
  }
});

document.getElementById('btn-sp-confirm-keep')?.addEventListener('click', () => {
  pendingTaskCancel = null;
  elSpConfirmModal?.classList.remove('is-open');
});
elSpConfirmModal?.addEventListener('click', (e) => {
  if (e.target === elSpConfirmModal) {
    pendingTaskCancel = null;
    elSpConfirmModal.classList.remove('is-open');
  }
});
document.getElementById('btn-sp-confirm-finish-scan')?.addEventListener('click', async (e) => {
  const mode = e.currentTarget?.dataset?.mode || 'scan-and-queue';
  pendingTaskCancel = null;
  elSpConfirmModal?.classList.remove('is-open');
  await sendMsg('STOP_SCAN_AND_RESUME');
  showToast(t(mode === 'scan-only' ? 'statusCompleted' : 'toastScanFinishedDownloading', {}, activeLang), 'success');
});
document.getElementById('btn-sp-confirm-cancel')?.addEventListener('click', async () => {
  const targetSingle = pendingTaskCancel;
  pendingTaskCancel = null;
  elSpConfirmModal?.classList.remove('is-open');
  if (targetSingle?.taskKey) {
    const res = await sendMsg('CANCEL_TASK_QUEUE', { taskKey: targetSingle.taskKey });
    const removed = res?.data?.removed ?? targetSingle.count;
    if (selectedTaskKey === targetSingle.taskKey) selectedTaskKey = 'all';
    showToast(
      t('spToastTaskCanceled', { task: targetSingle.label, n: formatCompactCount(removed) }, activeLang),
      'info'
    );
    return;
  }
  await sendMsg('CANCEL_ACTIVE_QUEUE');
  showToast(t('toastQueueCanceled', {}, activeLang), 'info');
});

document.querySelectorAll('.sp-tab').forEach((tab) => {
  tab.addEventListener('click', () => {
    setActiveTab(tab.dataset.filter);
    render(currentState);
  });
});

btnSpPrimary?.addEventListener('click', async () => {
  if (!currentState) return;
  const role = btnSpPrimary.dataset.role;
  if (role === 'retry-failed') {
    await sendMsg('RETRY_ALL_FAILED');
    return;
  }
  const bulk = currentState.bulkScanState || {};
  const isPaused = Boolean(currentState.isPaused || (bulk.active && bulk.paused));
  await sendMsg(isPaused ? 'RESUME_QUEUE' : 'PAUSE_QUEUE');
});

btnSpSecondary?.addEventListener('click', async () => {
  if (!currentState) return;
  const role = btnSpSecondary.dataset.role;
  if (role === 'clear-completed') {
    await sendMsg('CLEAR_COMPLETED');
    showToast(t('clearedCompletedToast', {}, activeLang), 'info');
  } else if (role === 'clear-failed') {
    await sendMsg('CLEAR_FAILED');
    showToast(t('toastClearedFailed', {}, activeLang), 'info');
  } else if (role === 'cancel-queue') {
    const q = currentState.stats?.queueStats || {};
    const remaining = (q.pending || 0) + (q.downloading || 0) + (q.paused || 0);
    const bulk = currentState.bulkScanState || {};
    const isPaused = Boolean(currentState.isPaused || (bulk.active && bulk.paused));
    if (!isPaused) {
      showToast(t('toastPauseFirstToCancel', {}, activeLang), 'warn');
      return;
    }
    openSpCancelModal({
      scanActive: Boolean(bulk.active),
      remainingCount: remaining
    });
  }
});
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

document.getElementById('btn-sp-setup-pick')?.addEventListener('click', async () => {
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

document.getElementById('btn-sp-dismiss-setup')?.addEventListener('click', async () => {
  await sendMsg('SAVE_SETTINGS', { setupBannerDismissed: true });
});

chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type === 'STATE_UPDATED') render(msg.payload);
});

sendMsg('GET_STATE').then((res) => {
  if (res.ok) render(res.data);
});
