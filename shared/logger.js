/**
 * XVault — Central Diagnostic Logger & Bug Report Builder
 * Maintains a lightweight, privacy-sanitized ring buffer of errors, warnings,
 * and key operational events across Service Worker, QueueManager, Direct Folder,
 * Content Script, and GraphQL Interceptor.
 */

import { GITHUB_REPO, getCurrentExtensionVersion } from './updater.js';

export const DIAG_LOGS_KEY = 'xvault_diag_logs';
export const DEV_MODE_KEY = 'xvault_dev_mode';
export const MAX_DIAG_LOGS = 400;

const SENSITIVE_KEY_RE = /(authorization|cookie|csrf|ct0|token|password|secret|bearer)/i;
const SENSITIVE_VAL_RE = /(Bearer\s+[A-Za-z0-9._~+/=-]+|ct0=[A-Za-z0-9]+)/gi;
const WIN_USER_PATH_RE = /([A-Za-z]:[\\/]+Users[\\/]+)([^\\/]+)/gi;
const UNIX_USER_PATH_RE = /(\/(?:Users|home)\/)([^/\s]+)/g;
const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const HANDLE_RE = /(^|[^A-Za-z0-9_])@([A-Za-z0-9_]{1,20})\b/g;
const X_PROFILE_URL_RE = /(https?:\/\/(?:x|twitter)\.com\/)(?!i\/|home\b|explore\b|search\b|settings\b|notifications\b|messages\b)([A-Za-z0-9_]{1,20})/gi;
const RESERVED_ROUTE_SEGMENTS = new Set([
  'i', 'home', 'explore', 'notifications', 'messages', 'settings',
  'search', 'compose', 'bookmarks', 'lists', 'communities', 'hashtag', 'jobs', 'premium'
]);
const PRIVACY_USER_KEYS = new Set(['username', 'displayName', 'collectionOwner', 'ownProfileUsername']);
const PRIVACY_PATH_KEYS = new Set(['filename', 'expectedPath', 'actualPath', 'directFolderName', 'folderName', 'pathname']);

function getAnonymousHandle(raw, aliasMap) {
  const key = String(raw || '').replace(/^@/, '').toLowerCase().trim();
  if (!key || key === 'unknown' || key === 'bookmarks' || key === 'account') return key || 'unknown';
  if (!aliasMap.has(key)) {
    aliasMap.set(key, `user_${aliasMap.size + 1}`);
  }
  return aliasMap.get(key);
}

/**
 * Smartly anonymize personal data (OS user paths, emails, X handles, profile paths,
 * custom folder names) before exporting or sharing a diagnostic report.
 */
export function anonymizeReportString(str, aliasMap = new Map()) {
  if (typeof str !== 'string' || !str) return str;
  return str
    .replace(SENSITIVE_VAL_RE, '[REDACTED]')
    .replace(WIN_USER_PATH_RE, '$1<USER>')
    .replace(UNIX_USER_PATH_RE, '$1<USER>')
    .replace(EMAIL_RE, '<EMAIL>')
    .replace(X_PROFILE_URL_RE, (_, prefix, user) => `${prefix}<${getAnonymousHandle(user, aliasMap)}>`)
    .replace(HANDLE_RE, (_, prefix, user) => `${prefix}@${getAnonymousHandle(user, aliasMap)}`);
}

function anonymizePathname(rawPath, aliasMap) {
  if (typeof rawPath !== 'string' || !rawPath) return rawPath;
  const parts = rawPath.split('/');
  if (parts.length >= 2 && parts[1] && !RESERVED_ROUTE_SEGMENTS.has(parts[1].toLowerCase())) {
    parts[1] = `<${getAnonymousHandle(parts[1], aliasMap)}>`;
    return parts.join('/');
  }
  return anonymizeReportString(rawPath, aliasMap);
}

