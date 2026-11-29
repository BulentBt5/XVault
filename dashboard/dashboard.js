import {
  buildDownloadFilename,
  formatDateTimeTR,
  formatRelativeTimeTR,
  formatCompactCount,
  applyThemeToDocument
} from '../shared/settings.js';
import { validateBackupPayload } from '../shared/backup.js';
import { resolveLanguage, t, applyI18nToDocument } from '../shared/i18n.js';
import {
  pickAndSaveFolder,
  requestSavedFolderPermission,
  clearSavedFolderHandle,
  openDirectFileInNewTab,
  buildCopyableFolderPath
} from '../shared/fs-storage.js';

let activeLang = resolveLanguage('auto');
applyI18nToDocument(activeLang);
applyThemeToDocument('auto');

let currentState = null;
let activeQueueTab = 'active';
let historyCache = [];
let profilesCache = [];
let pendingImportData = null;

function sendMsg(type, payload = {}) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage({ type, payload }, (res) => resolve(res || { ok: false }));
  });
}

function escapeHtml(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function showToast(msg, kind = 'info') {
  document.querySelectorAll('.ext-toast').forEach((el) => el.remove());
  const el = document.createElement('div');
  el.className = `ext-toast is-${kind}`;
  el.textContent = msg;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 3400);
}

function mediaLabel(type) {
  if (type === 'video') {
    return `<span class="inline-icon-label"><span class="icon icon-video icon-sm" style="color:#818cf8;"></span>${escapeHtml(t('mediaVideo', {}, activeLang))}</span>`;
  }
  if (type === 'animated_gif') {
    return `<span class="inline-icon-label"><span class="icon icon-film icon-sm" style="color:#34d399;"></span>${escapeHtml(t('mediaGif', {}, activeLang))}</span>`;
  }
  return `<span class="inline-icon-label"><span class="icon icon-image icon-sm" style="color:#38bdf8;"></span>${escapeHtml(t('mediaPhoto', {}, activeLang))}</span>`;
}

