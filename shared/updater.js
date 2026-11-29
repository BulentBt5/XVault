/**
 * XVault — GitHub Releases Update Checker & What's New Tracker
 * Checks GitHub Releases API periodically (max once per 12h automatically, or on demand)
 * and tracks post-update "What's New" banners via chrome.runtime.onInstalled.
 */

// Set your GitHub repository here as 'owner/repo' (e.g. 'yourname/xvault-downloader')
export const GITHUB_REPO = 'BulentBt5/XVault';
export const SUPPORT_URL = 'https://buymeacoffee.com/bulentbengi';

const UPDATE_CACHE_KEY = 'xvault_update_info';
const WHATS_NEW_KEY = 'xvault_whats_new';
const SUPPORT_REMINDER_KEY = 'xvault_support_reminder';
const AUTO_CHECK_INTERVAL_MS = 12 * 60 * 60 * 1000; // 12 hours
const SUPPORT_MILESTONES = [100, 500, 1500, 5000, 15000, 50000];
const SUPPORT_DISMISS_COOLDOWN_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const SUPPORT_CLICK_COOLDOWN_MS = 90 * 24 * 60 * 60 * 1000; // 90 days

/**
 * Returns true when installed from Chrome Web Store / Edge Add-ons
 * (store-managed builds receive manifest.update_url automatically and self-update via the browser).
 */
export function isStoreManagedExtension() {
  try {
    if (typeof chrome !== 'undefined' && chrome.runtime?.getManifest) {
      return Boolean(chrome.runtime.getManifest().update_url);
    }
  } catch {
    // ignore
  }
  return false;
}

/**
 * Compare two semantic version strings (e.g. 'v1.8.0' vs '1.7.4').
 * Returns 1 if a > b, -1 if a < b, 0 if equal.
 */
export function compareVersions(a, b) {
  const parse = (v) =>
    String(v || '0')
      .trim()
      .replace(/^v/i, '')
      .split('-')[0]
      .split('.')
      .map((n) => parseInt(n, 10) || 0);

  const pa = parse(a);
  const pb = parse(b);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i++) {
    const na = pa[i] || 0;
    const nb = pb[i] || 0;
    if (na > nb) return 1;
    if (na < nb) return -1;
  }
  return 0;
}

export function getCurrentExtensionVersion() {
  if (typeof chrome !== 'undefined' && chrome.runtime?.getManifest) {
    return chrome.runtime.getManifest().version || '0.0.0';
  }
  return '0.0.0';
}

export async function getCachedUpdateInfo() {
  const currentVersion = getCurrentExtensionVersion();
  if (isStoreManagedExtension()) {
    return { configured: false, storeManaged: true, hasUpdate: false, isNewer: false, currentVersion };
  }
  if (typeof chrome === 'undefined' || !chrome.storage?.local) {
    return { configured: Boolean(GITHUB_REPO), storeManaged: false, hasUpdate: false, currentVersion };
  }
  const stored = await chrome.storage.local.get(UPDATE_CACHE_KEY);
  const cached = stored[UPDATE_CACHE_KEY] || null;

  if (!cached) {
    return { configured: Boolean(GITHUB_REPO), storeManaged: false, hasUpdate: false, currentVersion };
  }

  const isNewer = Boolean(cached.latestVersion && compareVersions(cached.latestVersion, currentVersion) > 0);
  const dismissed = Boolean(cached.dismissedVersion && cached.dismissedVersion === cached.latestVersion);
  return {
    ...cached,
    configured: Boolean(GITHUB_REPO),
    storeManaged: false,
    currentVersion,
    hasUpdate: isNewer && !dismissed,
    isNewer
  };
}

/**
 * Query GitHub Releases API for the latest release.
 * Respects a 12-hour cache unless force=true.
 */
export async function checkForUpdates({ force = false, repoOverride = '' } = {}) {
  const currentVersion = getCurrentExtensionVersion();
  if (isStoreManagedExtension()) {
    return {
      configured: false,
      storeManaged: true,
      hasUpdate: false,
      isNewer: false,
      currentVersion,
      checkedAt: Date.now()
    };
  }
  const repo = (repoOverride || GITHUB_REPO || '').trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\/+$/, '');

  if (!repo) {
    return {
      configured: false,
      hasUpdate: false,
      isNewer: false,
      currentVersion,
      checkedAt: Date.now()
    };
  }

  const prev = await getCachedUpdateInfo();
  if (!force && prev.checkedAt && Date.now() - prev.checkedAt < AUTO_CHECK_INTERVAL_MS) {
    return prev;
  }

  try {
    const res = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, {
      headers: { Accept: 'application/vnd.github+json' },
      cache: 'no-store'
    });

    if (!res.ok) {
      return {
        ...prev,
        configured: true,
        currentVersion,
        error: `HTTP ${res.status}`,
        checkedAt: Date.now()
      };
    }

    const data = await res.json();
    const latestVersion = String(data.tag_name || data.name || '').replace(/^v/i, '').trim();
    const releaseUrl = data.html_url || `https://github.com/${repo}/releases`;
    const zipAsset = Array.isArray(data.assets)
      ? data.assets.find((a) => /\.zip$/i.test(a.name || '') && a.browser_download_url)
      : null;
    const downloadUrl = zipAsset ? zipAsset.browser_download_url : releaseUrl;
    const isNewer = Boolean(latestVersion && compareVersions(latestVersion, currentVersion) > 0);
    const dismissedVersion = prev.dismissedVersion || null;

    const info = {
      configured: true,
      repo,
      currentVersion,
      latestVersion,
      releaseName: data.name || `v${latestVersion}`,
      releaseNotes: String(data.body || '').trim().slice(0, 400),
      releaseUrl,
      downloadUrl,
      publishedAt: data.published_at || null,
      checkedAt: Date.now(),
      dismissedVersion,
      isNewer,
      hasUpdate: isNewer && dismissedVersion !== latestVersion,
      error: null
    };

    if (typeof chrome !== 'undefined' && chrome.storage?.local) {
      await chrome.storage.local.set({ [UPDATE_CACHE_KEY]: info });
    }
    return info;
  } catch (err) {
    return {
      ...prev,
      configured: true,
      currentVersion,
      error: err?.message || 'Network error',
      checkedAt: Date.now()
    };
  }
}