export function anonymizeReportValue(val, aliasMap = new Map(), depth = 0) {
  if (val === null || val === undefined) return val;
  if (depth > 5) return '[Truncated]';
  if (typeof val === 'string') return anonymizeReportString(val, aliasMap);
  if (typeof val === 'number' || typeof val === 'boolean') return val;
  if (Array.isArray(val)) {
    return val.map((item) => anonymizeReportValue(item, aliasMap, depth + 1));
  }
  if (typeof val === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(val)) {
      if (SENSITIVE_KEY_RE.test(k)) {
        out[k] = '[REDACTED]';
      } else if (PRIVACY_USER_KEYS.has(k) && typeof v === 'string' && v) {
        out[k] = getAnonymousHandle(v, aliasMap);
      } else if (k === 'pathname' && typeof v === 'string') {
        out[k] = anonymizePathname(v, aliasMap);
      } else if (PRIVACY_PATH_KEYS.has(k) && typeof v === 'string' && v) {
        out[k] = anonymizeReportString(v, aliasMap).replace(
          /^(XVault[\\/])([^\\/]+)([\\/])/i,
          (_, p1, user, p3) => (user === '_Backups' ? `${p1}${user}${p3}` : `${p1}<${getAnonymousHandle(user, aliasMap)}>${p3}`)
        );
      } else {
        out[k] = anonymizeReportValue(v, aliasMap, depth + 1);
      }
    }
    return out;
  }
  return String(val);
}

let memoryLogs = null;
let loadPromise = null;
let flushTimer = null;
let seqCounter = 0;

/**
 * Recursively sanitize an arbitrary details object/string so auth headers, cookies,
 * or tokens can NEVER leak into a user-shared diagnostic report.
 */
export function sanitizeDiagValue(val, depth = 0) {
  if (val === null || val === undefined) return val;
  if (depth > 4) return '[Truncated]';

  if (typeof val === 'string') {
    const cleaned = val.replace(SENSITIVE_VAL_RE, '[REDACTED]');
    return cleaned.length > 500 ? `${cleaned.slice(0, 500)}…` : cleaned;
  }
  if (typeof val === 'number' || typeof val === 'boolean') return val;
  if (val instanceof Error) {
    return {
      name: val.name,
      message: sanitizeDiagValue(val.message, depth + 1),
      ...(val.folderErrorCode ? { folderErrorCode: val.folderErrorCode } : {})
    };
  }
  if (Array.isArray(val)) {
    return val.slice(0, 20).map((item) => sanitizeDiagValue(item, depth + 1));
  }
  if (typeof val === 'object') {
    const out = {};
    const keys = Object.keys(val).slice(0, 30);
    for (const k of keys) {
      if (SENSITIVE_KEY_RE.test(k)) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = sanitizeDiagValue(val[k], depth + 1);
      }
    }
    return out;
  }
  return String(val);
}

async function ensureLogsLoaded() {
  if (memoryLogs !== null) return memoryLogs;
  if (loadPromise) return loadPromise;
  loadPromise = (async () => {
    try {
      if (typeof chrome !== 'undefined' && chrome.storage?.local) {
        const stored = await chrome.storage.local.get(DIAG_LOGS_KEY);
        const arr = Array.isArray(stored[DIAG_LOGS_KEY]) ? stored[DIAG_LOGS_KEY] : [];
        memoryLogs = arr.slice(-MAX_DIAG_LOGS);
      } else {
        memoryLogs = [];
      }
    } catch {
      memoryLogs = [];
    }
    loadPromise = null;
    return memoryLogs;
  })();
  return loadPromise;
}

function scheduleFlush() {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) return;
  if (flushTimer) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    if (!memoryLogs) return;
    chrome.storage.local.set({ [DIAG_LOGS_KEY]: memoryLogs.slice(-MAX_DIAG_LOGS) }).catch?.(() => {});
  }, 350);
}

export async function flushDiagLogsNow() {
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  if (typeof chrome === 'undefined' || !chrome.storage?.local || !memoryLogs) return;
  try {
    await chrome.storage.local.set({ [DIAG_LOGS_KEY]: memoryLogs.slice(-MAX_DIAG_LOGS) });
  } catch {
    // ignore storage quota errors
  }
}

/**
 * Append a diagnostic event to the ring buffer.
 */