function renderThumbSm(url) {
  if (!url) return '<div class="thumb-sm" style="display:inline-block;"></div>';
  return `<img class="thumb-sm" src="${escapeHtml(url)}" alt="" />`;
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

// Dynamic version label from manifest.json
const versionEl = document.getElementById('app-version-label');
if (versionEl && typeof chrome !== 'undefined' && chrome.runtime?.getManifest) {
  versionEl.textContent = `v${chrome.runtime.getManifest().version}`;
}

function statusPill(status) {
  const map = {
    downloading: ['pill-running', t('statusDownloading', {}, activeLang)],
    pending: ['pill-idle', t('statusPending', {}, activeLang)],
    paused: ['pill-paused', t('statusPaused', {}, activeLang)],
    completed: ['pill-completed', t('statusCompleted', {}, activeLang)],
    failed: ['pill-failed', t('statusFailed', {}, activeLang)]
  };
  const [cls, text] = map[status] || ['pill-idle', status];
  return `<span class="pill ${cls}">${escapeHtml(text)}</span>`;
}

// ============================================================
// NAVIGATION
// ============================================================
function switchView(viewName) {
  document.querySelectorAll('.nav-item').forEach((n) => {
    n.classList.toggle('is-active', n.dataset.view === viewName);
  });
  document.querySelectorAll('.view-section').forEach((s) => {
    s.classList.toggle('is-active', s.id === `view-${viewName}`);
  });

  if (viewName === 'history') loadHistory();
  if (viewName === 'profiles') loadProfiles();
  if (viewName === 'settings') populateSettingsForm();
}

document.querySelectorAll('.nav-item').forEach((btn) => {
  btn.addEventListener('click', () => switchView(btn.dataset.view));
});

document.getElementById('ov-goto-backup')?.addEventListener('click', () => switchView('backup'));
document.getElementById('guide-goto-settings')?.addEventListener('click', () => switchView('settings'));

document.getElementById('ov-update-dismiss')?.addEventListener('click', async () => {
  await sendMsg('DISMISS_UPDATE_BANNER', { version: currentState?.updateInfo?.latestVersion });
});
document.getElementById('ov-whats-new-dismiss')?.addEventListener('click', async () => {
  await sendMsg('DISMISS_WHATS_NEW');
});
function scrollToChangelog(targetVersion = '') {
  switchView('guide');
  setTimeout(() => {
    const verNorm = targetVersion ? (String(targetVersion).startsWith('v') ? String(targetVersion) : `v${targetVersion}`) : '';
    const langBlock = document.querySelector(`#guide-changelog [data-lang-only="${activeLang}"]`) || document.getElementById('guide-changelog');
    const verEl = verNorm && langBlock ? langBlock.querySelector(`.changelog-item[data-version="${verNorm}"]`) : null;
    const anchor = verEl || document.getElementById('guide-changelog');
    if (anchor) {
      anchor.scrollIntoView({ behavior: 'smooth', block: 'start' });
      const prevBg = anchor.style.background;
      anchor.style.transition = 'background-color 0.35s ease';
      anchor.style.background = 'rgba(56, 189, 248, 0.14)';
      setTimeout(() => {
        anchor.style.background = prevBg;
      }, 1400);
    }
  }, 80);
}

document.getElementById('ov-whats-new-btn')?.addEventListener('click', async () => {
  const ver = currentState?.whatsNew?.version || '';
  await sendMsg('DISMISS_WHATS_NEW');
  scrollToChangelog(ver);
});
document.getElementById('btn-check-updates')?.addEventListener('click', async () => {
  const btn = document.getElementById('btn-check-updates');
  if (btn) btn.disabled = true;
  const res = await sendMsg('CHECK_FOR_UPDATES', { force: true });
  if (btn) btn.disabled = false;
  if (!res.ok) {
    showToast(t('updCheckErr', {}, activeLang), 'error');
    return;
  }
  const info = res.data || {};
  if (!info.configured) {
    showToast(t('updNotConfigured', {}, activeLang), 'info');
  } else if (info.error) {
    showToast(`${t('updCheckErr', {}, activeLang)} (${info.error})`, 'warn');
  } else if (info.isNewer) {
    showToast(t('updFoundToast', { v: info.latestVersion }, activeLang), 'success');
  } else {
    showToast(t('updUpToDate', { v: info.currentVersion }, activeLang), 'info');
  }
});

// Support deep-link hash navigation (e.g. dashboard.html#guide, #guide:changelog, #guide:changelog:v1.11.2, #settings)
function applyHashView() {
  if (!window.location.hash) return;
  const raw = window.location.hash.replace(/^#/, '');
  if (raw === 'guide:changelog' || raw.startsWith('guide:changelog:')) {
    const ver = raw.startsWith('guide:changelog:') ? raw.slice('guide:changelog:'.length) : '';
    scrollToChangelog(ver);
    return;
  }
  if (document.getElementById(`view-${raw}`)) {
    switchView(raw);
  }
}
applyHashView();
window.addEventListener('hashchange', applyHashView);

// One-click apply template from Guide view
document.querySelectorAll('button[data-apply-tpl]').forEach((btn) => {
  btn.addEventListener('click', async () => {
    const tpl = btn.dataset.applyTpl;
    if (!tpl) return;
    const res = await sendMsg('SAVE_SETTINGS', { filenameTemplate: tpl });
    if (res.ok) {
      showToast(t('toastTplUpdated', {}, activeLang), 'success');
    } else {
      showToast(t('toastTplFailed', {}, activeLang), 'error');
    }
  });
});

// ============================================================
// RENDER STATE (OVERVIEW + QUEUE + SIDEBAR COUNTS)
// ============================================================
function renderState(state) {
  if (!state) return;
  currentState = state;
  activeLang = resolveLanguage(state.settings?.language || 'auto');
  applyI18nToDocument(activeLang);
  applyThemeToDocument(state.settings?.theme || 'auto');
  customSelectSyncers.forEach((fn) => fn());

  const stats = state.stats || {};
  const q = stats.queueStats || {};
  const remaining = (q.pending || 0) + (q.downloading || 0) + (q.paused || 0);

  const totalDl = stats.totalDownloaded || 0;
  const totalProf = stats.trackedProfiles || 0;
  const sessionSkip = state.sessionStats?.sessionSkipped || 0;

  // Sidebar badges
  const setCompact = (id, val) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.textContent = formatCompactCount(val);
    el.title = String(val);
  };
  setCompact('nav-queue-count', remaining);
  setCompact('nav-history-count', totalDl);
  setCompact('nav-profiles-count', totalProf);
  document.getElementById('sidebar-last-backup').textContent = formatRelativeTimeTR(
    state.settings?.lastBackupAt,
    activeLang
  );

  // Overview KPIs
  setCompact('ov-total', totalDl);
  setCompact('ov-queued', remaining);
  setCompact('ov-profiles', totalProf);
  setCompact('ov-skipped', sessionSkip);

  // Direct Folder Mode global banner + Settings status card
  renderDirectFolderUI(state);

  // Update available banner & store-managed build detection
  const updBox = document.getElementById('ov-update-banner');
  const updText = document.getElementById('ov-update-text');
  const updLink = document.getElementById('ov-update-link');
  const btnCheckUpd = document.getElementById('btn-check-updates');
  if (btnCheckUpd) {
    btnCheckUpd.style.display = state.updateInfo?.storeManaged ? 'none' : '';
  }
  if (updBox && state.updateInfo?.hasUpdate) {
    updBox.style.display = 'block';
    if (updText) updText.textContent = t('updAvailableShort', { v: state.updateInfo.latestVersion }, activeLang);
    if (updLink) updLink.href = state.updateInfo.downloadUrl || state.updateInfo.releaseUrl || '#';
  } else if (updBox) {
    updBox.style.display = 'none';
  }

  // Post-update What's New banner
  const wnBox = document.getElementById('ov-whats-new');
  const wnText = document.getElementById('ov-whats-new-text');
  if (wnBox && state.whatsNew?.version) {
    wnBox.style.display = 'block';
    if (wnText) wnText.textContent = t('whatsNewTitle', { v: state.whatsNew.version }, activeLang);
  } else if (wnBox) {
    wnBox.style.display = 'none';
  }

  // Backup reminder banner
  const remBox = document.getElementById('ov-backup-reminder');
  const remText = document.getElementById('ov-reminder-text');
  if (remBox && state.backupReminder?.needed) {
    remBox.style.display = 'block';
    if (remText) {
      remText.textContent = t(
        'backupReminderLong',
        { n: formatCompactCount(state.backupReminder.newSinceLastBackup) },
        activeLang
      );
    }
  } else if (remBox) {
    remBox.style.display = 'none';
  }

  // Gentle Buy Me a Coffee milestone banner (shown only when no other top banner is active)
  const supBox = document.getElementById('ov-support-reminder');
  const supText = document.getElementById('ov-support-text');
  const hasOtherBanner = Boolean(state.updateInfo?.hasUpdate || state.whatsNew?.version || state.backupReminder?.needed);
  if (supBox && state.supportReminder?.needed && !hasOtherBanner) {
    supBox.style.display = 'block';
    if (supText) {
      supText.textContent = t(
        'supportMilestoneLong',
        { n: formatCompactCount(state.supportReminder.totalDownloaded || state.supportReminder.milestone) },
        activeLang
      );
    }
  } else if (supBox) {
    supBox.style.display = 'none';
  }
  document.getElementById('ov-queue-status').textContent = state.isPaused
    ? t('statusPaused', {}, activeLang)
    : remaining > 0
    ? t('ovActiveDownloading', {}, activeLang)
    : t('statusReady', {}, activeLang);

  // Pause / Resume / Completed / Ready button states
  const isBusy = remaining > 0 || Boolean(state.bulkScanState?.active);
  const hasCompleted = (q.completed || 0) > 0;
  const pauseButtons = [
    document.getElementById('ov-toggle-pause'),
    document.getElementById('q-toggle-pause')
  ];
  for (const b of pauseButtons) {
    if (!b) continue;
    b.disabled = !isBusy;
    if (!isBusy) {
      if (hasCompleted) {
        b.className = 'btn btn-success';
        b.innerHTML = `<span class="icon icon-check"></span> <span>${escapeHtml(t('statusCompleted', {}, activeLang))}</span>`;
      } else {
        b.className = 'btn btn-secondary';
        b.innerHTML = `<span class="icon icon-check"></span> <span>${escapeHtml(t('statusReady', {}, activeLang))}</span>`;
      }
    } else if (state.isPaused) {
      b.className = 'btn btn-primary';
      b.innerHTML = `<span class="icon icon-play"></span> <span>${escapeHtml(t('btnResume', {}, activeLang))}</span>`;
    } else {
      b.className = 'btn btn-warn';
      b.innerHTML = `<span class="icon icon-pause"></span> <span>${escapeHtml(t('btnPause', {}, activeLang))}</span>`;
    }
  }

  // Queue toolbar lock states
  const btnQRetry = document.getElementById('q-retry-failed');
  const btnQClearDone = document.getElementById('q-clear-done');
  const btnQClearAll = document.getElementById('q-clear-all');
  if (btnQRetry) btnQRetry.disabled = (q.failed || 0) === 0;
  if (btnQClearDone) btnQClearDone.disabled = (q.completed || 0) === 0;
  if (btnQClearAll) btnQClearAll.disabled = (q.total || 0) === 0;

  // Media Distribution Bars
  const total = Math.max(1, stats.totalDownloaded || 0);
  const byType = stats.byType || { photo: 0, video: 0, animated_gif: 0 };
  const distRows = [
    { label: t('mediaPhotos', {}, activeLang), count: byType.photo || 0, color: '#38bdf8' },
    { label: t('mediaVideos', {}, activeLang), count: byType.video || 0, color: '#818cf8' },
    { label: t('mediaGifs', {}, activeLang), count: byType.animated_gif || 0, color: '#34d399' }
  ];
  document.getElementById('ov-distribution').innerHTML = distRows
    .map((r) => {
      const pct = stats.totalDownloaded ? Math.round((r.count / total) * 100) : 0;
      return `
        <div>
          <div style="display:flex; justify-content:space-between; margin-bottom:5px; font-size:12px;">
            <span>${r.label}</span>
            <strong title="${r.count}">${formatCompactCount(r.count)} (${pct}%)</strong>
          </div>
          <div class="progress-track">
            <div class="progress-fill" style="width:${pct}%; background:${r.color};"></div>
          </div>
        </div>
      `;
    })
    .join('');

  // Queue filter tab counters
  setCompact('q-cnt-active', remaining);
  setCompact('q-cnt-completed', q.completed || 0);
  setCompact('q-cnt-failed', q.failed || 0);

  // Queue Table
  renderQueueTable(state.queueItems || []);
}

function renderQueueTable(items) {
  const tbody = document.getElementById('queue-tbody');
  let filtered = [];
  if (activeQueueTab === 'active') {
    const rank = { downloading: 0, pending: 1, paused: 2 };
    filtered = items
      .filter((i) => ['downloading', 'pending', 'paused'].includes(i.status))
      .slice()
      .sort((a, b) => (rank[a.status] ?? 9) - (rank[b.status] ?? 9));
  } else if (activeQueueTab === 'completed') {
    filtered = items
      .filter((i) => i.status === 'completed')
      .slice()
      .sort((a, b) => (b.completedAt || 0) - (a.completedAt || 0));
  } else if (activeQueueTab === 'failed') {
    filtered = items.filter((i) => i.status === 'failed').slice().reverse();
  }

  if (filtered.length === 0) {
    const emptyMap = {
      active: [t('spEmptyQueuedTitle', {}, activeLang), t('spEmptyQueuedDesc', {}, activeLang)],
      completed: [t('spEmptyCompletedTitle', {}, activeLang), t('spEmptyCompletedDesc', {}, activeLang)],
      failed: [t('spEmptyFailedTitle', {}, activeLang), t('spEmptyFailedDesc', {}, activeLang)]
    };
    const [emptyTitle, emptyDesc] = emptyMap[activeQueueTab] || [t('qEmptyTitle', {}, activeLang), t('qEmptyDesc', {}, activeLang)];
    tbody.innerHTML = `<tr><td colspan="6"><div class="empty-state"><div class="empty-state-title">${escapeHtml(emptyTitle)}</div><div>${escapeHtml(emptyDesc)}</div></div></td></tr>`;
    return;
  }

  tbody.innerHTML = filtered
    .map(
      (item) => `
      <tr data-key="${escapeHtml(item.mediaKey)}" data-dl-id="${item.downloadId ? escapeHtml(String(item.downloadId)) : ''}" data-filepath="${escapeHtml(item.filename || '')}">
        <td>${renderThumbSm(item.thumbnailUrl)}</td>
        <td><strong>@${escapeHtml(item.username)}</strong></td>
        <td>${mediaLabel(item.mediaType)}</td>
        <td style="max-width:280px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; color:var(--text-secondary);" title="${escapeHtml(item.filename)}">${escapeHtml(item.filename)}</td>
        <td>${statusPill(item.status)}${item.error ? `<div style="font-size:11px; color:#f87171; margin-top:2px;">${escapeHtml(item.error)}</div>` : ''}</td>
        <td>
          <div style="display:flex; gap:6px;">
            ${
              item.status === 'completed' && item.downloadId
                ? `<button class="btn-icon-box" data-qact="show-folder" title="${escapeHtml(t('spShowInFolder', {}, activeLang))}"><span class="icon icon-folder-open icon-sm"></span></button>`
                : item.status === 'completed' && item.filename
                ? `<button class="btn-icon-box" data-qact="preview-file" title="${escapeHtml(t('tipPreviewLocalFile', {}, activeLang))}"><span class="icon icon-external-link icon-sm"></span></button>`
                : ''
            }
            ${item.status === 'completed' && item.filename ? `<button class="btn-icon-box" data-qact="copy-path" title="${escapeHtml(t('tipCopyFilePath', {}, activeLang))}"><span class="icon icon-copy icon-sm"></span></button>` : ''}
            ${item.status === 'failed' ? `<button class="btn-icon-box" data-qact="retry" title="${escapeHtml(t('spRetry', {}, activeLang))}"><span class="icon icon-refresh-cw icon-sm"></span></button>` : ''}
            <button class="btn-icon-box is-danger" data-qact="cancel" title="${escapeHtml(t('spRemove', {}, activeLang))}"><span class="icon icon-x icon-sm"></span></button>
          </div>
        </td>
      </tr>
    `
    )
    .join('');
}

document.querySelectorAll('#q-tabs .q-tab').forEach((tab) => {
  tab.addEventListener('click', () => {
    document.querySelectorAll('#q-tabs .q-tab').forEach((el) => el.classList.remove('is-active'));
    tab.classList.add('is-active');
    activeQueueTab = tab.dataset.qtab || 'active';
    renderQueueTable(currentState?.queueItems || []);
  });
});

document.getElementById('queue-tbody').addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-qact]');
  if (!btn) return;
  const row = btn.closest('tr');
  const key = row?.dataset.key;
  if (!key) return;
  if (btn.dataset.qact === 'show-folder') {
    const dlId = Number(row?.dataset.dlId);
    if (dlId && chrome.downloads?.show) chrome.downloads.show(dlId);
    return;
  }
  if (btn.dataset.qact === 'preview-file') {
    const filepath = row?.dataset.filepath;
    if (!filepath) return;
    const res = await openDirectFileInNewTab(filepath, {
      configuredDownloadFolder: currentState?.settings?.downloadFolder || 'XVault'
    });
    if (!res.ok) showToast(t('toastFileNotFound', {}, activeLang), 'error');
    return;
  }
  if (btn.dataset.qact === 'copy-path') {
    const filepath = row?.dataset.filepath;
    if (!filepath) return;
    try {
      await navigator.clipboard.writeText(buildCopyableFolderPath(filepath));
      showToast(t('toastPathCopied', {}, activeLang), 'success');
    } catch {
      // ignore
    }
    return;
  }
  if (btn.dataset.qact === 'retry') await sendMsg('RETRY_ITEM', { mediaKey: key });
  if (btn.dataset.qact === 'cancel') await sendMsg('CANCEL_ITEM', { mediaKey: key });
});

