/**
 * XVault — Direct Folder Storage (File System Access API + IndexedDB Handle Persistence)
 * Allows writing media and JSON backups directly to a user-chosen folder (including
 * custom drives like D:\) completely isolated from chrome.downloads and other extensions.
 */

const FS_DB_NAME = 'XVaultFS';
const FS_DB_VERSION = 1;
const FS_STORE_NAME = 'handles';
const TARGET_FOLDER_KEY = 'target_folder';

let fsDbPromise = null;

function openFsDB() {
  if (fsDbPromise) return fsDbPromise;
  fsDbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(FS_DB_NAME, FS_DB_VERSION);
    req.onupgradeneeded = (event) => {
      const db = event.target.result;
      if (!db.objectStoreNames.contains(FS_STORE_NAME)) {
        db.createObjectStore(FS_STORE_NAME, { keyPath: 'key' });
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onclose = () => {
        fsDbPromise = null;
      };
      db.onversionchange = () => {
        try {
          db.close();
        } catch {
          // ignore
        }
        fsDbPromise = null;
      };
      resolve(db);
    };
    req.onerror = () => {
      fsDbPromise = null;
      reject(req.error);
    };
    req.onblocked = () => {
      fsDbPromise = null;
    };
  });
  return fsDbPromise;
}

function fsTx(mode, operation) {
  return openFsDB().then(
    (db) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction(FS_STORE_NAME, mode);
        const store = tx.objectStore(FS_STORE_NAME);
        const req = operation(store);
        if (req && typeof req.onsuccess !== 'undefined') {
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error);
        } else {
          tx.oncomplete = () => resolve(req);
          tx.onerror = () => reject(tx.error);
          tx.onabort = () => reject(tx.error || new Error('FS transaction aborted'));
        }
      })
  );
}

export function isDirectoryPickerSupported() {
  return typeof self !== 'undefined' && typeof self.showDirectoryPicker === 'function';
}

export async function saveFolderHandle(handle) {
  if (!handle) return null;
  const record = {
    key: TARGET_FOLDER_KEY,
    handle,
    name: handle.name || 'XVault',
    savedAt: Date.now()
  };
  await fsTx('readwrite', (store) => store.put(record));
  return record;
}

export async function getSavedFolderRecord() {
  try {
    const record = await fsTx('readonly', (store) => store.get(TARGET_FOLDER_KEY));
    return record || null;
  } catch {
    return null;
  }
}

export async function clearSavedFolderHandle() {
  try {
    await fsTx('readwrite', (store) => store.delete(TARGET_FOLDER_KEY));
  } catch {
    // ignore
  }
}

/**
 * Inspect the saved directory handle's permission and disk availability.
 * Safe to call from both MV3 Service Worker and UI pages.
 * @returns {Promise<{ status: 'not_configured'|'granted'|'needs_permission'|'missing_folder', folderName: string|null, savedAt: number|null, hasHandle: boolean, handle: FileSystemDirectoryHandle|null }>}
 */
export async function inspectSavedFolder({ verifyExists = true } = {}) {
  const record = await getSavedFolderRecord();
  if (!record?.handle) {
    return {
      status: 'not_configured',
      folderName: null,
      savedAt: null,
      hasHandle: false,
      handle: null
    };
  }

  const handle = record.handle;
  const folderName = record.name || handle.name || 'XVault';
  const savedAt = record.savedAt || null;

  try {
    const perm = await handle.queryPermission({ mode: 'readwrite' });
    if (perm !== 'granted') {
      return {
        status: 'needs_permission',
        folderName,
        savedAt,
        hasHandle: true,
        handle
      };
    }

    if (verifyExists) {
      // Touch directory entries to confirm the folder still exists on disk (detects deleted/moved folders or unplugged drives)
      const iter = handle.entries();
      await iter.next();
    }

    return {
      status: 'granted',
      folderName,
      savedAt,
      hasHandle: true,
      handle
    };
  } catch (err) {
    const errName = err?.name || '';
    if (errName === 'NotFoundError' || errName === 'InvalidStateError' || errName === 'TypeMismatchError') {
      return {
        status: 'missing_folder',
        folderName,
        savedAt,
        hasHandle: true,
        handle
      };
    }
    if (errName === 'NotAllowedError' || errName === 'SecurityError') {
      return {
        status: 'needs_permission',
        folderName,
        savedAt,
        hasHandle: true,
        handle
      };
    }
    return {
      status: 'missing_folder',
      folderName,
      savedAt,
      hasHandle: true,
      handle
    };
  }
}

