/**
 * XVault — Content Script (ISOLATED World)
 * - Receives intercepted GraphQL media metadata from interceptor.js
 * - Injects native-feeling Download buttons on every media tweet
 * - Shows emerald checkmark badges on already-downloaded tweets
 * - Injects Profile "Toplu İndir" trigger & Floating Bulk Control HUD
 * - Drives smart auto-scroll bulk scraping with pause/resume/duplicate-stop
 */

(() => {
  if (window.__XVAULT_CONTENT_LOADED__) return;
  window.__XVAULT_CONTENT_LOADED__ = true;

  const RESERVED_PATHS = new Set([
    '', 'home', 'explore', 'notifications', 'messages', 'i', 'settings',
    'search', 'compose', 'bookmarks', 'lists', 'communities', 'tos',
    'privacy', 'login', 'logout', 'signup', 'hashtag', 'jobs', 'premium'
  ]);

  // In-memory media cache keyed by tweetId -> MediaItem[] (FIFO-capped to prevent unbounded RAM growth)
  const MAX_TWEET_CACHE_SIZE = 1500;
  const tweetMediaCache = new Map();
  function cacheTweetMedia(tweetId, list) {
    if (tweetMediaCache.has(tweetId)) {
      tweetMediaCache.delete(tweetId);
    }
    tweetMediaCache.set(tweetId, list);
    while (tweetMediaCache.size > MAX_TWEET_CACHE_SIZE) {
      const oldestKey = tweetMediaCache.keys().next().value;
      tweetMediaCache.delete(oldestKey);
    }
  }
  // Set of already-downloaded tweetIds and mediaKeys from IndexedDB
  let downloadedTweetIds = new Set();
  let downloadedMediaKeys = new Set();

  // Bulk scanner state
  const bulk = {
    active: false,
    paused: false,
    username: null,
    contextKind: 'profile', // 'profile' | 'own_posts' | 'bookmarks' | 'likes'
    contextLabel: '',
    collectionOwner: null,
    isCollection: false,
    isOwnContext: false,
    mode: 'new_only', // 'new_only' | 'all'
    filters: { photo: true, video: true, animated_gif: true },
    seenInSession: new Set(),
    scannedCount: 0,
    queuedCount: 0,
    skippedCount: 0,
    consecutiveKnown: 0,
    stopThreshold: 18,
    idleRounds: 0,
    lastScrollHeight: 0,
    scrollTimer: null,
    finishedSession: false,
    scanEngine: 'hybrid', // 'hybrid' | 'api' | 'scroll'
    activeMethod: null,   // 'api' | 'scroll'
    lastSettings: {}
  };

  let queueStatus = {
    remaining: 0,
    downloading: 0,
    completed: 0,
    total: 0,
    isPaused: false
  };

  let hudEl = null;
  let edgeTabEl = null;
  let hudTransitionTimer = null;
  let contextInvalidated = false;

  /**
   * Detect X's active account/page language from <html lang="..."> (e.g. 'en', 'tr').
   * Falls back to browser UI language or 'en'.
   */
  function getXPageLanguage() {
    const htmlLang = (document.documentElement?.lang || '').trim().toLowerCase();
    if (htmlLang) return htmlLang.split(/[-_]/)[0];
    try {
      if (chrome.i18n?.getUILanguage) return chrome.i18n.getUILanguage().toLowerCase().split(/[-_]/)[0];
    } catch {
      // ignore
    }
    return 'en';
  }

  const HUD_I18N = {
    en: {
      title: 'XVault Bulk Download',
      bulkBtn: 'Bulk Download',
      source: 'Source',
      mode: 'Scan Mode',
      modeNew: 'Only New',
      modeAll: 'Full Profile',
      mediaTypes: 'Media Types',
      photo: 'Photo',
      video: 'Video',
      gif: 'GIF',
      scanned: 'Scanned',
      queued: 'Queued',
      skipped: 'Skipped',
      posts: 'Posts',
      bookmarks: 'Bookmarks',
      likes: 'Likes',
      start: 'Start',
      rescan: 'Scan Again',
      pause: 'Pause',
      resume: 'Resume',
      stop: 'Stop',
      pauseDl: 'Pause Download',
      resumeDl: 'Resume Download',
      scanning: 'Scanning...',
      downloading: 'Downloading...',
      paused: 'Paused',
      completed: 'Completed',
      downloaded: 'downloaded',
      mediaTip: 'For fastest results, use the profile <b>Media</b> tab.',
      goMedia: 'Go to Media Tab →',
      guardTitle: 'Active Scan In Progress',
      guardBody: 'A bulk scan is currently running on this page. Leaving will stop the active scan (already-queued files keep downloading in the background). Leave anyway?',
      guardStay: 'Stay on Page',
      guardLeave: 'Stop Scan & Leave',
      edgeTabTitle: 'Show XVault Bulk Download Panel',
      toastMediaNotReady: 'Media data is not loaded yet. Play the video or refresh the page and try again.',
      toastAddedQueue: 'media added to download queue.',
      toastAlreadyDone: 'This content was already downloaded.',
      toastEnqueueErr: 'Could not add to download queue.',
      toastNeedProfile: 'Open a profile, Likes, or Bookmarks page to use Bulk Download.',
      toastScrollScanning: 'scanning via page scroll...',
      toastApiScanning: 'Scanning in background via Fast API...',
      toastReachedEnd: 'Reached end of profile ✓',
      toastDupReached: 'Reached previously downloaded items. Scan complete ✓',
      toastPaused: 'Scan and downloads paused.',
      toastResumed: 'Scan and downloads resumed.',
      toastDoneDefault: 'Completed',
      toastApiFallback: 'API limit/access — switched to scroll fallback (continuing losslessly).',
      toastApiStopped: 'Fast API stopped. You can enable Hybrid mode in Settings.',
      toastUserStopped: 'Stopped by user',
      tweetBtnDone: 'XVault: Downloaded (Click to download again)',
      tweetBtnMulti: 'XVault: Download {n} media items',
      tweetBtnSingle: 'Download with XVault',
      hidePanel: 'Hide panel to screen edge',
      bulkBtnTip: 'Open XVault Bulk Download panel for this page',
      modeNewTip: 'Stop automatically when previously downloaded media is reached',
      modeAllTip: 'Scan the entire profile to the end while skipping duplicates',
      contextLostToast: 'XVault was updated — please refresh this X tab (F5) to continue.',
      refreshPageBtn: 'Refresh Page (F5)',
      scrollTopTip: 'Scroll back to top of page'
    },
    tr: {
      title: 'XVault Toplu İndirme',
      bulkBtn: 'Toplu İndir',
      source: 'Kaynak',
      mode: 'Tarama Modu',
      modeNew: 'Sadece Yeniler',
      modeAll: 'Tüm Profil',
      mediaTypes: 'Medya Türleri',
      photo: 'Fotoğraf',
      video: 'Video',
      gif: 'GIF',
      scanned: 'Taranan',
      queued: 'Kuyruğa Eklenen',
      skipped: 'Atlanan Tekrar',
      posts: 'Gönderiler',
      bookmarks: 'Yer İşaretleri',
      likes: 'Beğeniler',
      start: 'Başlat',
      rescan: 'Tekrar Tara',
      pause: 'Duraklat',
      resume: 'Devam Et',
      stop: 'Durdur',
      pauseDl: 'İndirmeyi Duraklat',
      resumeDl: 'İndirmeyi Sürdür',
      scanning: 'Taranıyor...',
      downloading: 'İndiriliyor...',
      paused: 'Duraklatıldı',
      completed: 'Tamamlandı',
      downloaded: 'indirildi',
      mediaTip: 'En hızlı sonuç için profilin <b>Medya</b> sekmesini kullanın.',
      goMedia: 'Medya Sekmesine Git →',
      guardTitle: 'Aktif Tarama Devam Ediyor',
      guardBody: 'Şu anda bu sayfada toplu tarama çalışıyor. Başka bir sayfaya geçerseniz aktif tarama durdurulur (kuyruğa alınmış dosyalar arka planda inmeye devam eder). Yine de çıkmak istiyor musunuz?',
      guardStay: 'Sayfada Kal',
      guardLeave: 'Taramayı Durdur ve Git',
      edgeTabTitle: 'XVault Toplu İndirme Panelini Göster',
      toastMediaNotReady: 'Medya verisi henüz yüklenmedi. Videoyu oynatıp veya sayfayı yenileyip tekrar deneyin.',
      toastAddedQueue: 'medya indirme kuyruğuna eklendi.',
      toastAlreadyDone: 'Bu içerik zaten daha önce indirildi.',
      toastEnqueueErr: 'İndirme kuyruğuna eklenemedi.',
      toastNeedProfile: 'Toplu indirme için bir profil, Beğeniler veya Yer İşaretleri sayfasında olmalısınız.',
      toastScrollScanning: 'sayfa kaydırmayla taranıyor...',
      toastApiScanning: 'Hızlı API ile arka planda taranıyor...',
      toastReachedEnd: 'Profil sonuna ulaşıldı ✓',
      toastDupReached: 'Daha önce indirilen içeriğe ulaşıldı. Tarama tamamlandı ✓',
      toastPaused: 'Tarama ve indirme duraklatıldı.',
      toastResumed: 'Tarama ve indirme devam ediyor.',
      toastDoneDefault: 'Tamamlandı',
      toastApiFallback: 'API sınırı/erişim — kaydırma yedeğine geçildi (kayıpsız devam ediyor).',
      toastApiStopped: 'Hızlı API durduruldu. Ayarlardan Hibrit modu seçebilirsiniz.',
      toastUserStopped: 'Kullanıcı tarafından durduruldu',
      tweetBtnDone: 'XVault: İndirildi (Tekrar indirmek için tıkla)',
      tweetBtnMulti: 'XVault: {n} medyayı indir',
      tweetBtnSingle: 'XVault ile indir',
      hidePanel: 'Paneli ekran kenarına gizle',
      bulkBtnTip: 'Bu sayfa için XVault Toplu İndirme panelini aç',
      modeNewTip: 'Daha önce indirilen içeriklere ulaşınca taramayı otomatik durdurur',
      modeAllTip: 'Tekrarları atlayarak profilin sonuna kadar tarar',
      contextLostToast: 'XVault güncellendi — devam etmek için lütfen bu X sayfasını yenileyin (F5).',
      refreshPageBtn: 'Sayfayı Yenile (F5)',
      scrollTopTip: 'Sayfa başına kaydır'
    }
  };

  let hudLangPref = 'auto';
  let hudThemePref = 'auto';
  function getHudDict() {
    const code = hudLangPref && hudLangPref !== 'auto' ? hudLangPref : getXPageLanguage();
    return HUD_I18N[code] || HUD_I18N.en;
  }

  function isHudLightTheme() {
    if (hudThemePref === 'light') return true;
    if (hudThemePref === 'dark') return false;
    try {
      if (window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches) return true;
    } catch {
      // ignore
    }
    return false;
  }

  function applyHudTheme() {
    const light = isHudLightTheme();
    hudEl?.classList.toggle('is-light', light);
    edgeTabEl?.classList.toggle('is-light', light);
  }

  // Sync language & theme preferences from settings on load and live on changes
  sendMsg('GET_SETTINGS').then((res) => {
    if (res?.ok && res.data) {
      if (res.data.language) hudLangPref = res.data.language;
      if (res.data.theme) hudThemePref = res.data.theme;
      applyHudTheme();
    }
  });

  if (typeof chrome !== 'undefined' && chrome.storage?.onChanged) {
    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName !== 'local' || !changes.xvault_settings?.newValue) return;
      const next = changes.xvault_settings.newValue;
      const prevLang = hudLangPref;
      const prevTheme = hudThemePref;
      if (next.language) hudLangPref = next.language;
      if (next.theme) hudThemePref = next.theme;
      if (hudThemePref !== prevTheme) {
        applyHudTheme();
      }
      if (hudLangPref !== prevLang) {
        updateAllTweetButtonsState();
        if (hudEl) renderBulkHud();
      }
    });
  }

  // Compact number formatter (YouTube style: 999 -> 999, 1250 -> 1.2K, 1500000 -> 1.5M, 1000000000 -> 1B)
  function formatCompactCount(n) {
    const num = Number(n) || 0;
    if (num < 1000) return String(num);
    if (num < 1_000_000) {
      const v = (num / 1000).toFixed(num >= 10000 ? 0 : 1).replace(/\.0$/, '');
      return `${v}K`;
    }
    if (num < 1_000_000_000) {
      const v = (num / 1_000_000).toFixed(num >= 10_000_000 ? 0 : 1).replace(/\.0$/, '');
      return `${v}M`;
    }
    const v = (num / 1_000_000_000).toFixed(1).replace(/\.0$/, '');
    return `${v}B`;
  }

  function findProfileAvatarUrl(username) {
    if (!username) return null;
    const lower = username.toLowerCase();
    const containers = document.querySelectorAll('[data-testid^="UserAvatar-Container-"]');
    for (const c of containers) {
      const testId = (c.getAttribute('data-testid') || '').toLowerCase();
      if (testId === `useravatar-container-${lower}`) {
        const img = c.querySelector('img[src*="pbs.twimg.com/profile_images"]');
        if (img?.src) return img.src;
      }
    }
    const headerImg = document.querySelector('a[href$="/photo"] img[src*="pbs.twimg.com/profile_images"]');
    return headerImg?.src || null;
  }

  // ============================================================
  // SAFE RUNTIME MESSAGING (with Extension Reload Detection)
  // ============================================================
  function markContextInvalidated() {
    const firstTime = !contextInvalidated;
    contextInvalidated = true;
    if (firstTime) {
      showToast(getHudDict().contextLostToast, 'warn', 'context-lost');
    }
    if (hudEl) {
      renderHudActionButtons();
    }
  }

  function sendMsg(type, payload = {}) {
    return new Promise((resolve) => {
      if (contextInvalidated || typeof chrome === 'undefined' || !chrome.runtime?.id) {
        markContextInvalidated();
        resolve({ ok: false, invalidated: true });
        return;
      }
      try {
        chrome.runtime.sendMessage({ type, payload }, (res) => {
          if (chrome.runtime.lastError) {
            const msg = chrome.runtime.lastError.message || '';
            if (/context invalidated/i.test(msg)) {
              markContextInvalidated();
              resolve({ ok: false, invalidated: true, error: msg });
            } else {
              resolve({ ok: false, error: msg });
            }
          } else {
            resolve(res || { ok: false });
          }
        });
      } catch (err) {
        const msg = err?.message || '';
        if (/context invalidated/i.test(msg)) {
          markContextInvalidated();
          resolve({ ok: false, invalidated: true, error: msg });
        } else {
          resolve({ ok: false, error: msg });
        }
      }
    });
  }

  async function syncQueueStatusFromBackground() {
    const res = await sendMsg('GET_STATE');
    if (res?.ok && res.data) {
      const s = res.data;
      if (s.settings?.language) hudLangPref = s.settings.language;
      if (s.settings?.theme) hudThemePref = s.settings.theme;
      applyHudTheme();
      // Use strictly per-tab queue status so downloads running in Tab A never hijack Tab B's HUD
      const tq = s.tabQueue || { remaining: 0, downloading: 0, completed: 0, total: 0, isPaused: Boolean(s.isPaused) };
      queueStatus = {
        remaining: Number(tq.remaining) || 0,
        downloading: Number(tq.downloading) || 0,
        completed: Number(tq.completed) || 0,
        total: Number(tq.total) || 0,
        isPaused: Boolean(tq.isPaused)
      };
      updateHudStatusUI();
    }
  }

  async function refreshDownloadedSets() {
    const res = await sendMsg('GET_DOWNLOADED_IDS');
    if (res?.ok && res.data) {
      downloadedTweetIds = new Set(res.data.tweetIds || []);
      downloadedMediaKeys = new Set(res.data.mediaKeys || []);
      updateAllTweetButtonsState();
    }
  }

  // ============================================================
  // LISTEN TO INTERCEPTOR (MAIN WORLD)
  // ============================================================
  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    const msg = event.data;
    if (!msg || msg.source !== 'XVAULT_INTERCEPTOR') return;

    if (msg.type === 'API_SCAN_COMPLETE') {
      if (bulk.active && bulk.activeMethod === 'api') {
        stopBulkScan(msg.reason || getHudDict().toastReachedEnd);
      }
      return;
    }

    if (msg.type === 'API_FALLBACK') {
      if (!bulk.active || bulk.activeMethod !== 'api') return;
      sendMsg('LOG_DIAG_EVENT', {
        level: 'warn',
        source: 'API',
        code: 'API_FALLBACK',
        message: `Fast API fallback triggered (${msg.reason || 'UNKNOWN'})`,
        details: { reason: msg.reason || 'UNKNOWN', scanEngine: bulk.scanEngine, contextKind: bulk.contextKind, username: bulk.username }
      });
      if (bulk.scanEngine === 'hybrid') {
        bulk.activeMethod = 'scroll';
        startScrollLoop(bulk.lastSettings || {});
        showToast(getHudDict().toastApiFallback, 'info', 'bulk-status');
      } else {
        stopBulkScan(getHudDict().toastApiStopped);
      }
      return;
    }

    if (msg.type !== 'MEDIA_BATCH') return;

    const items = Array.isArray(msg.items) ? msg.items : [];
    const capturedPath = (msg.capturedPath || window.location.pathname || '').toLowerCase();
    const affectedTweetIds = new Set();
    const bulkBatch = [];

    for (const rawItem of items) {
      if (!rawItem || !rawItem.tweetId || !rawItem.mediaKey) continue;
      const item = { ...rawItem, _capturedPath: capturedPath };
      const list = tweetMediaCache.get(item.tweetId) || [];
      if (!list.some((x) => x.mediaKey === item.mediaKey)) {
        list.push(item);
        list.sort((a, b) => (a.mediaIndex ?? 0) - (b.mediaIndex ?? 0));
        cacheTweetMedia(item.tweetId, list);
      } else {
        // Refresh _capturedPath so revisiting a tweet on a collection/profile page recognizes it
        const existing = list.find((x) => x.mediaKey === item.mediaKey);
        if (existing) existing._capturedPath = capturedPath;
      }
      affectedTweetIds.add(item.tweetId);

      // If bulk scan is running for this profile, collect into a single batch.
      // In API mode, only ingest batches from our API pagination runner so manual user scrolling
      // up/down on the page can NEVER interfere with scan order or consecutiveKnown threshold.
      if (bulk.active && !bulk.paused && !bulk.stopping && (bulk.activeMethod !== 'api' || msg.fromApiRunner)) {
        bulkBatch.push(item);
      }
    }

    if (bulkBatch.length > 0) {
      handleBulkIncomingBatch(bulkBatch);
    }

    if (affectedTweetIds.size > 0) {
      scanDOMForTweets();
    }
  });

  // ============================================================
  // LISTEN TO BACKGROUND MESSAGES
  // ============================================================
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    const { type, payload } = message || {};
    if (type === 'MEDIA_DOWNLOADED_NOTIFY') {
      if (payload?.tweetId) downloadedTweetIds.add(String(payload.tweetId));
      if (payload?.mediaKey) downloadedMediaKeys.add(String(payload.mediaKey));
      updateAllTweetButtonsState();
      sendResponse({ ok: true });
    } else if (type === 'QUEUE_PROGRESS_NOTIFY') {
      if (payload) {
        queueStatus = {
          remaining: Number(payload.remaining) || 0,
          downloading: Number(payload.downloading) || 0,
          completed: Number(payload.completed) || 0,
          total: Number(payload.total) || 0,
          isPaused: Boolean(payload.isPaused)
        };
        updateHudStatusUI();
      }
      sendResponse({ ok: true });
    } else if (type === 'REFRESH_DOWNLOADED_STATE') {
      refreshDownloadedSets();
      sendResponse({ ok: true });
    } else if (type === 'OPEN_BULK_PANEL') {
      openBulkHud(payload?.username || getBulkContext());
      sendResponse({ ok: true });
    } else if (type === 'BULK_SCAN_PAUSE') {
      pauseBulkScan();
      sendResponse({ ok: true });
    } else if (type === 'BULK_SCAN_RESUME') {
      resumeBulkScan();
      sendResponse({ ok: true });
    } else if (type === 'BULK_SCAN_STOP') {
      stopBulkScan(getHudDict().toastUserStopped);
      sendResponse({ ok: true });
    }
    return false;
  });

  // ============================================================
  // URL & PROFILE HELPERS
  // ============================================================
  function getCurrentProfileUsername() {
    const parts = window.location.pathname.split('/').filter(Boolean);
    if (parts.length === 0) return null;
    const first = parts[0].toLowerCase();
    if (RESERVED_PATHS.has(first)) return null;
    if (parts[1] === 'status') return null;
    return first;
  }

  function getLoggedInUsername() {
    // 1. Primary: X's left sidebar Profile link (<a data-testid="AppTabBar_Profile_Link" href="/username">)
    const profileLink = document.querySelector('a[data-testid="AppTabBar_Profile_Link"]');
    const href = profileLink?.getAttribute('href');
    if (href && /^\/[A-Za-z0-9_]+$/.test(href)) {
      return href.slice(1).toLowerCase();
    }
    // 2. Fallback: Account Switcher button text (@username)
    const switcher = document.querySelector('[data-testid="SideNav_AccountSwitcher_Button"]');
    const match = switcher?.textContent?.match(/@([A-Za-z0-9_]{1,20})/);
    if (match) return match[1].toLowerCase();
    return null;
  }

  /**
   * Detects whether the current X page supports bulk download:
   * - History -> Bookmarks: /i/history, /i/history/bookmarks, /i/bookmarks
   * - History -> Likes:     /i/history/likes, /<user>/likes
   * - Own Profile:          /<loggedInUser> or /<loggedInUser>/media
   * - Other Profile:        /<username> or /<username>/media
   */
  function getBulkContext() {
    const parts = window.location.pathname.split('/').filter(Boolean);
    const p0 = (parts[0] || '').toLowerCase();
    const p1 = (parts[1] || '').toLowerCase();
    const p2 = (parts[2] || '').toLowerCase();
    const loggedIn = getLoggedInUsername();

    const L = getHudDict();

    // New X "History" routes: /i/history (Bookmarks) & /i/history/likes (Likes)
    if (p0 === 'i' && p1 === 'history') {
      const owner = loggedIn || 'account';
      if (p2 === 'likes') {
        return {
          kind: 'likes',
          username: owner,
          collectionOwner: owner,
          label: `@${owner} · ${L.likes}`,
          isCollection: true,
          isOwnContext: true
        };
      }
      return {
        kind: 'bookmarks',
        username: 'bookmarks',
        collectionOwner: owner,
        label: `@${owner} · ${L.bookmarks}`,
        isCollection: true,
        isOwnContext: true
      };
    }

    // Legacy Bookmarks route: /i/bookmarks
    if (p0 === 'i' && p1 === 'bookmarks') {
      const owner = loggedIn || 'account';
      return {
        kind: 'bookmarks',
        username: 'bookmarks',
        collectionOwner: owner,
        label: `@${owner} · ${L.bookmarks}`,
        isCollection: true,
        isOwnContext: true
      };
    }

    const profileUser = getCurrentProfileUsername();
    if (!profileUser) return null;

    // Legacy Likes tab on profile: /<user>/likes
    if (p1 === 'likes') {
      const owner = loggedIn || profileUser;
      return {
        kind: 'likes',
        username: profileUser,
        collectionOwner: owner,
        label: `@${owner} · ${L.likes}`,
        isCollection: true,
        isOwnContext: true
      };
    }

    // Logged-in user's OWN profile (/username or /username/media)
    if (loggedIn && profileUser === loggedIn) {
      return {
        kind: 'own_posts',
        username: profileUser,
        collectionOwner: profileUser,
        label: `@${profileUser} · ${L.posts}`,
        isCollection: false,
        isOwnContext: true
      };
    }

    // Another user's profile
    return {
      kind: 'profile',
      username: profileUser,
      collectionOwner: null,
      label: `@${profileUser}`,
      isCollection: false,
      isOwnContext: false
    };
  }

  function extractTweetIdFromArticle(article) {
    const links = article.querySelectorAll('a[href*="/status/"]');
    for (const a of links) {
      const m = a.getAttribute('href')?.match(/\/status\/(\d+)/);
      if (m) return m[1];
    }
    return null;
  }

  function extractUsernameFromArticle(article) {
    const links = article.querySelectorAll('a[href*="/status/"]');
    for (const a of links) {
      const m = a.getAttribute('href')?.match(/^\/([^/]+)\/status\/\d+/);
      if (m) return m[1].toLowerCase();
    }
    return 'unknown';
  }

  /**
   * DOM fallback extractor for images if tweet was rendered before interceptor attached
   */
  function extractMediaFromDOMFallback(article, tweetId) {
    const username = extractUsernameFromArticle(article);
    const items = [];
    const imgs = article.querySelectorAll('img[src*="pbs.twimg.com/media/"]');
    imgs.forEach((img, idx) => {
      try {
        const u = new URL(img.src);
        u.searchParams.set('name', 'orig');
        const pathParts = u.pathname.split('/');
        const rawId = (pathParts[pathParts.length - 1] || `${tweetId}_${idx}`).split('.')[0];
        items.push({
          mediaKey: `${tweetId}_${rawId}`,
          tweetId: String(tweetId),
          mediaId: rawId,
          mediaIndex: idx,
          username,
          displayName: username,
          mediaType: 'photo',
          url: u.toString(),
          thumbnailUrl: img.src,
          tweetDate: null,
          tweetText: ''
        });
      } catch {
        // ignore
      }
    });
    return items;
  }

  function articleHasMedia(article, tweetId) {
    if (tweetMediaCache.has(tweetId)) return true;
    if (article.querySelector('img[src*="pbs.twimg.com/media/"]')) return true;
    if (article.querySelector('video, div[data-testid="videoPlayer"], div[data-testid="tweetPhoto"]')) {
      return true;
    }
    return false;
  }

  // ============================================================
  // TWEET DOWNLOAD BUTTON INJECTION
  // ============================================================
  const DOWNLOAD_SVG = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>`;
  const CHECK_SVG = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>`;
  const SPINNER_SVG = `<svg class="xvault-spin" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2"><circle cx="12" cy="12" r="9" stroke-opacity="0.25"/><path d="M21 12a9 9 0 0 0-9-9" stroke-linecap="round"/></svg>`;
  const HUD_CLOSE_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.75" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>`;
  const HUD_CHEVRON_LEFT_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="m15 18-6-6 6-6"/></svg>`;
  const HUD_ARROW_UP_SVG = `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="m18 15-6-6-6 6"/></svg>`;
  const HUD_PLAY_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polygon points="6 3 20 12 6 21 6 3"/></svg>`;
  const HUD_PAUSE_SVG = `<svg viewBox="0 0 24 24" fill="currentColor" stroke="none"><rect x="6" y="4" width="4" height="16" rx="1.2"/><rect x="14" y="4" width="4" height="16" rx="1.2"/></svg>`;
  const HUD_STOP_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect width="16" height="16" x="4" y="4" rx="2"/></svg>`;
  const HUD_IMAGE_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="18" height="18" x="3" y="3" rx="2" ry="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/></svg>`;
  const HUD_VIDEO_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m16 13 5.223 3.482a.5.5 0 0 0 .777-.416V7.87a.5.5 0 0 0-.752-.432L16 10.5"/><rect x="2" y="6" width="14" height="12" rx="2"/></svg>`;
  const HUD_FILM_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="18" height="18" x="3" y="3" rx="2"/><path d="M7 3v18"/><path d="M3 7.5h4"/><path d="M3 12h18"/><path d="M3 16.5h4"/><path d="M17 3v18"/><path d="M17 7.5h4"/><path d="M17 16.5h4"/></svg>`;
  const HUD_CHECK_CIRCLE_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/></svg>`;
  const HUD_DOWNLOAD_SM_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>`;
  const HUD_LOADER_SVG = `<svg class="xvault-spin" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round"><path d="M21 12a9 9 0 1 1-6.219-8.56"/></svg>`;
  const HUD_REFRESH_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/></svg>`;

  function scanDOMForTweets() {
    const articles = document.querySelectorAll('article[data-testid="tweet"]');
    for (const article of articles) {
      const tweetId = extractTweetIdFromArticle(article);
      if (!tweetId) continue;

      if (!articleHasMedia(article, tweetId)) continue;

      const actionBar = article.querySelector('div[role="group"]:last-of-type');
      if (!actionBar) continue;

      let btn = actionBar.querySelector('.xvault-tweet-btn');
      if (!btn) {
        btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'xvault-tweet-btn';
        btn.dataset.tweetId = tweetId;
        btn.title = 'XVault ile indir';

        btn.addEventListener('pointerdown', (e) => {
          e.stopPropagation();
        });
        btn.addEventListener('mousedown', (e) => {
          e.stopPropagation();
        });
        btn.addEventListener('click', async (e) => {
          e.preventDefault();
          e.stopPropagation();
          const currentTweetId = btn.dataset.tweetId;
          const currentArticle = btn.closest('article[data-testid="tweet"]') || article;
          await handleSingleTweetDownload(currentArticle, currentTweetId, btn);
        });

        actionBar.appendChild(btn);
      } else if (btn.dataset.tweetId !== tweetId) {
        // Handle X's virtualized DOM recycling cleanly
        btn.dataset.tweetId = tweetId;
        btn.dataset.renderSig = '';
      }

      renderTweetButtonState(btn, tweetId);
    }
  }

  function renderTweetButtonState(btn, tweetId) {
    if (btn.classList.contains('is-loading')) return;
    const isDone = downloadedTweetIds.has(String(tweetId));
    const cached = tweetMediaCache.get(String(tweetId));
    const count = cached ? cached.length : 0;
    const sig = `${isDone ? '1' : '0'}_${count}`;

    // Skip DOM write if visual state hasn't changed (prevents MutationObserver loop & dropped clicks)
    if (btn.dataset.renderSig === sig) return;
    btn.dataset.renderSig = sig;

    const L = getHudDict();
    btn.classList.toggle('is-downloaded', isDone);
    btn.title = isDone
      ? L.tweetBtnDone
      : count > 1
      ? L.tweetBtnMulti.replace('{n}', String(count))
      : L.tweetBtnSingle;

    btn.innerHTML = `
      <span class="xvault-tweet-btn-icon">${isDone ? CHECK_SVG : DOWNLOAD_SVG}</span>
      ${count > 1 ? `<span class="xvault-tweet-btn-count">${count}</span>` : ''}
    `;
  }

  function updateAllTweetButtonsState() {
    document.querySelectorAll('.xvault-tweet-btn').forEach((btn) => {
      const tweetId = btn.dataset.tweetId;
      if (tweetId) renderTweetButtonState(btn, tweetId);
    });
  }

  async function handleSingleTweetDownload(article, tweetId, btn) {
    let items = tweetMediaCache.get(String(tweetId)) || [];
    if (items.length === 0) {
      items = extractMediaFromDOMFallback(article, tweetId);
    }

    if (items.length === 0) {
      sendMsg('LOG_DIAG_EVENT', {
        level: 'warn',
        source: 'CONTENT',
        code: 'MEDIA_NOT_READY',
        message: `Single tweet media not ready for tweet ${tweetId}`,
        details: { tweetId, pathname: window.location.pathname }
      });
      showToast(getHudDict().toastMediaNotReady, 'warn');
      return;
    }

    // Ensure every item has the real author username AND stamps own-profile collection metadata if applicable
    const fallbackUser = extractUsernameFromArticle(article);
    const profileUser = getCurrentProfileUsername();
    const ctx = getBulkContext();
    const shouldTagCollection = ctx && (ctx.kind === 'bookmarks' || ctx.kind === 'likes' || ctx.kind === 'own_posts');

    const pageLang = getXPageLanguage();
    items = items.map((it) => ({
      ...it,
      pageLang,
      username:
        it.username && it.username !== 'unknown'
          ? it.username
          : fallbackUser !== 'unknown'
          ? fallbackUser
          : profileUser || 'unknown',
      ...(shouldTagCollection
        ? {
            collectionType: ctx.kind,
            collectionOwner: ctx.collectionOwner || getLoggedInUsername() || 'account'
          }
        : {})
    }));

    btn.classList.add('is-loading');
    btn.dataset.renderSig = 'loading';
    btn.innerHTML = `<span class="xvault-tweet-btn-icon">${SPINNER_SVG}</span>`;

    const isAlreadyDone = downloadedTweetIds.has(String(tweetId));
    const res = await sendMsg('ENQUEUE_MEDIA', {
      items,
      forceRedownload: isAlreadyDone
    });

    btn.classList.remove('is-loading');
    btn.dataset.renderSig = '';

    const L = getHudDict();
    if (res?.ok) {
      const { added = 0, skipped = 0 } = res.data || {};
      if (added > 0) {
        showToast(`${added} ${L.toastAddedQueue}`, 'success');
      } else if (skipped > 0) {
        showToast(L.toastAlreadyDone, 'info');
      }
    } else {
      sendMsg('LOG_DIAG_EVENT', {
        level: 'error',
        source: 'CONTENT',
        code: 'ENQUEUE_FAILED',
        message: res?.error || 'Could not enqueue single tweet media',
        details: { tweetId, itemCount: items.length }
      });
      showToast(L.toastEnqueueErr, 'error');
    }

    renderTweetButtonState(btn, tweetId);
  }

  // ============================================================
  // PROFILE "TOPLU İNDİR" BUTTON INJECTION
  // ============================================================
  function ensureProfileBulkButton() {
    const ctx = getBulkContext();
    const existing = document.getElementById('xvault-profile-bulk-btn');

    if (!ctx) {
      if (existing) existing.remove();
      return;
    }

    // If button exists for a different context kind (e.g. moved from profile -> bookmarks), recreate cleanly
    if (existing && existing.dataset.contextKind !== ctx.kind) {
      existing.remove();
    } else if (existing && document.body.contains(existing)) {
      existing.dataset.username = ctx.username;
      return;
    }

    let targetContainer = null;
    const isHistoryHeader = ctx.kind === 'bookmarks' || (ctx.kind === 'likes' && window.location.pathname.toLowerCase().startsWith('/i/history'));

    if (isHistoryHeader) {
      const primaryCol = document.querySelector('[data-testid="primaryColumn"]');
      const heading = primaryCol?.querySelector('h2[role="heading"]');
      // Walk up to the horizontal sticky header bar ("Geçmiş" bar)
      let row = heading?.parentElement;
      for (let i = 0; i < 5 && row; i++) {
        const style = window.getComputedStyle(row);
        if (style.display === 'flex' && style.flexDirection === 'row' && row.offsetWidth > 260) {
          targetContainer = row;
          break;
        }
        row = row.parentElement;
      }
      if (!targetContainer) {
        targetContainer = heading?.parentElement || null;
      }
    } else {
      targetContainer =
        document.querySelector('[data-testid="placementTracking"]')?.parentElement ||
        document.querySelector('[data-testid="editProfileButton"]')?.parentElement;
    }

    if (!targetContainer) return;

    const btn = document.createElement('button');
    btn.id = 'xvault-profile-bulk-btn';
    btn.type = 'button';
    btn.className = 'xvault-profile-btn';
    btn.dataset.username = ctx.username;
    btn.dataset.contextKind = ctx.kind;
    btn.title = getHudDict().bulkBtnTip;
    btn.innerHTML = `${DOWNLOAD_SVG}<span>${getHudDict().bulkBtn}</span>`;
    if (isHistoryHeader) {
      btn.style.margin = '0 10px 0 auto';
      btn.style.height = '32px';
      btn.style.minHeight = '32px';
      btn.style.padding = '0 12px';
      btn.style.fontSize = '13px';
      btn.style.alignSelf = 'center';
    }
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      openBulkHud(getBulkContext());
    });

    if (isHistoryHeader) {
      // Insert just before the right-most search icon if present, else append
      const rightAction = targetContainer.lastElementChild;
      if (rightAction && rightAction !== targetContainer.firstElementChild) {
        targetContainer.insertBefore(btn, rightAction);
      } else {
        targetContainer.appendChild(btn);
      }
    } else {
      targetContainer.insertBefore(btn, targetContainer.firstChild);
    }
  }

  // ============================================================
  // FLOATING BULK DOWNLOAD HUD & AUTO-SCROLL ENGINE
  // ============================================================
  function getHudStatusMeta() {
    const L = getHudDict();
    if (bulk.active && bulk.paused) {
      return { phase: 'paused', dotClass: 'is-paused', label: L.paused, icon: HUD_PAUSE_SVG };
    }
    if (bulk.active) {
      return { phase: 'scanning', dotClass: 'is-scanning is-sonar', label: L.scanning, icon: HUD_LOADER_SVG };
    }
    if (queueStatus.remaining > 0 && queueStatus.isPaused) {
      return { phase: 'paused', dotClass: 'is-paused', label: L.paused, icon: HUD_PAUSE_SVG };
    }
    if (queueStatus.remaining > 0) {
      return { phase: 'downloading', dotClass: 'is-downloading is-sonar', label: L.downloading, icon: HUD_DOWNLOAD_SM_SVG };
    }
    if (bulk.finishedSession) {
      return { phase: 'completed', dotClass: 'is-completed', label: L.completed, icon: HUD_CHECK_CIRCLE_SVG };
    }
    return { phase: 'idle', dotClass: '', label: '', icon: '' };
  }

  function renderHudActionButtons() {
    if (!hudEl) return;
    const container = hudEl.querySelector('#xvault-hud-actions');
    if (!container) return;
    const L = getHudDict();

    if (contextInvalidated) {
      container.innerHTML = `
        <button type="button" class="xvault-btn xvault-btn-primary" id="xvault-reload-tab">${HUD_REFRESH_SVG}<span>${L.refreshPageBtn}</span></button>
      `;
      container.querySelector('#xvault-reload-tab')?.addEventListener('click', () => {
        window.location.reload();
      });
      return;
    }

    const topBtnHtml = `<button type="button" class="xvault-btn xvault-btn-icon" id="xvault-scroll-top" title="${escapeHtml(L.scrollTopTip)}">${HUD_ARROW_UP_SVG}</button>`;
    const bindTopBtn = () => {
      container.querySelector('#xvault-scroll-top')?.addEventListener('click', () => {
        window.scrollTo({ top: 0, behavior: 'smooth' });
      });
    };

    if (bulk.active) {
      // Scanning (and possibly downloading in parallel)
      container.innerHTML = `
        <button type="button" class="xvault-btn ${bulk.paused ? 'xvault-btn-primary' : 'xvault-btn-warn'}" id="xvault-bulk-toggle">
          ${bulk.paused ? `${HUD_PLAY_SVG}<span>${L.resume}</span>` : `${HUD_PAUSE_SVG}<span>${L.pause}</span>`}
        </button>
        <button type="button" class="xvault-btn xvault-btn-danger" id="xvault-bulk-stop">${HUD_STOP_SVG}<span>${L.stop}</span></button>
      `;
      container.querySelector('#xvault-bulk-toggle')?.addEventListener('click', () => {
        if (bulk.paused) resumeBulkScan();
        else pauseBulkScan();
      });
      container.querySelector('#xvault-bulk-stop')?.addEventListener('click', () => {
        stopBulkScan(L.stop);
      });
    } else if (queueStatus.remaining > 0) {
      // Scan finished, background queue is still downloading/paused
      container.innerHTML = `
        <button type="button" class="xvault-btn ${queueStatus.isPaused ? 'xvault-btn-primary' : 'xvault-btn-warn'}" id="xvault-queue-toggle">
          ${queueStatus.isPaused ? `${HUD_PLAY_SVG}<span>${L.resumeDl}</span>` : `${HUD_PAUSE_SVG}<span>${L.pauseDl}</span>`}
        </button>
        ${topBtnHtml}
      `;
      container.querySelector('#xvault-queue-toggle')?.addEventListener('click', () => {
        sendMsg(queueStatus.isPaused ? 'RESUME_QUEUE' : 'PAUSE_QUEUE');
      });
      bindTopBtn();
    } else if (bulk.finishedSession) {
      // Both scan and downloads are completely done
      container.innerHTML = `
        <button type="button" class="xvault-btn xvault-btn-primary" id="xvault-bulk-start">${HUD_REFRESH_SVG}<span>${L.rescan}</span></button>
        ${topBtnHtml}
      `;
      container.querySelector('#xvault-bulk-start')?.addEventListener('click', startBulkScan);
      bindTopBtn();
    } else {
      // Fresh idle state
      container.innerHTML = `
        <button type="button" class="xvault-btn xvault-btn-primary" id="xvault-bulk-start">${HUD_PLAY_SVG}<span>${L.start}</span></button>
        ${topBtnHtml}
      `;
      container.querySelector('#xvault-bulk-start')?.addEventListener('click', startBulkScan);
      bindTopBtn();
    }
  }

  function updateHudProgressBar() {
    if (!hudEl) return;
    const wrap = hudEl.querySelector('#xvault-hud-progress');
    if (!wrap) return;
    const L = getHudDict();

    const show =
      queueStatus.total > 0 &&
      (queueStatus.remaining > 0 || bulk.active || (bulk.finishedSession && queueStatus.completed > 0));

    if (!show) {
      wrap.classList.add('is-hidden');
      return;
    }

    wrap.classList.remove('is-hidden');
    const pct = queueStatus.total > 0 ? Math.min(100, Math.round((queueStatus.completed / queueStatus.total) * 100)) : 0;
    const countEl = wrap.querySelector('#xvault-hud-prog-text');
    const pctEl = wrap.querySelector('#xvault-hud-prog-pct');
    const fillEl = wrap.querySelector('#xvault-hud-prog-fill');

    if (countEl) {
      countEl.innerHTML = `<strong>${formatCompactCount(queueStatus.completed)}</strong> / ${formatCompactCount(queueStatus.total)} ${L.downloaded}`;
    }
    if (pctEl) pctEl.textContent = `${pct}%`;
    if (fillEl) {
      fillEl.style.width = `${pct}%`;
      fillEl.classList.toggle('is-paused', Boolean(queueStatus.isPaused));
      fillEl.classList.toggle('is-done', queueStatus.remaining === 0 && pct === 100);
    }
  }

  function updateHudStatusUI() {
    const meta = getHudStatusMeta();
    const L = getHudDict();
    const isBusy = bulk.active || queueStatus.remaining > 0;
    if (hudEl) {
      const dot = hudEl.querySelector('#xvault-hud-dot');
      if (dot) dot.className = `xvault-hud-dot ${meta.dotClass}`.trim();

      const slot = hudEl.querySelector('#xvault-hud-status-slot');
      if (slot) {
        if (meta.phase === 'idle') {
          slot.className = 'xvault-hud-status-slot is-empty';
          slot.innerHTML = '';
        } else {
          slot.className = 'xvault-hud-status-slot';
          slot.innerHTML = `<span class="xvault-hud-status-badge is-${meta.phase}">${meta.icon}<span>${meta.label}</span></span>`;
        }
      }

      // Keep mode, media filter chips, and own-nav switcher locked while scanning OR downloading
      hudEl.querySelectorAll('.xvault-seg-btn, .xvault-own-pill').forEach((b) => {
        b.disabled = isBusy;
      });
      hudEl.querySelectorAll('input[data-filter]').forEach((cb) => {
        cb.disabled = isBusy;
        cb.closest('.xvault-chip')?.classList.toggle('is-disabled', isBusy);
      });

      updateHudProgressBar();
      renderHudActionButtons();
    }

    // Sync profile header button label with active state
    const headerBtn = document.getElementById('xvault-profile-bulk-btn');
    if (headerBtn) {
      const lbl = headerBtn.querySelector('span');
      if (lbl) {
        if (bulk.active) lbl.textContent = bulk.paused ? L.paused : L.scanning;
        else if (queueStatus.remaining > 0) lbl.textContent = queueStatus.isPaused ? L.paused : L.downloading;
        else lbl.textContent = L.bulkBtn;
      }
    }

    ensureEdgeTab();
  }

  function ensureEdgeTab() {
    if (!edgeTabEl) {
      edgeTabEl = document.createElement('button');
      edgeTabEl.id = 'xvault-edge-tab';
      edgeTabEl.type = 'button';
      edgeTabEl.title = getHudDict().edgeTabTitle;
      edgeTabEl.addEventListener('click', () => {
        if (hudTransitionTimer) clearTimeout(hudTransitionTimer);
        edgeTabEl.classList.remove('is-visible');
        // Wait for edge tab to tuck in before sliding card out
        hudTransitionTimer = setTimeout(() => {
          hudTransitionTimer = null;
          if (hudEl) hudEl.classList.add('is-open');
        }, 280);
      });
      document.body.appendChild(edgeTabEl);
    }
    const meta = getHudStatusMeta();
    edgeTabEl.classList.toggle('is-light', isHudLightTheme());
    edgeTabEl.innerHTML = `${HUD_CHEVRON_LEFT_SVG}${meta.dotClass ? `<span class="xvault-hud-dot ${meta.dotClass}"></span>` : ''}`;
  }

  function openBulkHud(target) {
    const ctx =
      typeof target === 'string'
        ? { kind: 'profile', username: target.toLowerCase(), label: `@${target.toLowerCase()}`, isCollection: false }
        : target || getBulkContext();

    if (!ctx || !ctx.username) {
      showToast(getHudDict().toastNeedProfile, 'warn');
      return;
    }

    const nextKey = `${ctx.kind}:${ctx.username}`;
    const prevKey = `${bulk.contextKind}:${bulk.username}`;
    // Reset stale session counters when switching to a different target while idle
    if (!bulk.active && bulk.username && prevKey !== nextKey) {
      bulk.finishedSession = false;
      bulk.scannedCount = 0;
      bulk.queuedCount = 0;
      bulk.skippedCount = 0;
    }
    bulk.username = ctx.username;
    bulk.contextKind = ctx.kind;
    bulk.contextLabel = ctx.label;
    bulk.collectionOwner = ctx.collectionOwner || null;
    bulk.isCollection = Boolean(ctx.isCollection);
    bulk.isOwnContext = Boolean(ctx.isOwnContext);

    if (!hudEl) {
      hudEl = document.createElement('div');
      hudEl.id = 'xvault-bulk-hud';
      document.body.appendChild(hudEl);
    }
    applyHudTheme();

    if (hudTransitionTimer) clearTimeout(hudTransitionTimer);
    ensureEdgeTab();
    const wasEdgeVisible = edgeTabEl.classList.contains('is-visible');
    edgeTabEl.classList.remove('is-visible');
    renderBulkHud();
    // Always pull fresh authoritative queue state from Service Worker so HUD matches Popup & Side Panel
    syncQueueStatusFromBackground();

    if (wasEdgeVisible) {
      hudTransitionTimer = setTimeout(() => {
        hudTransitionTimer = null;
        hudEl.classList.add('is-open');
      }, 280);
    } else {
      requestAnimationFrame(() => hudEl.classList.add('is-open'));
    }
  }

  function renderBulkHud() {
    if (!hudEl) return;
    const isOnMediaTab = window.location.pathname.toLowerCase().endsWith('/media');
    const avatarTarget = bulk.isOwnContext ? (bulk.collectionOwner || getLoggedInUsername()) : bulk.username;
    const avatarUrl = avatarTarget && avatarTarget !== 'bookmarks' ? findProfileAvatarUrl(avatarTarget) : null;
    const meta = getHudStatusMeta();
    const displayTarget = bulk.contextLabel || `@${bulk.username || ''}`;
    const ownHandle = bulk.collectionOwner || getLoggedInUsername();
    const isBusy = bulk.active || queueStatus.remaining > 0;
    const L = getHudDict();

    hudEl.innerHTML = `
      <div class="xvault-hud-header">
        <div class="xvault-hud-top-row">
          <div class="xvault-hud-brand">${L.title}</div>
          <button type="button" class="xvault-hud-close" id="xvault-hud-close" title="${escapeHtml(L.hidePanel)}">${HUD_CLOSE_SVG}</button>
        </div>
        <div class="xvault-hud-user-row">
          <div class="xvault-hud-user-left">
            ${avatarUrl ? `<img class="xvault-hud-avatar" src="${escapeHtml(avatarUrl)}" alt="" />` : ''}
            <div class="xvault-hud-user" title="${escapeHtml(displayTarget)}">${escapeHtml(displayTarget)}</div>
          </div>
          <span class="xvault-hud-status-slot ${meta.phase === 'idle' ? 'is-empty' : ''}" id="xvault-hud-status-slot">
            ${
              meta.phase !== 'idle'
                ? `<span class="xvault-hud-status-badge is-${meta.phase}">${meta.icon}<span>${meta.label}</span></span>`
                : ''
            }
          </span>
        </div>
      </div>

      ${
        bulk.isOwnContext && ownHandle
          ? `<div class="xvault-hud-section">
               <label class="xvault-hud-label">${L.source}</label>
               <div class="xvault-own-nav">
                 <button type="button" class="xvault-own-pill ${bulk.contextKind === 'own_posts' ? 'is-active' : ''}" data-own-nav="own_posts" ${isBusy ? 'disabled' : ''}>${L.posts}</button>
                 <button type="button" class="xvault-own-pill ${bulk.contextKind === 'bookmarks' ? 'is-active' : ''}" data-own-nav="bookmarks" ${isBusy ? 'disabled' : ''}>${L.bookmarks}</button>
                 <button type="button" class="xvault-own-pill ${bulk.contextKind === 'likes' ? 'is-active' : ''}" data-own-nav="likes" ${isBusy ? 'disabled' : ''}>${L.likes}</button>
               </div>
             </div>`
          : ''
      }

      ${
        (bulk.contextKind === 'profile' || bulk.contextKind === 'own_posts') && !isOnMediaTab && !isBusy
          ? `<div class="xvault-hud-tip">
               <span>${L.mediaTip}</span>
               <button type="button" class="xvault-link-btn" id="xvault-go-media">${L.goMedia}</button>
             </div>`
          : ''
      }

      <div class="xvault-hud-section">
        <label class="xvault-hud-label">${L.mode}</label>
        <div class="xvault-seg-group" id="xvault-seg-group" data-active-mode="${bulk.mode}">
          <span class="xvault-seg-indicator" aria-hidden="true"></span>
          <button type="button" class="xvault-seg-btn ${bulk.mode === 'new_only' ? 'is-active' : ''}" data-mode="new_only" title="${escapeHtml(L.modeNewTip)}" ${isBusy ? 'disabled' : ''}>
            ${L.modeNew}
          </button>
          <button type="button" class="xvault-seg-btn ${bulk.mode === 'all' ? 'is-active' : ''}" data-mode="all" title="${escapeHtml(L.modeAllTip)}" ${isBusy ? 'disabled' : ''}>
            ${L.modeAll}
          </button>
        </div>
      </div>

      <div class="xvault-hud-section">
        <label class="xvault-hud-label">${L.mediaTypes}</label>
        <div class="xvault-chip-row">
          <label class="xvault-chip ${bulk.filters.photo ? 'is-checked' : ''} ${isBusy ? 'is-disabled' : ''}">
            <input type="checkbox" data-filter="photo" ${bulk.filters.photo ? 'checked' : ''} ${isBusy ? 'disabled' : ''}>
            ${HUD_IMAGE_SVG}<span>${L.photo}</span>
          </label>
          <label class="xvault-chip ${bulk.filters.video ? 'is-checked' : ''} ${isBusy ? 'is-disabled' : ''}">
            <input type="checkbox" data-filter="video" ${bulk.filters.video ? 'checked' : ''} ${isBusy ? 'disabled' : ''}>
            ${HUD_VIDEO_SVG}<span>${L.video}</span>
          </label>
          <label class="xvault-chip ${bulk.filters.animated_gif ? 'is-checked' : ''} ${isBusy ? 'is-disabled' : ''}">
            <input type="checkbox" data-filter="animated_gif" ${bulk.filters.animated_gif ? 'checked' : ''} ${isBusy ? 'disabled' : ''}>
            ${HUD_FILM_SVG}<span>${L.gif}</span>
          </label>
        </div>
      </div>

      <div class="xvault-hud-stats">
        <div class="xvault-stat-box">
          <div class="xvault-stat-val" id="xvault-stat-scanned" title="${bulk.scannedCount}">${formatCompactCount(bulk.scannedCount)}</div>
          <div class="xvault-stat-lbl">${L.scanned}</div>
        </div>
        <div class="xvault-stat-box">
          <div class="xvault-stat-val is-blue" id="xvault-stat-queued" title="${bulk.queuedCount}">${formatCompactCount(bulk.queuedCount)}</div>
          <div class="xvault-stat-lbl">${L.queued}</div>
        </div>
        <div class="xvault-stat-box">
          <div class="xvault-stat-val is-amber" id="xvault-stat-skipped" title="${bulk.skippedCount}">${formatCompactCount(bulk.skippedCount)}</div>
          <div class="xvault-stat-lbl">${L.skipped}</div>
        </div>
      </div>

      <div class="xvault-hud-progress is-hidden" id="xvault-hud-progress">
        <div class="xvault-hud-progress-meta">
          <span id="xvault-hud-prog-text">0 / 0 ${L.downloaded}</span>
          <span id="xvault-hud-prog-pct">0%</span>
        </div>
        <div class="xvault-hud-progress-track">
          <div class="xvault-hud-progress-fill" id="xvault-hud-prog-fill"></div>
        </div>
      </div>

      <div class="xvault-hud-actions" id="xvault-hud-actions"></div>
    `;

    // Bind events
    hudEl.querySelector('#xvault-hud-close')?.addEventListener('click', () => {
      if (hudTransitionTimer) clearTimeout(hudTransitionTimer);
      hudEl.classList.remove('is-open');
      ensureEdgeTab();
      // Wait for card to finish sliding out before showing edge tab
      hudTransitionTimer = setTimeout(() => {
        hudTransitionTimer = null;
        edgeTabEl.classList.add('is-visible');
      }, 500);
    });

    hudEl.querySelector('#xvault-go-media')?.addEventListener('click', () => {
      window.location.href = `https://${window.location.host}/${bulk.username}/media`;
    });

    hudEl.querySelectorAll('button[data-own-nav]').forEach((navBtn) => {
      navBtn.addEventListener('click', () => {
        if (bulk.active) return;
        const target = navBtn.dataset.ownNav;
        const handle = bulk.collectionOwner || getLoggedInUsername();
        if (target === 'own_posts' && handle) {
          window.location.href = `https://${window.location.host}/${handle}/media`;
        } else if (target === 'bookmarks') {
          window.location.href = `https://${window.location.host}/i/history`;
        } else if (target === 'likes') {
          window.location.href = `https://${window.location.host}/i/history/likes`;
        }
      });
    });

    // Smooth sliding pill transition without full re-render
    const segGroup = hudEl.querySelector('#xvault-seg-group');
    hudEl.querySelectorAll('.xvault-seg-btn').forEach((b) => {
      b.addEventListener('click', () => {
        if (bulk.active) return;
        bulk.mode = b.dataset.mode;
        if (segGroup) segGroup.dataset.activeMode = bulk.mode;
        hudEl.querySelectorAll('.xvault-seg-btn').forEach((btn) => {
          btn.classList.toggle('is-active', btn.dataset.mode === bulk.mode);
        });
      });
    });

    hudEl.querySelectorAll('input[data-filter]').forEach((cb) => {
      cb.addEventListener('change', () => {
        bulk.filters[cb.dataset.filter] = cb.checked;
        cb.closest('.xvault-chip')?.classList.toggle('is-checked', cb.checked);
      });
    });

    updateHudProgressBar();
    renderHudActionButtons();
    ensureEdgeTab();
  }

  function updateHudCounters() {
    if (!hudEl) return;
    const s = hudEl.querySelector('#xvault-stat-scanned');
    const q = hudEl.querySelector('#xvault-stat-queued');
    const k = hudEl.querySelector('#xvault-stat-skipped');
    if (s) {
      s.textContent = formatCompactCount(bulk.scannedCount);
      s.title = String(bulk.scannedCount);
    }
    if (q) {
      q.textContent = formatCompactCount(bulk.queuedCount);
      q.title = String(bulk.queuedCount);
    }
    if (k) {
      k.textContent = formatCompactCount(bulk.skippedCount);
      k.title = String(bulk.skippedCount);
    }
  }

  async function startBulkScan() {
    if (bulk.active) return;

    await refreshDownloadedSets();
    const settingsRes = await sendMsg('GET_SETTINGS');
    const settings = settingsRes?.data || {};
    bulk.stopThreshold = Number(settings.stopOnKnownThreshold) || 18;

    bulk.active = true;
    bulk.paused = false;
    bulk.stopping = false;
    bulk.finishedSession = false;
    bulk.scanStartPath = window.location.pathname.toLowerCase();
    bulk.scanEngine = settings.scanEngine || 'hybrid';
    bulk.lastSettings = settings;
    bulk.activeMethod = null;
    bulk.seenInSession.clear();
    bulk.scannedCount = 0;
    bulk.queuedCount = 0;
    bulk.skippedCount = 0;
    bulk.consecutiveKnown = 0;
    bulk.idleRounds = 0;
    bulk.lastScrollHeight = 0;

    renderBulkHud();
    syncBulkStateToBackground();
    sendMsg('LOG_DIAG_EVENT', {
      level: 'info',
      source: 'CONTENT',
      code: 'BULK_SCAN_START',
      message: `Bulk scan started for ${bulk.contextLabel || bulk.username}`,
      details: { contextKind: bulk.contextKind, mode: bulk.mode, scanEngine: bulk.scanEngine, pathname: bulk.scanStartPath }
    });

    // First process only media captured on the CURRENT page path so Home timeline / other profiles never leak in
    const currentPath = bulk.scanStartPath;
    const initialCached = [];
    for (const items of tweetMediaCache.values()) {
      for (const item of items) {
        if (item._capturedPath === currentPath) {
          initialCached.push(item);
        }
      }
    }
    if (initialCached.length > 0) {
      await handleBulkIncomingBatch(initialCached);
    }

    // If scan already completed during cached-item pass (e.g. hit duplicate threshold), do NOT start scanner
    if (!bulk.active) return;

    if (bulk.scanEngine === 'scroll') {
      bulk.activeMethod = 'scroll';
      startScrollLoop(settings);
      showToast(`@${bulk.username} ${getHudDict().toastScrollScanning}`, 'success', 'bulk-status');
      return;
    }

    // Hybrid or Fast API Mode: paginate directly via X's GraphQL API without scrolling!
    bulk.activeMethod = 'api';
    const apiDelayMap = { slow: 1400, normal: 950, fast: 650 };
    const apiDelay = apiDelayMap[settings.autoScrollSpeed] || 950;
    window.postMessage(
      {
        source: 'XVAULT_CONTENT',
        type: 'API_SCAN_START',
        payload: {
          contextKind: bulk.contextKind,
          delayMs: apiDelay
        }
      },
      '*'
    );
    showToast(`${bulk.contextLabel || '@' + bulk.username}: ${getHudDict().toastApiScanning}`, 'success', 'bulk-status');
  }

  function startScrollLoop(settings = {}) {
    if (bulk.scrollTimer) {
      clearInterval(bulk.scrollTimer);
      bulk.scrollTimer = null;
    }
    const speedMap = {
      slow: { stepPx: 750, intervalMs: 1400, maxIdle: 10 },
      normal: { stepPx: 1150, intervalMs: 950, maxIdle: 8 },
      fast: { stepPx: 1550, intervalMs: 650, maxIdle: 7 }
    };
    const cfg = speedMap[settings.autoScrollSpeed] || speedMap.normal;

    bulk.scrollTimer = setInterval(() => {
      if (!bulk.active || bulk.paused) return;

      const currentHeight = document.documentElement.scrollHeight;

      if (document.hidden) {
        // In background tabs Chrome freezes smooth scrolling and X may pause lazy-loading.
        // Use instant scroll so X can keep loading if allowed, and NEVER count idleRounds while hidden
        // so the scan is NEVER falsely terminated as "end of profile" when switching tabs!
        window.scrollBy(0, cfg.stepPx);
        if (currentHeight !== bulk.lastScrollHeight) {
          bulk.lastScrollHeight = currentHeight;
          bulk.idleRounds = 0;
        }
        return;
      }

      window.scrollBy({ top: cfg.stepPx, behavior: 'smooth' });

      const nearBottom = window.scrollY + window.innerHeight >= currentHeight - 240;
      if (currentHeight === bulk.lastScrollHeight && nearBottom) {
        bulk.idleRounds++;
        if (bulk.idleRounds >= cfg.maxIdle) {
          stopBulkScan(getHudDict().toastReachedEnd);
        }
      } else if (currentHeight !== bulk.lastScrollHeight) {
        bulk.idleRounds = 0;
        bulk.lastScrollHeight = currentHeight;
      }
    }, cfg.intervalMs);
  }

  async function handleBulkIncomingBatch(rawItems) {
    if (!bulk.active || bulk.paused || !Array.isArray(rawItems) || rawItems.length === 0) return;

    const pageLang = getXPageLanguage();
    const toEnqueue = [];
    let hitDupStop = false;

    for (let item of rawItems) {
      if (!bulk.active || bulk.paused) break;
      if (!item || !item.mediaKey) continue;

      if (!bulk.isCollection) {
        if (bulk.username && item.username && item.username !== 'unknown' && item.username.toLowerCase() !== bulk.username) {
          continue;
        }
        if (bulk.username && (!item.username || item.username === 'unknown')) {
          item = { ...item, username: bulk.username };
        }
        if (bulk.contextKind === 'own_posts') {
          item = {
            ...item,
            pageLang,
            collectionType: 'own_posts',
            collectionOwner: bulk.collectionOwner || bulk.username
          };
        }
      } else {
        item = {
          ...item,
          pageLang,
          collectionType: bulk.contextKind, // 'bookmarks' | 'likes'
          collectionOwner: bulk.collectionOwner || getLoggedInUsername() || 'account'
        };
      }

      if (bulk.seenInSession.has(item.mediaKey)) continue;
      bulk.seenInSession.add(item.mediaKey);

      if (!bulk.filters[item.mediaType]) continue;

      bulk.scannedCount++;
      bulk.idleRounds = 0;

      // Fast local duplicate check & incremental stop
      if (downloadedMediaKeys.has(item.mediaKey)) {
        bulk.skippedCount++;
        bulk.consecutiveKnown++;
        if (bulk.mode === 'new_only' && bulk.consecutiveKnown >= bulk.stopThreshold) {
          hitDupStop = true;
          break;
        }
        continue;
      }

      // New item — collect for single batched ENQUEUE_MEDIA IPC
      bulk.consecutiveKnown = 0;
      toEnqueue.push(item);
    }

    if (hitDupStop) {
      // Immediately block any further batches from slipping in while ENQUEUE_MEDIA is in flight
      bulk.stopping = true;
      window.postMessage({ source: 'XVAULT_CONTENT', type: 'API_SCAN_STOP' }, '*');
    }

    if (toEnqueue.length > 0) {
      const res = await sendMsg('ENQUEUE_MEDIA', { items: toEnqueue, forceRedownload: false });
      if (res?.ok && res.data) {
        bulk.queuedCount += res.data.added || 0;
        bulk.skippedCount += res.data.skipped || 0;
      }
    }

    updateHudCounters();
    syncBulkStateToBackground();

    if (hitDupStop && bulk.active) {
      stopBulkScan(getHudDict().toastDupReached);
    }
  }

  function pauseBulkScan() {
    if (!bulk.active || bulk.paused) return;
    bulk.paused = true;
    window.postMessage({ source: 'XVAULT_CONTENT', type: 'API_SCAN_PAUSE' }, '*');
    renderBulkHud();
    syncBulkStateToBackground(true);
    // Pause global queue only if no other X tab is actively scanning/downloading
    sendMsg('PAUSE_QUEUE', { onlyIfSoleTab: true });
    showToast(getHudDict().toastPaused, 'info', 'bulk-status');
  }

  function resumeBulkScan() {
    if (!bulk.active || !bulk.paused) return;
    bulk.paused = false;
    window.postMessage({ source: 'XVAULT_CONTENT', type: 'API_SCAN_RESUME' }, '*');
    renderBulkHud();
    syncBulkStateToBackground(true);
    sendMsg('RESUME_QUEUE', { onlyIfSoleTab: true });
    showToast(getHudDict().toastResumed, 'success', 'bulk-status');
  }

  function stopBulkScan(reason = getHudDict().toastDoneDefault) {
    if (!bulk.active && !bulk.scrollTimer) return;
    window.postMessage({ source: 'XVAULT_CONTENT', type: 'API_SCAN_STOP' }, '*');
    if (bulk.scrollTimer) {
      clearInterval(bulk.scrollTimer);
      bulk.scrollTimer = null;
    }
    bulk.active = false;
    bulk.paused = false;
    bulk.stopping = false;
    bulk.activeMethod = null;
    bulk.finishedSession = true;
    renderBulkHud();
    syncBulkStateToBackground(true);
    sendMsg('LOG_DIAG_EVENT', {
      level: 'info',
      source: 'CONTENT',
      code: 'BULK_SCAN_STOP',
      message: `Bulk scan stopped: ${reason}`,
      details: { username: bulk.username, scanned: bulk.scannedCount, queued: bulk.queuedCount, skipped: bulk.skippedCount }
    });
    showToast(`${bulk.contextLabel || '@' + bulk.username}: ${reason}`, 'info', 'bulk-status');
  }

  let bulkSyncTimer = null;
  function syncBulkStateToBackground(immediate = false) {
    const send = () => {
      bulkSyncTimer = null;
      sendMsg('BULK_SCAN_UPDATE', {
        active: bulk.active,
        paused: bulk.paused,
        username: bulk.username,
        mode: bulk.mode,
        scannedCount: bulk.scannedCount,
        queuedCount: bulk.queuedCount,
        skippedCount: bulk.skippedCount
      });
    };
    if (immediate || !bulk.active) {
      if (bulkSyncTimer) clearTimeout(bulkSyncTimer);
      send();
      return;
    }
    if (!bulkSyncTimer) {
      bulkSyncTimer = setTimeout(send, 300);
    }
  }

  // ============================================================
  // TOAST NOTIFICATIONS
  // ============================================================
  function showToast(text, kind = 'info', group = null) {
    let container = document.getElementById('xvault-toast-container');
    if (!container) {
      container = document.createElement('div');
      container.id = 'xvault-toast-container';
      document.body.appendChild(container);
    }
    if (group) {
      container.querySelectorAll(`.xvault-toast[data-group="${group}"]`).forEach((old) => old.remove());
    }
    const el = document.createElement('div');
    el.className = `xvault-toast is-${kind}${isHudLightTheme() ? ' is-light' : ''}`;
    if (group) el.dataset.group = group;
    el.textContent = text;
    container.appendChild(el);
    setTimeout(() => {
      el.classList.add('is-hiding');
      setTimeout(() => el.remove(), 250);
    }, 3400);
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  // ============================================================
  // DOM OBSERVER & INITIALIZATION
  // ============================================================
  let scanScheduled = false;
  function scheduleDOMScan() {
    if (scanScheduled) return;
    scanScheduled = true;
    requestAnimationFrame(() => {
      scanScheduled = false;
      scanDOMForTweets();
      ensureProfileBulkButton();
    });
  }

  const observer = new MutationObserver(scheduleDOMScan);
  observer.observe(document.body, { childList: true, subtree: true });

  // ============================================================
  // ACTIVE-SCAN NAVIGATION GUARD (Prevents Accidental Interruptions)
  // ============================================================
  function showNavigationGuardModal(targetHref) {
    document.getElementById('xvault-nav-guard')?.remove();
    const L = getHudDict();
    const overlay = document.createElement('div');
    overlay.id = 'xvault-nav-guard';
    if (isHudLightTheme()) overlay.classList.add('is-light');
    overlay.innerHTML = `
      <div class="xvault-guard-card" role="dialog" aria-modal="true">
        <div class="xvault-guard-title">${L.guardTitle}</div>
        <div class="xvault-guard-body">${L.guardBody}</div>
        <div class="xvault-guard-actions">
          <button type="button" class="xvault-btn xvault-btn-primary" id="xvault-guard-stay">${L.guardStay}</button>
          <button type="button" class="xvault-btn xvault-btn-danger" id="xvault-guard-leave">${L.guardLeave}</button>
        </div>
      </div>
    `;
    document.body.appendChild(overlay);

    overlay.querySelector('#xvault-guard-stay')?.addEventListener('click', () => {
      overlay.remove();
    });
    overlay.querySelector('#xvault-guard-leave')?.addEventListener('click', () => {
      overlay.remove();
      stopBulkScan(L.guardLeave);
      window.location.href = targetHref;
    });
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) overlay.remove();
    });
  }

  // Intercept internal X link clicks while a bulk scan is active
  document.addEventListener(
    'click',
    (e) => {
      if (!bulk.active) return;
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return; // Opening in new tab is safe!
      if (e.target.closest('#xvault-bulk-hud, #xvault-edge-tab, #xvault-nav-guard, .xvault-tweet-btn, #xvault-profile-bulk-btn')) {
        return;
      }
      const link = e.target.closest('a[href]');
      if (!link) return;
      const href = link.getAttribute('href') || '';
      if (!href || href.startsWith('#') || link.target === '_blank') return;

      try {
        const resolved = new URL(href, window.location.origin);
        if (resolved.origin !== window.location.origin) return;
        // Same pathname (e.g. photo lightbox or anchor) does not break scan
        if (resolved.pathname === window.location.pathname) return;
        if (/\/photo\/\d+$/i.test(resolved.pathname)) return;

        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        showNavigationGuardModal(resolved.toString());
      } catch {
        // ignore
      }
    },
    true
  );

  // Guard against accidental tab close / page refresh during active scan
  window.addEventListener('beforeunload', (e) => {
    if (bulk.active) {
      e.preventDefault();
      e.returnValue = '';
    }
  });

  // When returning to this X tab during an active scroll-mode bulk scan, reset idleRounds and nudge scroll
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && bulk.active && !bulk.paused && bulk.activeMethod === 'scroll') {
      bulk.idleRounds = 0;
      window.scrollBy({ top: 600, behavior: 'smooth' });
    }
  });

  // Detect SPA route changes (including browser Back/Forward)
  let lastUrl = location.href;
  setInterval(() => {
    if (location.href !== lastUrl) {
      lastUrl = location.href;
      const newPath = window.location.pathname.toLowerCase();
      // If user navigated away via Back/Forward while scanning, stop scan cleanly (ignore photo lightbox)
      if (bulk.active && bulk.scanStartPath && newPath !== bulk.scanStartPath && !/\/photo\/\d+$/i.test(newPath)) {
        stopBulkScan(getHudDict().toastUserStopped);
      } else if (!bulk.active && hudEl && hudEl.classList.contains('is-open')) {
        const nextCtx = getBulkContext();
        if (nextCtx && `${nextCtx.kind}:${nextCtx.username}` !== `${bulk.contextKind}:${bulk.username}`) {
          openBulkHud(nextCtx);
        }
      }
      scheduleDOMScan();
    }
  }, 600);

  // Clear any stale scan entry in Service Worker if this tab was hard-reloaded
  sendMsg('TAB_CONTENT_INIT');
  refreshDownloadedSets();
  scheduleDOMScan();
})();