// Queue control actions
async function togglePause() {
  if (!currentState) return;
  await sendMsg(currentState.isPaused ? 'RESUME_QUEUE' : 'PAUSE_QUEUE');
}
document.getElementById('ov-toggle-pause').addEventListener('click', togglePause);
document.getElementById('q-toggle-pause').addEventListener('click', togglePause);
document.getElementById('q-retry-failed').addEventListener('click', async () => {
  const res = await sendMsg('RETRY_ALL_FAILED');
  if (res.ok) showToast(t('toastRetriedFailed', { n: res.data.retried }, activeLang), 'info');
});
document.getElementById('q-clear-done').addEventListener('click', async () => {
  await sendMsg('CLEAR_COMPLETED');
  showToast(t('toastClearedDone', {}, activeLang), 'info');
});
document.getElementById('q-clear-all').addEventListener('click', async () => {
  if (!confirm(t('confirmClearQueue', {}, activeLang))) return;
  await sendMsg('CLEAR_ALL_QUEUE');
  showToast(t('toastQueueCleared', {}, activeLang), 'warn');
});

// ============================================================
// HISTORY
// ============================================================
async function loadHistory() {
  const res = await sendMsg('GET_HISTORY');
  if (res.ok) {
    historyCache = res.data || [];
    renderHistoryTable();
  }
}

