/**
 * XVault — Shared Settings & Utilities
 */

import { resolveLanguage, getCollectionFoldersForLang, t } from './i18n.js';

export const DEFAULT_SETTINGS = {
  language: 'auto', // 'auto' (browser/system, fallback 'en') | 'en' | 'tr'
  theme: 'auto', // 'auto' (follow OS/browser theme) | 'dark' | 'light'
  downloadMode: 'standard', // 'standard' (chrome.downloads) | 'direct_folder' (File System Access API)
  directFolderName: '', // display name of user-selected directory handle
  setupBannerDismissed: false, // one-time permanent folder onboarding card in Popup & Side Panel
  downloadFolder: 'XVault',
  filenameTemplate: '{folder}/{username}/{username}_{date}_{tweetId}_{index}.{ext}',
  ownFilenameTemplate: '{folder}/{owner}/{collection}/{username}/{username}_{date}_{tweetId}_{index}.{ext}',
  concurrency: 2,
  delayMs: 450,
  skipDuplicates: true,
  mediaTypes: {
    photo: true,
    video: true,
    animated_gif: true
  },
  autoScrollSpeed: 'normal', // 'slow' | 'normal' | 'fast'
  scanEngine: 'hybrid', // 'hybrid' | 'api' | 'scroll'
  stopOnKnownThreshold: 18,  // consecutive known tweets before stopping in 'new_only' mode
  showNotifications: true,
  autoBackupEnabled: true,
  autoBackupEveryCount: 500,
  backupReminderDays: 7,
  downloadsAtLastBackup: 0,
  lastBackupAt: null,
  // Own Profile Organization (Bookmarks, Likes, Own Posts)
  // Empty subfolder names = auto-localized by X page / extension language (e.g. Bookmarks/Likes/Posts or Yer_Isaretleri/Begeniler/Gonderiler)
  organizeOwnProfile: true,
  ownProfileUsername: '', // empty = auto-detect logged-in X username
  bookmarksFolder: '',
  likesFolder: '',
  ownPostsFolder: ''
};

export const SCROLL_SPEED_CONFIG = {
  slow: { stepPx: 750, intervalMs: 1400, maxIdleRounds: 10 },
  normal: { stepPx: 1100, intervalMs: 950, maxIdleRounds: 8 },
  fast: { stepPx: 1500, intervalMs: 650, maxIdleRounds: 7 }
};

export async function getSettings() {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) {
    return { ...DEFAULT_SETTINGS, mediaTypes: { ...DEFAULT_SETTINGS.mediaTypes } };
  }
  const result = await chrome.storage.local.get('xvault_settings');
  const saved = result.xvault_settings || {};
  // One-time gentle migration from old v1.0 default template to v1.5.2 username-prefixed filename default
  if (saved.filenameTemplate === '{folder}/{username}/{date}_{tweetId}_{index}.{ext}' && !saved._migratedUsernamePrefix) {
    saved.filenameTemplate = DEFAULT_SETTINGS.filenameTemplate;
    saved._migratedUsernamePrefix = true;
    await chrome.storage.local.set({ xvault_settings: saved });
  }
  return {
    ...DEFAULT_SETTINGS,
    ...saved,
    mediaTypes: {
      ...DEFAULT_SETTINGS.mediaTypes,
      ...(saved.mediaTypes || {})
    }
  };
}

let _saveSettingsChain = Promise.resolve();

export function saveSettings(partial) {
  const run = async () => {
    const current = await getSettings();
    const next = {
      ...current,
      ...partial,
      mediaTypes: {
        ...current.mediaTypes,
        ...(partial?.mediaTypes || {})
      }
    };
    if (typeof chrome !== 'undefined' && chrome.storage?.local) {
      await chrome.storage.local.set({ xvault_settings: next });
    }
    return next;
  };
  const nextPromise = _saveSettingsChain.then(run, run);
  _saveSettingsChain = nextPromise.catch(() => {});
  return nextPromise;
}

/**
 * Sanitize a path segment for Windows/macOS/Linux compatibility
 */
export function sanitizePathSegment(str, fallback = 'unknown') {
  if (!str) return fallback;
  let cleaned = String(str)
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, '_')
    .replace(/\s+/g, '_')
    .replace(/^\.+|\.+$/g, '')
    .trim();
  if (/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i.test(cleaned)) {
    cleaned = `_${cleaned}`;
  }
  return cleaned.slice(0, 80) || fallback;
}

/**
 * Infer file extension from media type and URL
 */