export async function addDiagLog({
  level = 'info',
  source = 'SW',
  code = 'EVENT',
  message = '',
  tabId = null,
  details = null
} = {}) {
  const logs = await ensureLogsLoaded();
  const normalizedLevel = level === 'error' || level === 'warn' ? level : 'info';
  const entry = {
    id: `${Date.now()}_${++seqCounter}`,
    ts: Date.now(),
    level: normalizedLevel,
    source: String(source || 'SW').toUpperCase().slice(0, 16),
    code: String(code || 'EVENT').slice(0, 64),
    message: sanitizeDiagValue(String(message || '')),
    tabId: typeof tabId === 'number' ? tabId : null,
    details: details ? sanitizeDiagValue(details) : null
  };

  logs.push(entry);
  if (logs.length > MAX_DIAG_LOGS) {
    logs.splice(0, logs.length - MAX_DIAG_LOGS);
  }

  // Persist errors immediately so they survive a Service Worker crash/reload
  if (normalizedLevel === 'error') {
    await flushDiagLogsNow();
  } else {
    scheduleFlush();
  }
  return entry;
}

export async function getDiagLogs() {
  const logs = await ensureLogsLoaded();
  return logs.slice();
}

export async function clearDiagLogs() {
  memoryLogs = [];
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    await chrome.storage.local.set({ [DIAG_LOGS_KEY]: [] });
  }
  return true;
}

export async function getDevModeEnabled() {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) return false;
  try {
    const res = await chrome.storage.local.get(DEV_MODE_KEY);
    return Boolean(res[DEV_MODE_KEY]);
  } catch {
    return false;
  }
}

export async function setDevModeEnabled(enabled) {
  const val = Boolean(enabled);
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    await chrome.storage.local.set({ [DEV_MODE_KEY]: val });
  }
  return val;
}

/**
 * Build a privacy-safe structured diagnostic report + GitHub-ready Markdown summary
 * for one-click issue reporting.
 */