function renderHistoryTable() {
  const query = (document.getElementById('hist-search').value || '').trim().toLowerCase();
  const typeFilter = document.getElementById('hist-type-filter').value;

  const filtered = historyCache.filter((item) => {
    if (typeFilter !== 'all' && item.mediaType !== typeFilter) return false;
    if (query) {
      const hay = `${item.username} ${item.displayName} ${item.tweetId}`.toLowerCase();
      if (!hay.includes(query)) return false;
    }
    return true;
  });

  const tbody = document.getElementById('history-tbody');
  if (filtered.length === 0) {
    tbody.innerHTML = `<tr><td colspan="6"><div class="empty-state"><div class="empty-state-title">${escapeHtml(t('histEmptyTitle', {}, activeLang))}</div><div>${escapeHtml(t('histEmptyDesc', {}, activeLang))}</div></div></td></tr>`;
    return;
  }

  tbody.innerHTML = filtered
    .slice(0, 300)
    .map(
      (item) => `
      <tr data-key="${escapeHtml(item.mediaKey)}">
        <td>${renderThumbSm(item.thumbnailUrl)}</td>
        <td><a href="https://x.com/${escapeHtml(item.username)}" target="_blank" style="color:#38bdf8; text-decoration:none; font-weight:700;">@${escapeHtml(item.username)}</a></td>
        <td>${mediaLabel(item.mediaType)}</td>
        <td><a href="https://x.com/${escapeHtml(item.username)}/status/${escapeHtml(item.tweetId)}" target="_blank" style="color:var(--text-secondary);">#${escapeHtml(item.tweetId)}</a></td>
        <td style="color:var(--text-secondary);">${formatDateTimeTR(item.downloadedAt, activeLang)}</td>
        <td>
          <div style="display:flex; gap:6px;">
            <button class="btn-icon-box" data-hact="redownload" title="${escapeHtml(t('histRedownloadTitle', {}, activeLang))}"><span class="icon icon-download icon-sm"></span></button>
            <button class="btn-icon-box is-danger" data-hact="delete" title="${escapeHtml(t('histDeleteTitle', {}, activeLang))}"><span class="icon icon-trash-2 icon-sm"></span></button>
          </div>
        </td>
      </tr>
    `
    )
    .join('');
}

document.getElementById('hist-search').addEventListener('input', renderHistoryTable);
document.getElementById('hist-type-filter').addEventListener('change', renderHistoryTable);
document.getElementById('history-tbody').addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-hact]');
  if (!btn) return;
  const key = btn.closest('tr')?.dataset.key;
  if (!key) return;
  const action = btn.dataset.hact;

  if (action === 'redownload') {
    const rec = historyCache.find((i) => i.mediaKey === key);
    if (!rec || !rec.url) {
      showToast(t('toastNoDownloadUrl', {}, activeLang), 'warn');
      return;
    }
    const res = await sendMsg('ENQUEUE_MEDIA', { items: [rec], forceRedownload: true });
    if (res.ok) {
      showToast(t('toastRedownloadQueued', { user: rec.username }, activeLang), 'success');
    } else {
      showToast(t('toastRedownloadErr', {}, activeLang), 'error');
    }
    return;
  }

  if (action === 'delete') {
    await sendMsg('DELETE_HISTORY_ITEM', { mediaKey: key });
    historyCache = historyCache.filter((i) => i.mediaKey !== key);
    renderHistoryTable();
    showToast(t('toastHistDeleted', {}, activeLang), 'info');
  }
});
document.getElementById('hist-clear-all').addEventListener('click', async () => {
  if (!confirm(t('confirmClearHistory', {}, activeLang))) return;
  await sendMsg('CLEAR_HISTORY');
  historyCache = [];
  renderHistoryTable();
  showToast(t('toastHistCleared', {}, activeLang), 'warn');
});

// ============================================================
// PROFILES
// ============================================================
async function loadProfiles() {
  const res = await sendMsg('GET_PROFILES');
  if (res.ok) {
    profilesCache = res.data || [];
    renderProfiles();
  }
}