export function getMediaExtension(mediaType, url = '') {
  if (mediaType === 'video' || mediaType === 'animated_gif') {
    return 'mp4';
  }
  try {
    const parsed = new URL(url);
    const fmt = parsed.searchParams.get('format');
    if (fmt && /^[a-z0-9]+$/i.test(fmt)) {
      return fmt.toLowerCase();
    }
    const match = parsed.pathname.match(/\.([a-z0-9]{2,5})$/i);
    if (match) return match[1].toLowerCase();
  } catch {
    // ignore URL parse error
  }
  return 'jpg';
}

/**
 * Format a Date or ISO/Twitter date string to YYYY-MM-DD
 */
export function formatDateCompact(dateInput) {
  const d = dateInput ? new Date(dateInput) : new Date();
  if (Number.isNaN(d.getTime())) {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  }
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

/**
 * Extract a clean, filesystem-safe short snippet from tweet text for {text} token
 */
export function sanitizeTweetSnippet(rawText, maxLen = 45) {
  if (!rawText) return 'tweet';
  const noUrls = String(rawText)
    .replace(/https?:\/\/\S+/gi, '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[<>:"/\\|?*\x00-\x1F#@]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!noUrls) return 'tweet';
  const words = noUrls.split(' ').slice(0, 6).join('_');
  const trimmed = words.slice(0, maxLen).replace(/[_\.]+$/g, '');
  return sanitizePathSegment(trimmed, 'tweet');
}

/**
 * Build a safe relative download path from template and media metadata.
 * Supported tokens: {folder}, {owner}, {collection}, {username}, {displayName}, {tweetId}, {mediaId}, {index}, {type}, {date}, {text}, {ext}
 */
export function buildDownloadFilename(item, settings = DEFAULT_SETTINGS) {
  const folder = sanitizePathSegment(settings.downloadFolder || 'XVault', 'XVault');
  const organizeOwn = settings.organizeOwnProfile !== false;
  const isOwnCollection =
    organizeOwn &&
    (item.collectionType === 'bookmarks' || item.collectionType === 'likes' || item.collectionType === 'own_posts');

  const configuredOwner = (settings.ownProfileUsername || '').replace(/^@/, '').trim();
  const owner = sanitizePathSegment(configuredOwner || item.collectionOwner || 'account', 'account');

  // Resolve localized collection folder names:
  // Manual override in settings wins; otherwise adapts to X page language (if auto) or extension language (default EN)
  const effectiveLang = resolveLanguage(settings.language || 'auto', item.pageLang || null);
  const localizedFolders = getCollectionFoldersForLang(effectiveLang);

  let collection = '';
  if (item.collectionType === 'bookmarks') {
    const rawCol = (settings.bookmarksFolder || '').trim() || localizedFolders.bookmarks;
    collection = sanitizePathSegment(rawCol, localizedFolders.bookmarks);
  } else if (item.collectionType === 'likes') {
    const rawCol = (settings.likesFolder || '').trim() || localizedFolders.likes;
    collection = sanitizePathSegment(rawCol, localizedFolders.likes);
  } else if (item.collectionType === 'own_posts') {
    const rawCol = (settings.ownPostsFolder || '').trim() || localizedFolders.own_posts;
    collection = sanitizePathSegment(rawCol, localizedFolders.own_posts);
  }

  const template = isOwnCollection
    ? (settings.ownFilenameTemplate || DEFAULT_SETTINGS.ownFilenameTemplate)
    : (settings.filenameTemplate || DEFAULT_SETTINGS.filenameTemplate);

  const username = sanitizePathSegment(item.username || 'unknown', 'unknown');
  const displayName = sanitizePathSegment(item.displayName || username, username);
  const tweetId = sanitizePathSegment(item.tweetId || '0', '0');
  const mediaId = sanitizePathSegment(item.mediaId || `${tweetId}_${item.mediaIndex ?? 0}`, 'media');
  const index = String((item.mediaIndex ?? 0) + 1).padStart(2, '0');
  const type = sanitizePathSegment(item.mediaType || 'media', 'media');
  const date = formatDateCompact(item.tweetDate || item.addedAt);
  const text = sanitizeTweetSnippet(item.tweetText || '');
  const ext = getMediaExtension(item.mediaType, item.url);

  let rendered = template
    .replace(/\{folder\}/g, folder)
    .replace(/\{owner\}/g, owner)
    .replace(/\{collection\}/g, collection || 'Genel')
    .replace(/\{username\}/g, username)
    .replace(/\{displayName\}/g, displayName)
    .replace(/\{tweetId\}/g, tweetId)
    .replace(/\{mediaId\}/g, mediaId)
    .replace(/\{index\}/g, index)
    .replace(/\{type\}/g, type)
    .replace(/\{date\}/g, date)
    .replace(/\{text\}/g, text)
    .replace(/\{ext\}/g, ext);

  // Normalize slashes and sanitize each segment
  const segments = rendered
    .replace(/\\/g, '/')
    .split('/')
    .map(s => s.trim())
    .filter(s => s && s !== '.' && s !== '..')
    .map((seg, i, arr) => {
      if (i === arr.length - 1) {
        // Keep extension dot on filename
        const dotIdx = seg.lastIndexOf('.');
        if (dotIdx > 0) {
          const base = sanitizePathSegment(seg.slice(0, dotIdx), 'file');
          const extension = seg.slice(dotIdx + 1).replace(/[^a-z0-9]/gi, '').slice(0, 6) || ext;
          return `${base}.${extension}`;
        }
        return `${sanitizePathSegment(seg, 'file')}.${ext}`;
      }
      return sanitizePathSegment(seg, 'dir');
    });

  return segments.join('/');
}

/**
 * Compute canonical unique media key used for deduplication
 */
export function makeMediaKey(tweetId, mediaId, mediaIndex = 0) {
  if (mediaId) return `${tweetId}_${mediaId}`;
  return `${tweetId}_idx${mediaIndex}`;
}

/**
 * Format timestamp localized by active UI language ('tr-TR' or 'en-US')
 */
export function formatDateTimeTR(ts, lang = null) {
  if (!ts) return '—';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '—';
  const locale = resolveLanguage(lang || 'auto') === 'tr' ? 'tr-TR' : 'en-US';
  return d.toLocaleString(locale, {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });
}

/**
 * Format large numbers compactly (Google/YouTube style: 999 -> 999, 1250 -> 1.3K, 1500000 -> 1.5M, 1000000000 -> 1B)
 */
export function formatCompactCount(n) {
  const num = Number(n) || 0;
  if (num < 1000) return String(num);
  if (num < 1_000_000) {
    const v = (num / 1000).toFixed(num >= 10_000 ? 0 : 1).replace(/\.0$/, '');
    return `${v}K`;
  }
  if (num < 1_000_000_000) {
    const v = (num / 1_000_000).toFixed(num >= 10_000_000 ? 0 : 1).replace(/\.0$/, '');
    return `${v}M`;
  }
  const v = (num / 1_000_000_000).toFixed(1).replace(/\.0$/, '');
  return `${v}B`;
}

/**
 * Format relative time localized by active language
 */
export function formatRelativeTimeTR(ts, lang = null) {
  if (!ts) return t('never', {}, lang);
  const diffSec = Math.max(0, Math.floor((Date.now() - new Date(ts).getTime()) / 1000));
  if (diffSec < 60) return t('justNow', {}, lang);
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return t('minsAgo', { n: diffMin }, lang);
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return t('hoursAgo', { n: diffHr }, lang);
  const diffDay = Math.floor(diffHr / 24);
  return t('daysAgo', { n: diffDay }, lang);
}

/**
 * Resolve effective UI theme ('light' | 'dark') from user preference ('auto' | 'light' | 'dark').
 */
export function resolveTheme(themePref = 'auto') {
  if (themePref === 'light' || themePref === 'dark') return themePref;
  try {
    if (typeof window !== 'undefined' && window.matchMedia) {
      return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
    }
  } catch {
    // ignore
  }
  return 'dark';
}

let _themeMediaBound = false;
let _lastThemePref = 'auto';

/**
 * Apply theme to an extension document and listen for OS theme changes when set to 'auto'.
 */
export function applyThemeToDocument(themePref = 'auto', root = document) {
  _lastThemePref = themePref || 'auto';
  const resolved = resolveTheme(_lastThemePref);
  if (root?.documentElement) {
    root.documentElement.dataset.theme = resolved;
  }
  if (!_themeMediaBound && typeof window !== 'undefined' && window.matchMedia) {
    _themeMediaBound = true;
    const mq = window.matchMedia('(prefers-color-scheme: light)');
    const onChange = () => {
      if (_lastThemePref === 'auto' && document?.documentElement) {
        document.documentElement.dataset.theme = mq.matches ? 'light' : 'dark';
      }
    };
    if (mq.addEventListener) mq.addEventListener('change', onChange);
  }
  return resolved;
}