export async function dismissUpdateVersion(version) {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) return;
  const stored = await chrome.storage.local.get(UPDATE_CACHE_KEY);
  const cached = stored[UPDATE_CACHE_KEY] || {};
  cached.dismissedVersion = String(version || cached.latestVersion || '');
  cached.hasUpdate = false;
  await chrome.storage.local.set({ [UPDATE_CACHE_KEY]: cached });
}

export async function recordWhatsNew(previousVersion) {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) return;
  const currentVersion = getCurrentExtensionVersion();
  if (!previousVersion || previousVersion === currentVersion) return;
  await chrome.storage.local.set({
    [WHATS_NEW_KEY]: {
      version: currentVersion,
      previousVersion,
      updatedAt: Date.now(),
      dismissed: false
    }
  });
}

export async function getWhatsNewInfo() {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) return null;
  const stored = await chrome.storage.local.get(WHATS_NEW_KEY);
  const info = stored[WHATS_NEW_KEY] || null;
  if (!info || info.dismissed) return null;
  if (info.version !== getCurrentExtensionVersion()) return null;
  return info;
}

export async function dismissWhatsNew() {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) return;
  const stored = await chrome.storage.local.get(WHATS_NEW_KEY);
  const info = stored[WHATS_NEW_KEY];
  if (info) {
    info.dismissed = true;
    await chrome.storage.local.set({ [WHATS_NEW_KEY]: info });
  }
}

/**
 * Compute gentle, Chrome-Web-Store-compliant Buy Me a Coffee milestone reminder state.
 * Shows only inside Popup/Dashboard at major download milestones (100, 500, 1500, 5000, ...),
 * with a 30-day cooldown after dismiss and 90-day cooldown after clicking support.
 */
export function evaluateSupportMilestone(totalDownloaded, state = {}, now = Date.now()) {
  const count = Math.max(0, Number(totalDownloaded) || 0);
  let reached = 0;
  for (const m of SUPPORT_MILESTONES) {
    if (count >= m) reached = m;
  }
  if (!reached) {
    return { needed: false, milestone: 0, totalDownloaded: count, supportUrl: SUPPORT_URL };
  }
  const lastClickedAt = Number(state.lastClickedAt) || 0;
  if (lastClickedAt && now - lastClickedAt < SUPPORT_CLICK_COOLDOWN_MS) {
    return { needed: false, milestone: reached, totalDownloaded: count, supportUrl: SUPPORT_URL };
  }
  const lastDismissedMilestone = Number(state.lastDismissedMilestone) || 0;
  if (lastDismissedMilestone >= reached) {
    return { needed: false, milestone: reached, totalDownloaded: count, supportUrl: SUPPORT_URL };
  }
  const lastDismissedAt = Number(state.lastDismissedAt) || 0;
  if (lastDismissedAt && now - lastDismissedAt < SUPPORT_DISMISS_COOLDOWN_MS) {
    return { needed: false, milestone: reached, totalDownloaded: count, supportUrl: SUPPORT_URL };
  }
  return { needed: true, milestone: reached, totalDownloaded: count, supportUrl: SUPPORT_URL };
}

export async function getSupportReminderInfo(totalDownloaded) {
  let state = {};
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    const stored = await chrome.storage.local.get(SUPPORT_REMINDER_KEY);
    state = stored[SUPPORT_REMINDER_KEY] || {};
  }
  return evaluateSupportMilestone(totalDownloaded, state);
}

export async function recordSupportAction(action = 'dismiss', milestone = 0) {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) return;
  const stored = await chrome.storage.local.get(SUPPORT_REMINDER_KEY);
  const prev = stored[SUPPORT_REMINDER_KEY] || {};
  const now = Date.now();
  const next = {
    ...prev,
    lastDismissedMilestone: Math.max(Number(prev.lastDismissedMilestone) || 0, Number(milestone) || 0),
    lastDismissedAt: now
  };
  if (action === 'click') {
    next.lastClickedAt = now;
  }
  await chrome.storage.local.set({ [SUPPORT_REMINDER_KEY]: next });
}