function renderProfiles() {
  const grid = document.getElementById('profiles-grid');
  if (profilesCache.length === 0) {
    grid.innerHTML = `<div class="card" style="grid-column:1/-1;"><div class="empty-state"><div class="empty-state-title">${escapeHtml(t('profEmptyTitle', {}, activeLang))}</div><div>${escapeHtml(t('profEmptyDesc', {}, activeLang))}</div></div></div>`;
    return;
  }

  grid.innerHTML = profilesCache
    .map((p) => {
      const initial = escapeHtml((p.username || '?').charAt(0).toUpperCase());
      const avatarImg = p.avatarUrl
        ? `<img src="${escapeHtml(p.avatarUrl)}" alt="" loading="lazy" />`
        : '';
      return `
      <div class="profile-card">
        <div class="profile-head">
          <div class="profile-avatar">
            <span>${initial}</span>
            ${avatarImg}
          </div>
          <div class="profile-meta">
            <div class="profile-top">
              <div class="profile-handle" title="@${escapeHtml(p.username)}">@${escapeHtml(p.username)}</div>
              <span class="pill pill-completed" style="flex-shrink:0;" title="${p.totalDownloaded || 0}">${escapeHtml(t('profMediaCount', { n: formatCompactCount(p.totalDownloaded || 0) }, activeLang))}</span>
            </div>
            <div class="profile-date">
              ${escapeHtml(t('profLastAction', { date: formatDateTimeTR(p.lastScanAt, activeLang) }, activeLang))}
            </div>
          </div>
        </div>
        <div style="display:flex; gap:8px;">
          <a class="btn btn-primary btn-sm" style="flex:1;" href="https://x.com/${escapeHtml(p.username)}/media" target="_blank" title="${escapeHtml(t('tipOpenMediaTab', { user: p.username }, activeLang))}">${escapeHtml(t('profOpenMediaTab', {}, activeLang))} <span class="icon icon-external-link icon-sm"></span></a>
          <button class="btn-icon-box is-danger" data-del-prof="${escapeHtml(p.username)}" title="${escapeHtml(t('profRemoveTitle', {}, activeLang))}"><span class="icon icon-trash-2 icon-sm"></span></button>
        </div>
      </div>
    `;
    })
    .join('');
}

document.getElementById('profiles-grid').addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-del-prof]');
  if (!btn) return;
  const username = btn.dataset.delProf;
  await sendMsg('DELETE_PROFILE', { username });
  loadProfiles();
  showToast(t('toastProfRemoved', { user: username }, activeLang), 'info');
});

// ============================================================
// BACKUP & RESTORE (JSON)
// ============================================================
async function triggerJsonExport(includeQueue = true, includeSettings = true) {
  const res = await sendMsg('EXPORT_BACKUP', {
    includeQueue,
    includeSettings,
    saveToFolder: true
  });
  if (!res.ok) {
    showToast(`${t('backupCreateErr', {}, activeLang)} ${res.error || ''}`.trim(), 'error');
    return;
  }
  const { backup } = res.data;
  showToast(t('backupDownloadedToast', { n: backup.stats.downloadedCount }, activeLang), 'success');
}

document.getElementById('ov-quick-backup').addEventListener('click', () => triggerJsonExport(true, true));
document.getElementById('ov-reminder-btn')?.addEventListener('click', () => triggerJsonExport(true, true));
document.getElementById('btn-export-json').addEventListener('click', () => {
  const includeQueue = document.getElementById('exp-include-queue').checked;
  const includeSettings = document.getElementById('exp-include-settings').checked;
  triggerJsonExport(includeQueue, includeSettings);
});

// Import file handling
const dropzone = document.getElementById('import-dropzone');
const fileInput = document.getElementById('import-file-input');
const previewBox = document.getElementById('import-preview');

dropzone.addEventListener('click', () => fileInput.click());
dropzone.addEventListener('dragover', (e) => {
  e.preventDefault();
  dropzone.classList.add('is-dragover');
});
dropzone.addEventListener('dragleave', () => dropzone.classList.remove('is-dragover'));
dropzone.addEventListener('drop', (e) => {
  e.preventDefault();
  dropzone.classList.remove('is-dragover');
  const file = e.dataTransfer?.files?.[0];
  if (file) handleBackupFile(file);
});
fileInput.addEventListener('change', () => {
  const file = fileInput.files?.[0];
  if (file) handleBackupFile(file);
});

async function handleBackupFile(file) {
  try {
    const text = await file.text();
    const parsed = JSON.parse(text);
    const summary = validateBackupPayload(parsed);

    pendingImportData = parsed;
    document.getElementById('import-file-name').textContent = file.name;
    document.getElementById('import-date-text').textContent = t(
      'backupCreatedAt',
      { date: formatDateTimeTR(summary.exportedAt, activeLang) },
      activeLang
    );
    const impDl = document.getElementById('imp-stat-dl');
    const impQ = document.getElementById('imp-stat-q');
    const impProf = document.getElementById('imp-stat-prof');
    impDl.textContent = formatCompactCount(summary.downloadedCount);
    impDl.title = String(summary.downloadedCount);
    impQ.textContent = formatCompactCount(summary.queueCount);
    impQ.title = String(summary.queueCount);
    impProf.textContent = formatCompactCount(summary.profileCount);
    impProf.title = String(summary.profileCount);
    previewBox.classList.add('is-visible');
  } catch (err) {
    pendingImportData = null;
    previewBox.classList.remove('is-visible');
    showToast(err.message || t('toastJsonReadErr', {}, activeLang), 'error');
  }
}

document.getElementById('btn-cancel-restore').addEventListener('click', () => {
  pendingImportData = null;
  fileInput.value = '';
  previewBox.classList.remove('is-visible');
});

document.getElementById('btn-confirm-restore').addEventListener('click', async () => {
  if (!pendingImportData) return;
  const mode = document.querySelector('input[name="restore-mode"]:checked')?.value || 'merge';
  const qStats = currentState?.stats?.queueStats || {};
  const activeRemaining = (qStats.pending || 0) + (qStats.downloading || 0) + (qStats.paused || 0);

  if (mode === 'replace' && (currentState?.bulkScanState?.active || activeRemaining > 0)) {
    showToast(t('toastReplaceBusy', {}, activeLang), 'warn');
    return;
  }

  if (mode === 'replace' && !confirm(t('confirmReplaceMode', {}, activeLang))) {
    return;
  }

  const res = await sendMsg('RESTORE_BACKUP', {
    backup: pendingImportData,
    mode,
    restoreQueue: true,
    restoreSettings: true
  });

  if (res.ok) {
    const r = res.data;
    showToast(
      t(
        'toastRestoreDone',
        { dl: r.downloadedRestored, q: r.queueRestored, prof: r.profilesRestored },
        activeLang
      ),
      'success'
    );
    pendingImportData = null;
    fileInput.value = '';
    previewBox.classList.remove('is-visible');
  } else {
    showToast(t('toastRestoreErr', { err: res.error || '' }, activeLang), 'error');
  }
});

