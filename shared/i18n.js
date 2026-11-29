/**
 * XVault — Extensible Internationalization (i18n) Module
 * Default fallback language: English ('en').
 * Automatically detects browser/system language when set to 'auto'.
 * Adding a new language in the future only requires adding a new key to MESSAGES & COLLECTION_FOLDERS.
 */

export const DEFAULT_LANGUAGE = 'en';

export const SUPPORTED_LANGUAGES = ['en', 'tr'];

export const COLLECTION_FOLDERS = {
  en: {
    bookmarks: 'Bookmarks',
    likes: 'Likes',
    own_posts: 'Posts',
    backups: '_Backups'
  },
  tr: {
    bookmarks: 'Yer_Isaretleri',
    likes: 'Begeniler',
    own_posts: 'Gonderiler',
    backups: '_Backups'
  }
};

export const MESSAGES = {
  en: {
    // Common & Statuses
    appTitle: 'XVault Pro',
    globalControl: 'Global Control',
    dashboardSub: 'Dashboard',
    queueTitle: 'XVault Queue',
    statusReady: 'Ready',
    statusActive: 'Active',
    statusPaused: 'Paused',
    statusDownloading: 'Downloading',
    statusPending: 'Queued',
    statusCompleted: 'Completed',
    statusFailed: 'Failed',
    statusScanning: 'Scanning...',
    statusDownloadingDots: 'Downloading...',
    btnPause: 'Pause',
    btnResume: 'Resume',
    btnStop: 'Stop',
    btnStart: 'Start',
    btnRescan: 'Scan Again',
    btnClear: 'Clear',
    btnFailed: 'Failed',
    btnPanel: 'Panel',
    btnSidePanel: 'Side Panel',
    btnDashboard: 'Dashboard',
    btnBulkDownload: 'Bulk Download',
    btnJsonBackup: 'Backup Download History (JSON)',
    btnQuickBackupShort: 'JSON Backup',
    btnSaveSettings: 'Save Settings',
    btnApply: 'Apply',
    btnCancel: 'Cancel',
    mediaPhoto: 'Photo',
    mediaVideo: 'Video',
    mediaGif: 'GIF',
    mediaPhotos: 'Photos',
    mediaVideos: 'Videos',
    mediaGifs: 'GIFs',
    allTypes: 'All Types',
    never: 'None yet',
    justNow: 'Just now',
    minsAgo: '{n}m ago',
    hoursAgo: '{n}h ago',
    daysAgo: '{n}d ago',

    // Popup
    kpiTotalDownloaded: 'Total Downloaded',
    kpiInQueue: 'In Queue',
    noActiveDownload: 'No active downloads',
    lastBackup: 'Last Backup:',
    trackedProfilesCount: 'Saved: {n} profiles',
    backupReminderShort: '{n} new downloads since last backup — remember to back up',
    backupReminderLong: '{n} new downloads since last backup — remember to create a JSON backup.',
    backupDownloadedToast: 'Backup downloaded ({n} records).',
    backupCreateErr: 'Could not create backup.',
    clearedCompletedToast: 'Completed items cleared from queue.',
    sidePanelOpenErr: 'Could not open side panel: {err}',
    sidePanelWindowErr: 'Side panel could not be opened in this window.',
    openFolderErr: 'Could not open file location.',

    // Dashboard Extras (Tables, Backup, Settings, Guide, Toasts)
    docTitleDashboard: 'XVault Pro — Dashboard',
    ovActiveDownloading: 'Actively downloading',
    colPreview: 'Preview',
    colProfile: 'Profile',
    colType: 'Type',
    colFilePath: 'File Path',
    colStatus: 'Status',
    colAction: 'Action',
    colTweetId: 'Tweet ID',
    colDownloadedAt: 'Downloaded At',
    qEmptyTitle: 'Queue is empty',
    qEmptyDesc: 'When you start downloading, all tasks will appear here.',
    histEmptyTitle: 'No records found',
    histEmptyDesc: 'All media you download is listed here.',
    profEmptyTitle: 'No tracked profiles yet',
    profEmptyDesc: 'Profiles appear here automatically after you download or scan them.',
    profMediaCount: '{n} media',
    profLastAction: 'Last activity: {date}',
    profOpenMediaTab: 'Open Media Tab',
    profRemoveTitle: 'Remove Profile',
    histRedownloadTitle: 'Download Again',
    histDeleteTitle: 'Remove from History',
    toastTplUpdated: 'Filename template updated ✓',
    toastTplFailed: 'Could not apply template.',
    toastRetriedFailed: '{n} failed downloads re-queued.',
    toastClearedDone: 'Completed items cleared.',
    confirmClearQueue: 'Are you sure you want to clear the entire download queue?',
    toastQueueCleared: 'Queue cleared.',
    toastNoDownloadUrl: 'No download URL found for this record.',
    toastRedownloadQueued: '@{user} media added back to the download queue.',
    toastRedownloadErr: 'Could not start re-download.',
    toastHistDeleted: 'Record removed from history.',
    confirmClearHistory: 'Are you sure you want to delete ALL download history? Taking a JSON backup first is recommended.',
    toastHistCleared: 'All download history cleared.',
    toastProfRemoved: '@{user} removed from tracked profiles.',
    toastJsonReadErr: 'Could not read JSON file.',
    toastReplaceBusy: 'Cannot use "Overwrite" while a scan or download is active. Stop the active task first.',
    confirmReplaceMode: 'Overwrite mode will erase all existing records. Continue?',
    toastRestoreDone: 'Restore complete! Loaded {dl} downloads, {q} queued items, {prof} profiles.',
    toastRestoreErr: 'Restore error: {err}',
    toastPresetApplied: 'Template applied to preview. Click "Save Settings" to keep it.',
    toastSaveSettingsErr: 'Error saving settings.',
    backupCreatedAt: 'Created: {date}',
    backupExportTitle: 'Export (Download JSON Backup)',
    backupExportDesc: 'Saves your entire download database (history, profiles, queue, and settings) into a single always-current per-browser file inside XVault/_Backups/ (e.g. xvault-database-chrome.json or xvault-database-edge.json) so browsers never overwrite each other.',
    backupIncludeQueue: 'Include unfinished / paused queue',
    backupIncludeSettings: 'Include extension settings',
    backupExportBtn: 'Update Single Backup File (JSON)',
    backupImportTitle: 'Import (Restore from Backup)',
    backupImportDesc: 'Select <code>XVault/_Backups/xvault-database-*.json</code> (or any older XVault JSON backup) or drag and drop it here.',
    backupDropTitle: 'Drag & Drop JSON Backup File or Click to Browse',
    backupDropSub: 'Only XVault JSON backup files are supported',
    backupPreviewTitle: 'Backup Preview',
    backupStatDl: 'Download Records',
    backupStatQ: 'Pending Queue',
    backupStatProf: 'Profiles',
    backupModeMerge: 'Merge (Recommended)',
    backupModeMergeDesc: 'Keeps existing records and adds missing ones from the backup.',
    backupModeReplace: 'Overwrite',
    backupModeReplaceDesc: 'Clears the current database and loads the backup verbatim.',
    backupStartRestore: 'Start Restore',
    guideGotoSettings: 'Go to Settings',
    guideTokensTitle: 'All Available Template Variables',
    guideTokensDesc: 'Customize with live preview under <strong>Dashboard → Settings → Filename Template</strong>:',
    colVariable: 'Variable',
    colDescription: 'Description',
    colExample: 'Example Value',
    guideExamplesTitle: 'Alternative Template Presets',
    tplEx1: 'Default — Profile folder + username + date & tweet ID',
    tplEx2: 'Separate photos and videos into subfolders per profile',
    tplEx3: 'Username + tweet ID only',
    tplEx4: 'Username + Date + Tweet text snippet',
    guideChangelogTitle: 'Release Notes (Changelog)',
    setFolderHint: 'Created inside your Chrome Downloads folder.',
    setConcurrencyHint: 'Recommended: 2 or 3 (to avoid X rate limits).',
    setTemplateHint: 'All single and bulk downloads are saved under <strong>Downloads → XVault → Username</strong>. Variables: <code>{folder}</code> <code>{username}</code> <code>{displayName}</code> <code>{date}</code> <code>{tweetId}</code> <code>{mediaId}</code> <code>{index}</code> <code>{type}</code> <code>{text}</code> <code>{ext}</code>',
    setDelayHint: 'Default: 450 ms',
    speedSlow: 'Slow (Safest)',
    speedNormal: 'Normal (Recommended)',
    speedFast: 'Fast',
    engineHybrid: 'Hybrid: Fast API + Scroll Fallback (Recommended)',
    engineApi: 'Fast API Only (No Scrolling)',
    engineScroll: 'Classic Page Scroll',
    setEngineHint: 'Fast API mode keeps running seamlessly even when switching tabs or minimizing the browser.',
    setThresholdHint: 'Automatically stops scanning after seeing this many already-downloaded items in a row.',
    setDupHint: 'Previously downloaded media is automatically skipped during bulk scans.',
    setAutoBackupHint: 'Always overwrites your browser\'s single file under <code>XVault/_Backups/</code> (e.g. <code>xvault-database-chrome.json</code>, <code>xvault-database-edge.json</code>).',
    setAutoBackupEveryHint: 'Default: creates an automatic backup every 500 new downloads.',
    setNotifHint: 'Sends a Windows/Chrome notification when large background downloads finish.',
    setOwnDesc: 'Groups your logged-in account\'s <strong>Bookmarks</strong> (<code>x.com/i/history</code>), <strong>Likes</strong> (<code>x.com/i/history/likes</code>), and <strong>Own Posts</strong> under your own username folder while keeping original author names.',
    setOwnToggleHint: 'When off, all downloads go directly into the posting author\'s folder.',
    setOwnUserHint: 'Example: <code>my_account</code> (leave blank to auto-detect the logged-in handle).',
    setOwnTemplateHint: 'Variables: <code>{folder}</code> <code>{owner}</code> <code>{collection}</code> <code>{username}</code> <code>{date}</code> <code>{tweetId}</code> <code>{index}</code> <code>{type}</code> <code>{text}</code> <code>{ext}</code>',
    setOwnPresetAuthor: 'With Author Subfolder (Default)',
    setOwnPresetFlat: 'Flat Collection (No Author Subfolder)',

    // Side Panel
    spTotalDownloaded: '{n} total downloaded',
    spTabQueued: 'Queued',
    spTabCompleted: 'Completed',
    spTabFailed: 'Failed',
    spFooterStats: 'Queued: {q} · Failed: {f}',
    spEmptyQueuedTitle: 'No items in queue',
    spEmptyQueuedDesc: 'Click the download icon on any X post or start a bulk download.',
    spEmptyCompletedTitle: 'No completed downloads',
    spEmptyCompletedDesc: 'Finished files appear here and can be opened directly in Explorer.',
    spEmptyFailedTitle: 'No failed downloads',
    spEmptyFailedDesc: 'Failed items can be retried with one click here.',
    spShowInFolder: 'Show in Folder',
    spRetry: 'Retry',
    spRemove: 'Remove',

    // Dashboard Nav & Headers
    navOverview: 'Overview',
    navQueue: 'Download Queue',
    navHistory: 'Download History',
    navProfiles: 'Tracked Profiles',
    navBackup: 'Backup & Restore',
    navGuide: 'Guide & Help',
    navSettings: 'Settings',
    lastBackupLabel: 'Last Backup',
    ovTitle: 'Overview',
    ovDesc: 'Your Twitter/X media download statistics and live queue status.',
    ovQuickBackup: 'Quick JSON Backup',
    ovCardTotal: 'Total Downloaded Media',
    ovCardTotalSub: 'Stored in deduplication database',
    ovCardQueue: 'Active Queue',
    ovCardProfiles: 'Tracked Profiles',
    ovCardProfilesSub: 'Bulk scans & history',
    ovCardSkipped: 'Duplicates Skipped (Session)',
    ovCardSkippedSub: 'Duplicate downloads prevented',
    ovDistTitle: 'Media Type Distribution',
    ovPcResetTitle: 'Resume After PC Reset / Reinstall',
    ovPcResetDesc: 'XVault stores all downloaded media IDs, profile checkpoints, and unfinished queues locally. Click Quick JSON Backup before formatting your PC; after reinstalling, restore that JSON file to prevent re-downloading and resume right where you left off.',
    ovGotoBackup: 'Go to Backup & Restore →',
    qTitle: 'Download Queue',
    qDesc: 'Manage active, pending, paused, and failed downloads.',
    qRetryAll: 'Retry Failed',
    qClearDone: 'Clear Completed',
    qClearAll: 'Clear All Queue',
    histTitle: 'Download History (Deduplication DB)',
    histDesc: 'Items in this list are automatically skipped during bulk downloads.',
    histClearAll: 'Clear All History',
    histSearchPlaceholder: 'Search username or Tweet ID...',
    profTitle: 'Tracked Profiles',
    profDesc: 'Twitter/X profiles you have downloaded from or scanned.',
    backupTitle: 'Backup & Restore (JSON)',
    backupDesc: 'Export or restore your download history, tracked profiles, and paused queue.',
    guideTitle: 'Guide & Help',
    guideDesc: 'Tips, filename template variables, and release notes.',
    setTitle: 'Settings',
    setDesc: 'Filename templates, download speed, language, and deduplication rules.',
    setLanguageLabel: 'Interface & Folder Language',
    setLanguageAuto: 'Auto (Browser Language)',
    setLanguageHint: 'Defaults to English if your browser language is not yet supported. Collection folders also adapt automatically.',
    setThemeLabel: 'Appearance Theme',
    setThemeAuto: 'Auto (System Theme)',
    setThemeDark: 'Dark Theme',
    setThemeLight: 'Light Theme',
    setThemeHint: 'Automatically follows your Windows / Chrome theme when set to Auto.',
    setFolderLabel: 'Root Download Folder',
    setConcurrencyLabel: 'Concurrent Downloads (1–5)',
    setTemplateLabel: 'Filename & Folder Template',
    setDelayLabel: 'Delay Between Downloads (ms)',
    setSpeedLabel: 'Bulk Scan Speed',
    setEngineLabel: 'Bulk Scan Engine',
    setThresholdLabel: '"Only New" Stop Threshold',
    setDupLabel: 'Duplicate Protection',
    setDupToggle: 'Prevent Duplicate Downloads (Deduplication)',
    setAutoBackupLabel: 'Automatic JSON Backup',
    setAutoBackupToggle: 'Auto-sync single database file on batch end & interval',
    setAutoBackupEveryLabel: 'Auto-Backup Interval (New Downloads)',
    setNotifLabel: 'Desktop Notifications',
    setNotifToggle: 'Show desktop notification when bulk download finishes',
    setOwnTitle: 'Own Profile Organization (Bookmarks, Likes & Posts)',
    setOwnToggleLabel: 'Own Profile Subfolders',
    setOwnToggle: 'Group Bookmarks, Likes, and Own Posts under my profile folder',
    setOwnUserLabel: 'Own Profile Folder Name (Optional)',
    setOwnUserPlaceholder: 'Leave blank to auto-detect your X username',
    setBmFolderLabel: 'Bookmarks Subfolder (Blank = Auto)',
    setLikesFolderLabel: 'Likes Subfolder (Blank = Auto)',
    setPostsFolderLabel: 'Own Posts Subfolder (Blank = Auto)',
    setOwnTemplateLabel: 'Own Profile & Collection Template',
    setOwnPreviewLabel: 'Live Folder Preview for Your Profile',
    settingsSavedToast: 'Settings saved ✓',
    backupNow: 'Backup Now',
    updAvailableShort: 'New version v{v} available',
    updDownloadBtn: 'Download Update',
    updCheckBtn: 'Check Updates',
    updChecking: 'Checking...',
    updUpToDate: 'You are on the latest version (v{v}).',
    updFoundToast: 'New version v{v} is available on GitHub!',
    updNotConfigured: 'GitHub repo not configured yet in shared/updater.js.',
    updCheckErr: 'Update check failed.',
    whatsNewTitle: 'Updated to v{v}!',
    whatsNewBtn: 'See What\'s New',
    supportBtn: 'Support XVault',
    // Tooltips
    tipOpenMediaTab: 'Open @{user}\'s X/Twitter Media tab in a new tab',
    tipQuickBackup: 'Update the single database backup file (XVault/_Backups/xvault-database.json)',
    tipPauseResume: 'Pause or resume the active download queue',
    tipRetryFailed: 'Re-queue all failed downloads to try again',
    tipClearDone: 'Remove completed items from the queue list (keeps downloaded files & history)',
    tipClearAllQueue: 'Cancel and remove all items from the queue',
    tipClearHistory: 'Erase the deduplication history database (downloaded files on disk are untouched)',
    tipOpenSidePanel: 'Open the live download queue in Chrome\'s Side Panel',
    tipOpenDashboard: 'Open the full XVault Dashboard (History, Profiles, Backup & Settings)',
    tipCheckUpdates: 'Check GitHub Releases for a newer version of XVault',
    tipSupport: 'Support XVault development on Buy Me a Coffee',
    tipDismiss: 'Dismiss',
    supportMilestoneShort: '{n} media saved with XVault! Enjoying it?',
    supportMilestoneLong: 'You have archived {n} media files with XVault! If it saves you time, consider supporting development with a coffee.',
    supportCoffeeBtn: 'Buy Me a Coffee',
    tipSaveSettings: 'Save all configuration changes',
    tipPresetAuthor: 'Group files into a subfolder per posting author inside each collection',
    tipPresetFlat: 'Save all files directly inside the collection folder without author subfolders',

    // Content HUD
    hudTitle: 'XVault Bulk Download',
    hudSource: 'SOURCE',
    hudMode: 'SCAN MODE',
    hudModeNew: 'Only New',
    hudModeAll: 'Full Profile',
    hudMediaTypes: 'MEDIA TYPES',
    hudScanned: 'Scanned',
    hudQueued: 'Queued',
    hudSkipped: 'Skipped',
    hudSrcPosts: 'Posts',
    hudSrcBookmarks: 'Bookmarks',
    hudSrcLikes: 'Likes',
    hudPauseDownload: 'Pause Download',
    hudResumeDownload: 'Resume Download',
    hudDownloadedOf: '{done} / {total} downloaded',
    hudMediaTabTip: 'For fastest results, use the profile <b>Media</b> tab.',
    hudGoMediaTab: 'Go to Media Tab →',
    guardTitle: 'Active Scan In Progress',
    guardBody: 'A bulk scan is currently running on this page. Navigating to another page will stop the active scan (already-queued files will continue downloading in the background). Leave anyway?',
    guardStay: 'Stay on Page',
    guardLeave: 'Stop Scan & Leave'
  },

  tr: {
    // Common & Statuses
    appTitle: 'XVault Pro',
    globalControl: 'Global Kontrol',
    dashboardSub: 'Yönetim Paneli',
    queueTitle: 'XVault Kuyruk',
    statusReady: 'Hazır',
    statusActive: 'Aktif',
    statusPaused: 'Duraklatıldı',
    statusDownloading: 'İndiriliyor',
    statusPending: 'Sırada',
    statusCompleted: 'Tamamlandı',
    statusFailed: 'Hatalı',
    statusScanning: 'Taranıyor...',
    statusDownloadingDots: 'İndiriliyor...',
    btnPause: 'Duraklat',
    btnResume: 'Devam Et',
    btnStop: 'Durdur',
    btnStart: 'Başlat',
    btnRescan: 'Tekrar Tara',
    btnClear: 'Temizle',
    btnFailed: 'Hatalılar',
    btnPanel: 'Panel',
    btnSidePanel: 'Yan Panel',
    btnDashboard: 'Yönetim Paneli',
    btnBulkDownload: 'Toplu İndir',
    btnJsonBackup: 'İndirme Kaydını JSON Yedekle',
    btnQuickBackupShort: 'JSON Yedekle',
    btnSaveSettings: 'Ayarları Kaydet',
    btnApply: 'Uygula',
    btnCancel: 'İptal',
    mediaPhoto: 'Fotoğraf',
    mediaVideo: 'Video',
    mediaGif: 'GIF',
    mediaPhotos: 'Fotoğraflar',
    mediaVideos: 'Videolar',
    mediaGifs: 'GIF\'ler',
    allTypes: 'Tüm Türler',
    never: 'Henüz yok',
    justNow: 'Az önce',
    minsAgo: '{n} dk önce',
    hoursAgo: '{n} sa önce',
    daysAgo: '{n} gün önce',

    // Popup
    kpiTotalDownloaded: 'Toplam İndirilen',
    kpiInQueue: 'Kuyrukta',
    noActiveDownload: 'Aktif indirme yok',
    lastBackup: 'Son Yedek:',
    trackedProfilesCount: 'Kayıtlı: {n} profil',
    backupReminderShort: 'Son yedekten beri {n} yeni indirme — yedek almayı unutmayın',
    backupReminderLong: 'Son yedekten bu yana {n} yeni indirme yapıldı — JSON yedeği almayı unutmayın.',
    backupDownloadedToast: 'Yedek indirildi ({n} kayıt).',
    backupCreateErr: 'Yedek oluşturulamadı.',
    clearedCompletedToast: 'Tamamlananlar kuyruktan temizlendi.',
    sidePanelOpenErr: 'Yan panel açılamadı: {err}',
    sidePanelWindowErr: 'Yan panel bu pencerede açılamadı.',
    openFolderErr: 'Dosya konumu açılamadı.',

    // Dashboard Extras (Tables, Backup, Settings, Guide, Toasts)
    docTitleDashboard: 'XVault Pro — Yönetim Paneli',
    ovActiveDownloading: 'Aktif indiriliyor',
    colPreview: 'Önizleme',
    colProfile: 'Profil',
    colType: 'Tür',
    colFilePath: 'Dosya Yolu',
    colStatus: 'Durum',
    colAction: 'İşlem',
    colTweetId: 'Tweet ID',
    colDownloadedAt: 'İndirilme Tarihi',
    qEmptyTitle: 'Kuyruk boş',
    qEmptyDesc: 'İndirme başlattığınızda tüm görevler burada görünür.',
    histEmptyTitle: 'Kayıt bulunamadı',
    histEmptyDesc: 'İndirdiğiniz tüm medya kayıtları burada listelenir.',
    profEmptyTitle: 'Henüz takip edilen profil yok',
    profEmptyDesc: 'Bir Twitter/X profilinde indirme yaptığınızda otomatik olarak burada görünür.',
    profMediaCount: '{n} medya',
    profLastAction: 'Son işlem: {date}',
    profOpenMediaTab: 'Medya Sekmesini Aç',
    profRemoveTitle: 'Profili Kaldır',
    histRedownloadTitle: 'Tekrar İndir',
    histDeleteTitle: 'Kayıttan Sil',
    toastTplUpdated: 'Dosya adı şablonu güncellendi ✓',
    toastTplFailed: 'Şablon uygulanamadı.',
    toastRetriedFailed: '{n} hatalı indirme tekrar kuyruğa alındı.',
    toastClearedDone: 'Tamamlananlar temizlendi.',
    confirmClearQueue: 'Tüm indirme kuyruğunu temizlemek istediğinize emin misiniz?',
    toastQueueCleared: 'Kuyruk temizlendi.',
    toastNoDownloadUrl: 'Bu kaydın indirme bağlantısı bulunamadı.',
    toastRedownloadQueued: '@{user} medyası tekrar indirme kuyruğuna eklendi.',
    toastRedownloadErr: 'Tekrar indirme başlatılamadı.',
    toastHistDeleted: 'Kayıt geçmişten silindi.',
    confirmClearHistory: 'TÜM indirme geçmişini silmek istediğinize emin misiniz? Önce JSON yedeği almanız önerilir.',
    toastHistCleared: 'Tüm indirme geçmişi temizlendi.',
    toastProfRemoved: '@{user} profil takibinden kaldırıldı.',
    toastJsonReadErr: 'JSON dosyası okunamadı.',
    toastReplaceBusy: 'Aktif tarama veya indirme sürerken "Üzerine Yaz" yapılamaz. Önce işlemi durdurun.',
    confirmReplaceMode: 'Üzerine yazma modu mevcut tüm kayıtları silecektir. Devam edilsin mi?',
    toastRestoreDone: 'Geri yükleme tamamlandı! {dl} indirme kaydı, {q} bekleyen kuyruk, {prof} profil yüklendi.',
    toastRestoreErr: 'Geri yükleme hatası: {err}',
    toastPresetApplied: 'Şablon önizlemeye uygulandı. Kalıcı olması için "Ayarları Kaydet" butonuna tıklayın.',
    toastSaveSettingsErr: 'Ayarlar kaydedilirken hata oluştu.',
    backupCreatedAt: 'Oluşturulma: {date}',
    backupExportTitle: 'Dışa Aktar (JSON Yedek Al)',
    backupExportDesc: 'Tüm indirme veritabanınızı (geçmiş, profiller, kuyruk ve ayarlar) tarayıcıya özel tek güncel dosyaya yazar: XVault/_Backups/xvault-database-chrome.json veya xvault-database-edge.json (Chrome ve Edge yedekleri birbirini ezmez).',
    backupIncludeQueue: 'Tamamlanmamış / Duraklatılmış kuyruğu dahil et',
    backupIncludeSettings: 'Eklenti ayarlarını dahil et',
    backupExportBtn: 'Tek Yedek Dosyasını Güncelle (JSON)',
    backupImportTitle: 'İçe Aktar (Yedekten Geri Yükle)',
    backupImportDesc: '<code>XVault/_Backups/xvault-database-*.json</code> (veya eski bir XVault JSON yedeği) dosyasını seçin ya da buraya sürükleyip bırakın.',
    backupDropTitle: 'JSON Yedek Dosyasını Sürükleyin veya Tıklayın',
    backupDropSub: 'Yalnızca XVault JSON yedek dosyaları desteklenir',
    backupPreviewTitle: 'Yedek Önizlemesi',
    backupStatDl: 'İndirme Kaydı',
    backupStatQ: 'Bekleyen Kuyruk',
    backupStatProf: 'Profil',
    backupModeMerge: 'Birleştir (Önerilen)',
    backupModeMergeDesc: 'Mevcut kayıtları korur, yedekteki eksik kayıtları ekler.',
    backupModeReplace: 'Üzerine Yaz',
    backupModeReplaceDesc: 'Mevcut veritabanını temizler ve yedeği birebir yükler.',
    backupStartRestore: 'Geri Yüklemeyi Başlat',
    guideGotoSettings: 'Ayarlara Git',
    guideTokensTitle: 'Kullanabileceğiniz Tüm Şablon Değişkenleri',
    guideTokensDesc: '<strong>Yönetim Paneli → Ayarlar → Dosya Adı Şablonu</strong> kısmından canlı önizlemeyle istediğiniz gibi değiştirebilirsiniz:',
    colVariable: 'Değişken',
    colDescription: 'Açıklama',
    colExample: 'Örnek Değer',
    guideExamplesTitle: 'Örnek Alternatif Şablonlar',
    tplEx1: 'Varsayılan — Profil klasörü + kullanıcı adı + tarih & tweet ID',
    tplEx2: 'Fotoğraf ve videoları profil içinde ayrı klasörlere ayır',
    tplEx3: 'Sadece kullanıcı adı + tweet ID',
    tplEx4: 'Kullanıcı adı + Tarih + Tweet metni özeti',
    guideChangelogTitle: 'Sürüm Notları (Changelog)',
    setFolderHint: 'Chrome İndirilenler klasörü içinde oluşturulur.',
    setConcurrencyHint: 'Önerilen: 2 veya 3 (X hız sınırına takılmamak için).',
    setTemplateHint: 'Tüm tekil ve toplu indirmeler otomatik olarak <strong>İndirilenler → XVault → Kullanıcı Adı</strong> klasörüne kaydedilir. Değişkenler: <code>{folder}</code> <code>{username}</code> <code>{displayName}</code> <code>{date}</code> <code>{tweetId}</code> <code>{mediaId}</code> <code>{index}</code> <code>{type}</code> <code>{text}</code> <code>{ext}</code>',
    setDelayHint: 'Varsayılan: 450 ms',
    speedSlow: 'Yavaş (En Güvenli)',
    speedNormal: 'Normal (Önerilen)',
    speedFast: 'Hızlı',
    engineHybrid: 'Hibrit: Hızlı API + Kaydırma Yedeği (Önerilen)',
    engineApi: 'Yalnızca Hızlı API (Sayfa Kaydırmadan)',
    engineScroll: 'Klasik Sayfa Kaydırma',
    setEngineHint: 'Hızlı API modu sekme değiştirildiğinde ve tarayıcı simge durumundayken de kesintisiz çalışır.',
    setThresholdHint: 'Üst üste bu kadar zaten indirilmiş içerik görülünce tarama otomatik durur.',
    setDupHint: 'Daha önce indirilen içerikler toplu taramada otomatik atlanır.',
    setAutoBackupHint: 'Her tarayıcı kendi tek dosyasının üzerine günceller: <code>XVault/_Backups/xvault-database-chrome.json</code>, <code>xvault-database-edge.json</code> vb.',
    setAutoBackupEveryHint: 'Varsayılan: her 500 yeni indirmede bir otomatik yedek alır.',
    setNotifHint: 'Arka plandaki büyük indirmeler tamamlandığında Windows/Chrome bildirimi gönderir.',
    setOwnDesc: 'Oturum açtığınız hesabın kendi <strong>Yer İşaretleri</strong> (<code>x.com/i/history</code>), <strong>Beğeniler</strong> (<code>x.com/i/history/likes</code>) ve <strong>Kendi Gönderilerim</strong> indirmelerini kendi kullanıcı adı klasörünüzün altında alt klasörlere ayırır; içerik sahibinin kullanıcı adı korunur.',
    setOwnToggleHint: 'Kapalıysa tüm indirmeler doğrudan paylaşan yazarın klasörüne iner.',
    setOwnUserHint: 'Örnek: <code>benim_hesabim</code> (boş bırakırsanız oturum açılan hesap adı kullanılır).',
    setOwnTemplateHint: 'Değişkenler: <code>{folder}</code> <code>{owner}</code> <code>{collection}</code> <code>{username}</code> <code>{date}</code> <code>{tweetId}</code> <code>{index}</code> <code>{type}</code> <code>{text}</code> <code>{ext}</code>',
    setOwnPresetAuthor: 'Yazar Klasörlü (Varsayılan)',
    setOwnPresetFlat: 'Yazar Klasörsüz (Düz Koleksiyon)',

    // Side Panel
    spTotalDownloaded: '{n} toplam indirilen',
    spTabQueued: 'Kuyruktakiler',
    spTabCompleted: 'Tamamlandı',
    spTabFailed: 'Başarısız',
    spFooterStats: 'Sırada: {q} · Başarısız: {f}',
    spEmptyQueuedTitle: 'Kuyrukta bekleyen yok',
    spEmptyQueuedDesc: 'Yeni indirme başlattığınızda sıradaki dosyalar burada görünür.',
    spEmptyCompletedTitle: 'Tamamlanan indirme yok',
    spEmptyCompletedDesc: 'İndirilen dosyalar burada listelenir ve klasörde açılabilir.',
    spEmptyFailedTitle: 'Başarısız indirme yok',
    spEmptyFailedDesc: 'Hata veren bir indirme olursa buradan tek tıkla tekrar deneyebilirsiniz.',
    spShowInFolder: 'Klasörde Göster',
    spRetry: 'Tekrar Dene',
    spRemove: 'Kaldır',

    // Dashboard Nav & Headers
    navOverview: 'Genel Bakış',
    navQueue: 'İndirme Kuyruğu',
    navHistory: 'İndirme Geçmişi',
    navProfiles: 'Takip Edilen Profiller',
    navBackup: 'Yedekleme & Geri Yükleme',
    navGuide: 'Rehber & Kılavuz',
    navSettings: 'Ayarlar',
    lastBackupLabel: 'Son Yedekleme',
    ovTitle: 'Genel Bakış',
    ovDesc: 'Twitter/X medya indirme istatistikleriniz ve canlı kuyruk durumu.',
    ovQuickBackup: 'Hızlı JSON Yedek Al',
    ovCardTotal: 'Toplam İndirilen Medya',
    ovCardTotalSub: 'Tekrar önleme veritabanında kayıtlı',
    ovCardQueue: 'Aktif Kuyruk',
    ovCardProfiles: 'Takip Edilen Profil',
    ovCardProfilesSub: 'Toplu tarama & geçmiş',
    ovCardSkipped: 'Bu Oturumda Atlanan Tekrar',
    ovCardSkippedSub: 'Çift indirme engellendi',
    ovDistTitle: 'Medya Türü Dağılımı',
    ovPcResetTitle: 'PC Sıfırlama / Format Sonrası Kaldığın Yerden Devam Et',
    ovPcResetDesc: 'XVault tüm indirilen medya kimliklerini, profil kontrol noktalarını ve yarım kalan indirme kuyruğunu kalıcı olarak saklar. Bilgisayarı sıfırlamadan önce JSON Yedek Al butonuna tıklayın; format sonrası eklentiyi kurup bu JSON dosyasını geri yüklediğinizde eski içerikler tekrar indirilmez ve kuyruk kaldığı yerden devam eder.',
    ovGotoBackup: 'Yedekleme & Geri Yükleme Ekranına Git →',
    qTitle: 'İndirme Kuyruğu',
    qDesc: 'Aktif, bekleyen, duraklatılmış ve hatalı indirmeleri yönetin.',
    qRetryAll: 'Hatalıları Tekrar Dene',
    qClearDone: 'Bitenleri Temizle',
    qClearAll: 'Tüm Kuyruğu Temizle',
    histTitle: 'İndirme Geçmişi (Tekrar Önleme Kaydı)',
    histDesc: 'Bu listedeki içerikler toplu profil indirmelerinde otomatik olarak atlanır.',
    histClearAll: 'Tüm Geçmişi Temizle',
    histSearchPlaceholder: 'Kullanıcı adı veya Tweet ID ara...',
    profTitle: 'Takip Edilen Profiller',
    profDesc: 'Daha önce indirme veya toplu tarama yaptığınız Twitter/X profilleri.',
    backupTitle: 'Yedekleme & Geri Yükleme (JSON)',
    backupDesc: 'İndirme geçmişinizi, profil kayıtlarınızı ve yarım kalan kuyruğunuzu yedekleyin veya geri yükleyin.',
    guideTitle: 'Rehber & Kullanım Kılavuzu',
    guideDesc: 'Eklentiden en yüksek verimi almak için ipuçları, dosya isimlendirme şablonları ve sürüm notları.',
    setTitle: 'Ayarlar',
    setDesc: 'Dosya isimlendirme şablonu, dil, indirme hızı ve tekrar önleme kuralları.',
    setLanguageLabel: 'Arayüz & Klasör Dili',
    setLanguageAuto: 'Otomatik (Tarayıcı Dili)',
    setLanguageHint: 'Tarayıcı diliniz desteklenmiyorsa varsayılan olarak İngilizce çalışır. Koleksiyon klasör adları da otomatik uyarlanır.',
    setThemeLabel: 'Görünüm Teması',
    setThemeAuto: 'Otomatik (Sistem Teması)',
    setThemeDark: 'Koyu Tema',
    setThemeLight: 'Aydınlık Tema',
    setThemeHint: 'Otomatik seçiliyken Windows / Chrome temanızı canlı olarak takip eder.',
    setFolderLabel: 'Ana İndirme Klasörü',
    setConcurrencyLabel: 'Eşzamanlı İndirme Sayısı (1–5)',
    setTemplateLabel: 'Dosya Adı ve Klasör Şablonu',
    setDelayLabel: 'İndirmeler Arası Bekleme (ms)',
    setSpeedLabel: 'Toplu Tarama Hızı',
    setEngineLabel: 'Toplu Tarama Yöntemi',
    setThresholdLabel: '"Sadece Yeniler" Durdurma Eşiği',
    setDupLabel: 'Tekrar İndirme Koruması',
    setDupToggle: 'Tekrar İndirmeyi Engelle (Deduplication)',
    setAutoBackupLabel: 'Otomatik JSON Yedekleme',
    setAutoBackupToggle: 'Toplu indirme bitiminde ve aralıkta tek dosyaya otomatik eşitle',
    setAutoBackupEveryLabel: 'Otomatik Yedekleme Aralığı (Yeni İndirme)',
    setNotifLabel: 'Masaüstü Bildirimleri',
    setNotifToggle: 'Toplu indirme bitince masaüstü bildirimi göster',
    setOwnTitle: 'Kendi Profil Organizasyonu (Yer İşaretleri, Beğeniler & Gönderiler)',
    setOwnToggleLabel: 'Kendi Profil Alt Klasörleme',
    setOwnToggle: 'Yer İşaretleri, Beğeni ve Gönderileri kendi klasörümde grupla',
    setOwnUserLabel: 'Kendi Profil Klasör Adı (İsteğe Bağlı)',
    setOwnUserPlaceholder: 'Boş bırakılırsa X hesabınız otomatik algılanır',
    setBmFolderLabel: 'Yer İşaretleri Alt Klasörü (Boş = Otomatik)',
    setLikesFolderLabel: 'Beğeniler Alt Klasörü (Boş = Otomatik)',
    setPostsFolderLabel: 'Kendi Gönderilerim Alt Klasörü (Boş = Otomatik)',
    setOwnTemplateLabel: 'Kendi Profil & Koleksiyon Şablonu',
    setOwnPreviewLabel: 'Kendi Profiliniz İçin Canlı Klasör Önizlemesi',
    settingsSavedToast: 'Ayarlar kaydedildi ✓',
    backupNow: 'Şimdi Yedekle',
    updAvailableShort: 'Yeni sürüm v{v} mevcut',
    updDownloadBtn: 'Güncellemeyi İndir',
    updCheckBtn: 'Güncelleme Kontrol Et',
    updChecking: 'Kontrol ediliyor...',
    updUpToDate: 'En güncel sürümü kullanıyorsunuz (v{v}).',
    updFoundToast: 'GitHub\'da yeni sürüm v{v} yayınlandı!',
    updNotConfigured: 'GitHub deposu henüz shared/updater.js içinde tanımlanmadı.',
    updCheckErr: 'Güncelleme kontrolü başarısız oldu.',
    whatsNewTitle: 'v{v} sürümüne güncellendi!',
    whatsNewBtn: 'Yenilikleri Gör',
    supportBtn: 'XVault\'a Destek Ol',
    // Tooltips
    tipOpenMediaTab: '@{user} profilinin X/Twitter Medya sekmesini yeni sekmede açar',
    tipQuickBackup: 'Tek veritabanı yedek dosyasını (XVault/_Backups/xvault-database.json) günceller',
    tipPauseResume: 'Aktif indirme kuyruğunu duraklatır veya devam ettirir',
    tipRetryFailed: 'Başarısız olan tüm indirmeleri yeniden kuyruğa ekler',
    tipClearDone: 'Tamamlananları kuyruk listesinden temizler (inen dosyalar ve geçmiş silinmez)',
    tipClearAllQueue: 'Kuyruktaki tüm indirmeleri iptal eder ve temizler',
    tipClearHistory: 'Tekrar önleme geçmiş veritabanını sıfırlar (diskteki dosyalar silinmez)',
    tipOpenSidePanel: 'Canlı indirme kuyruğunu Chrome Yan Panel\'de açar',
    tipOpenDashboard: 'Tam XVault Yönetim Panelini açar (Geçmiş, Profiller, Yedekleme & Ayarlar)',
    tipCheckUpdates: 'GitHub Releases üzerinden yeni XVault sürümü olup olmadığını kontrol eder',
    tipSupport: 'Buy Me a Coffee üzerinden XVault geliştiricisine destek olun',
    tipDismiss: 'Kapat',
    supportMilestoneShort: 'XVault ile {n} medya indirdin! Memnun musun?',
    supportMilestoneLong: 'XVault ile şimdiye kadar {n} medya indirdin! Eklenti sana zaman kazandırıyorsa bir kahveyle gelişimine destek olabilirsin.',
    supportCoffeeBtn: 'Buy Me a Coffee',
    tipSaveSettings: 'Tüm ayar değişikliklerini kaydeder',
    tipPresetAuthor: 'Her koleksiyonun içinde paylaşan yazara göre ayrı alt klasör açar',
    tipPresetFlat: 'Yazar alt klasörü açmadan tüm dosyaları doğrudan koleksiyon klasörüne kaydeder',

    // Content HUD
    hudTitle: 'XVault Toplu İndirme',
    hudSource: 'KAYNAK',
    hudMode: 'TARAMA MODU',
    hudModeNew: 'Sadece Yeniler',
    hudModeAll: 'Tüm Profil',
    hudMediaTypes: 'MEDYA TÜRLERİ',
    hudScanned: 'Taranan',
    hudQueued: 'Kuyruğa Eklenen',
    hudSkipped: 'Atlanan Tekrar',
    hudSrcPosts: 'Gönderiler',
    hudSrcBookmarks: 'Yer İşaretleri',
    hudSrcLikes: 'Beğeniler',
    hudPauseDownload: 'İndirmeyi Duraklat',
    hudResumeDownload: 'İndirmeyi Sürdür',
    hudDownloadedOf: '{done} / {total} indirildi',
    hudMediaTabTip: 'En hızlı sonuç için profilin <b>Medya</b> sekmesini kullanın.',
    hudGoMediaTab: 'Medya Sekmesine Git →',
    guardTitle: 'Aktif Tarama Devam Ediyor',
    guardBody: 'Şu anda bu sayfada toplu tarama çalışıyor. Başka bir profile veya sayfaya geçerseniz aktif tarama durdurulur (kuyruğa alınmış dosyalar arka planda inmeye devam eder). Yine de çıkmak istiyor musunuz?',
    guardStay: 'Sayfada Kal',
    guardLeave: 'Taramayı Durdur ve Git'
  }
};

