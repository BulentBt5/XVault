import { formatRelativeTimeTR, formatCompactCount, applyThemeToDocument } from '../shared/settings.js';
import { resolveLanguage, t, applyI18nToDocument } from '../shared/i18n.js';

let activeLang = resolveLanguage('auto');
applyI18nToDocument(activeLang);
applyThemeToDocument('auto');

const elStatusPill = document.getElementById('status-pill');
const elDownloaded = document.getElementById('kpi-downloaded');
const elQueued = document.getElementById('kpi-queued');
const elQueueSummary = document.getElementById('queue-summary');
const elQueuePercent = document.getElementById('queue-percent');
const elQueueProgress = document.getElementById('queue-progress');
const btnTogglePause = document.getElementById('btn-toggle-pause');
const btnClearDone = document.getElementById('btn-clear-done');
const btnQuickBackup = document.getElementById('btn-quick-backup');
const btnOpenSidepanel = document.getElementById('btn-open-sidepanel');
const btnOpenDashboard = document.getElementById('btn-open-dashboard');
const elLastBackup = document.getElementById('last-backup-text');
const elTrackedProfiles = document.getElementById('tracked-profiles-text');
const elPopupVersion = document.getElementById('popup-version');
const elBackupReminder = document.getElementById('popup-backup-reminder');
const elReminderText = document.getElementById('popup-reminder-text');

if (elPopupVersion && typeof chrome !== 'undefined' && chrome.runtime?.getManifest) {
  elPopupVersion.textContent = `v${chrome.runtime.getManifest().version}`;
  elPopupVersion.style.cursor = 'pointer';
  elPopupVersion.style.userSelect = 'none';
  let verClickCount = 0;
  let verClickTimer = null;
  elPopupVersion.addEventListener('click', async () => {
    verClickCount++;
    if (verClickTimer) clearTimeout(verClickTimer);
    if (verClickCount >= 5) {
      verClickCount = 0;
      await sendMsg('SET_DEV_MODE', { enabled: true });
      await sendMsg('OPEN_DASHBOARD', { view: 'dev' });
      window.close();
      return;
    }
    const remaining = 5 - verClickCount;
    if (verClickCount >= 2 && remaining > 0) {
      showToast(t('devToastStepsLeft', { n: remaining }, activeLang), 'info');
    }
    verClickTimer = setTimeout(() => {
      verClickCount = 0;
    }, 2500);
  });
}

let currentState = null;
let currentWindowId = null;