// ============================================================
// SETTINGS
// ============================================================
function updateTemplatePreview() {
  const effLang = resolveLanguage(document.getElementById('set-language')?.value || 'auto');
  const sample = {
    username: effLang === 'tr' ? 'ornek_kullanici' : 'sample_user',
    displayName: effLang === 'tr' ? 'Ornek Kullanici' : 'Sample User',
    tweetId: '1850123456789',
    mediaId: '99887766',
    mediaIndex: 0,
    mediaType: 'photo',
    tweetDate: '2026-11-27T12:00:00Z',
    tweetText: effLang === 'tr' ? 'Gunun en guzel karesi https://t.co/abc123' : 'Best shot of the day https://t.co/abc123',
    url: 'https://pbs.twimg.com/media/test?format=jpg&name=orig'
  };
  const baseCfg = {
    language: document.getElementById('set-language')?.value || 'auto',
    downloadFolder: document.getElementById('set-folder').value || 'XVault',
    filenameTemplate: document.getElementById('set-template').value,
    ownFilenameTemplate: document.getElementById('set-own-template').value.trim(),
    organizeOwnProfile: document.getElementById('set-organize-own').checked,
    ownProfileUsername: document.getElementById('set-own-username').value.trim(),
    bookmarksFolder: document.getElementById('set-bookmarks-folder').value.trim(),
    likesFolder: document.getElementById('set-likes-folder').value.trim(),
    ownPostsFolder: document.getElementById('set-own-posts-folder').value.trim()
  };
  const dlRoot = effLang === 'tr' ? 'İndirilenler' : 'Downloads';
  const preview = buildDownloadFilename(sample, baseCfg);
  document.getElementById('set-template-preview').textContent = `${dlRoot}/${preview}`;

  const ownPreviewEl = document.getElementById('set-own-preview');
  if (ownPreviewEl) {
    const owner = (baseCfg.ownProfileUsername || (effLang === 'tr' ? 'kendi_hesabiniz' : 'your_account')).replace(/^@/, '');
    const pBm = buildDownloadFilename({ ...sample, username: 'nasa', collectionType: 'bookmarks', collectionOwner: owner }, baseCfg);
    const pLk = buildDownloadFilename({ ...sample, username: 'nasa', collectionType: 'likes', collectionOwner: owner }, baseCfg);
    const pOwn = buildDownloadFilename({ ...sample, username: owner, collectionType: 'own_posts', collectionOwner: owner }, baseCfg);
    ownPreviewEl.textContent =
      `${t('hudSrcBookmarks', {}, effLang).padEnd(14)}: ${dlRoot}/${pBm}\n` +
      `${t('hudSrcLikes', {}, effLang).padEnd(14)}: ${dlRoot}/${pLk}\n` +
      `${t('hudSrcPosts', {}, effLang).padEnd(14)}: ${dlRoot}/${pOwn}`;
  }
}

function populateSettingsForm() {
  const s = currentState?.settings;
  if (!s) return;
  const modeEl = document.getElementById('set-download-mode');
  if (modeEl) {
    modeEl.value = s.downloadMode || 'standard';
    customSelectSyncers.get('set-download-mode')?.();
  }
  const langEl = document.getElementById('set-language');
  if (langEl) {
    langEl.value = s.language || 'auto';
    customSelectSyncers.get('set-language')?.();
  }
  const themeEl = document.getElementById('set-theme');
  if (themeEl) {
    themeEl.value = s.theme || 'auto';
    customSelectSyncers.get('set-theme')?.();
  }
  document.getElementById('set-folder').value = s.downloadFolder || 'XVault';
  document.getElementById('set-template').value = s.filenameTemplate || '';
  document.getElementById('set-concurrency').value = s.concurrency ?? 2;
  document.getElementById('set-delay').value = s.delayMs ?? 450;
  document.getElementById('set-scroll-speed').value = s.autoScrollSpeed || 'normal';
  customSelectSyncers.get('set-scroll-speed')?.();
  document.getElementById('set-scan-engine').value = s.scanEngine || 'hybrid';
  customSelectSyncers.get('set-scan-engine')?.();
  document.getElementById('set-stop-threshold').value = s.stopOnKnownThreshold ?? 18;
  document.getElementById('set-skip-dup').checked = s.skipDuplicates !== false;
  document.getElementById('set-auto-backup').checked = s.autoBackupEnabled !== false;
  document.getElementById('set-auto-backup-count').value = s.autoBackupEveryCount ?? 500;
  document.getElementById('set-notifications').checked = s.showNotifications !== false;
  document.getElementById('set-organize-own').checked = s.organizeOwnProfile !== false;
  document.getElementById('set-own-username').value = s.ownProfileUsername || '';
  document.getElementById('set-bookmarks-folder').value = s.bookmarksFolder || '';
  document.getElementById('set-likes-folder').value = s.likesFolder || '';
  document.getElementById('set-own-posts-folder').value = s.ownPostsFolder || '';
  document.getElementById('set-own-template').value =
    s.ownFilenameTemplate || '{folder}/{owner}/{collection}/{username}/{username}_{date}_{tweetId}_{index}.{ext}';
  updateTemplatePreview();
}

[
  'set-folder',
  'set-template',
  'set-own-template',
  'set-own-username',
  'set-bookmarks-folder',
  'set-likes-folder',
  'set-own-posts-folder'
].forEach((id) => {
  document.getElementById(id)?.addEventListener('input', updateTemplatePreview);
});
document.getElementById('set-organize-own')?.addEventListener('change', updateTemplatePreview);
document.getElementById('set-language')?.addEventListener('change', () => {
  activeLang = resolveLanguage(document.getElementById('set-language').value);
  applyI18nToDocument(activeLang);
  customSelectSyncers.forEach((fn) => fn());
  if (currentState) renderState({ ...currentState, settings: { ...currentState.settings, language: document.getElementById('set-language').value } });
  updateTemplatePreview();
});
document.getElementById('set-theme')?.addEventListener('change', () => {
  applyThemeToDocument(document.getElementById('set-theme').value);
});

document.querySelectorAll('button[data-own-preset]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const inp = document.getElementById('set-own-template');
    if (!inp) return;
    inp.value = btn.dataset.ownPreset;
    updateTemplatePreview();
    showToast(t('toastPresetApplied', {}, activeLang), 'info');
  });
});

