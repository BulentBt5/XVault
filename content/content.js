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
  // Secondary index keyed by sourceTweetId (media.source_status_id_str) -> MediaItem[] for cross-posted videos
  const sourceTweetMediaCache = new Map();
  // Secondary index keyed by media URL token (photo ID / video thumb ID / filename stem) -> tweetId for Media Grid matching
  const mediaThumbIndex = new Map();
  // Pending on-demand tweet resolution callbacks keyed by requestId
  const pendingTweetResolvers = new Map();
  let resolveReqSeq = 0;

  function extractMediaUrlTokens(rawUrl) {
    const tokens = [];
    if (!rawUrl || typeof rawUrl !== 'string') return tokens;
    const photoMatch = rawUrl.match(/pbs\.twimg\.com\/media\/([A-Za-z0-9_-]{6,})/i);
    if (photoMatch) tokens.push(`photo:${photoMatch[1]}`);
    const vidMatch = rawUrl.match(
      /(?:amplify_video_thumb|ext_tw_video_thumb|tweet_video_thumb|amplify_video|ext_tw_video|tweet_video)\/(\d{6,})/i
    );
    if (vidMatch) tokens.push(`vid:${vidMatch[1]}`);
    try {
      const u = new URL(rawUrl);
      const seg = (u.pathname.split('/').pop() || '').replace(/\.[a-z0-9]{2,5}$/i, '');
      if (seg.length >= 8 && !/^\d+x\d+$/.test(seg)) {
        tokens.push(`stem:${seg}`);
      }
    } catch {
      // ignore
    }
    return tokens;
  }

  function findTweetIdByMediaSrc(rawUrl) {
    for (const tok of extractMediaUrlTokens(rawUrl)) {
      const tid = mediaThumbIndex.get(tok);
      if (tid) return tid;
    }
    return null;
  }

  function cacheTweetMedia(tweetId, list) {
    const tidStr = String(tweetId);
    if (tweetMediaCache.has(tidStr)) {
      tweetMediaCache.delete(tidStr);
    }
    tweetMediaCache.set(tidStr, list);
    while (tweetMediaCache.size > MAX_TWEET_CACHE_SIZE) {
      const oldestKey = tweetMediaCache.keys().next().value;
      tweetMediaCache.delete(oldestKey);
    }
    for (const it of list) {
      for (const tok of extractMediaUrlTokens(it?.thumbnailUrl)) {
        mediaThumbIndex.set(tok, tidStr);
      }
      for (const tok of extractMediaUrlTokens(it?.url)) {
        mediaThumbIndex.set(tok, tidStr);
      }
      if (it?.mediaId && /^\d{6,}$/.test(String(it.mediaId))) {
        mediaThumbIndex.set(`vid:${it.mediaId}`, tidStr);
      }
      if (it?.sourceTweetId && it.sourceTweetId !== tidStr) {
        const srcList = sourceTweetMediaCache.get(it.sourceTweetId) || [];
        if (!srcList.some((x) => x.mediaId === it.mediaId)) {
          srcList.push(it);
          sourceTweetMediaCache.set(it.sourceTweetId, srcList);
          if (sourceTweetMediaCache.size > MAX_TWEET_CACHE_SIZE) {
            const oldestSrc = sourceTweetMediaCache.keys().next().value;
            sourceTweetMediaCache.delete(oldestSrc);
          }
        }
      }
    }
    while (mediaThumbIndex.size > MAX_TWEET_CACHE_SIZE * 4) {
      const oldestTok = mediaThumbIndex.keys().next().value;
      mediaThumbIndex.delete(oldestTok);
    }
  }

  function requestTweetMediaFromInterceptor(tweetId, timeoutMs = 4500) {
    return new Promise((resolve) => {
      const idStr = String(tweetId || '').trim();
      if (!idStr) {
        resolve([]);
        return;
      }
      const requestId = `req_${Date.now()}_${++resolveReqSeq}`;
      const timer = setTimeout(() => {
        pendingTweetResolvers.delete(requestId);
        resolve([]);
      }, timeoutMs);
      pendingTweetResolvers.set(requestId, (items) => {
        clearTimeout(timer);
        pendingTweetResolvers.delete(requestId);
        resolve(Array.isArray(items) ? items : []);
      });
      window.postMessage(
        {
          source: 'XVAULT_CONTENT',
          type: 'RESOLVE_TWEET_MEDIA',
          requestId,
          tweetId: idStr
        },
        '*'
      );
    });
  }
  // Set of already-downloaded tweetIds and mediaKeys from IndexedDB
  let downloadedTweetIds = new Set();
  let downloadedMediaKeys = new Set();

  // Bulk scanner state
  const bulk = {
    active: false,
    paused: false,
    username: null,
    taskKey: null,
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
    localSkippedCount: 0,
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
    taskKey: null,
    remaining: 0,
    downloading: 0,
    completed: 0,
    failed: 0,
    total: 0,
    otherRemaining: 0,
    otherTasks: [],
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
      queued: 'In Queue',
      completedStat: 'Completed',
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
      scanPaused: 'Scan Paused',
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
      toastScanPausedDraining: 'Scan paused — queued files keep downloading.',
      toastScanPaused: 'Scan paused.',
      toastPaused: 'Downloads paused.',
      toastResumed: 'Resumed.',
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
      scrollTopTip: 'Scroll back to top of page',
      dlAvatarTip: 'Download profile photo (original)',
      dlAvatarDoneTip: 'Profile photo downloaded (Click to download again)',
      dlBannerTip: 'Download cover photo (original)',
      dlBannerDoneTip: 'Cover photo downloaded (Click to download again)',
      toastPathConflict: 'Downloaded to Downloads folder (another extension overrode XVault subfolder). Click the XVault icon (!) to choose a permanent folder.',
      toastDownloadFailed: 'Download failed: {reason}',
      toastFolderPermPaused: 'Added to queue, but folder permission is needed (downloads paused). Click the XVault (!) icon to approve your folder.',
      toastAddedWhilePaused: 'Added to queue, but downloads are currently paused. Click "Resume" in XVault.',
      cancel: 'Cancel',
      keepQueue: 'Keep Queue',
      confirmCancelBtn: 'Cancel & Clear',
      tipStartScan: 'Start bulk media scan and download for this page',
      tipRescan: 'Scan this page again for media',
      tipPauseScan: 'Pause profile scan (already queued files keep downloading)',
      tipResumeScan: 'Resume paused profile scan',
      tipStopScan: 'Stop active profile scan (already queued items stay in queue)',
      tipPauseDl: 'Temporarily pause downloads (pause first to enable Cancel)',
      tipResumeDl: 'Resume paused downloads from where they left off',
      tipCancelLocked: 'Pause first ("Pause") before canceling',
      tipCancelQueue: 'Cancel active scan or clear remaining queued downloads',
      cancelModalTitle: 'Cancel Active Task?',
      cancelModalBody: '{n} remaining queued media item(s) will be canceled and removed from the queue (already downloaded files on disk are untouched).',
      cancelScanAndQueueBody: 'Profile scan is paused while {n} queued item(s) continue downloading. What would you like to do?',
      cancelScanOnlyBody: 'Finish and close the paused profile scan? (Downloaded files are kept.)',
      finishScanOnlyDoneBtn: 'Finish Scan',
      stopScanKeepDlBtn: 'Finish Scan Only (Download {n} queued)',
      cancelAllTaskBtn: 'Cancel All & Clear Queue',
      toastScanFinishedDownloading: 'Scan finished — downloading queued files.',
      toastPauseFirstToCancel: 'Pause first ("Pause") before canceling.',
      toastQueueCanceled: 'Download queue canceled and cleared.',
      otherTaskPausedBanner: 'Other paused task: {label} ({n} in queue)',
      otherTaskActiveBanner: 'Other active task: {label} ({n} in queue)',
      otherTaskClearBtn: 'Cancel Other',
      otherTaskClearedToast: 'Canceled previous queued task.',
      otherTaskModalTitle: 'Paused Task Waiting in Queue',
      otherTaskModalBody: '{label} still has {n} paused file(s) in queue. Each task saves into its own separate folder without mixing. How would you like to proceed?',
      otherTaskKeepAndStartBtn: 'Resume Both & Start Scan',
      otherTaskDiscardAndStartBtn: 'Cancel Previous ({n}) & Download Only This'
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
      queued: 'Kuyrukta',
      completedStat: 'Tamamlandı',
      skipped: 'Atlanan',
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
      scanPaused: 'Tarama Duraklatıldı',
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
      toastScanPausedDraining: 'Tarama duraklatıldı — kuyruktaki dosyalar tamamlanıyor.',
      toastScanPaused: 'Tarama duraklatıldı.',
      toastPaused: 'İndirmeler duraklatıldı.',
      toastResumed: 'Devam ediyor.',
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
      scrollTopTip: 'Sayfa başına kaydır',
      dlAvatarTip: 'Profil fotoğrafını indir (orijinal)',
      dlAvatarDoneTip: 'Profil fotoğrafı indirildi (Tekrar indirmek için tıkla)',
      dlBannerTip: 'Kapak fotoğrafını indir (orijinal)',
      dlBannerDoneTip: 'Kapak fotoğrafı indirildi (Tekrar indirmek için tıkla)',
      toastPathConflict: 'Dosya İndirilenler klasörüne kaydedildi (başka bir eklenti XVault alt klasörünü ezdi). Kalıcı klasör seçmek için üstteki XVault (!) ikonuna tıklayın.',
      toastDownloadFailed: 'İndirme başarısız: {reason}',
      toastFolderPermPaused: 'Kuyruğa eklendi ancak klasör yazma izni gerekiyor (indirmeler duraklatıldı). Üstteki XVault (!) ikonuna tıklayıp klasör iznini onaylayın.',
      toastAddedWhilePaused: 'Kuyruğa eklendi ancak indirme kuyruğu şu an duraklatılmış durumda. XVault menüsünden "Devam Et"e tıklayın.',
      cancel: 'İptal',
      keepQueue: 'Vazgeç',
      confirmCancelBtn: 'İptal Et ve Temizle',
      tipStartScan: 'Bu sayfa için toplu medya taramasını ve indirmeyi başlat',
      tipRescan: 'Bu sayfayı medya için yeniden tara',
      tipPauseScan: 'Profil taramasını duraklat (kuyruktaki dosyalar inmeye devam eder)',
      tipResumeScan: 'Duraklatılan profil taramasına devam et',
      tipStopScan: 'Profil taramasını durdur (kuyruğa alınan dosyalar kalır)',
      tipPauseDl: 'İndirmeleri geçici olarak duraklat (İptal butonunu açmak için önce duraklatın)',
      tipResumeDl: 'Duraklatılan indirmelere kaldığı yerden devam et',
      tipCancelLocked: 'İptal etmek için önce "Duraklat" butonuna basın',
      tipCancelQueue: 'Taramayı sonlandır veya sırada bekleyen indirmeleri iptal et',
      cancelModalTitle: 'İndirme Görevi İptal Edilsin mi?',
      cancelModalBody: 'Sırada bekleyen {n} medya indirme görevinden çıkarılacak (daha önce indirilmiş dosyalar silinmez). Onaylıyor musunuz?',
      cancelScanAndQueueBody: 'Profil taraması duraklatıldı, kuyruktaki {n} medya inmeye devam ediyor. Ne yapmak istersiniz?',
      cancelScanOnlyBody: 'Duraklatılan profil taraması sonlandırılsın mı? (İndirilen dosyalar korunur.)',
      finishScanOnlyDoneBtn: 'Taramayı Bitir',
      stopScanKeepDlBtn: 'Sadece Taramayı Bitir ({n} dosya insin)',
      cancelAllTaskBtn: 'Tümünü İptal Et ve Temizle',
      toastScanFinishedDownloading: 'Tarama bitirildi — sıradaki dosyalar indiriliyor.',
      toastPauseFirstToCancel: 'İptal etmek için önce "Duraklat" butonuna basın.',
      toastQueueCanceled: 'İndirme kuyruğu iptal edildi ve temizlendi.',
      otherTaskPausedBanner: 'Duraklatılmış görev: {label} ({n} kuyrukta)',
      otherTaskActiveBanner: 'Diğer aktif görev: {label} ({n} kuyrukta)',
      otherTaskClearBtn: 'Görevi İptal Et',
      otherTaskClearedToast: 'Önceki bekleyen görev iptal edildi.',
      otherTaskModalTitle: 'Kuyrukta Duraklatılmış Başka Görev Var',
      otherTaskModalBody: 'Kuyrukta {label} görevine ait bekleyen {n} dosya bulunuyor (her görev kendi ayrı klasörüne kaydedilir, dosyalar karışmaz). Nasıl devam etmek istersiniz?',
      otherTaskKeepAndStartBtn: 'İkisini Birlikte Sürdür ve Başlat',
      otherTaskDiscardAndStartBtn: 'Önceki Görevi İptal Et ({n}), Sadece Bunu İndir'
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
    const headerImg =
      document.querySelector('a[href$="/photo"] img[src*="pbs.twimg.com/profile_images"]') ||
      document.querySelector('main img[src*="pbs.twimg.com/profile_images"]');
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

  let queueNotifySeq = 0;

  function formatOtherTasksLabel(otherTasks) {
    const L = getHudDict();
    if (!Array.isArray(otherTasks) || otherTasks.length === 0) return '';
    const names = otherTasks.map((grp) => {
      if (grp.kind === 'bookmarks') return L.bookmarks;
      if (grp.kind === 'likes') return L.likes;
      return `@${grp.target || 'profil'}`;
    });
    if (names.length === 1) return names[0];
    return `${names[0]} +${names.length - 1}`;
  }

  function applyTabQueueUpdate(tq) {
    if (!tq) return;
    queueNotifySeq++;
    const liveCtx = getBulkContext();
    const activeTaskKey = bulk.active ? bulk.taskKey : (liveCtx?.taskKey || bulk.taskKey || null);
    // If this notification was computed for a different route right before SPA navigation finished, ignore own-counts
    if (tq.taskKey && activeTaskKey && tq.taskKey !== activeTaskKey) {
      queueStatus.isPaused = Boolean(tq.isPaused);
      updateHudStatusUI();
      return;
    }

    const prevTotal = queueStatus.total;
    const next = {
      taskKey: tq.taskKey || activeTaskKey || null,
      remaining: Number(tq.remaining) || 0,
      downloading: Number(tq.downloading) || 0,
      completed: Number(tq.completed) || 0,
      failed: Number(tq.failed) || 0,
      total: Number(tq.total) || 0,
      otherRemaining: Number(tq.otherRemaining) || 0,
      otherTasks: Array.isArray(tq.otherTasks) ? tq.otherTasks : [],
      isPaused: Boolean(tq.isPaused),
      scanActive: Boolean(tq.scanActive),
      scanPaused: Boolean(tq.scanPaused)
    };
    queueStatus = next;

    // Sync bulk.paused with authoritative background scanPaused state (independent of queue drain!)
    if (bulk.active && typeof tq.scanPaused === 'boolean') {
      const authoritativeScanPaused = Boolean(tq.scanPaused || next.isPaused);
      if (Boolean(bulk.paused) !== authoritativeScanPaused) {
        bulk.paused = authoritativeScanPaused;
        window.postMessage(
          { source: 'XVAULT_CONTENT', type: authoritativeScanPaused ? 'API_SCAN_PAUSE' : 'API_SCAN_RESUME' },
          '*'
        );
      }
    }

    if (!bulk.active) {
      if (next.total === 0) {
        if (prevTotal > 0 || bulk.queuedCount > 0) {
          bulk.finishedSession = false;
          bulk.scannedCount = 0;
          bulk.queuedCount = 0;
          bulk.skippedCount = 0;
          bulk.localSkippedCount = 0;
        }
      } else {
        const delta = next.total - bulk.queuedCount;
        bulk.queuedCount = next.total;
        if (delta !== 0) {
          bulk.scannedCount = Math.max(next.total + bulk.skippedCount, bulk.scannedCount + delta);
        }
        if (next.remaining === 0 && next.completed > 0) {
          bulk.finishedSession = true;
        }
      }
    } else if (next.total < prevTotal) {
      const removed = prevTotal - next.total;
      bulk.queuedCount = Math.max(0, Math.min(next.total, bulk.queuedCount - removed));
      syncBulkStateToBackground();
    }

    updateHudCounters();
    updateHudOtherTasksBanner();
    updateHudStatusUI();
  }

  async function syncQueueStatusFromBackground() {
    const res = await sendMsg('GET_STATE');
    if (res?.ok && res.data) {
      const s = res.data;
      if (s.settings?.language) hudLangPref = s.settings.language;
      if (s.settings?.theme) hudThemePref = s.settings.theme;
      applyHudTheme();
      // Use strictly per-tab queue status so downloads running in Tab A never hijack Tab B's HUD
      const tq = s.tabQueue || { remaining: 0, downloading: 0, completed: 0, failed: 0, total: 0, isPaused: Boolean(s.isPaused) };
      applyTabQueueUpdate(tq);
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

    if (msg.type === 'RESOLVE_TWEET_MEDIA_RESULT') {
      const cb = msg.requestId ? pendingTweetResolvers.get(msg.requestId) : null;
      if (cb) cb(msg.items || []);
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
      scanDOMForMediaGrid();
      scanDOMForFullscreenMedia();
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
    } else if (type === 'MEDIA_DOWNLOAD_ALERT') {
      const L = getHudDict();
      if (payload?.kind === 'path_conflict') {
        showToast(L.toastPathConflict, 'warn', 'dl-conflict');
      } else if (payload?.kind === 'folder_issue') {
        showToast(L.toastFolderPermPaused, 'warn', 'dl-folder-issue');
      } else if (payload?.kind === 'download_failed') {
        const msg = (L.toastDownloadFailed || 'Download failed: {reason}').replace(
          '{reason}',
          payload.reason || payload.code || 'Unknown'
        );
        showToast(msg, 'error', 'dl-error');
      }
      sendResponse({ ok: true });
    } else if (type === 'QUEUE_CANCELED_NOTIFY') {
      if (bulk.active || bulk.scrollTimer) {
        window.postMessage({ source: 'XVAULT_CONTENT', type: 'API_SCAN_STOP' }, '*');
        if (bulk.scrollTimer) {
          clearInterval(bulk.scrollTimer);
          bulk.scrollTimer = null;
        }
        bulk.active = false;
        bulk.paused = false;
        bulk.stopping = false;
        bulk.activeMethod = null;
      }
      if (payload?.resetAll) {
        queueStatus.completed = 0;
        queueStatus.failed = 0;
      }
      queueStatus.remaining = 0;
      queueStatus.downloading = 0;
      queueStatus.otherRemaining = 0;
      queueStatus.otherTasks = [];
      queueStatus.isPaused = false;
      queueStatus.total = queueStatus.completed + (queueStatus.failed || 0);
      if (payload?.resetAll || queueStatus.total === 0) {
        bulk.finishedSession = false;
        bulk.scannedCount = 0;
        bulk.queuedCount = 0;
        bulk.skippedCount = 0;
        bulk.localSkippedCount = 0;
      } else {
        bulk.queuedCount = queueStatus.total;
        bulk.scannedCount = Math.max(bulk.queuedCount + bulk.skippedCount, bulk.queuedCount);
        if (queueStatus.completed > 0) bulk.finishedSession = true;
      }
      if (hudEl) renderBulkHud();
      updateHudCounters();
      updateHudStatusUI();
      sendResponse({ ok: true });
    } else if (type === 'QUEUE_PROGRESS_NOTIFY') {
      if (payload) {
        applyTabQueueUpdate(payload);
      }
      sendResponse({ ok: true });
    } else if (type === 'REFRESH_DOWNLOADED_STATE') {
      refreshDownloadedSets();
      sendResponse({ ok: true });
    } else if (type === 'OPEN_BULK_PANEL') {
      openBulkHud(payload?.username || getBulkContext());
      sendResponse({ ok: true });
    } else if (type === 'BULK_SCAN_PAUSE') {
      pauseBulkScan({ fromBackground: true });
      sendResponse({ ok: true });
    } else if (type === 'BULK_SCAN_RESUME') {
      resumeBulkScan({ fromBackground: true });
      sendResponse({ ok: true });
    } else if (type === 'BULK_SCAN_STOP') {
      const L = getHudDict();
      const customReason = payload?.reasonKey && L[payload.reasonKey] ? L[payload.reasonKey] : L.toastUserStopped;
      stopBulkScan(customReason);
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
    // 1. Primary (legacy X UI): left sidebar Profile link
    const profileLink = document.querySelector('a[data-testid="AppTabBar_Profile_Link"]');
    const href = profileLink?.getAttribute('href');
    if (href && /^\/[A-Za-z0-9_]+$/.test(href)) {
      return href.slice(1).toLowerCase();
    }
    // 2. Legacy Account Switcher button text (@username)
    const switcher = document.querySelector('[data-testid="SideNav_AccountSwitcher_Button"]');
    const match = switcher?.textContent?.match(/@([A-Za-z0-9_]{1,20})/);
    if (match) return match[1].toLowerCase();

    // 3. New X UI (no data-testid): left navigation link whose href is /<username>
    const navLinks = document.querySelectorAll('nav a[href], header a[href]');
    for (const a of navLinks) {
      if (a.closest('main')) continue;
      const h = a.getAttribute('href') || '';
      const m = h.match(/^\/([A-Za-z0-9_]{1,20})$/);
      if (m && !RESERVED_PATHS.has(m[1].toLowerCase())) {
        return m[1].toLowerCase();
      }
    }

    // 4. New X UI fallback: bottom-left account button outside <main> containing @username
    const outerButtons = document.querySelectorAll('button');
    for (const b of outerButtons) {
      if (b.closest('main')) continue;
      const m = b.textContent?.match(/@([A-Za-z0-9_]{1,20})/);
      if (m) return m[1].toLowerCase();
    }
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
          taskKey: 'likes',
          username: owner,
          collectionOwner: owner,
          label: `@${owner} · ${L.likes}`,
          isCollection: true,
          isOwnContext: true
        };
      }
      return {
        kind: 'bookmarks',
        taskKey: 'bookmarks',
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
        taskKey: 'bookmarks',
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
        taskKey: 'likes',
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
        taskKey: `profile:${profileUser}`,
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
      taskKey: `profile:${profileUser}`,
      username: profileUser,
      collectionOwner: null,
      label: `@${profileUser}`,
      isCollection: false,
      isOwnContext: false
    };
  }

  function extractTweetIdFromArticle(article) {
    // 1. Prefer the tweet's own timestamp permalink (<a href="/user/status/123"><time>...)
    const timeLinks = article.querySelectorAll('a[href*="/status/"] time');
    for (const timeEl of timeLinks) {
      const a = timeEl.closest('a[href*="/status/"]');
      const m = a?.getAttribute('href')?.match(/\/status\/(\d+)/);
      if (m) return m[1];
    }
    // 2. Action-bar analytics link always belongs to the tweet itself (never an embedded video source attribution)
    const analyticsLink = article.querySelector('a[href*="/status/"][href$="/analytics"]');
    const am = analyticsLink?.getAttribute('href')?.match(/\/status\/(\d+)/);
    if (am) return am[1];

    // 3. Non-media status permalinks before media/attribution links
    const links = Array.from(article.querySelectorAll('a[href*="/status/"]'));
    for (const a of links) {
      const href = a.getAttribute('href') || '';
      if (/\/(video|photo)\/\d+/i.test(href)) continue;
      const m = href.match(/\/status\/(\d+)/);
      if (m) return m[1];
    }
    for (const a of links) {
      const m = a.getAttribute('href')?.match(/\/status\/(\d+)/);
      if (m) return m[1];
    }
    // 4. Focal tweet on /<user>/status/<id> pages may omit a status permalink inside the article
    const pathMatch = window.location.pathname.match(/\/status\/(\d+)/);
    if (pathMatch) return pathMatch[1];
    return null;
  }

  function extractUsernameFromArticle(article) {
    if (!article) return 'unknown';
    // Direct status link element (e.g. Media Grid tile <a>)
    if (article.matches?.('a[href*="/status/"]')) {
      const directMatch = (article.getAttribute('href') || '').match(/^\/([^/]+)\/status\/\d+/);
      if (directMatch && directMatch[1].toLowerCase() !== 'i') return directMatch[1].toLowerCase();
    }
    // Prefer analytics or non-media status permalink first so embedded video attribution doesn't override author
    const analytics = article.querySelector('a[href*="/status/"][href$="/analytics"]');
    const am = analytics?.getAttribute('href')?.match(/^\/([^/]+)\/status\/\d+/);
    if (am && am[1].toLowerCase() !== 'i') return am[1].toLowerCase();

    const links = article.querySelectorAll('a[href*="/status/"]');
    for (const a of links) {
      const href = a.getAttribute('href') || '';
      if (/\/(video|photo)\/\d+/i.test(href)) continue;
      const m = href.match(/^\/([^/]+)\/status\/\d+/);
      if (m && m[1].toLowerCase() !== 'i') return m[1].toLowerCase();
    }
    for (const a of links) {
      const m = a.getAttribute('href')?.match(/^\/([^/]+)\/status\/\d+/);
      if (m && m[1].toLowerCase() !== 'i') return m[1].toLowerCase();
    }
    // Fallback for fullscreen video modal: profile link or @handle text
    const profLinks = article.querySelectorAll('a[href^="/"]');
    for (const a of profLinks) {
      const m = (a.getAttribute('href') || '').match(/^\/([A-Za-z0-9_]{1,20})$/);
      if (m && !RESERVED_PATHS.has(m[1].toLowerCase())) {
        return m[1].toLowerCase();
      }
    }
    const handleMatch = (article.textContent || '').match(/@([A-Za-z0-9_]{1,20})/);
    if (handleMatch) return handleMatch[1].toLowerCase();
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
        const rawId = (pathParts[pathParts.length - 1] || `${tweetId || 'img'}_${idx}`).split('.')[0];
        const safeTweetId = String(tweetId || rawId);
        items.push({
          mediaKey: `${safeTweetId}_${rawId}`,
          tweetId: safeTweetId,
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
    if (article.querySelector('img[src*="pbs.twimg.com/media/"], img[src*="video_thumb"]')) return true;
    if (
      article.querySelector(
        'video, div[data-testid="videoPlayer"], div[data-testid="videoComponent"], div[data-testid="tweetPhoto"], a[href*="/photo/"], a[href*="/video/"]'
      )
    ) {
      return true;
    }
    return false;
  }

  function findTweetActionBar(article) {
    // 1. Legacy X UI: locate action bar via data-testid buttons
    const actionBtn = article.querySelector(
      '[data-testid="reply"], [data-testid="retweet"], [data-testid="unretweet"], [data-testid="like"], [data-testid="unlike"], [data-testid="bookmark"], [data-testid="removeBookmark"]'
    );
    if (actionBtn) {
      const group = actionBtn.closest('div[role="group"]');
      if (group && article.contains(group)) return group;
    }

    // 2. New X UI (no data-testid): filter role="group" elements outside video players
    const groups = Array.from(article.querySelectorAll('div[role="group"]')).filter(
      (g) => !g.closest('[data-testid="videoPlayer"], [data-testid="videoComponent"]') && !g.querySelector('video')
    );
    if (groups.length === 0) return null;

    // Prefer the last group containing an analytics link or at least 3 action buttons (reply/repost/like/bookmark/share)
    const actionGroups = groups.filter(
      (g) => g.querySelector('a[href*="/analytics"]') || g.querySelectorAll('button').length >= 3
    );
    if (actionGroups.length > 0) {
      return actionGroups[actionGroups.length - 1];
    }

    return groups[groups.length - 1];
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
    // Support both legacy (article[data-testid="tweet"]) and new X UI (plain <article>)
    const articles = document.querySelectorAll('article');
    for (const article of articles) {
      const tweetId = extractTweetIdFromArticle(article);
      if (!tweetId) continue;

      if (!articleHasMedia(article, tweetId)) continue;

      const actionBar = findTweetActionBar(article);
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
          const currentArticle = btn.closest('article') || article;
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
    const tidStr = tweetId ? String(tweetId) : '';
    const isDone = Boolean(tidStr && downloadedTweetIds.has(tidStr));
    const cached = tidStr ? tweetMediaCache.get(tidStr) : null;
    const count = cached ? cached.length : 0;
    const sig = `${isDone ? '1' : '0'}_${count}`;

    // Skip DOM write if visual state hasn't changed (prevents MutationObserver loop & dropped clicks)
    if (btn.dataset.renderSig === sig) return;
    btn.dataset.renderSig = sig;

    const L = getHudDict();
    btn.classList.toggle('is-downloaded', isDone);
    if (btn.classList.contains('xvault-grid-btn')) {
      btn.classList.toggle('has-count', count > 1);
    }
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

  // ============================================================
  // PROFILE / SEARCH MEDIA GRID TILE DOWNLOAD BUTTONS
  // ============================================================
  const GRID_MEDIA_SELECTOR = 'img[src*="pbs.twimg.com/media/"], img[src*="video_thumb"], video';
  const GRID_EXCLUDE_SELECTOR = 'article, nav, header, aside, [role="dialog"], [role="tablist"], #xvault-bulk-hud';

  function getMediaElementSrc(mediaEl) {
    if (!mediaEl) return '';
    if (mediaEl.tagName === 'VIDEO') return mediaEl.poster || mediaEl.currentSrc || mediaEl.src || '';
    return mediaEl.src || '';
  }

  function resolveGridTileHost(baseEl, baseRect) {
    if (!baseEl) return null;
    const parent = baseEl.parentElement;
    if (
      parent &&
      parent.tagName !== 'MAIN' &&
      parent.tagName !== 'BODY' &&
      !parent.matches(GRID_EXCLUDE_SELECTOR) &&
      parent.querySelectorAll('a[href*="/status/"]').length <= 1 &&
      parent.querySelectorAll(GRID_MEDIA_SELECTOR).length <= 1
    ) {
      const pRect = parent.getBoundingClientRect();
      if (
        pRect.width > 0 &&
        pRect.height > 0 &&
        pRect.width <= baseRect.width + 14 &&
        pRect.height <= baseRect.height + 14
      ) {
        return parent;
      }
    }
    return baseEl;
  }

  function findMediaGridTiles() {
    const root = document.querySelector('[data-testid="primaryColumn"]') || document.querySelector('main');
    if (!root) return [];

    const tiles = [];
    const seenHosts = new Set();
    const seenMediaEls = new Set();

    // 1. Primary pass: <a href="/<user>/status/<id>/photo/..." or "/video/..."> grid tiles outside <article>
    const statusLinks = root.querySelectorAll('a[href*="/status/"]');
    for (const a of statusLinks) {
      if (a.closest(GRID_EXCLUDE_SELECTOR)) continue;
      const href = a.getAttribute('href') || '';
      const idMatch = href.match(/\/status\/(\d+)/);
      if (!idMatch) continue;
      const tweetId = idMatch[1];

      let mediaEl = a.querySelector(GRID_MEDIA_SELECTOR);
      let tileRoot = a;
      if (!mediaEl && a.parentElement && !a.parentElement.closest(GRID_EXCLUDE_SELECTOR)) {
        if (a.parentElement.querySelectorAll('a[href*="/status/"]').length === 1) {
          mediaEl = a.parentElement.querySelector(GRID_MEDIA_SELECTOR);
          if (mediaEl) tileRoot = a.parentElement;
        }
      }
      const isExplicitMediaLink = /\/status\/\d+\/(?:photo|video)\/\d+/i.test(href);
      if (!mediaEl && !isExplicitMediaLink) continue;

      const rect = tileRoot.getBoundingClientRect();
      if (rect.width < 60 || rect.height < 60 || rect.width > 580) continue;

      const host = resolveGridTileHost(tileRoot, rect);
      if (!host || seenHosts.has(host)) continue;
      seenHosts.add(host);
      if (mediaEl) seenMediaEls.add(mediaEl);

      tiles.push({
        host,
        tileRoot,
        tweetId,
        mediaSrc: getMediaElementSrc(mediaEl)
      });
    }

    // 2. Fallback pass: linkless media grid tiles (e.g. new X UI button/div tiles without <a href="/status/...">)
    const mediaEls = root.querySelectorAll(GRID_MEDIA_SELECTOR);
    for (const mediaEl of mediaEls) {
      if (seenMediaEls.has(mediaEl)) continue;
      if (mediaEl.closest(GRID_EXCLUDE_SELECTOR)) continue;

      const rect = mediaEl.getBoundingClientRect();
      if (rect.width < 65 || rect.height < 65 || rect.width > 420 || rect.height > 460) continue;

      // Walk up to the tightest single-tile wrapper
      let tileRoot = mediaEl.parentElement;
      let cur = mediaEl.parentElement;
      for (let i = 0; i < 4 && cur && root.contains(cur); i++) {
        if (cur.matches(GRID_EXCLUDE_SELECTOR) || cur.tagName === 'MAIN') break;
        if (cur.querySelectorAll(GRID_MEDIA_SELECTOR).length > 1) break;
        const cRect = cur.getBoundingClientRect();
        if (cRect.width > rect.width + 16 || cRect.height > rect.height + 16) break;
        tileRoot = cur;
        cur = cur.parentElement;
      }
      if (!tileRoot || seenHosts.has(tileRoot)) continue;
      seenHosts.add(tileRoot);
      seenMediaEls.add(mediaEl);

      const mediaSrc = getMediaElementSrc(mediaEl);
      const nearestLink = tileRoot.closest('a[href*="/status/"]') || tileRoot.querySelector('a[href*="/status/"]');
      const hrefId = nearestLink?.getAttribute('href')?.match(/\/status\/(\d+)/)?.[1] || '';
      const tweetId = hrefId || findTweetIdByMediaSrc(mediaSrc) || '';

      tiles.push({
        host: tileRoot,
        tileRoot,
        tweetId,
        mediaSrc
      });
    }

    return tiles;
  }

  function scanDOMForMediaGrid() {
    const tiles = findMediaGridTiles();
    for (const { host, tileRoot, tweetId, mediaSrc } of tiles) {
      let btn = host.querySelector(':scope > .xvault-grid-btn');
      if (!btn) {
        if (window.getComputedStyle(host).position === 'static') {
          host.style.position = 'relative';
        }
        btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'xvault-grid-btn';
        btn.dataset.tweetId = tweetId;
        btn.dataset.mediaSrc = mediaSrc;
        btn.title = getHudDict().tweetBtnSingle;

        const stopGridNav = (e) => {
          e.preventDefault();
          e.stopPropagation();
          e.stopImmediatePropagation();
        };
        btn.addEventListener('pointerdown', stopGridNav);
        btn.addEventListener('mousedown', stopGridNav);
        btn.addEventListener('mouseup', stopGridNav);
        btn.addEventListener('click', async (e) => {
          stopGridNav(e);
          const currentHost = btn.parentElement || host;
          const currentLink = currentHost.matches?.('a[href*="/status/"]')
            ? currentHost
            : currentHost.querySelector?.('a[href*="/status/"]');
          const currentTile = currentLink || currentHost || tileRoot;
          const currentMediaEl = currentTile.querySelector?.(GRID_MEDIA_SELECTOR);
          const liveSrc = currentMediaEl ? getMediaElementSrc(currentMediaEl) : btn.dataset.mediaSrc || '';
          const liveHrefId = currentLink?.getAttribute('href')?.match(/\/status\/(\d+)/)?.[1] || '';
          const resolvedId = liveHrefId || findTweetIdByMediaSrc(liveSrc) || btn.dataset.tweetId || '';
          if (resolvedId) {
            btn.dataset.tweetId = resolvedId;
          }
          await handleSingleTweetDownload(currentTile, resolvedId, btn);
        });

        host.appendChild(btn);
      } else if (btn.dataset.tweetId !== tweetId || btn.dataset.mediaSrc !== mediaSrc) {
        // Handle X's virtualized grid DOM recycling cleanly
        btn.dataset.tweetId = tweetId;
        btn.dataset.mediaSrc = mediaSrc;
        btn.dataset.renderSig = '';
      }

      renderTweetButtonState(btn, tweetId);
    }
  }

  function findFullscreenMediaRoot(el) {
    let cur = el?.parentElement;
    for (let i = 0; i < 28 && cur && cur !== document.body; i++) {
      const videos = cur.querySelectorAll('video');
      for (const v of videos) {
        if (!v.closest('article') && (v.offsetWidth >= 120 || v.videoWidth > 0)) {
          return cur;
        }
      }
      const imgs = cur.querySelectorAll('img[src*="pbs.twimg.com/media/"], img[src*="video_thumb"]');
      for (const img of imgs) {
        if (!img.closest('article') && img.offsetWidth >= 140) {
          return cur;
        }
      }
      cur = cur.parentElement;
    }
    return null;
  }

  function findRecentStreamedVideoItem(preferredUsername = null) {
    try {
      if (typeof performance === 'undefined' || !performance.getEntriesByType) return null;
      const entries = performance.getEntriesByType('resource');
      const recentMediaIds = [];
      const seenIds = new Set();
      for (let i = entries.length - 1; i >= 0 && recentMediaIds.length < 10; i--) {
        const name = entries[i]?.name || '';
        if (!name.includes('video.twimg.com')) continue;
        const m = name.match(/(?:amplify_video|ext_tw_video|tweet_video)\/(\d+)\//);
        if (m && !seenIds.has(m[1])) {
          seenIds.add(m[1]);
          recentMediaIds.push(m[1]);
        }
      }
      if (recentMediaIds.length === 0) return null;

      // Build newest-first list of cached video items
      const allCached = Array.from(tweetMediaCache.values()).reverse();

      // 1. If we know the visible @username in the fullscreen slide, prefer a streamed video by that author
      if (preferredUsername && preferredUsername !== 'unknown') {
        for (const mid of recentMediaIds) {
          for (const list of allCached) {
            for (const it of list) {
              if (
                (it.mediaType === 'video' || it.mediaType === 'animated_gif') &&
                it.username === preferredUsername &&
                (String(it.mediaId) === mid || (it.url && it.url.includes(`/${mid}/`)))
              ) {
                return it;
              }
            }
          }
        }
      }

      // 2. Otherwise match the most recently streamed mediaId across all cached videos
      for (const mid of recentMediaIds) {
        for (const list of allCached) {
          for (const it of list) {
            if (
              (it.mediaType === 'video' || it.mediaType === 'animated_gif') &&
              (String(it.mediaId) === mid || (it.url && it.url.includes(`/${mid}/`)))
            ) {
              return it;
            }
          }
        }
      }
    } catch {
      // ignore
    }
    return null;
  }

  function findCachedVideoByAuthor(modalRoot, username) {
    if (!username || username === 'unknown') return null;
    const allCached = Array.from(tweetMediaCache.values()).reverse();
    const candidates = [];
    for (const list of allCached) {
      for (const it of list) {
        if ((it.mediaType === 'video' || it.mediaType === 'animated_gif') && it.username === username) {
          candidates.push(it);
        }
      }
    }
    if (candidates.length === 0) return null;
    if (candidates.length === 1) return candidates[0];

    // If author has multiple cached videos, try matching caption words first
    const modalText = (modalRoot?.innerText || '').toLowerCase();
    for (const it of candidates) {
      const words = String(it.tweetText || '')
        .toLowerCase()
        .split(/\s+/)
        .filter((w) => w.length >= 5 && !w.startsWith('http'));
      if (words.some((w) => modalText.includes(w))) {
        return it;
      }
    }
    return candidates[0];
  }

  function resolveFullscreenTweetId(modalRoot) {
    if (!modalRoot) return null;

    const modalUsername = extractUsernameFromArticle(modalRoot);

    // 1. Direct poster / thumbnail ID match in tweetMediaCache
    const cachedVideoItems = findCachedVideoByDOMPoster(modalRoot, null);
    if (cachedVideoItems.length > 0 && cachedVideoItems[0].tweetId) {
      if (modalUsername === 'unknown' || cachedVideoItems[0].username === modalUsername) {
        return String(cachedVideoItems[0].tweetId);
      }
    }

    // 2. Match live streamed video.twimg.com/<mediaId> from Resource Timing (critical for auto-advanced videos without poster!)
    const streamedItem = findRecentStreamedVideoItem(modalUsername);
    if (streamedItem?.tweetId) {
      return String(streamedItem.tweetId);
    }

    // 3. Explicit /status/<id> links inside the modal DOM itself (NOT window.location fallback yet)
    const modalLinks = modalRoot.querySelectorAll('a[href*="/status/"]');
    for (const a of modalLinks) {
      const m = (a.getAttribute('href') || '').match(/\/status\/(\d+)/);
      if (m) return m[1];
    }

    // 4. Match visible @username in the fullscreen slide against recently captured GraphQL videos (e.g. recommended next user @xmagu37113)
    if (modalUsername !== 'unknown') {
      const byAuthor = findCachedVideoByAuthor(modalRoot, modalUsername);
      if (byAuthor?.tweetId) return String(byAuthor.tweetId);
    }

    // 5. Browser URL /<user>/status/<id> ONLY if URL author matches visible modal author (prevents stale ID after auto-advance!)
    const pathMatch = window.location.pathname.match(/^\/([^/]+)\/status\/(\d+)/);
    if (pathMatch) {
      const urlUser = pathMatch[1].toLowerCase();
      const urlId = pathMatch[2];
      if (modalUsername === 'unknown' || urlUser === 'i' || urlUser === modalUsername) {
        return urlId;
      }
    }

    // 6. Match modal poster or caption text against underlying <article> elements on the page
    const modalPoster = modalRoot.querySelector('video[poster]')?.poster || '';
    const posterId = modalPoster.match(/(?:amplify_video_thumb|ext_tw_video_thumb|tweet_video_thumb)\/(\d+)/)?.[1];
    const articles = document.querySelectorAll('article');
    if (posterId) {
      for (const art of articles) {
        if ((art.innerHTML || '').includes(posterId)) {
          const artTweetId = extractTweetIdFromArticle(art);
          if (artTweetId) return artTweetId;
        }
      }
    }

    const modalText = (modalRoot.innerText || '').trim();
    if (modalText.length >= 16) {
      const lines = modalText
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => l.length >= 18 && !l.startsWith('@'));
      for (const snippet of lines.slice(0, 3)) {
        const probe = snippet.slice(0, 32);
        for (const art of articles) {
          if ((art.innerText || '').includes(probe)) {
            const artTweetId = extractTweetIdFromArticle(art);
            if (artTweetId) return artTweetId;
          }
        }
      }
    }

    return cachedVideoItems[0]?.tweetId ? String(cachedVideoItems[0].tweetId) : null;
  }

  function isFullscreenTweetActionBar(group) {
    if (!group || group.closest('article, nav, header, #xvault-bulk-hud')) return false;
    if (group.querySelector('video, [role="slider"], input[type="range"]')) return false;

    if (
      group.querySelector(
        '[data-testid="reply"], [data-testid="retweet"], [data-testid="like"], [data-testid="bookmark"], a[href*="/analytics"]'
      )
    ) {
      return true;
    }

    const buttons = Array.from(group.querySelectorAll('button')).filter(
      (b) => !b.classList.contains('xvault-tweet-btn')
    );
    if (buttons.length < 4 || buttons.length > 7) return false;

    // Exclude video transport control bars (which contain timecodes like -00:04 or playback speed like 1x)
    const fullTxt = (group.textContent || '').trim();
    if (/-?\d+:\d{2}/.test(fullTxt)) return false;
    for (const b of buttons) {
      const txt = (b.textContent || '').trim();
      if (/^-?\d+:\d{2}$/.test(txt) || /^\d+(\.\d+)?x$/i.test(txt)) {
        return false;
      }
    }
    return true;
  }

  function findFullscreenActionBars() {
    const results = [];
    const seenBars = new Set();

    // 1. Standard role="group" bars outside <article>
    document.querySelectorAll('div[role="group"]').forEach((group) => {
      if (!isFullscreenTweetActionBar(group)) return;
      const modalRoot = findFullscreenMediaRoot(group);
      if (modalRoot) {
        seenBars.add(group);
        results.push({ actionBar: group, modalRoot });
      }
    });

    // 2. Fallback for X's Immersive Video Carousel slides where the 5-button row (Reply/Repost/Like/Bookmark/Share) has NO role="group"
    const fullscreenVideos = Array.from(document.querySelectorAll('video')).filter(
      (v) => !v.closest('article') && (v.offsetWidth >= 150 || v.videoWidth > 0)
    );
    for (const video of fullscreenVideos) {
      let cur = video.parentElement;
      let matchedBar = null;
      let matchedRoot = null;

      for (let i = 0; i < 24 && cur && cur !== document.body; i++) {
        // Do not climb into a feed container that holds timeline <article> tweets alongside an inline player
        if (cur.querySelector('article')) break;

        const existingBtn = cur.querySelector('.xvault-tweet-btn.is-fullscreen');
        if (existingBtn?.parentElement) {
          matchedBar = existingBtn.parentElement;
          matchedRoot = cur;
          break;
        }

        const candidateDivs = cur.querySelectorAll('div');
        for (const div of candidateDivs) {
          if (seenBars.has(div) || div.closest('article')) continue;
          if (!isFullscreenTweetActionBar(div)) continue;
          // Pick the innermost matching horizontal flex bar (not an outer wrapper around it)
          const hasInnerMatch = Array.from(div.querySelectorAll('div')).some((child) =>
            isFullscreenTweetActionBar(child)
          );
          if (hasInnerMatch) continue;

          const st = window.getComputedStyle(div);
          if (!st.display.includes('flex') || st.flexDirection === 'column') continue;
          if (div.offsetWidth < 160 || div.offsetHeight > 90) continue;

          matchedBar = div;
          matchedRoot = cur;
          break;
        }
        if (matchedBar) break;
        cur = cur.parentElement;
      }

      if (matchedBar && matchedRoot && !seenBars.has(matchedBar)) {
        seenBars.add(matchedBar);
        results.push({ actionBar: matchedBar, modalRoot: matchedRoot });
      }
    }

    return results;
  }

  function scanDOMForFullscreenMedia() {
    const targets = findFullscreenActionBars();
    for (const { actionBar, modalRoot } of targets) {
      const tweetId = resolveFullscreenTweetId(modalRoot) || '';

      let btn = actionBar.querySelector('.xvault-tweet-btn');
      if (!btn) {
        btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'xvault-tweet-btn is-fullscreen';
        btn.dataset.tweetId = tweetId;
        btn.title = 'XVault ile indir';

        btn.addEventListener('pointerdown', (e) => e.stopPropagation());
        btn.addEventListener('mousedown', (e) => e.stopPropagation());
        btn.addEventListener('click', async (e) => {
          e.preventDefault();
          e.stopPropagation();
          const currentRoot = findFullscreenMediaRoot(actionBar) || modalRoot;
          let currentTweetId = resolveFullscreenTweetId(currentRoot) || btn.dataset.tweetId;
          if (currentTweetId) {
            btn.dataset.tweetId = currentTweetId;
          }
          await handleSingleTweetDownload(currentRoot, currentTweetId, btn);
        });

        actionBar.appendChild(btn);
      } else if (btn.dataset.tweetId !== tweetId) {
        btn.dataset.tweetId = tweetId;
        btn.dataset.renderSig = '';
      }

      renderTweetButtonState(btn, tweetId);
    }
  }
  function updateAllTweetButtonsState() {
    document.querySelectorAll('.xvault-tweet-btn, .xvault-grid-btn').forEach((btn) => {
      const tweetId = btn.dataset.tweetId;
      if (tweetId) renderTweetButtonState(btn, tweetId);
    });
    document.querySelectorAll('.xvault-profile-media-btn').forEach((btn) => {
      renderProfileMediaButtonState(btn);
    });
  }

  function lookupCachedTweetMedia(tweetId) {
    const idStr = String(tweetId || '');
    if (!idStr) return [];
    const direct = tweetMediaCache.get(idStr);
    if (direct && direct.length > 0) return direct;
    const bySource = sourceTweetMediaCache.get(idStr);
    if (bySource && bySource.length > 0) {
      return bySource.map((it) => ({
        ...it,
        tweetId: idStr,
        mediaKey: `${idStr}_${it.mediaId}`
      }));
    }
    return [];
  }

  function findCachedVideoByDOMPoster(article, tweetId) {
    const posterUrls = [];
    article.querySelectorAll('video[poster]').forEach((v) => {
      if (v.poster) posterUrls.push(v.poster);
    });
    article.querySelectorAll('img[src*="video_thumb"]').forEach((img) => {
      if (img.src) posterUrls.push(img.src);
    });
    if (posterUrls.length === 0) return [];

    const mediaIds = new Set();
    const thumbBases = new Set();
    for (const raw of posterUrls) {
      const idMatch = raw.match(/(?:amplify_video_thumb|ext_tw_video_thumb|tweet_video_thumb)\/(\d+)/);
      if (idMatch) mediaIds.add(idMatch[1]);
      try {
        const u = new URL(raw);
        const seg = u.pathname.split('/').pop() || '';
        const base = seg.replace(/\.[a-z0-9]{2,5}$/i, '');
        if (base) thumbBases.add(base);
      } catch {
        // ignore
      }
    }
    if (mediaIds.size === 0 && thumbBases.size === 0) return [];

    const matched = [];
    for (const list of tweetMediaCache.values()) {
      for (const item of list) {
        if (item.mediaType !== 'video' && item.mediaType !== 'animated_gif') continue;
        const thumb = item.thumbnailUrl || '';
        const idHit = item.mediaId && mediaIds.has(String(item.mediaId));
        let baseHit = false;
        if (!idHit && thumb) {
          for (const b of thumbBases) {
            if (thumb.includes(b)) {
              baseHit = true;
              break;
            }
          }
        }
        if (idHit || baseHit) {
          matched.push({
            ...item,
            tweetId: String(tweetId || item.tweetId),
            mediaKey: `${tweetId || item.tweetId}_${item.mediaId}`
          });
        }
      }
      if (matched.length > 0) break;
    }
    return matched;
  }

  async function handleSingleTweetDownload(article, tweetId, btn) {
    const hasVideoInDOM = Boolean(
      article?.matches?.('a[href*="/video/"]') ||
        article?.querySelector(
          'video, div[data-testid="videoPlayer"], div[data-testid="videoComponent"], img[src*="video_thumb"], a[href*="/video/"]'
        )
    );

    let items = tweetId ? lookupCachedTweetMedia(tweetId) : [];
    if (items.length === 0 && article) {
      items = findCachedVideoByDOMPoster(article, tweetId);
    }
    // Fullscreen auto-advanced video fallback: match live streamed video.twimg.com/<mediaId> or visible @author
    if (items.length === 0 && hasVideoInDOM && article && !article.matches?.('article')) {
      const modalUser = extractUsernameFromArticle(article);
      const streamed = findRecentStreamedVideoItem(modalUser);
      if (streamed) {
        tweetId = tweetId || streamed.tweetId;
        items = [streamed];
      } else if (modalUser !== 'unknown') {
        const byAuthor = findCachedVideoByAuthor(article, modalUser);
        if (byAuthor) {
          tweetId = tweetId || byAuthor.tweetId;
          items = [byAuthor];
        }
      }
    }

    // If passive cache missed (e.g. scrolled timeline fragment or pre-opened page), resolve via GraphQL on-demand
    if (items.length === 0 && tweetId) {
      btn.classList.add('is-loading');
      btn.dataset.renderSig = 'loading';
      btn.innerHTML = `<span class="xvault-tweet-btn-icon">${SPINNER_SVG}</span>`;

      const resolved = await requestTweetMediaFromInterceptor(tweetId);
      if (resolved.length > 0) {
        items = resolved.map((it) => ({
          ...it,
          tweetId: String(tweetId),
          mediaKey: `${tweetId}_${it.mediaId}`
        }));
        cacheTweetMedia(String(tweetId), items);
      } else {
        items = lookupCachedTweetMedia(tweetId);
        if (items.length === 0 && article) {
          items = findCachedVideoByDOMPoster(article, tweetId);
        }
      }
    }

    // Only fall back to DOM <img> scraping when the tweet is NOT a video (prevents downloading a poster .jpg instead of .mp4)
    if (items.length === 0 && article && !hasVideoInDOM) {
      items = extractMediaFromDOMFallback(article, tweetId);
    }

    if (items.length === 0) {
      btn.classList.remove('is-loading');
      btn.dataset.renderSig = '';
      renderTweetButtonState(btn, tweetId);
      sendMsg('LOG_DIAG_EVENT', {
        level: 'warn',
        source: 'CONTENT',
        code: 'MEDIA_NOT_READY',
        message: `Single tweet media not ready for tweet ${tweetId}`,
        details: { tweetId, pathname: window.location.pathname, hasVideoInDOM }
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
    items = items.map((it) => {
      const resolvedUser =
        it.username && it.username !== 'unknown'
          ? it.username
          : fallbackUser !== 'unknown'
          ? fallbackUser
          : profileUser || 'unknown';
      return {
        ...it,
        pageLang,
        username: resolvedUser,
        taskKey: ctx?.taskKey || `profile:${String(resolvedUser).toLowerCase()}`,
        ...(shouldTagCollection
          ? {
              collectionType: ctx.kind,
              collectionOwner: ctx.collectionOwner || getLoggedInUsername() || 'account'
            }
          : {})
      };
    });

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
      const { added = 0, skipped = 0, isPaused = false, pausedForFolderIssue = false } = res.data || {};
      if (added > 0) {
        if (pausedForFolderIssue) {
          showToast(L.toastFolderPermPaused, 'warn', 'dl-folder-issue');
        } else if (isPaused) {
          showToast(L.toastAddedWhilePaused, 'warn', 'dl-paused');
        } else {
          showToast(`${added} ${L.toastAddedQueue}`, 'success');
        }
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
  function findStickyHeaderBar() {
    const root = document.querySelector('[data-testid="primaryColumn"]') || document.querySelector('main');
    if (!root) return null;

    const tabList = root.querySelector('[role="tablist"]');
    const tabListRect = tabList ? tabList.getBoundingClientRect() : null;
    const tabListTop = tabListRect && tabListRect.height > 0 ? tabListRect.top : Infinity;

    const isValidTopBarRow = (row, allowNonFlex = false) => {
      if (!row || !root.contains(row)) return false;
      if (row.closest('[role="tablist"], article, nav')) return false;
      if (row.querySelector('[role="tablist"], article')) return false;
      const style = window.getComputedStyle(row);
      if (!allowNonFlex) {
        const isRowFlex = (style.display === 'flex' || style.display === 'inline-flex') && style.flexDirection === 'row';
        const isGrid = style.display === 'grid';
        if (!isRowFlex && !isGrid) return false;
      }
      const rect = row.getBoundingClientRect();
      if (rect.width < 240 || rect.height < 32 || rect.height > 86) return false;
      // Use viewport coordinates (sticky top bars stay near top: 0 even when scrolled deep down!)
      if (rect.top < -20 || rect.top > 130) return false;
      if (Number.isFinite(tabListTop) && rect.bottom > tabListTop + 8) return false;
      return true;
    };

    // 0. Direct structural match for tabbed sticky headers (e.g. https://x.com/i/history & /i/history/likes):
    // The "[ <-   Geçmiş   (i) ]" top bar sits immediately above the "[ Yer İşaretleri | Beğeni ]" tablist!
    if (tabList) {
      let cur = tabList;
      for (let i = 0; i < 4 && cur && cur !== root; i++) {
        let prev = cur.previousElementSibling;
        while (prev) {
          if (isValidTopBarRow(prev, true)) {
            return prev;
          }
          // Check one level inside prev if prev is a single-child sticky wrapper
          if (
            prev.children?.length === 1 &&
            !prev.querySelector('[role="tablist"], article') &&
            isValidTopBarRow(prev.firstElementChild, true)
          ) {
            return prev.firstElementChild;
          }
          prev = prev.previousElementSibling;
        }
        cur = cur.parentElement;
      }
    }

    // 1. Prefer visible top heading (explicitly skipping 1x1 screen-reader-only headings!)
    const headings = root.querySelectorAll('h2[role="heading"], h2, h1');
    for (const h of headings) {
      if (h.closest('[role="tablist"], article')) continue;
      const hStyle = window.getComputedStyle(h);
      if (hStyle.position === 'absolute' || h.offsetWidth < 16 || h.offsetHeight < 12) continue;
      let row = h.parentElement;
      for (let i = 0; i < 6 && row && root.contains(row); i++) {
        if (isValidTopBarRow(row, false)) return row;
        row = row.parentElement;
      }
    }

    // 2. Fallback for centered-title headers without visible <h2>:
    // walk up from any top-bar interactive control (button, [role="button"], or link) near viewport top
    const controls = root.querySelectorAll('button, [role="button"], a[href]');
    for (const ctrl of controls) {
      if (ctrl.id === 'xvault-profile-bulk-btn') continue;
      if (ctrl.closest('[role="tablist"], article')) continue;
      const cRect = ctrl.getBoundingClientRect();
      if (cRect.width < 18 || cRect.height < 18) continue;
      if (cRect.top < -10 || cRect.top > 105) continue;
      if (Number.isFinite(tabListTop) && cRect.top >= tabListTop - 4) continue;

      let btnRow = ctrl.parentElement;
      let bestRow = null;
      for (let i = 0; i < 6 && btnRow && root.contains(btnRow); i++) {
        if (isValidTopBarRow(btnRow, true) && btnRow.offsetWidth >= 260) {
          bestRow = btnRow;
        }
        btnRow = btnRow.parentElement;
      }
      if (bestRow) return bestRow;
    }

    // 3. Guaranteed top-band geometry fallback (e.g. /i/history "<-  Geçmiş  (i)" above tabs, regardless of tag names/ARIA):
    // Find the top-most full-width header band (height 32..76px, near viewport top 0..65px) above any tabs/articles.
    const allDivs = root.querySelectorAll('div, header');
    for (const el of allDivs) {
      if (el.closest('[role="tablist"], article, nav')) continue;
      if (el.querySelector('[role="tablist"], article')) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 260 || r.height < 32 || r.height > 76) continue;
      if (r.top < -12 || r.top > 65) continue;
      if (Number.isFinite(tabListTop) && r.bottom > tabListTop + 8) continue;
      // Prefer the deepest full-width bar in that 0..65px band so we get the actual inner row
      let inner = el;
      while (
        inner.children?.length === 1 &&
        inner.firstElementChild.getBoundingClientRect().width >= 260 &&
        inner.firstElementChild.getBoundingClientRect().height >= 32
      ) {
        inner = inner.firstElementChild;
      }
      return inner;
    }

    return null;
  }

  function alignButtonWithProfileActionRow(btn, container) {
    if (!btn || !container) return;
    const sibBtn =
      container.querySelector(
        '[data-testid="editProfileButton"], [data-testid="placementTracking"] button, a[href="/settings/profile"]'
      ) ||
      Array.from(container.querySelectorAll('a[role="link"], a[href], button')).find(
        (el) => el !== btn && !el.contains(btn) && el.offsetHeight >= 28 && el.offsetHeight <= 48
      );
    if (!sibBtn) return;

    const sibRect = sibBtn.getBoundingClientRect();
    if (sibRect.height >= 28 && sibRect.height <= 46) {
      const h = Math.round(sibRect.height);
      btn.style.height = `${h}px`;
      btn.style.minHeight = `${h}px`;
    }
    // Reset marginTop first, measure live baseline delta, and align to exact pixel top
    btn.style.marginTop = '0px';
    btn.style.marginBottom = window.getComputedStyle(sibBtn).marginBottom || '12px';
    const btnRect = btn.getBoundingClientRect();
    const dy = Math.round(sibRect.top - btnRect.top);
    if (Math.abs(dy) >= 1 && Math.abs(dy) <= 32) {
      btn.style.marginTop = `${dy}px`;
    }
  }

  function ensureProfileBulkButton() {
    const ctx = getBulkContext();
    const existing = document.getElementById('xvault-profile-bulk-btn');

    if (!ctx) {
      if (existing) existing.remove();
      return;
    }

    // If button exists for a different context kind (e.g. moved from profile -> bookmarks -> likes), recreate cleanly
    if (existing && existing.dataset.contextKind !== ctx.kind) {
      existing.remove();
    } else if (existing && document.body.contains(existing)) {
      // Guard against X re-rendering and pushing button near tablist
      if (existing.closest('[role="tablist"], article')) {
        existing.remove();
      } else {
        existing.dataset.username = ctx.username;
        existing.dataset.taskKey = ctx.taskKey || '';
        if (existing.dataset.inActionRow === '1' && existing.parentElement) {
          alignButtonWithProfileActionRow(existing, existing.parentElement);
        }
        return;
      }
    }

    let targetContainer = null;
    const isHistoryHeader =
      ctx.kind === 'bookmarks' ||
      (ctx.kind === 'likes' && window.location.pathname.toLowerCase().startsWith('/i/history'));
    let useCompactHeaderBar = isHistoryHeader;

    if (isHistoryHeader) {
      targetContainer = findStickyHeaderBar();
    } else {
      // Legacy / hybrid X UI profile action row (Edit Profile / Follow row)
      const actionAnchor =
        document.querySelector('[data-testid="placementTracking"]') ||
        document.querySelector('[data-testid="editProfileButton"]') ||
        document.querySelector('a[href="/settings/profile"]');
      if (actionAnchor) {
        // Walk up up to 3 levels to ensure we pick the horizontal flex row holding the profile action buttons
        let cand = actionAnchor.parentElement;
        for (let i = 0; i < 3 && cand; i++) {
          const st = window.getComputedStyle(cand);
          if (st.display === 'flex' && st.flexDirection === 'row') {
            targetContainer = cand;
            break;
          }
          cand = cand.parentElement;
        }
        if (!targetContainer) targetContainer = actionAnchor.parentElement;
      }
      // New X UI (no data-testid): dock cleanly in the top sticky profile header bar
      if (!targetContainer) {
        targetContainer = findStickyHeaderBar();
        useCompactHeaderBar = true;
      }
    }

    if (!targetContainer) return;

    const L = getHudDict();
    const btn = document.createElement('button');
    btn.id = 'xvault-profile-bulk-btn';
    btn.type = 'button';
    btn.className = 'xvault-profile-btn';
    btn.dataset.username = ctx.username;
    btn.dataset.contextKind = ctx.kind;
    btn.dataset.taskKey = ctx.taskKey || '';
    btn.title = L.bulkBtnTip;
    const initLabel = bulk.active
      ? bulk.paused || queueStatus.isPaused
        ? L.paused
        : L.scanning
      : queueStatus.remaining > 0
      ? queueStatus.isPaused
        ? L.paused
        : L.downloading
      : L.bulkBtn;
    btn.innerHTML = `${DOWNLOAD_SVG}<span>${initLabel}</span>`;
    if (useCompactHeaderBar) {
      btn.style.margin = '0 6px 0 0';
      btn.style.height = '30px';
      btn.style.minHeight = '30px';
      btn.style.padding = '0 11px';
      btn.style.fontSize = '12.5px';
      btn.style.alignSelf = 'center';
      btn.style.flexShrink = '0';
      btn.style.whiteSpace = 'nowrap';
    }
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      openBulkHud(getBulkContext());
    });

    if (isHistoryHeader) {
      // On /i/history and /i/history/likes ("Geçmiş"), dock absolutely on the right side of the top bar
      // just to the left of the trailing (i) / Search icon so centered "Geçmiş" never shifts and tabs below are untouched!
      if (window.getComputedStyle(targetContainer).position === 'static') {
        targetContainer.style.position = 'relative';
      }
      const barRect = targetContainer.getBoundingClientRect();
      let rightOffsetPx = 12;
      const rightControls = targetContainer.querySelectorAll('button, [role="button"], a[href], svg');
      for (const rc of rightControls) {
        const r = rc.getBoundingClientRect();
        if (r.width >= 14 && r.width <= 56 && r.left > barRect.left + barRect.width * 0.65) {
          rightOffsetPx = Math.max(rightOffsetPx, Math.round(barRect.right - r.left) + 10);
        }
      }
      btn.style.position = 'absolute';
      btn.style.right = `${rightOffsetPx}px`;
      btn.style.top = '50%';
      btn.style.transform = 'translateY(-50%)';
      btn.style.margin = '0';
      btn.style.zIndex = '5';
      targetContainer.appendChild(btn);
    } else if (useCompactHeaderBar) {
      const children = Array.from(targetContainer.children);
      const lastChild = children[children.length - 1];
      const lastHasOnlyButtons =
        lastChild &&
        children.length >= 2 &&
        (lastChild.tagName === 'DIV' || lastChild.tagName === 'SPAN') &&
        Boolean(lastChild.querySelector('button')) &&
        !lastChild.querySelector('h1, h2, [role="heading"]') &&
        (lastChild.textContent || '').trim().length <= 4;

      if (lastHasOnlyButtons) {
        lastChild.style.display = 'flex';
        lastChild.style.flexDirection = 'row';
        lastChild.style.alignItems = 'center';
        lastChild.style.justifyContent = 'flex-end';
        lastChild.style.gap = '4px';
        lastChild.insertBefore(btn, lastChild.firstChild);
      } else {
        btn.style.margin = '0 8px 0 auto';
        let anchor = null;
        for (let i = children.length - 1; i >= 1; i--) {
          const el = children[i];
          const isSmallTrailingBtn =
            (el.tagName === 'BUTTON' || (el.querySelector('button') && !el.querySelector('h1, h2, [role="heading"]'))) &&
            el.offsetWidth > 0 &&
            el.offsetWidth <= 64;
          if (isSmallTrailingBtn) {
            anchor = el;
          } else {
            break;
          }
        }
        if (anchor) {
          targetContainer.insertBefore(btn, anchor);
        } else {
          targetContainer.appendChild(btn);
        }
      }
    } else {
      btn.dataset.inActionRow = '1';
      targetContainer.insertBefore(btn, targetContainer.firstChild);
      alignButtonWithProfileActionRow(btn, targetContainer);
    }
  }

  // ============================================================
  // PROFILE AVATAR & COVER BANNER INDIVIDUAL DOWNLOAD BUTTONS
  // ============================================================
  function toOriginalAvatarUrl(rawUrl) {
    if (!rawUrl) return rawUrl;
    try {
      const u = new URL(rawUrl);
      u.pathname = u.pathname.replace(/_(?:normal|bigger|mini|\d+x\d+|x\d+)(\.[a-z0-9]{2,5})$/i, '$1');
      return u.toString();
    } catch {
      return rawUrl;
    }
  }

  function toOriginalBannerUrl(rawUrl) {
    if (!rawUrl) return rawUrl;
    try {
      const u = new URL(rawUrl);
      if (/\/\d+x\d+$/.test(u.pathname)) {
        u.pathname = u.pathname.replace(/\/\d+x\d+$/, '/1500x500');
      } else if (u.pathname.includes('/profile_banners/')) {
        u.pathname = `${u.pathname.replace(/\/+$/, '')}/1500x500`;
      }
      return u.toString();
    } catch {
      return rawUrl;
    }
  }

  function buildProfileAssetItem(kind, rawUrl, username) {
    const cleanUser = (username || 'unknown').toLowerCase();
    const isBanner = kind === 'banner';
    const url = isBanner ? toOriginalBannerUrl(rawUrl) : toOriginalAvatarUrl(rawUrl);
    let assetId = isBanner ? 'banner' : 'avatar';
    try {
      const parts = new URL(url).pathname.split('/').filter(Boolean);
      if (isBanner && parts.length >= 3) {
        assetId = parts[2]; // banner timestamp
      } else if (!isBanner && parts.length >= 1) {
        assetId = parts[parts.length - 1].replace(/\.[a-z0-9]{2,5}$/i, '') || 'avatar';
      }
    } catch {
      // ignore
    }
    const mediaKey = `profile_${kind}_${cleanUser}_${assetId}`;
    return {
      mediaKey,
      tweetId: isBanner ? 'banner' : 'avatar',
      mediaId: assetId,
      mediaIndex: 0,
      username: cleanUser,
      displayName: cleanUser,
      mediaType: 'photo',
      url,
      thumbnailUrl: rawUrl,
      tweetDate: null,
      tweetText: isBanner ? 'profile_banner' : 'profile_avatar',
      pageLang: getXPageLanguage()
    };
  }

  function findProfileBannerTarget() {
    const root = document.querySelector('[data-testid="primaryColumn"]') || document.querySelector('main');
    if (!root) return null;
    const imgs = root.querySelectorAll('img[src*="pbs.twimg.com/profile_banners/"]');
    for (const img of imgs) {
      if (img.closest('article')) continue;
      const host = img.closest('a[href$="/header_photo"]') || img.parentElement;
      if (host && img.src) return { host, src: img.src };
    }
    return null;
  }

  function findProfileAvatarTarget() {
    const root = document.querySelector('[data-testid="primaryColumn"]') || document.querySelector('main');
    if (!root) return null;

    let img = null;
    const photoLinks = root.querySelectorAll('a[href$="/photo"] img[src*="pbs.twimg.com/profile_images/"]');
    for (const candidate of photoLinks) {
      if (candidate.closest('article')) continue;
      if (candidate.offsetWidth >= 60 || candidate.naturalWidth >= 100) {
        img = candidate;
        break;
      }
    }
    if (!img) {
      const allProfileImgs = root.querySelectorAll('img[src*="pbs.twimg.com/profile_images/"]');
      for (const candidate of allProfileImgs) {
        if (candidate.closest('article')) continue;
        if (candidate.offsetWidth >= 70) {
          img = candidate;
          break;
        }
      }
    }
    if (!img || !img.src) return null;

    // Prefer an avatar-sized wrapper without overflow:hidden so the circular button is never clipped
    let host = img.closest('a[href$="/photo"]') || img.parentElement;
    let cur = img.parentElement;
    for (let i = 0; i < 5 && cur && root.contains(cur); i++) {
      if (cur.offsetWidth > 195 || cur.offsetHeight > 195) break;
      const st = window.getComputedStyle(cur);
      if (st.overflow !== 'hidden' && st.overflowX !== 'hidden' && st.overflowY !== 'hidden') {
        host = cur;
      }
      cur = cur.parentElement;
    }
    return { host, src: img.src };
  }

  function renderProfileMediaButtonState(btn) {
    if (!btn || btn.classList.contains('is-loading')) return;
    const kind = btn.dataset.assetKind;
    const mediaKey = btn.dataset.mediaKey || '';
    const isDone = Boolean(mediaKey && downloadedMediaKeys.has(mediaKey));
    const L = getHudDict();
    const title =
      kind === 'banner'
        ? isDone
          ? L.dlBannerDoneTip
          : L.dlBannerTip
        : isDone
        ? L.dlAvatarDoneTip
        : L.dlAvatarTip;

    const sig = `${isDone ? '1' : '0'}_${title}`;
    if (btn.dataset.renderSig === sig) return;
    btn.dataset.renderSig = sig;

    btn.classList.toggle('is-downloaded', isDone);
    btn.title = title;
    btn.setAttribute('aria-label', title);
    btn.innerHTML = isDone ? CHECK_SVG : DOWNLOAD_SVG;
  }

  async function handleProfileAssetDownload(btn) {
    const kind = btn.dataset.assetKind;
    const rawUrl = btn.dataset.rawUrl;
    const username = btn.dataset.username;
    if (!kind || !rawUrl || !username) return;

    const item = buildProfileAssetItem(kind, rawUrl, username);
    const isAlreadyDone = downloadedMediaKeys.has(item.mediaKey);

    btn.classList.add('is-loading');
    btn.dataset.renderSig = 'loading';
    btn.innerHTML = SPINNER_SVG;

    const res = await sendMsg('ENQUEUE_MEDIA', {
      items: [item],
      forceRedownload: isAlreadyDone
    });

    btn.classList.remove('is-loading');
    btn.dataset.renderSig = '';

    const L = getHudDict();
    if (res?.ok) {
      const { added = 0, skipped = 0, isPaused = false, pausedForFolderIssue = false } = res.data || {};
      if (added > 0) {
        if (pausedForFolderIssue) {
          showToast(L.toastFolderPermPaused, 'warn', 'dl-folder-issue');
        } else if (isPaused) {
          showToast(L.toastAddedWhilePaused, 'warn', 'dl-paused');
        } else {
          showToast(`${added} ${L.toastAddedQueue}`, 'success');
        }
      } else if (skipped > 0) {
        showToast(L.toastAlreadyDone, 'info');
      }
    } else {
      showToast(L.toastEnqueueErr, 'error');
    }

    renderProfileMediaButtonState(btn);
  }

  function mountProfileMediaButton(id, kind, target, username) {
    const existing = document.getElementById(id);
    if (!target || !target.host || !target.src) {
      if (existing) existing.remove();
      return;
    }

    const item = buildProfileAssetItem(kind, target.src, username);
    let btn = existing;

    if (btn && btn.parentElement !== target.host) {
      btn.remove();
      btn = null;
    }

    if (!btn) {
      if (window.getComputedStyle(target.host).position === 'static') {
        target.host.style.position = 'relative';
      }
      btn = document.createElement('button');
      btn.id = id;
      btn.type = 'button';
      btn.className = `xvault-profile-media-btn ${kind === 'banner' ? 'is-banner' : 'is-avatar'}`;
      btn.dataset.assetKind = kind;

      btn.addEventListener('pointerdown', (e) => {
        e.stopPropagation();
      });
      btn.addEventListener('mousedown', (e) => {
        e.stopPropagation();
      });
      btn.addEventListener('click', async (e) => {
        e.preventDefault();
        e.stopPropagation();
        await handleProfileAssetDownload(btn);
      });

      target.host.appendChild(btn);
    }

    if (btn.dataset.rawUrl !== target.src || btn.dataset.username !== username) {
      btn.dataset.rawUrl = target.src;
      btn.dataset.username = username;
      btn.dataset.mediaKey = item.mediaKey;
      btn.dataset.renderSig = '';
    }

    renderProfileMediaButtonState(btn);
  }

  function ensureProfileMediaButtons() {
    const ctx = getBulkContext();
    const isProfilePage = Boolean(ctx && (ctx.kind === 'profile' || ctx.kind === 'own_posts'));
    if (!isProfilePage) {
      document.getElementById('xvault-banner-dl-btn')?.remove();
      document.getElementById('xvault-avatar-dl-btn')?.remove();
      return;
    }

    mountProfileMediaButton('xvault-banner-dl-btn', 'banner', findProfileBannerTarget(), ctx.username);
    mountProfileMediaButton('xvault-avatar-dl-btn', 'avatar', findProfileAvatarTarget(), ctx.username);
  }

  // ============================================================
  // FLOATING BULK DOWNLOAD HUD & AUTO-SCROLL ENGINE
  // ============================================================
  function getHudStatusMeta() {
    const L = getHudDict();
    if (bulk.active && queueStatus.isPaused) {
      return { phase: 'paused', dotClass: 'is-paused', label: L.paused, icon: HUD_PAUSE_SVG };
    }
    if (bulk.active && bulk.paused) {
      return { phase: 'paused', dotClass: 'is-paused', label: L.scanPaused, icon: HUD_PAUSE_SVG };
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

  function hideBulkHudCompletely() {
    if (hudTransitionTimer) {
      clearTimeout(hudTransitionTimer);
      hudTransitionTimer = null;
    }
    hudEl?.classList.remove('is-open');
    edgeTabEl?.classList.remove('is-visible');
  }

  function showQueueCancelConfirmModal({ scanActive = false, remainingCount = 0 } = {}) {
    document.getElementById('xvault-nav-guard')?.remove();
    const L = getHudDict();
    const numRemaining = Math.max(0, Number(remainingCount) || 0);
    const countLabel = formatCompactCount(Math.max(1, numRemaining));
    const hasScanAndQueue = Boolean(scanActive && numRemaining > 0);
    const hasScanOnly = Boolean(scanActive && numRemaining === 0);

    let bodyText = '';
    if (hasScanAndQueue) {
      bodyText = (L.cancelScanAndQueueBody || '').replace('{n}', countLabel);
    } else if (hasScanOnly) {
      bodyText = L.cancelScanOnlyBody || L.cancelModalTitle;
    } else {
      bodyText = (L.cancelModalBody || '').replace('{n}', countLabel);
    }

    const overlay = document.createElement('div');
    overlay.id = 'xvault-nav-guard';
    if (isHudLightTheme()) overlay.classList.add('is-light');
    overlay.innerHTML = `
      <div class="xvault-guard-card" role="dialog" aria-modal="true">
        <div class="xvault-guard-title">${escapeHtml(L.cancelModalTitle)}</div>
        <div class="xvault-guard-body">${escapeHtml(bodyText)}</div>
        <div class="xvault-guard-actions ${hasScanAndQueue ? 'is-stacked' : ''}">
          ${
            hasScanAndQueue
              ? `<button type="button" class="xvault-btn xvault-btn-primary" id="xvault-cancel-finish-scan"><span class="xvault-icon-resume">${DOWNLOAD_SVG}</span><span>${escapeHtml((L.stopScanKeepDlBtn || '').replace('{n}', countLabel))}</span></button>`
              : ''
          }
          ${
            hasScanOnly
              ? `<button type="button" class="xvault-btn xvault-btn-primary" id="xvault-cancel-finish-only">${HUD_CHECK_CIRCLE_SVG}<span>${escapeHtml(L.finishScanOnlyDoneBtn || L.completed)}</span></button>`
              : `<button type="button" class="xvault-btn xvault-btn-danger" id="xvault-cancel-confirm">${HUD_CLOSE_SVG}<span>${escapeHtml(hasScanAndQueue ? L.cancelAllTaskBtn : L.confirmCancelBtn)}</span></button>`
          }
          <button type="button" class="xvault-btn xvault-btn-secondary" id="xvault-cancel-keep">${escapeHtml(L.keepQueue)}</button>
        </div>
      </div>
    `;
    document.body.appendChild(overlay);

    overlay.querySelector('#xvault-cancel-keep')?.addEventListener('click', () => {
      overlay.remove();
    });
    overlay.querySelector('#xvault-cancel-finish-only')?.addEventListener('click', async () => {
      overlay.remove();
      stopBulkScan(L.toastDoneDefault);
      await sendMsg('STOP_SCAN_AND_RESUME');
    });
    overlay.querySelector('#xvault-cancel-finish-scan')?.addEventListener('click', async () => {
      overlay.remove();
      stopBulkScan(L.toastScanFinishedDownloading);
      await sendMsg('STOP_SCAN_AND_RESUME');
    });
    overlay.querySelector('#xvault-cancel-confirm')?.addEventListener('click', async () => {
      overlay.remove();
      const hasOtherTasks = (queueStatus.otherRemaining || 0) > 0 && Boolean(bulk.taskKey);
      const res = hasOtherTasks
        ? await sendMsg('CANCEL_TASK_QUEUE', { taskKey: bulk.taskKey })
        : await sendMsg('CANCEL_ACTIVE_QUEUE');
      if (res?.ok) {
        if (bulk.active || bulk.scrollTimer) {
          window.postMessage({ source: 'XVAULT_CONTENT', type: 'API_SCAN_STOP' }, '*');
          if (bulk.scrollTimer) {
            clearInterval(bulk.scrollTimer);
            bulk.scrollTimer = null;
          }
          bulk.active = false;
          bulk.paused = false;
          bulk.stopping = false;
          bulk.activeMethod = null;
        }
        queueStatus.remaining = 0;
        queueStatus.downloading = 0;
        queueStatus.isPaused = false;
        queueStatus.total = queueStatus.completed + (queueStatus.failed || 0);
        if (queueStatus.total === 0) {
          bulk.finishedSession = false;
          bulk.scannedCount = 0;
          bulk.queuedCount = 0;
          bulk.skippedCount = 0;
          bulk.localSkippedCount = 0;
        } else {
          bulk.queuedCount = queueStatus.total;
          bulk.scannedCount = Math.max(bulk.queuedCount + bulk.skippedCount, bulk.queuedCount);
          if (queueStatus.completed > 0) bulk.finishedSession = true;
        }
        renderBulkHud();
        updateHudCounters();
        updateHudStatusUI();
        showToast(L.toastQueueCanceled, 'info', 'bulk-status');
      }
    });
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) overlay.remove();
    });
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

    if (bulk.active || queueStatus.remaining > 0) {
      // Unified single control row during both Scanning and Downloading: [ Duraklat / Devam Et ] + [ İptal ]
      const isPaused = Boolean(queueStatus.isPaused || (bulk.active && bulk.paused));
      const toggleTip = bulk.active
        ? isPaused
          ? L.tipResumeScan
          : L.tipPauseScan
        : isPaused
        ? L.tipResumeDl
        : L.tipPauseDl;
      const cancelTip = isPaused ? L.tipCancelQueue : L.tipCancelLocked;

      container.innerHTML = `
        <button type="button" class="xvault-btn ${isPaused ? 'xvault-btn-primary' : 'xvault-btn-warn'}" id="xvault-busy-toggle" title="${escapeHtml(toggleTip)}">
          ${isPaused ? `<span class="xvault-icon-resume">${DOWNLOAD_SVG}</span><span>${L.resume}</span>` : `${HUD_PAUSE_SVG}<span>${L.pause}</span>`}
        </button>
        <button type="button" class="xvault-btn xvault-btn-danger ${isPaused ? '' : 'is-locked'}" id="xvault-queue-cancel" aria-disabled="${isPaused ? 'false' : 'true'}" title="${escapeHtml(cancelTip)}">
          ${HUD_CLOSE_SVG}<span>${L.cancel}</span>
        </button>
        ${!bulk.active ? topBtnHtml : ''}
      `;

      container.querySelector('#xvault-busy-toggle')?.addEventListener('click', async () => {
        const currentlyPaused = Boolean(queueStatus.isPaused || (bulk.active && bulk.paused));
        if (bulk.active) {
          if (currentlyPaused) await resumeBulkScan();
          else await pauseBulkScan();
        } else {
          const res = await sendMsg(currentlyPaused ? 'RESUME_QUEUE' : 'PAUSE_QUEUE');
          if (res?.ok && res.data?.tabQueue) {
            applyTabQueueUpdate(res.data.tabQueue);
          }
        }
      });

      container.querySelector('#xvault-queue-cancel')?.addEventListener('click', () => {
        const currentlyPaused = Boolean(queueStatus.isPaused || (bulk.active && bulk.paused));
        if (!currentlyPaused) {
          showToast(L.toastPauseFirstToCancel, 'warn', 'cancel-hint');
          return;
        }
        showQueueCancelConfirmModal({
          scanActive: Boolean(bulk.active),
          remainingCount: queueStatus.remaining
        });
      });

      if (!bulk.active) bindTopBtn();
    } else if (bulk.finishedSession) {
      // Stage 3: Both scan and downloads are completely done
      container.innerHTML = `
        <button type="button" class="xvault-btn xvault-btn-primary" id="xvault-bulk-start" title="${escapeHtml(L.tipRescan)}">${HUD_REFRESH_SVG}<span>${L.rescan}</span></button>
        ${topBtnHtml}
      `;
      container.querySelector('#xvault-bulk-start')?.addEventListener('click', () => startBulkScan());
      bindTopBtn();
    } else {
      // Stage 0: Fresh idle state
      container.innerHTML = `
        <button type="button" class="xvault-btn xvault-btn-primary" id="xvault-bulk-start" title="${escapeHtml(L.tipStartScan)}">${HUD_PLAY_SVG}<span>${L.start}</span></button>
        ${topBtnHtml}
      `;
      container.querySelector('#xvault-bulk-start')?.addEventListener('click', () => startBulkScan());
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

    // Sync profile header button label with active state (scoped strictly to current page task)
    const headerBtn = document.getElementById('xvault-profile-bulk-btn');
    if (headerBtn) {
      const lbl = headerBtn.querySelector('span');
      if (lbl) {
        if (bulk.active) {
          lbl.textContent = queueStatus.isPaused ? L.paused : bulk.paused ? L.scanPaused : L.scanning;
        } else if (queueStatus.remaining > 0) {
          lbl.textContent = queueStatus.isPaused ? L.paused : L.downloading;
        } else {
          lbl.textContent = L.bulkBtn;
        }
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

    const nextKey = ctx.taskKey || `${ctx.kind}:${ctx.username}`;
    const prevKey = bulk.taskKey || `${bulk.contextKind}:${bulk.username}`;
    // Reset stale session counters & own queue view when switching to a different target while idle
    if (!bulk.active && bulk.username && prevKey !== nextKey) {
      bulk.finishedSession = false;
      bulk.scannedCount = 0;
      bulk.queuedCount = 0;
      bulk.skippedCount = 0;
      bulk.localSkippedCount = 0;
      queueStatus.taskKey = nextKey;
      queueStatus.remaining = 0;
      queueStatus.downloading = 0;
      queueStatus.completed = 0;
      queueStatus.failed = 0;
      queueStatus.total = 0;
    }
    bulk.username = ctx.username;
    bulk.taskKey = ctx.taskKey || nextKey;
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
    const isOnMediaTab = /\/(?:media|photos|videos)$/i.test(window.location.pathname);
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

      <div class="xvault-hud-other-tasks is-hidden" id="xvault-hud-other-tasks"></div>

      <div class="xvault-hud-stats">
        <div class="xvault-stat-box">
          <div class="xvault-stat-val" id="xvault-stat-scanned" title="${bulk.scannedCount}">${formatCompactCount(bulk.scannedCount)}</div>
          <div class="xvault-stat-lbl">${L.scanned}</div>
        </div>
        <div class="xvault-stat-box">
          <div class="xvault-stat-val is-blue" id="xvault-stat-queued" title="${queueStatus.remaining}">${formatCompactCount(queueStatus.remaining)}</div>
          <div class="xvault-stat-lbl">${L.queued}</div>
        </div>
        <div class="xvault-stat-box">
          <div class="xvault-stat-val is-green" id="xvault-stat-completed" title="${queueStatus.completed}">${formatCompactCount(queueStatus.completed)}</div>
          <div class="xvault-stat-lbl">${L.completedStat}</div>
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

    updateHudOtherTasksBanner();
    updateHudProgressBar();
    renderHudActionButtons();
    ensureEdgeTab();
  }

  function updateHudOtherTasksBanner() {
    if (!hudEl) return;
    const box = hudEl.querySelector('#xvault-hud-other-tasks');
    if (!box) return;
    const otherCount = Number(queueStatus.otherRemaining) || 0;
    if (otherCount <= 0 || !Array.isArray(queueStatus.otherTasks) || queueStatus.otherTasks.length === 0) {
      box.classList.add('is-hidden');
      box.innerHTML = '';
      return;
    }

    const L = getHudDict();
    const label = formatOtherTasksLabel(queueStatus.otherTasks);
    const isPaused = Boolean(queueStatus.isPaused);
    const tpl = isPaused ? L.otherTaskPausedBanner : L.otherTaskActiveBanner;
    const text = (tpl || '')
      .replace('{label}', label)
      .replace('{n}', formatCompactCount(otherCount));

    box.classList.remove('is-hidden');
    box.classList.toggle('is-paused', isPaused);
    box.innerHTML = `
      <div class="xvault-other-tasks-text">${escapeHtml(text)}</div>
      <div class="xvault-other-tasks-actions">
        <button type="button" class="xvault-other-mini-btn is-primary" id="xvault-other-toggle">
          ${escapeHtml(isPaused ? L.resume : L.pause)}
        </button>
        ${
          isPaused
            ? `<button type="button" class="xvault-other-mini-btn is-danger" id="xvault-other-clear">${escapeHtml(L.otherTaskClearBtn)}</button>`
            : ''
        }
      </div>
    `;

    box.querySelector('#xvault-other-toggle')?.addEventListener('click', async () => {
      const res = await sendMsg(queueStatus.isPaused ? 'RESUME_QUEUE' : 'PAUSE_QUEUE');
      if (res?.ok && res.data?.tabQueue) applyTabQueueUpdate(res.data.tabQueue);
    });
    box.querySelector('#xvault-other-clear')?.addEventListener('click', async () => {
      for (const grp of queueStatus.otherTasks) {
        if (grp?.taskKey) {
          await sendMsg('CANCEL_TASK_QUEUE', { taskKey: grp.taskKey });
        }
      }
      await syncQueueStatusFromBackground();
      showToast(L.otherTaskClearedToast, 'info', 'bulk-status');
    });
  }

  function showOtherTasksStartModal({ otherTasks, otherRemaining }) {
    document.getElementById('xvault-nav-guard')?.remove();
    const L = getHudDict();
    const label = formatOtherTasksLabel(otherTasks);
    const countLabel = formatCompactCount(Math.max(1, Number(otherRemaining) || 1));
    const bodyText = (L.otherTaskModalBody || '')
      .replace('{label}', label)
      .replace('{n}', countLabel);

    const overlay = document.createElement('div');
    overlay.id = 'xvault-nav-guard';
    if (isHudLightTheme()) overlay.classList.add('is-light');
    overlay.innerHTML = `
      <div class="xvault-guard-card" role="dialog" aria-modal="true">
        <div class="xvault-guard-title">${escapeHtml(L.otherTaskModalTitle)}</div>
        <div class="xvault-guard-body">${escapeHtml(bodyText)}</div>
        <div class="xvault-guard-actions is-stacked">
          <button type="button" class="xvault-btn xvault-btn-primary" id="xvault-ot-keep-start">
            <span class="xvault-icon-resume">${DOWNLOAD_SVG}</span><span>${escapeHtml(L.otherTaskKeepAndStartBtn)}</span>
          </button>
          <button type="button" class="xvault-btn xvault-btn-danger" id="xvault-ot-discard-start">
            ${HUD_CLOSE_SVG}<span>${escapeHtml((L.otherTaskDiscardAndStartBtn || '').replace('{n}', countLabel))}</span>
          </button>
          <button type="button" class="xvault-btn xvault-btn-secondary" id="xvault-ot-cancel">${escapeHtml(L.keepQueue)}</button>
        </div>
      </div>
    `;
    document.body.appendChild(overlay);

    overlay.querySelector('#xvault-ot-cancel')?.addEventListener('click', () => {
      overlay.remove();
    });
    overlay.querySelector('#xvault-ot-keep-start')?.addEventListener('click', async () => {
      overlay.remove();
      await sendMsg('RESUME_QUEUE');
      await startBulkScan({ skipOtherTasksPrompt: true });
    });
    overlay.querySelector('#xvault-ot-discard-start')?.addEventListener('click', async () => {
      overlay.remove();
      for (const grp of otherTasks || []) {
        if (grp?.taskKey) {
          await sendMsg('CANCEL_TASK_QUEUE', { taskKey: grp.taskKey });
        }
      }
      await sendMsg('RESUME_QUEUE');
      await startBulkScan({ skipOtherTasksPrompt: true });
    });
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) overlay.remove();
    });
  }

  function updateHudCounters() {
    if (!hudEl) return;
    const s = hudEl.querySelector('#xvault-stat-scanned');
    const q = hudEl.querySelector('#xvault-stat-queued');
    const c = hudEl.querySelector('#xvault-stat-completed');
    const k = hudEl.querySelector('#xvault-stat-skipped');
    if (s) {
      s.textContent = formatCompactCount(bulk.scannedCount);
      s.title = String(bulk.scannedCount);
    }
    if (q) {
      q.textContent = formatCompactCount(queueStatus.remaining);
      q.title = String(queueStatus.remaining);
    }
    if (c) {
      c.textContent = formatCompactCount(queueStatus.completed);
      c.title = String(queueStatus.completed);
    }
    if (k) {
      k.textContent = formatCompactCount(bulk.skippedCount);
      k.title = String(bulk.skippedCount);
    }
  }

  async function startBulkScan({ skipOtherTasksPrompt = false } = {}) {
    if (bulk.active) return;

    // Strict route guard: never allow bulk scanning on Home, Explore, Search, or non-profile/collection pages
    const liveCtx = getBulkContext();
    if (!liveCtx || !liveCtx.username) {
      hideBulkHudCompletely();
      showToast(getHudDict().toastNeedProfile, 'warn');
      return;
    }

    // Pull latest queue status first so we detect any paused tasks from a previous profile/collection
    await syncQueueStatusFromBackground();
    if (!skipOtherTasksPrompt && queueStatus.isPaused && (queueStatus.otherRemaining || 0) > 0) {
      showOtherTasksStartModal({
        otherTasks: queueStatus.otherTasks,
        otherRemaining: queueStatus.otherRemaining
      });
      return;
    }
    if (queueStatus.isPaused) {
      await sendMsg('RESUME_QUEUE');
    }

    bulk.username = liveCtx.username;
    bulk.taskKey = liveCtx.taskKey || `${liveCtx.kind}:${liveCtx.username}`;
    bulk.contextKind = liveCtx.kind;
    bulk.contextLabel = liveCtx.label;
    bulk.collectionOwner = liveCtx.collectionOwner || null;
    bulk.isCollection = Boolean(liveCtx.isCollection);
    bulk.isOwnContext = Boolean(liveCtx.isOwnContext);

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
    bulk.localSkippedCount = 0;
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
            taskKey: bulk.taskKey,
            collectionType: 'own_posts',
            collectionOwner: bulk.collectionOwner || bulk.username
          };
        } else {
          item = {
            ...item,
            pageLang,
            taskKey: bulk.taskKey
          };
        }
      } else {
        item = {
          ...item,
          pageLang,
          taskKey: bulk.taskKey,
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
        bulk.localSkippedCount++;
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
      const seqBefore = queueNotifySeq;
      const res = await sendMsg('ENQUEUE_MEDIA', { items: toEnqueue, forceRedownload: false });
      if (res?.ok && res.data) {
        const added = res.data.added || 0;
        bulk.queuedCount += added;
        bulk.skippedCount += res.data.skipped || 0;
        if (added > 0 && queueNotifySeq === seqBefore) {
          queueStatus.remaining += added;
          queueStatus.total += added;
        }
      }
    }

    updateHudCounters();
    syncBulkStateToBackground();

    if (hitDupStop && bulk.active) {
      stopBulkScan(getHudDict().toastDupReached);
    }
  }

  async function pauseBulkScan({ fromBackground = false } = {}) {
    if (!bulk.active) return;
    const wasAlreadyPaused = Boolean(bulk.paused);
    bulk.paused = true;
    // Two-stage pause: pause ONLY the scanner so already-queued items keep draining to 0!
    window.postMessage({ source: 'XVAULT_CONTENT', type: 'API_SCAN_PAUSE' }, '*');
    updateHudOtherTasksBanner();
    updateHudStatusUI();
    if (!fromBackground) {
      const res = await sendMsg('PAUSE_QUEUE');
      if (res?.ok && res.data?.tabQueue) {
        applyTabQueueUpdate(res.data.tabQueue);
      }
      if (!wasAlreadyPaused) {
        const L = getHudDict();
        showToast(queueStatus.remaining > 0 ? L.toastScanPausedDraining : L.toastScanPaused, 'info', 'bulk-status');
      }
    }
  }

  async function resumeBulkScan({ fromBackground = false } = {}) {
    if (!bulk.active) return;
    const wasPaused = Boolean(bulk.paused || queueStatus.isPaused);
    bulk.paused = false;
    queueStatus.isPaused = false;
    window.postMessage({ source: 'XVAULT_CONTENT', type: 'API_SCAN_RESUME' }, '*');
    updateHudOtherTasksBanner();
    updateHudStatusUI();
    if (!fromBackground) {
      const res = await sendMsg('RESUME_QUEUE');
      if (res?.ok && res.data?.tabQueue) {
        applyTabQueueUpdate(res.data.tabQueue);
      }
      if (wasPaused) {
        showToast(getHudDict().toastResumed, 'success', 'bulk-status');
      }
    }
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
        taskKey: bulk.taskKey,
        mode: bulk.mode,
        scannedCount: bulk.scannedCount,
        queuedCount: bulk.queuedCount,
        skippedCount: bulk.skippedCount,
        localSkippedCount: bulk.localSkippedCount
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
      scanDOMForMediaGrid();
      scanDOMForFullscreenMedia();
      ensureProfileBulkButton();
      ensureProfileMediaButtons();
    });
  }

  // Expand Resource Timing buffer so long immersive video sessions keep recording video.twimg.com stream IDs
  try {
    performance?.setResourceTimingBufferSize?.(1000);
  } catch {
    // ignore
  }

  const observer = new MutationObserver(scheduleDOMScan);
  observer.observe(document.body, { childList: true, subtree: true });

  // Re-scan fullscreen media whenever a new video starts playing or loads metadata (auto-advance / swipe)
  document.addEventListener('play', scheduleDOMScan, true);
  document.addEventListener('loadedmetadata', scheduleDOMScan, true);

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
      if (e.target.closest('#xvault-bulk-hud, #xvault-edge-tab, #xvault-nav-guard, .xvault-tweet-btn, .xvault-grid-btn, #xvault-profile-bulk-btn, .xvault-profile-media-btn')) {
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

  // Detect SPA route changes (including browser Back/Forward, Home, Explore, etc.)
  let lastUrl = location.href;
  setInterval(() => {
    if (location.href !== lastUrl) {
      lastUrl = location.href;
      const newPath = window.location.pathname.toLowerCase();
      const isMediaLightbox = /\/(photo|video)\/\d+$/i.test(newPath);
      const nextCtx = getBulkContext();

      if (!nextCtx && !isMediaLightbox) {
        // Navigated to a non-bulk route (Home, Explore, Notifications, Search, single tweet, etc.) -> stop scan & hide HUD
        if (bulk.active) {
          stopBulkScan(getHudDict().toastUserStopped);
        }
        hideBulkHudCompletely();
      } else if (nextCtx) {
        if (bulk.active && bulk.scanStartPath && newPath !== bulk.scanStartPath && !isMediaLightbox) {
          stopBulkScan(getHudDict().toastUserStopped);
        }
        const nextKey = nextCtx.taskKey || `${nextCtx.kind}:${nextCtx.username}`;
        const prevKey = bulk.taskKey || `${bulk.contextKind}:${bulk.username}`;
        if (!bulk.active && nextKey !== prevKey) {
          if (hudEl && hudEl.classList.contains('is-open')) {
            openBulkHud(nextCtx);
          } else {
            bulk.username = nextCtx.username;
            bulk.taskKey = nextKey;
            bulk.contextKind = nextCtx.kind;
            bulk.contextLabel = nextCtx.label;
            bulk.collectionOwner = nextCtx.collectionOwner || null;
            bulk.isCollection = Boolean(nextCtx.isCollection);
            bulk.isOwnContext = Boolean(nextCtx.isOwnContext);
            bulk.finishedSession = false;
            bulk.scannedCount = 0;
            bulk.queuedCount = 0;
            bulk.skippedCount = 0;
            bulk.localSkippedCount = 0;
            queueStatus.taskKey = nextKey;
            queueStatus.remaining = 0;
            queueStatus.downloading = 0;
            queueStatus.completed = 0;
            queueStatus.failed = 0;
            queueStatus.total = 0;
            if (hudEl) renderBulkHud();
            syncQueueStatusFromBackground();
          }
        }
      }
      scheduleDOMScan();
    }
  }, 450);

  // Request any GraphQL media batches captured by interceptor.js at document_start before content.js loaded
  window.postMessage({ source: 'XVAULT_CONTENT', type: 'CONTENT_READY' }, '*');

  // Clear any stale scan entry in Service Worker if this tab was hard-reloaded
  sendMsg('TAB_CONTENT_INIT').then(() => {
    syncQueueStatusFromBackground();
  });
  refreshDownloadedSets();
  scheduleDOMScan();
})();