if (typeof chrome !== 'undefined' && chrome.windows?.getCurrent) {
  chrome.windows.getCurrent((win) => {
    if (win?.id) currentWindowId = win.id;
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
  const existing = document.querySelector('.ext-toast');
  if (existing) existing.remove();
  const el = document.createElement('div');
  el.className = `ext-toast is-${kind}`;
  el.textContent = msg;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 2600);
}

function render(state) {
  if (!state) return;
  currentState = state;
  activeLang = resolveLanguage(state.settings?.language || 'auto');
  applyI18nToDocument(activeLang);
  applyThemeToDocument(state.settings?.theme || 'auto');

  const q = state.stats?.queueStats || {};
  const remaining = (q.pending || 0) + (q.downloading || 0) + (q.paused || 0);
  const completedInQueue = q.completed || 0;
  const totalInQueue = remaining + completedInQueue + (q.failed || 0);
  const pct = totalInQueue > 0 ? Math.round((completedInQueue / totalInQueue) * 100) : 0;

  const totalDl = state.stats?.totalDownloaded || 0;
  elDownloaded.textContent = formatCompactCount(totalDl);
  elDownloaded.title = String(totalDl);
  elQueued.textContent = formatCompactCount(remaining);
  elQueued.title = String(remaining);

  elQueueProgress.style.width = `${pct}%`;
  elQueueProgress.classList.toggle('is-paused', Boolean(state.isPaused));
  elQueuePercent.textContent = `${pct}%`;

  if (state.bulkScanState?.active) {
    const b = state.bulkScanState;
    const scanTarget =
      b.taskKey === 'bookmarks' || b.username === 'bookmarks'
        ? t('spTaskBookmarks', {}, activeLang)
        : b.taskKey === 'likes'
        ? t('spTaskLikes', {}, activeLang)
        : `@${b.username}`;
    if (state.isPaused) {
      elQueueSummary.textContent = `${t('statusPaused', {}, activeLang)} (${scanTarget})`;
    } else if (b.paused) {
      elQueueSummary.textContent =
        remaining > 0
          ? `${t('statusScanPaused', {}, activeLang)} (${formatCompactCount(completedInQueue)}/${formatCompactCount(totalInQueue)})`
          : `${t('statusScanPaused', {}, activeLang)} (${scanTarget})`;
    } else {
      elQueueSummary.textContent = `${t('statusScanning', {}, activeLang)} ${scanTarget} (${formatCompactCount(b.scannedCount)})`;
    }
  } else if (remaining > 0) {
    elQueueSummary.textContent = state.isPaused
      ? `${t('statusPaused', {}, activeLang)} (${formatCompactCount(remaining)})`
      : `${t('statusDownloading', {}, activeLang)} (${formatCompactCount(completedInQueue)}/${formatCompactCount(totalInQueue)})`;
  } else if ((q.failed || 0) > 0) {
    elQueueSummary.textContent = `${formatCompactCount(q.failed)} ${t('statusFailed', {}, activeLang)} ⚠`;
  } else if (completedInQueue > 0) {
    elQueueSummary.textContent = `${formatCompactCount(completedInQueue)} ${t('statusCompleted', {}, activeLang)} ✓`;
  } else {
    elQueueSummary.textContent = t('noActiveDownload', {}, activeLang);
  }

  // Status pill & Pause / Resume / Completed / Ready button states (unified with HUD Card & Side Panel)
  const bulk = state.bulkScanState || {};
  const isBusy = remaining > 0 || Boolean(bulk.active);
  const isEffectivelyPaused = Boolean(state.isPaused || (bulk.active && bulk.paused));

  if (state.isPaused && isBusy) {
    elStatusPill.className = 'pill pill-paused';
    elStatusPill.innerHTML = `<span class="dot"></span>${t('statusPaused', {}, activeLang)}`;
  } else if (bulk.active && bulk.paused) {
    elStatusPill.className = 'pill pill-paused';
    elStatusPill.innerHTML = `<span class="dot"></span>${t('statusScanPaused', {}, activeLang)}`;
  } else if (isBusy) {
    elStatusPill.className = 'pill pill-running';
    elStatusPill.innerHTML = `<span class="dot"></span>${t('statusActive', {}, activeLang)}`;
  } else {
    elStatusPill.className = 'pill pill-idle';
    elStatusPill.innerHTML = `<span class="dot"></span>${t('statusReady', {}, activeLang)}`;
  }

  btnTogglePause.disabled = !isBusy;
  if (!isBusy) {
    btnTogglePause.title = '';
    if (completedInQueue > 0) {
      btnTogglePause.className = 'btn btn-success btn-sm';
      btnTogglePause.innerHTML = `<span class="icon icon-check icon-sm"></span> <span>${t('statusCompleted', {}, activeLang)}</span>`;
    } else {
      btnTogglePause.className = 'btn btn-secondary btn-sm';
      btnTogglePause.innerHTML = `<span class="icon icon-check icon-sm"></span> <span>${t('statusReady', {}, activeLang)}</span>`;
    }
  } else if (isEffectivelyPaused) {
    btnTogglePause.className = 'btn btn-primary btn-sm';
    btnTogglePause.title = t(bulk.active ? 'tipResumeScan' : 'tipResumeDownloads', {}, activeLang);
    btnTogglePause.innerHTML = `<span class="icon icon-download icon-sm is-resume-anim"></span> <span>${t('btnResume', {}, activeLang)}</span>`;
  } else {
    btnTogglePause.className = 'btn btn-warn btn-sm';
    btnTogglePause.title = t(bulk.active ? 'tipPauseScan' : 'tipPauseDownloads', {}, activeLang);
    btnTogglePause.innerHTML = `<span class="icon icon-pause icon-sm"></span> <span>${t('btnPause', {}, activeLang)}</span>`;
  }

  // Secondary button: Cancel active queue when busy (locked until paused), or Clear completed when idle
  if (isBusy) {
    btnClearDone.dataset.role = 'cancel-queue';
    btnClearDone.disabled = false;
    btnClearDone.innerHTML = `<span class="icon icon-x icon-sm"></span> <span>${t('btnCancel', {}, activeLang)}</span>`;
    if (isEffectivelyPaused) {
      btnClearDone.className = 'btn btn-danger btn-sm';
      btnClearDone.setAttribute('aria-disabled', 'false');
      btnClearDone.title = t('tipCancelQueue', {}, activeLang);
    } else {
      btnClearDone.className = 'btn btn-danger btn-sm is-locked';
      btnClearDone.setAttribute('aria-disabled', 'true');
      btnClearDone.title = t('tipCancelLocked', {}, activeLang);
    }
  } else {
    btnClearDone.dataset.role = 'clear-completed';
    btnClearDone.removeAttribute('aria-disabled');
    btnClearDone.className = 'btn btn-secondary btn-sm';
    btnClearDone.disabled = completedInQueue === 0;
    btnClearDone.title = t('tipClearDone', {}, activeLang);
    btnClearDone.innerHTML = `<span class="icon icon-trash-2 icon-sm"></span> <span>${t('btnClear', {}, activeLang)}</span>`;
  }

  elLastBackup.textContent = formatRelativeTimeTR(state.settings?.lastBackupAt, activeLang);
  const profCount = state.stats?.trackedProfiles || 0;
  elTrackedProfiles.textContent = t('trackedProfilesCount', { n: formatCompactCount(profCount) }, activeLang);

  // Direct Folder health alert banner
  const elFolderAlert = document.getElementById('popup-folder-alert');
  const elFolderAlertText = document.getElementById('popup-folder-alert-text');
  const dfStatus = state.directFolderState?.status;
  const hasFolderIssue =
    state.settings?.downloadMode === 'direct_folder' &&
    dfStatus &&
    dfStatus !== 'granted' &&
    dfStatus !== 'inactive';
  if (elFolderAlert && hasFolderIssue) {
    elFolderAlert.classList.add('is-visible');
    const folderName = state.directFolderState?.folderName || state.settings?.directFolderName || 'XVault';
    if (elFolderAlertText) {
      if (dfStatus === 'needs_permission') {
        elFolderAlertText.textContent = t('dfBannerNeedsPermDesc', { folder: folderName }, activeLang);
      } else if (dfStatus === 'missing_folder') {
        elFolderAlertText.textContent = t('dfBannerMissingDesc', { folder: folderName }, activeLang);
      } else {
        elFolderAlertText.textContent = t('dfBannerNotConfiguredDesc', {}, activeLang);
      }
    }
  } else if (elFolderAlert) {
    elFolderAlert.classList.remove('is-visible');
  }

  // Standard-mode extension conflict alert
  const elConflictAlert = document.getElementById('popup-conflict-alert');
  const elConflictActual = document.getElementById('popup-conflict-actual');
  const showConflict =
    state.settings?.downloadMode !== 'direct_folder' &&
    Boolean(state.filenameConflictState?.detected);
  if (elConflictAlert) {
    elConflictAlert.classList.toggle('is-visible', showConflict);
    if (elConflictActual) {
      const rawActual = String(state.filenameConflictState?.actualPath || '').replace(/\\/g, '/');
      const dlIdx = rawActual.toLowerCase().lastIndexOf('/downloads/');
      const shortActual = dlIdx >= 0 ? rawActual.slice(dlIdx + 1) : rawActual.split('/').slice(-2).join('/');
      if (showConflict && shortActual) {
        elConflictActual.style.display = 'block';
        elConflictActual.textContent = t('dfConflictActualPath', { path: shortActual }, activeLang);
      } else {
        elConflictActual.style.display = 'none';
      }
    }
  }

  // First-install Permanent Folder setup alert
  const elSetupAlert = document.getElementById('popup-setup-alert');
  if (elSetupAlert) {
    const showSetup =
      state.settings?.downloadMode !== 'direct_folder' &&
      !state.settings?.directFolderName &&
      !state.settings?.setupBannerDismissed &&
      !showConflict &&
      !hasFolderIssue;
    elSetupAlert.classList.toggle('is-visible', showSetup);
  }

  // Update available banner
  const elUpd = document.getElementById('popup-update-banner');
  const elUpdText = document.getElementById('popup-update-text');
  const elUpdLink = document.getElementById('popup-update-link');
  if (elUpd && state.updateInfo?.hasUpdate) {
    elUpd.classList.add('is-visible');
    if (elUpdText) elUpdText.textContent = t('updAvailableShort', { v: state.updateInfo.latestVersion }, activeLang);
    if (elUpdLink) elUpdLink.href = state.updateInfo.downloadUrl || state.updateInfo.releaseUrl || '#';
  } else if (elUpd) {
    elUpd.classList.remove('is-visible');
  }

  // Post-update "What's New" banner
  const elWn = document.getElementById('popup-whats-new');
  const elWnText = document.getElementById('popup-whats-new-text');
  if (elWn && state.whatsNew?.version) {
    elWn.classList.add('is-visible');
    if (elWnText) elWnText.textContent = t('whatsNewTitle', { v: state.whatsNew.version }, activeLang);
  } else if (elWn) {
    elWn.classList.remove('is-visible');
  }

  // Backup reminder badge
  const rem = state.backupReminder;
  if (elBackupReminder && rem?.needed) {
    elBackupReminder.classList.add('is-visible');
    if (elReminderText) {
      elReminderText.textContent = t(
        'backupReminderShort',
        { n: formatCompactCount(rem.newSinceLastBackup) },
        activeLang
      );
    }
  } else if (elBackupReminder) {
    elBackupReminder.classList.remove('is-visible');
  }

  // Gentle milestone Buy Me a Coffee card (hidden while update/backup banner is active to avoid clutter)
  const elSup = document.getElementById('popup-support-reminder');
  const elSupText = document.getElementById('popup-support-text');
  const sup = state.supportReminder;
  const hasOtherBanner = Boolean(state.updateInfo?.hasUpdate || state.whatsNew?.version || rem?.needed);
  if (elSup && sup?.needed && !hasOtherBanner) {
    elSup.classList.add('is-visible');
    if (elSupText) {
      elSupText.textContent = t(
        'supportMilestoneShort',
        { n: formatCompactCount(sup.totalDownloaded || sup.milestone) },
        activeLang
      );
    }
  } else if (elSup) {
    elSup.classList.remove('is-visible');
  }
}

const elPopupConfirmModal = document.getElementById('popup-confirm-modal');

function openPopupCancelModal({ scanActive = false, remainingCount = 0 } = {}) {
  if (!elPopupConfirmModal) return;
  const numRemaining = Math.max(0, Number(remainingCount) || 0);
  const countLabel = formatCompactCount(Math.max(1, numRemaining));
  const hasScanAndQueue = Boolean(scanActive && numRemaining > 0);
  const hasScanOnly = Boolean(scanActive && numRemaining === 0);

  const titleEl = document.getElementById('popup-confirm-title');
  const bodyEl = document.getElementById('popup-confirm-body');
  const actionsEl = document.getElementById('popup-confirm-actions');
  const finishScanBtn = document.getElementById('btn-popup-confirm-finish-scan');
  const keepBtn = document.getElementById('btn-popup-confirm-keep');
  const confirmBtn = document.getElementById('btn-popup-confirm-cancel');

  if (titleEl) titleEl.textContent = t('confirmCancelQueueTitle', {}, activeLang);
  if (bodyEl) {
    if (hasScanAndQueue) {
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
      ? `<span class="icon icon-check icon-sm"></span> <span>${t('btnFinishPausedScan', {}, activeLang)}</span>`
      : `<span class="icon icon-download icon-sm is-resume-anim"></span> <span>${t('btnFinishScanKeepQueue', { n: countLabel }, activeLang)}</span>`;
  }
  if (keepBtn) keepBtn.textContent = t('btnKeepQueue', {}, activeLang);
  if (confirmBtn) {
    confirmBtn.style.display = hasScanOnly ? 'none' : 'inline-flex';
    const cancelText = t(hasScanAndQueue ? 'btnCancelAllAndClear' : 'btnConfirmCancelQueue', {}, activeLang);
    confirmBtn.innerHTML = `<span class="icon icon-x icon-sm"></span> <span>${cancelText}</span>`;
  }
  elPopupConfirmModal.classList.add('is-open');
}

document.getElementById('btn-popup-confirm-keep')?.addEventListener('click', () => {
  elPopupConfirmModal?.classList.remove('is-open');
});
elPopupConfirmModal?.addEventListener('click', (e) => {
  if (e.target === elPopupConfirmModal) elPopupConfirmModal.classList.remove('is-open');
});
document.getElementById('btn-popup-confirm-finish-scan')?.addEventListener('click', async (e) => {
  const mode = e.currentTarget?.dataset?.mode || 'scan-and-queue';
  elPopupConfirmModal?.classList.remove('is-open');
  await sendMsg('STOP_SCAN_AND_RESUME');
  const res = await sendMsg('GET_STATE');
  if (res.ok) render(res.data);
  showToast(t(mode === 'scan-only' ? 'statusCompleted' : 'toastScanFinishedDownloading', {}, activeLang), 'success');
});
document.getElementById('btn-popup-confirm-cancel')?.addEventListener('click', async () => {
  elPopupConfirmModal?.classList.remove('is-open');
  await sendMsg('CANCEL_ACTIVE_QUEUE');
  const res = await sendMsg('GET_STATE');
  if (res.ok) render(res.data);
  showToast(t('toastQueueCanceled', {}, activeLang), 'info');
});

btnTogglePause.addEventListener('click', async () => {
  if (!currentState) return;
  const bulk = currentState.bulkScanState || {};
  const isPaused = Boolean(currentState.isPaused || (bulk.active && bulk.paused));
  const type = isPaused ? 'RESUME_QUEUE' : 'PAUSE_QUEUE';
  const res = await sendMsg(type);
  if (res.ok) render(res.data);
});

btnClearDone.addEventListener('click', async () => {
  if (!currentState) return;
  if (btnClearDone.dataset.role === 'cancel-queue') {
    const q = currentState.stats?.queueStats || {};
    const remaining = (q.pending || 0) + (q.downloading || 0) + (q.paused || 0);
    const bulk = currentState.bulkScanState || {};
    const isPaused = Boolean(currentState.isPaused || (bulk.active && bulk.paused));
    if (!isPaused) {
      showToast(t('toastPauseFirstToCancel', {}, activeLang), 'warn');
      return;
    }
    openPopupCancelModal({
      scanActive: Boolean(bulk.active),
      remainingCount: remaining
    });
    return;
  }
  await sendMsg('CLEAR_COMPLETED');
  const res = await sendMsg('GET_STATE');
  if (res.ok) render(res.data);
  showToast(t('clearedCompletedToast', {}, activeLang), 'info');
});

btnQuickBackup.addEventListener('click', async () => {
  const res = await sendMsg('EXPORT_BACKUP', {
    includeQueue: true,
    includeSettings: true,
    saveToFolder: true
  });
  if (!res.ok) {
    showToast(t('backupCreateErr', {}, activeLang), 'error');
    return;
  }
  const { backup } = res.data;
  showToast(t('backupDownloadedToast', { n: backup.stats.downloadedCount }, activeLang), 'success');
});

btnOpenSidepanel.addEventListener('click', () => {
  if (chrome.sidePanel?.open && currentWindowId !== null) {
    chrome.sidePanel
      .open({ windowId: currentWindowId })
      .then(() => window.close())
      .catch((err) => showToast(t('sidePanelOpenErr', { err: err?.message || '' }, activeLang), 'error'));
  } else {
    showToast(t('sidePanelWindowErr', {}, activeLang), 'warn');
  }
});

document.getElementById('popup-folder-fix-btn')?.addEventListener('click', async () => {
  await sendMsg('OPEN_DASHBOARD', { view: 'settings' });
  window.close();
});

document.getElementById('popup-conflict-fix-btn')?.addEventListener('click', async () => {
  await sendMsg('OPEN_DASHBOARD', { view: 'settings' });
  window.close();
});
document.getElementById('popup-conflict-dismiss')?.addEventListener('click', () => {
  sendMsg('DISMISS_CONFLICT_HINT');
});

document.getElementById('popup-setup-btn')?.addEventListener('click', async () => {
  if (chrome.sidePanel?.open && currentWindowId !== null) {
    chrome.sidePanel
      .open({ windowId: currentWindowId })
      .then(() => window.close())
      .catch(async () => {
        await sendMsg('OPEN_DASHBOARD', { view: 'settings' });
        window.close();
      });
  } else {
    await sendMsg('OPEN_DASHBOARD', { view: 'settings' });
    window.close();
  }
});
document.getElementById('popup-setup-dismiss')?.addEventListener('click', () => {
  sendMsg('SAVE_SETTINGS', { setupBannerDismissed: true });
});

btnOpenDashboard.addEventListener('click', async () => {
  await sendMsg('OPEN_DASHBOARD');
  window.close();
});

document.getElementById('popup-whats-new-btn')?.addEventListener('click', async () => {
  const ver = currentState?.whatsNew?.version || '';
  await sendMsg('DISMISS_WHATS_NEW');
  await sendMsg('OPEN_DASHBOARD', { view: ver ? `guide:changelog:v${ver}` : 'guide:changelog' });
  window.close();
});

document.getElementById('popup-support-dismiss')?.addEventListener('click', async () => {
  const milestone = currentState?.supportReminder?.milestone || 0;
  await sendMsg('SUPPORT_REMINDER_ACTION', { action: 'dismiss', milestone });
});

document.getElementById('popup-support-link')?.addEventListener('click', () => {
  const milestone = currentState?.supportReminder?.milestone || 0;
  sendMsg('SUPPORT_REMINDER_ACTION', { action: 'click', milestone });
});

chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type === 'STATE_UPDATED') {
    render(msg.payload);
  }
});

sendMsg('GET_STATE').then((res) => {
  if (res.ok) render(res.data);
});