function renderDirectFolderUI(state) {
  const s = state?.settings || {};
  const df = state?.directFolderState || { status: 'inactive', folderName: s.directFolderName || null };
  const isDirect = s.downloadMode === 'direct_folder';
  const status = isDirect ? df.status || 'not_configured' : 'inactive';
  const folderName = df.folderName || s.directFolderName || '';

  // 1. Global warning banner across all dashboard views
  const banner = document.getElementById('dash-folder-banner');
  const bannerTitle = document.getElementById('dash-folder-banner-title');
  const bannerDesc = document.getElementById('dash-folder-banner-desc');
  const btnBannerReauth = document.getElementById('btn-banner-reauth-folder');
  if (banner) {
    const hasIssue = isDirect && status !== 'granted';
    banner.style.display = hasIssue ? 'block' : 'none';
    if (hasIssue) {
      const displayFolder = folderName || 'XVault';
      if (status === 'needs_permission') {
        if (bannerTitle) bannerTitle.textContent = t('dfBannerNeedsPermTitle', {}, activeLang);
        if (bannerDesc) bannerDesc.textContent = t('dfBannerNeedsPermDesc', { folder: displayFolder }, activeLang);
        if (btnBannerReauth) btnBannerReauth.style.display = 'inline-flex';
      } else if (status === 'missing_folder') {
        if (bannerTitle) bannerTitle.textContent = t('dfBannerMissingTitle', {}, activeLang);
        if (bannerDesc) bannerDesc.textContent = t('dfBannerMissingDesc', { folder: displayFolder }, activeLang);
        if (btnBannerReauth) btnBannerReauth.style.display = 'none';
      } else {
        if (bannerTitle) bannerTitle.textContent = t('dfBannerNotConfiguredTitle', {}, activeLang);
        if (bannerDesc) bannerDesc.textContent = t('dfBannerNotConfiguredDesc', {}, activeLang);
        if (btnBannerReauth) btnBannerReauth.style.display = 'none';
      }
    }
  }

  // 1b. Extension conflict hint banner (Standard Mode only)
  const conflictBanner = document.getElementById('dash-conflict-banner');
  if (conflictBanner) {
    const showConflict = !isDirect && Boolean(state?.filenameConflictState?.detected);
    conflictBanner.style.display = showConflict ? 'block' : 'none';
  }

  // 2. Settings card status
  const elName = document.getElementById('df-folder-name');
  const elPill = document.getElementById('df-status-pill');
  const btnPickLbl = document.getElementById('btn-df-pick-label');
  const btnReauth = document.getElementById('btn-df-reauth');
  const btnClear = document.getElementById('btn-df-clear');

  if (elName) {
    elName.textContent = folderName || t('dfNoFolderSelected', {}, activeLang);
  }
  if (btnPickLbl) {
    btnPickLbl.textContent = folderName ? t('dfBtnChange', {}, activeLang) : t('dfBtnChoose', {}, activeLang);
  }
  if (elPill) {
    if (status === 'granted') {
      elPill.className = 'pill pill-running';
      elPill.textContent = t('dfStatusGranted', {}, activeLang);
    } else if (status === 'needs_permission') {
      elPill.className = 'pill pill-paused';
      elPill.textContent = t('dfStatusNeedsPerm', {}, activeLang);
    } else if (status === 'missing_folder') {
      elPill.className = 'pill pill-paused';
      elPill.textContent = t('dfStatusMissing', {}, activeLang);
    } else if (isDirect) {
      elPill.className = 'pill pill-paused';
      elPill.textContent = t('dfStatusNotConfigured', {}, activeLang);
    } else {
      elPill.className = 'pill pill-idle';
      elPill.textContent = folderName ? t('dfStatusGranted', {}, activeLang) : t('dfStatusNotConfigured', {}, activeLang);
    }
  }
  if (btnReauth) {
    btnReauth.style.display = isDirect && status === 'needs_permission' ? 'inline-flex' : 'none';
  }
  if (btnClear) {
    btnClear.style.display = isDirect || folderName ? 'inline-flex' : 'none';
  }
}

async function handlePickDirectFolder() {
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
  const modeEl = document.getElementById('set-download-mode');
  if (modeEl) {
    modeEl.value = 'direct_folder';
    customSelectSyncers.get('set-download-mode')?.();
  }
  showToast(t('dfToastConnected', { folder: res.folderName || 'XVault' }, activeLang), 'success');
}

async function handleReauthDirectFolder() {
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
}

async function handleClearDirectFolder() {
  await clearSavedFolderHandle();
  await sendMsg('DIRECT_FOLDER_UPDATED', {
    downloadMode: 'standard',
    directFolderName: '',
    autoResume: false
  });
  const modeEl = document.getElementById('set-download-mode');
  if (modeEl) {
    modeEl.value = 'standard';
    customSelectSyncers.get('set-download-mode')?.();
  }
  showToast(t('dfToastCleared', {}, activeLang), 'info');
}

document.getElementById('btn-df-pick')?.addEventListener('click', handlePickDirectFolder);
document.getElementById('btn-banner-pick-folder')?.addEventListener('click', handlePickDirectFolder);
document.getElementById('btn-banner-enable-direct')?.addEventListener('click', handlePickDirectFolder);
document.getElementById('btn-banner-dismiss-conflict')?.addEventListener('click', () => {
  sendMsg('DISMISS_CONFLICT_HINT');
});
document.getElementById('btn-df-reauth')?.addEventListener('click', handleReauthDirectFolder);
document.getElementById('btn-banner-reauth-folder')?.addEventListener('click', handleReauthDirectFolder);
document.getElementById('btn-df-clear')?.addEventListener('click', handleClearDirectFolder);

// When user selects "Direct Folder Write" in Settings, immediately open Chrome's folder picker
// starting in the default Downloads folder (or re-authorize existing handle) for a 1-step setup.
document.getElementById('set-download-mode')?.addEventListener('change', async (e) => {
  const nextMode = e.target.value;
  if (nextMode === 'direct_folder') {
    const dfStatus = currentState?.directFolderState?.status;
    if (dfStatus === 'granted') {
      await sendMsg('DIRECT_FOLDER_UPDATED', { downloadMode: 'direct_folder', autoResume: false });
      return;
    }
    const res = await pickAndSaveFolder();
    if (res.aborted || !res.ok) {
      // User cancelled picker -> revert selector cleanly back to standard mode
      e.target.value = 'standard';
      customSelectSyncers.get('set-download-mode')?.();
      if (!res.aborted) showToast(t('dfToastDenied', {}, activeLang), 'error');
      return;
    }
    await sendMsg('DIRECT_FOLDER_UPDATED', {
      downloadMode: 'direct_folder',
      directFolderName: res.folderName || '',
      autoResume: true
    });
    showToast(t('dfToastConnected', { folder: res.folderName || 'XVault' }, activeLang), 'success');
  } else {
    await sendMsg('DIRECT_FOLDER_UPDATED', { downloadMode: 'standard', autoResume: false });
  }
});