/**
 * Request readwrite permission on the saved folder handle (must be called from a UI user gesture).
 */
export async function requestSavedFolderPermission() {
  const record = await getSavedFolderRecord();
  if (!record?.handle) {
    return { ok: false, status: 'not_configured', folderName: null };
  }
  try {
    const perm = await record.handle.requestPermission({ mode: 'readwrite' });
    if (perm !== 'granted') {
      return { ok: false, status: 'needs_permission', folderName: record.name || record.handle.name };
    }
    const check = await inspectSavedFolder({ verifyExists: true });
    return {
      ok: check.status === 'granted',
      status: check.status,
      folderName: check.folderName
    };
  } catch (err) {
    const errName = err?.name || '';
    const status = errName === 'NotFoundError' ? 'missing_folder' : 'needs_permission';
    return { ok: false, status, folderName: record.name || record.handle.name, error: err?.message || String(err) };
  }
}

/**
 * Open Chrome's folder picker and persist the chosen directory handle in IndexedDB.
 * Must be called from a UI user gesture (Dashboard, Side Panel, or Popup).
 */
export async function pickAndSaveFolder() {
  if (!isDirectoryPickerSupported()) {
    return { ok: false, status: 'unsupported', error: 'File System Access API is not supported in this browser.' };
  }
  try {
    const handle = await self.showDirectoryPicker({
      id: 'xvault-downloads',
      mode: 'readwrite',
      startIn: 'downloads'
    });
    await saveFolderHandle(handle);
    const check = await inspectSavedFolder({ verifyExists: true });
    return {
      ok: check.status === 'granted',
      status: check.status,
      folderName: check.folderName
    };
  } catch (err) {
    if (err?.name === 'AbortError') {
      return { ok: false, aborted: true };
    }
    return { ok: false, status: 'error', error: err?.message || String(err) };
  }
}

/**
 * Detect if Chrome saved a Standard-mode download to a different folder than requested
 * (e.g. when another extension's onDeterminingFilename listener strips XVault/<username>/... paths).
 */
export function isDownloadPathMismatched(expectedRelativePath, actualFullPath) {
  if (!expectedRelativePath || !actualFullPath) return false;
  const normExpected = String(expectedRelativePath).replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();
  const normActual = String(actualFullPath).replace(/\\/g, '/').toLowerCase();

  const lastSlash = normExpected.lastIndexOf('/');
  if (lastSlash <= 0) return false; // no subfolder expected

  const expectedDir = normExpected.slice(0, lastSlash);
  // Actual path should contain "/<expectedDir>/" (e.g. ".../downloads/xvault/nasa/file.mp4")
  if (!normActual.includes(`/${expectedDir}/`) && !normActual.startsWith(`${expectedDir}/`)) {
    return true;
  }
  return false;
}

/**
 * Normalize a template-generated relative path for direct folder writing.
 * Avoids redundant nesting (e.g. if user chose folder "XVault" and path starts with "XVault/", strip the duplicate prefix).
 */
export function resolveDirectRelativePath(relativePath, rootFolderName = '', configuredDownloadFolder = 'XVault') {
  const segments = String(relativePath || '')
    .replace(/\\/g, '/')
    .split('/')
    .map((s) => s.trim())
    .filter((s) => s && s !== '.' && s !== '..');

  if (segments.length === 0) {
    return { dirs: [], filename: 'download.bin' };
  }

  // If the user explicitly picked a folder named identically to the root downloadFolder (e.g. D:\XVault),
  // avoid double-nesting D:\XVault\XVault\...
  const rootLower = String(rootFolderName || '').trim().toLowerCase();
  const cfgLower = String(configuredDownloadFolder || '').trim().toLowerCase();
  if (segments.length >= 2 && rootLower && segments[0].toLowerCase() === rootLower) {
    segments.shift();
  } else if (segments.length >= 2 && rootLower && cfgLower && rootLower === cfgLower && segments[0].toLowerCase() === cfgLower) {
    segments.shift();
  }

  const filename = segments.pop();
  return { dirs: segments, filename };
}