/**
 * Normalize a raw locale string (e.g. 'tr-TR', 'en_US', 'de-DE') into a supported code or fallback 'en'.
 */
export function normalizeLangCode(raw) {
  if (!raw || typeof raw !== 'string') return DEFAULT_LANGUAGE;
  const base = raw.toLowerCase().split(/[-_]/)[0];
  return SUPPORTED_LANGUAGES.includes(base) ? base : DEFAULT_LANGUAGE;
}

/**
 * Detect browser / system UI language (defaults to 'en' if unsupported).
 */
export function detectSystemLanguage() {
  try {
    if (typeof chrome !== 'undefined' && chrome.i18n?.getUILanguage) {
      return normalizeLangCode(chrome.i18n.getUILanguage());
    }
  } catch {
    // ignore
  }
  try {
    if (typeof navigator !== 'undefined' && navigator.language) {
      return normalizeLangCode(navigator.language);
    }
  } catch {
    // ignore
  }
  return DEFAULT_LANGUAGE;
}

/**
 * Resolve effective language from user setting ('auto' | 'en' | 'tr' | ...) and optional hint (e.g. X page lang).
 */
export function resolveLanguage(settingLang = 'auto', pageLangHint = null) {
  if (settingLang && settingLang !== 'auto') {
    return normalizeLangCode(settingLang);
  }
  if (pageLangHint) {
    return normalizeLangCode(pageLangHint);
  }
  return detectSystemLanguage();
}