document.getElementById('btn-save-settings').addEventListener('click', async () => {
  const patch = {
    downloadMode: document.getElementById('set-download-mode')?.value || 'standard',
    language: document.getElementById('set-language')?.value || 'auto',
    theme: document.getElementById('set-theme')?.value || 'auto',
    downloadFolder: document.getElementById('set-folder').value.trim() || 'XVault',
    filenameTemplate: document.getElementById('set-template').value.trim(),
    concurrency: Math.max(1, Math.min(5, Number(document.getElementById('set-concurrency').value) || 2)),
    delayMs: Math.max(0, Number(document.getElementById('set-delay').value) || 0),
    autoScrollSpeed: document.getElementById('set-scroll-speed').value,
    scanEngine: document.getElementById('set-scan-engine').value,
    stopOnKnownThreshold: Math.max(3, Number(document.getElementById('set-stop-threshold').value) || 18),
    skipDuplicates: document.getElementById('set-skip-dup').checked,
    autoBackupEnabled: document.getElementById('set-auto-backup').checked,
    autoBackupEveryCount: Math.max(50, Number(document.getElementById('set-auto-backup-count').value) || 500),
    showNotifications: document.getElementById('set-notifications').checked,
    organizeOwnProfile: document.getElementById('set-organize-own').checked,
    ownProfileUsername: document.getElementById('set-own-username').value.replace(/^@/, '').trim(),
    bookmarksFolder: document.getElementById('set-bookmarks-folder').value.trim(),
    likesFolder: document.getElementById('set-likes-folder').value.trim(),
    ownPostsFolder: document.getElementById('set-own-posts-folder').value.trim(),
    ownFilenameTemplate: document.getElementById('set-own-template').value.trim(),
    _migratedUsernamePrefix: true
  };
  const res = await sendMsg('SAVE_SETTINGS', patch);
  if (res.ok) {
    showToast(t('settingsSavedToast', {}, activeLang), 'success');
  } else {
    showToast(t('toastSaveSettingsErr', {}, activeLang), 'error');
  }
});

// ============================================================
// CUSTOM NUMBER STEPPERS & CUSTOM STYLED DROPDOWNS
// ============================================================
document.querySelectorAll('.num-step-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    const input = document.getElementById(btn.dataset.target);
    if (!input) return;
    const step = Number(input.step) || 1;
    const min = input.min !== '' ? Number(input.min) : -Infinity;
    const max = input.max !== '' ? Number(input.max) : Infinity;
    const current = Number(input.value) || 0;
    const next = btn.dataset.step === 'up' ? current + step : current - step;
    input.value = String(Math.max(min, Math.min(max, next)));
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
});

const customSelectSyncers = new Map();

function initCustomSelects() {
  document.querySelectorAll('select.select').forEach((nativeSelect) => {
    if (nativeSelect.dataset.cselectInit) return;
    nativeSelect.dataset.cselectInit = '1';

    const wrap = document.createElement('div');
    wrap.className = 'cselect';
    nativeSelect.parentNode.insertBefore(wrap, nativeSelect);
    nativeSelect.classList.add('cselect-native');
    wrap.appendChild(nativeSelect);

    const trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.className = 'cselect-trigger';
    trigger.innerHTML = `<span class="cselect-label"></span><span class="icon icon-chevron-down cselect-arrow"></span>`;
    wrap.appendChild(trigger);

    const menu = document.createElement('div');
    menu.className = 'cselect-menu';
    wrap.appendChild(menu);

    const labelEl = trigger.querySelector('.cselect-label');

    function syncUI() {
      const selectedOpt = nativeSelect.options[nativeSelect.selectedIndex];
      labelEl.textContent = selectedOpt ? selectedOpt.textContent : '';
      menu.innerHTML = '';
      Array.from(nativeSelect.options).forEach((opt) => {
        const item = document.createElement('button');
        item.type = 'button';
        item.className = `cselect-option ${opt.value === nativeSelect.value ? 'is-selected' : ''}`;
        item.innerHTML = `<span>${escapeHtml(opt.textContent)}</span><span class="icon icon-check"></span>`;
        item.addEventListener('click', () => {
          nativeSelect.value = opt.value;
          nativeSelect.dispatchEvent(new Event('change', { bubbles: true }));
          syncUI();
          wrap.classList.remove('is-open');
        });
        menu.appendChild(item);
      });
    }

    trigger.addEventListener('click', (e) => {
      e.stopPropagation();
      const willOpen = !wrap.classList.contains('is-open');
      document.querySelectorAll('.cselect.is-open').forEach((el) => el.classList.remove('is-open'));
      if (willOpen) wrap.classList.add('is-open');
    });

    nativeSelect.addEventListener('change', syncUI);
    customSelectSyncers.set(nativeSelect.id, syncUI);
    syncUI();
  });

  document.addEventListener('click', () => {
    document.querySelectorAll('.cselect.is-open').forEach((el) => el.classList.remove('is-open'));
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      document.querySelectorAll('.cselect.is-open').forEach((el) => el.classList.remove('is-open'));
    }
  });
}

initCustomSelects();

document.getElementById('ov-support-dismiss')?.addEventListener('click', async () => {
  const milestone = currentState?.supportReminder?.milestone || 0;
  await sendMsg('SUPPORT_REMINDER_ACTION', { action: 'dismiss', milestone });
});

document.getElementById('ov-support-link')?.addEventListener('click', () => {
  const milestone = currentState?.supportReminder?.milestone || 0;
  sendMsg('SUPPORT_REMINDER_ACTION', { action: 'click', milestone });
});

// ============================================================
// LIVE UPDATES & BOOT
// ============================================================
chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type === 'STATE_UPDATED') {
    renderState(msg.payload);
  }
});

sendMsg('GET_STATE').then((res) => {
  if (res.ok) {
    renderState(res.data);
    populateSettingsForm();
  }
});