function splitFilenameExt(filename) {
  const idx = filename.lastIndexOf('.');
  if (idx <= 0) return { base: filename, ext: '' };
  return { base: filename.slice(0, idx), ext: filename.slice(idx) };
}

async function resolveTargetFileHandle(dirHandle, filename, conflictAction = 'uniquify') {
  if (conflictAction === 'overwrite') {
    return {
      fileHandle: await dirHandle.getFileHandle(filename, { create: true }),
      finalName: filename
    };
  }

  // Check if target filename already exists; if so, append " (1)", " (2)", etc.
  const { base, ext } = splitFilenameExt(filename);
  for (let i = 0; i < 1000; i++) {
    const candidate = i === 0 ? filename : `${base} (${i})${ext}`;
    try {
      await dirHandle.getFileHandle(candidate, { create: false });
      // File exists -> continue searching
    } catch (err) {
      if (err?.name === 'NotFoundError') {
        return {
          fileHandle: await dirHandle.getFileHandle(candidate, { create: true }),
          finalName: candidate
        };
      }
      throw err;
    }
  }
  const fallback = `${base}_${Date.now()}${ext}`;
  return {
    fileHandle: await dirHandle.getFileHandle(fallback, { create: true }),
    finalName: fallback
  };
}

async function ensureNestedDirectory(rootHandle, dirs) {
  let current = rootHandle;
  for (const dirName of dirs) {
    current = await current.getDirectoryHandle(dirName, { create: true });
  }
  return current;
}

function createFolderError(code, message) {
  const err = new Error(message || code);
  err.folderErrorCode = code;
  return err;
}

/**
 * Stream a Fetch Response directly to the saved FileSystemDirectoryHandle.
 * Throws an error with `err.folderErrorCode` ('not_configured' | 'needs_permission' | 'missing_folder')
 * if the folder is unavailable so the caller can pause the queue and prompt the user.
 */
export async function writeResponseToDirectFolder(
  relativePath,
  response,
  { conflictAction = 'uniquify', configuredDownloadFolder = 'XVault', signal = null } = {}
) {
  const check = await inspectSavedFolder({ verifyExists: true });
  if (check.status !== 'granted' || !check.handle) {
    throw createFolderError(check.status, `Direct folder unavailable: ${check.status}`);
  }

  const { dirs, filename } = resolveDirectRelativePath(relativePath, check.folderName, configuredDownloadFolder);

  let writable = null;
  try {
    const targetDir = await ensureNestedDirectory(check.handle, dirs);
    const { fileHandle, finalName } = await resolveTargetFileHandle(targetDir, filename, conflictAction);
    writable = await fileHandle.createWritable();

    if (response.body && typeof response.body.pipeTo === 'function') {
      await response.body.pipeTo(writable, signal ? { signal } : undefined);
      writable = null; // pipeTo closes writable automatically
    } else {
      const buf = await response.arrayBuffer();
      await writable.write(buf);
      await writable.close();
      writable = null;
    }

    const joined = [...dirs, finalName].join('/');
    return {
      folderName: check.folderName,
      writtenPath: `${check.folderName}/${joined}`
    };
  } catch (err) {
    if (writable) {
      try {
        await writable.abort();
      } catch {
        // ignore abort failure
      }
    }
    const errName = err?.name || '';
    if (errName === 'NotAllowedError' || errName === 'SecurityError') {
      throw createFolderError('needs_permission', err.message);
    }
    if (errName === 'NotFoundError' || errName === 'InvalidStateError') {
      throw createFolderError('missing_folder', err.message);
    }
    throw err;
  }
}

/**
 * Write UTF-8 text (e.g. JSON database backup) directly into the saved folder.
 */
