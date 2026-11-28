/**
 * XVault — GitHub Releases Update Checker & What's New Tracker
 * Checks GitHub Releases API periodically (max once per 12h automatically, or on demand)
 * and tracks post-update "What's New" banners via chrome.runtime.onInstalled.
 */

// Set your GitHub repository here as 'owner/repo' (e.g. 'yourname/xvault-downloader')
export const GITHUB_REPO = 'BulentBt5/XVault';

const UPDATE_CACHE_KEY = 'xvault_update_info';
const WHATS_NEW_KEY = 'xvault_whats_new';
const AUTO_CHECK_INTERVAL_MS = 12 * 60 * 60 * 1000; // 12 hours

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
  if (typeof chrome === 'undefined' || !chrome.storage?.local) {
    return { configured: Boolean(GITHUB_REPO), hasUpdate: false, currentVersion: getCurrentExtensionVersion() };
  }
  const stored = await chrome.storage.local.get(UPDATE_CACHE_KEY);
  const cached = stored[UPDATE_CACHE_KEY] || null;
  const currentVersion = getCurrentExtensionVersion();

  if (!cached) {
    return { configured: Boolean(GITHUB_REPO), hasUpdate: false, currentVersion };
  }

  const isNewer = Boolean(cached.latestVersion && compareVersions(cached.latestVersion, currentVersion) > 0);
  const dismissed = Boolean(cached.dismissedVersion && cached.dismissedVersion === cached.latestVersion);
  return {
    ...cached,
    configured: Boolean(GITHUB_REPO),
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
  const repo = (repoOverride || GITHUB_REPO || '').trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\/+$/, '');
  const currentVersion = getCurrentExtensionVersion();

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