/**
 * Translate a key with optional {var} placeholders. Always falls back to English ('en').
 */
export function t(key, vars = {}, lang = null) {
  const effective = lang ? normalizeLangCode(lang) : detectSystemLanguage();
  const dict = MESSAGES[effective] || MESSAGES[DEFAULT_LANGUAGE];
  let str = dict[key] ?? MESSAGES[DEFAULT_LANGUAGE][key] ?? key;
  if (vars && typeof vars === 'object') {
    for (const [k, v] of Object.entries(vars)) {
      str = str.replace(new RegExp(`\\{${k}\\}`, 'g'), String(v));
    }
  }
  return str;
}

/**
 * Return localized default subfolder names for Bookmarks, Likes, Own Posts, and Backups.
 */
export function getCollectionFoldersForLang(lang) {
  const code = normalizeLangCode(lang);
  return COLLECTION_FOLDERS[code] || COLLECTION_FOLDERS[DEFAULT_LANGUAGE];
}

/**
 * Apply translations to all elements with [data-i18n], [data-i18n-html], [data-i18n-placeholder],
 * [data-i18n-title], or [data-lang-only] in an HTML document.
 */
export function applyI18nToDocument(lang, root = document) {
  const effective = normalizeLangCode(lang);
  if (root?.documentElement) {
    root.documentElement.lang = effective;
  }
  root.querySelectorAll('[data-i18n]').forEach((el) => {
    const key = el.getAttribute('data-i18n');
    if (key) el.textContent = t(key, {}, effective);
  });
  root.querySelectorAll('[data-i18n-html]').forEach((el) => {
    const key = el.getAttribute('data-i18n-html');
    if (key) el.innerHTML = t(key, {}, effective);
  });
  root.querySelectorAll('[data-i18n-placeholder]').forEach((el) => {
    const key = el.getAttribute('data-i18n-placeholder');
    if (key) el.setAttribute('placeholder', t(key, {}, effective));
  });
  root.querySelectorAll('[data-i18n-title]').forEach((el) => {
    const key = el.getAttribute('data-i18n-title');
    if (key) el.setAttribute('title', t(key, {}, effective));
  });
  root.querySelectorAll('[data-lang-only]').forEach((el) => {
    const targetLang = el.getAttribute('data-lang-only');
    const shouldShow = targetLang === effective || (targetLang === DEFAULT_LANGUAGE && !SUPPORTED_LANGUAGES.includes(effective));
    el.style.display = shouldShow ? '' : 'none';
  });
}