export async function writeTextToDirectFolder(
  relativePath,
  textContent,
  { conflictAction = 'overwrite', configuredDownloadFolder = 'XVault' } = {}
) {
  const check = await inspectSavedFolder({ verifyExists: true });
  if (check.status !== 'granted' || !check.handle) {
    throw createFolderError(check.status, `Direct folder unavailable: ${check.status}`);
  }

  const { dirs, filename } = resolveDirectRelativePath(relativePath, check.folderName, configuredDownloadFolder);

  let writable = null;
  try {
    const targetDir = await ensureNestedDirectory(check.handle, dirs);
    const { fileHandle, finalName } = await resolveTargetFileHandle(targetDir, filename, conflictAction);
    writable = await fileHandle.createWritable();
    await writable.write(textContent);
    await writable.close();
    writable = null;

    const joined = [...dirs, finalName].join('/');
    return {
      folderName: check.folderName,
      writtenPath: `${check.folderName}/${joined}`
    };
  } catch (err) {
    if (writable) {
      try {
        await writable.abort();
      } catch {
        // ignore
      }
    }
    const errName = err?.name || '';
    if (errName === 'NotAllowedError' || errName === 'SecurityError') {
      throw createFolderError('needs_permission', err.message);
    }
    if (errName === 'NotFoundError' || errName === 'InvalidStateError') {
      throw createFolderError('missing_folder', err.message);
    }
    throw err;
  }
}

/**
 * Build a cross-OS, language-independent containing folder path ready to paste into
 * File Explorer (Windows: %USERPROFILE%\Downloads\...) or Finder/Terminal (macOS/Linux: ~/Downloads/...).
 */
export function buildCopyableFolderPath(relativeFilePath, { platform = '', customBasePath = '' } = {}) {
  const raw = String(relativeFilePath || '').trim();
  const ua = platform || (typeof navigator !== 'undefined' ? `${navigator.platform || ''} ${navigator.userAgent || ''}` : '');
  const isWin = /win/i.test(ua);
  const sep = isWin ? '\\' : '/';

  // If Chrome reported an absolute OS path (e.g. C:\Users\...\Downloads\file.jpg), extract its actual parent directory
  if (/^[a-zA-Z]:[\\/]/.test(raw) || /^\/(Users|home|mnt|media|var|tmp)\//.test(raw)) {
    const normAbs = raw.replace(/\\/g, '/').replace(/\/+$/, '');
    const idx = normAbs.lastIndexOf('/');
    const parentAbs = idx > 0 ? normAbs.slice(0, idx) : normAbs;
    return isWin ? parentAbs.split('/').join('\\') : parentAbs;
  }

  const norm = raw.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  const lastSlash = norm.lastIndexOf('/');
  let folderRel = lastSlash >= 0 ? norm.slice(0, lastSlash) : '';

  // Avoid duplicating "Downloads/Downloads/..." if the user chose the Downloads folder itself
  if (/^downloads(\/|$)/i.test(folderRel)) {
    folderRel = folderRel.replace(/^downloads\/?/i, '');
  }

  const base = (customBasePath || (isWin ? '%USERPROFILE%\\Downloads' : '~/Downloads')).replace(/[\\/]+$/, '');

  if (!folderRel) return base;
  return `${base}${sep}${folderRel.split('/').join(sep)}`;
}

/**
 * Open a file saved via Direct Folder Mode in a new browser tab using a temporary Blob URL.
 * Zero background overhead: reads the single file from disk only when clicked.
 */
export async function openDirectFileInNewTab(relativePath, { configuredDownloadFolder = 'XVault' } = {}) {
  const check = await inspectSavedFolder({ verifyExists: false });
  if (check.status !== 'granted' || !check.handle) {
    return { ok: false, status: check.status };
  }
  try {
    const { dirs, filename } = resolveDirectRelativePath(relativePath, check.folderName, configuredDownloadFolder);
    let current = check.handle;
    for (const dirName of dirs) {
      current = await current.getDirectoryHandle(dirName, { create: false });
    }
    const fileHandle = await current.getFileHandle(filename, { create: false });
    const file = await fileHandle.getFile();
    const blobUrl = URL.createObjectURL(file);
    window.open(blobUrl, '_blank', 'noopener');
    setTimeout(() => URL.revokeObjectURL(blobUrl), 120000);
    return { ok: true };
  } catch (err) {
    return { ok: false, status: err?.name === 'NotFoundError' ? 'missing_file' : 'error', error: err?.message };
  }
}