export function buildDiagnosticReport({
  snapshot = null,
  logs = [],
  userNote = '',
  userAgent = typeof navigator !== 'undefined' ? navigator.userAgent : '',
  platform = typeof navigator !== 'undefined' ? navigator.platform : ''
} = {}) {
  const version = getCurrentExtensionVersion();
  const generatedAt = new Date().toISOString();
  const aliasMap = new Map();
  const settings = snapshot?.settings || {};
  const qStats = snapshot?.stats?.queueStats || {};
  const failedItems = (snapshot?.queueItems || [])
    .filter((i) => i.status === 'failed')
    .slice(0, 20)
    .map((i) => ({
      mediaKey: i.mediaKey,
      mediaType: i.mediaType,
      username: getAnonymousHandle(i.username, aliasMap),
      error: anonymizeReportString(sanitizeDiagValue(i.error || 'Unknown error'), aliasMap),
      retries: i.retries || 0
    }));

  const safeSettings = {
    language: settings.language || 'auto',
    theme: settings.theme || 'auto',
    downloadMode: settings.downloadMode || 'standard',
    scanEngine: settings.scanEngine || 'hybrid',
    concurrency: settings.concurrency || 2,
    delayMs: settings.delayMs || 450,
    autoScrollSpeed: settings.autoScrollSpeed || 'normal',
    skipDuplicates: settings.skipDuplicates !== false,
    organizeOwnProfile: settings.organizeOwnProfile !== false,
    autoBackupEnabled: settings.autoBackupEnabled !== false
  };

  const anonymizedLogs = logs.slice(-150).map((l) => ({
    ...l,
    message: anonymizeReportString(String(l.message || ''), aliasMap),
    details: l.details ? anonymizeReportValue(l.details, aliasMap) : null
  }));
  const anonymizedScans = (snapshot?.bulkScans || []).map((s) => anonymizeReportValue(s, aliasMap));
  const anonymizedDirectFolder = snapshot?.directFolderState
    ? {
        status: snapshot.directFolderState.status,
        hasFolderName: Boolean(snapshot.directFolderState.folderName),
        checkedAt: snapshot.directFolderState.checkedAt || 0
      }
    : null;
  const anonymizedConflict = snapshot?.filenameConflictState
    ? {
        detected: Boolean(snapshot.filenameConflictState.detected),
        detectedAt: snapshot.filenameConflictState.detectedAt || 0
      }
    : null;
  const anonymizedNote = anonymizeReportString(sanitizeDiagValue(userNote || ''), aliasMap);

  const errorCount = logs.filter((l) => l.level === 'error').length;
  const warnCount = logs.filter((l) => l.level === 'warn').length;

  const jsonReport = {
    app: 'XVault',
    reportSchema: 1,
    privacyRedacted: true,
    generatedAt,
    version,
    environment: {
      userAgent,
      platform
    },
    userNote: anonymizedNote,
    stateSummary: {
      isPaused: Boolean(snapshot?.isPaused),
      activeCount: snapshot?.activeCount || 0,
      directFolderState: anonymizedDirectFolder,
      pausedForFolderIssue: Boolean(snapshot?.pausedForFolderIssue),
      filenameConflictState: anonymizedConflict,
      bulkScans: anonymizedScans,
      totalDownloaded: snapshot?.stats?.totalDownloaded || 0,
      queueStats: qStats
    },
    settings: safeSettings,
    recentFailedItems: failedItems,
    logSummary: {
      total: logs.length,
      errors: errorCount,
      warnings: warnCount
    },
    logs: anonymizedLogs
  };

  const recentImportantLogs = anonymizedLogs
    .filter((l) => l.level === 'error' || l.level === 'warn')
    .slice(-25);
  const logLines = (recentImportantLogs.length > 0 ? recentImportantLogs : anonymizedLogs.slice(-20))
    .map((l) => {
      const time = new Date(l.ts).toISOString().slice(11, 19);
      const tabPart = l.tabId !== null ? ` [tab:${l.tabId}]` : '';
      const detailPart = l.details ? ` ${JSON.stringify(l.details)}` : '';
      return `[${time}] [${l.level.toUpperCase()}] [${l.source}/${l.code}]${tabPart} ${l.message}${detailPart}`;
    })
    .join('\n');

  const failedLines =
    failedItems.length > 0
      ? failedItems.map((f) => `- \`${f.mediaKey}\` (${f.mediaType}, @${f.username}): ${f.error}`).join('\n')
      : '_None_';

  const markdown = [
    `### XVault Diagnostic Report`,
    `- **Version:** v${version}`,
    `- **Generated:** ${generatedAt}`,
    `- **Environment:** ${platform || 'unknown'} | ${userAgent || 'unknown'}`,
    `- **Download Mode:** \`${safeSettings.downloadMode}\` (Direct Folder: \`${snapshot?.directFolderState?.status || 'inactive'}\`)`,
    `- **Scan Engine:** \`${safeSettings.scanEngine}\` | **Concurrency:** ${safeSettings.concurrency}`,
    `- **Queue:** pending=${qStats.pending || 0}, downloading=${qStats.downloading || 0}, paused=${qStats.paused || 0}, failed=${qStats.failed || 0}, completed=${qStats.completed || 0}`,
    `- **Active Scans:** ${anonymizedScans.length}`,
    `- **Logs:** ${logs.length} total (${errorCount} errors, ${warnCount} warnings)`,
    anonymizedNote ? `\n### Issue Description\n${anonymizedNote}` : '',
    `\n### Recent Failed Downloads\n${failedLines}`,
    `\n### Recent Diagnostic Logs\n\`\`\`text\n${logLines || 'No logs recorded yet.'}\n\`\`\``,
    `\n_Privacy: Sensitive user data (tokens, cookies, X usernames, emails, and local OS paths) was automatically anonymized._`
  ]
    .filter(Boolean)
    .join('\n');

  // Keep GitHub Issue URL under browser URL length limits (~4500 chars)
  const shortBody = markdown.length > 3500 ? `${markdown.slice(0, 3500)}\n...\n*(Full report copied to clipboard — paste here)*` : markdown;
  const issueUrl = GITHUB_REPO
    ? `https://github.com/${GITHUB_REPO}/issues/new?title=${encodeURIComponent(`[Bug] XVault v${version} — `)}&body=${encodeURIComponent(shortBody)}`
    : null;

  return { jsonReport, markdown, issueUrl };
}
