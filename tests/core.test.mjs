import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { extractMediaFromGraphQL, extractBottomCursorFromGraphQL } from '../shared/parser.js';
import {
  buildDownloadFilename,
  sanitizePathSegment,
  sanitizeTweetSnippet,
  getMediaExtension,
  formatCompactCount,
  resolveTheme,
  DEFAULT_SETTINGS
} from '../shared/settings.js';
import {
  resolveLanguage,
  normalizeLangCode,
  getCollectionFoldersForLang,
  t
} from '../shared/i18n.js';
import {
  validateBackupPayload,
  generateBackupFilename,
  detectBrowserSlug,
  BACKUP_APP_ID,
  BACKUP_SCHEMA_VERSION
} from '../shared/backup.js';
import { compareVersions, evaluateSupportMilestone, isStoreManagedExtension } from '../shared/updater.js';
import { resolveDirectRelativePath, isDownloadPathMismatched, buildCopyableFolderPath } from '../shared/fs-storage.js';
import { QueueManager } from '../background/queue-manager.js';
import { sanitizeDiagValue, buildDiagnosticReport } from '../shared/logger.js';

test('manifest.json is valid and all referenced assets exist', () => {
  const manifestPath = path.resolve('manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  assert.equal(manifest.manifest_version, 3);

  const filesToCheck = [
    manifest.background.service_worker,
    manifest.action.default_popup,
    manifest.side_panel.default_path,
    manifest.options_page,
    ...Object.values(manifest.icons),
    ...manifest.content_scripts.flatMap((cs) => [...(cs.js || []), ...(cs.css || [])])
  ];

  for (const rel of filesToCheck) {
    assert.ok(fs.existsSync(path.resolve(rel)), `Missing referenced file: ${rel}`);
  }

  // Verify Lucide SVG icons referenced in shared/ui.css exist locally
  const uiCss = fs.readFileSync(path.resolve('shared/ui.css'), 'utf8');
  const svgMatches = [...uiCss.matchAll(/assets\/icons\/lucide\/([a-z0-9-]+\.svg)/g)];
  assert.ok(svgMatches.length >= 20, 'Expected Lucide SVG icon references in shared/ui.css');
  for (const m of svgMatches) {
    const svgPath = path.resolve('assets/icons/lucide', m[1]);
    assert.ok(fs.existsSync(svgPath), `Missing Lucide SVG icon: ${m[1]}`);
  }
});

test('extractMediaFromGraphQL extracts orig photos and highest-bitrate MP4 videos', () => {
  const mockGraphQL = {
    data: {
      user: {
        result: {
          timeline_v2: {
            timeline: {
              instructions: [
                {
                  entries: [
                    {
                      content: {
                        itemContent: {
                          tweet_results: {
                            result: {
                              __typename: 'Tweet',
                              rest_id: '1850000001',
                              core: {
                                user_results: {
                                  result: {
                                    legacy: { screen_name: 'PhotoUser', name: 'Photo User' }
                                  }
                                }
                              },
                              legacy: {
                                created_at: 'Thu Nov 27 18:00:00 +0000 2026',
                                full_text: 'Check these out',
                                extended_entities: {
                                  media: [
                                    {
                                      id_str: '9001',
                                      type: 'photo',
                                      media_url_https: 'https://pbs.twimg.com/media/AbCdEf1.jpg'
                                    },
                                    {
                                      id_str: '9002',
                                      type: 'video',
                                      media_url_https: 'https://pbs.twimg.com/ext_tw_video_thumb/9002.jpg',
                                      video_info: {
                                        duration_millis: 12000,
                                        variants: [
                                          { content_type: 'application/x-mpegURL', url: 'https://video.twimg.com/a.m3u8' },
                                          { content_type: 'video/mp4', bitrate: 832000, url: 'https://video.twimg.com/low.mp4' },
                                          { content_type: 'video/mp4', bitrate: 2176000, url: 'https://video.twimg.com/high.mp4' }
                                        ]
                                      }
                                    }
                                  ]
                                }
                              }
                            }
                          }
                        }
                      }
                    }
                  ]
                }
              ]
            }
          }
        }
      }
    }
  };

  const items = extractMediaFromGraphQL(mockGraphQL);
  assert.equal(items.length, 2);

  const photo = items.find((i) => i.mediaType === 'photo');
  assert.ok(photo);
  assert.equal(photo.username, 'photouser');
  assert.equal(photo.mediaKey, '1850000001_9001');
  assert.ok(photo.url.includes('name=orig'));
  assert.ok(photo.url.includes('format=jpg'));

  const video = items.find((i) => i.mediaType === 'video');
  assert.ok(video);
  assert.equal(video.url, 'https://video.twimg.com/high.mp4');
  assert.equal(video.mediaKey, '1850000001_9002');

  // Verify bottom cursor extraction for Direct GraphQL Pagination
  const cursorPayload = {
    data: {
      timeline: {
        instructions: [
          {
            entries: [
              { entryId: 'cursor-top-123', content: { cursorType: 'Top', value: 'TOP_CUR' } },
              { entryId: 'cursor-bottom-456', content: { cursorType: 'Bottom', value: 'BOTTOM_CUR_XYZ' } }
            ]
          }
        ]
      }
    }
  };
  assert.equal(extractBottomCursorFromGraphQL(cursorPayload), 'BOTTOM_CUR_XYZ');
});

test('buildDownloadFilename sanitizes Windows characters and resolves tokens', () => {
  const item = {
    username: 'Bad:User*Name?',
    tweetId: '1850999',
    mediaId: '555',
    mediaIndex: 1,
    mediaType: 'video',
    tweetDate: '2026-11-27T10:00:00Z',
    url: 'https://video.twimg.com/high.mp4'
  };
  const out = buildDownloadFilename(item, DEFAULT_SETTINGS);
  assert.equal(out, 'XVault/Bad_User_Name_/Bad_User_Name__2026-11-27_1850999_02.mp4');
  assert.equal(sanitizePathSegment('a/b\\c:d'), 'a_b_c_d');
  assert.equal(getMediaExtension('photo', 'https://pbs.twimg.com/media/X?format=png&name=orig'), 'png');
  assert.equal(formatCompactCount(42), '42');
  assert.equal(formatCompactCount(1250), '1.3K');
  assert.equal(formatCompactCount(15000), '15K');
  assert.equal(formatCompactCount(1_500_000), '1.5M');
  assert.equal(formatCompactCount(1_000_000_000), '1B');

  // Verify {text} token strips URLs and forbidden chars cleanly
  assert.equal(sanitizeTweetSnippet('Harika bir gün! https://t.co/xyz123'), 'Harika_bir_gün!');
  assert.equal(sanitizeTweetSnippet('https://t.co/onlyurl'), 'tweet');
  const withText = buildDownloadFilename(
    { ...item, tweetText: 'Uzaydan muhteşem manzara https://t.co/abc' },
    { ...DEFAULT_SETTINGS, filenameTemplate: '{folder}/{username}/{date}_{text}_{index}.{ext}' }
  );
  assert.equal(withText, 'XVault/Bad_User_Name_/2026-11-27_Uzaydan_muhteşem_manzara_02.mp4');

  // Verify Bookmarks, Likes & Own Posts adapt to language (EN default, TR when tr)
  const trSettings = { ...DEFAULT_SETTINGS, language: 'tr' };
  const enSettings = { ...DEFAULT_SETTINGS, language: 'en' };

  const bookmarkPathTR = buildDownloadFilename(
    { ...item, username: 'nasa', collectionType: 'bookmarks', collectionOwner: 'benim_hesabim' },
    trSettings
  );
  assert.equal(bookmarkPathTR, 'XVault/benim_hesabim/Yer_Isaretleri/nasa/nasa_2026-11-27_1850999_02.mp4');

  const bookmarkPathEN = buildDownloadFilename(
    { ...item, username: 'nasa', collectionType: 'bookmarks', collectionOwner: 'my_account', pageLang: 'en' },
    enSettings
  );
  assert.equal(bookmarkPathEN, 'XVault/my_account/Bookmarks/nasa/nasa_2026-11-27_1850999_02.mp4');

  const likesPathEN = buildDownloadFilename(
    { ...item, username: 'nasa', collectionType: 'likes', collectionOwner: 'my_account', pageLang: 'en' },
    { ...DEFAULT_SETTINGS, language: 'auto' }
  );
  assert.equal(likesPathEN, 'XVault/my_account/Likes/nasa/nasa_2026-11-27_1850999_02.mp4');

  const ownPostsPathTR = buildDownloadFilename(
    { ...item, username: 'benim_hesabim', collectionType: 'own_posts', collectionOwner: 'benim_hesabim', pageLang: 'tr' },
    { ...DEFAULT_SETTINGS, language: 'auto' }
  );
  assert.equal(ownPostsPathTR, 'XVault/benim_hesabim/Gonderiler/benim_hesabim/benim_hesabim_2026-11-27_1850999_02.mp4');

  // Verify flat collection template (without per-author subfolder)
  const flatLikesPath = buildDownloadFilename(
    { ...item, username: 'nasa', collectionType: 'likes', collectionOwner: 'benim_hesabim' },
    { ...trSettings, ownFilenameTemplate: '{folder}/{owner}/{collection}/{username}_{date}_{tweetId}_{index}.{ext}' }
  );
  assert.equal(flatLikesPath, 'XVault/benim_hesabim/Begeniler/nasa_2026-11-27_1850999_02.mp4');

  // Verify custom ownProfileUsername override & custom subfolder names
  const customOwnPath = buildDownloadFilename(
    { ...item, username: 'nasa', collectionType: 'bookmarks', collectionOwner: 'auto_user' },
    { ...DEFAULT_SETTINGS, ownProfileUsername: '@ozel_klasor', bookmarksFolder: 'Favori_Arsiv' }
  );
  assert.equal(customOwnPath, 'XVault/ozel_klasor/Favori_Arsiv/nasa/nasa_2026-11-27_1850999_02.mp4');

  // Verify i18n fallback to English for unsupported languages
  assert.equal(normalizeLangCode('de-DE'), 'en');
  assert.equal(normalizeLangCode('tr-TR'), 'tr');
  assert.equal(resolveLanguage('auto', 'fr'), 'en');
  assert.equal(getCollectionFoldersForLang('de').bookmarks, 'Bookmarks');
  assert.equal(getCollectionFoldersForLang('tr').bookmarks, 'Yer_Isaretleri');
  assert.equal(t('statusCompleted', {}, 'en'), 'Completed');
  assert.equal(t('statusCompleted', {}, 'tr'), 'Tamamlandı');
});

test('validateBackupPayload accepts valid XVault backups and rejects invalid ones', () => {
  const validPayload = {
    app: BACKUP_APP_ID,
    schemaVersion: BACKUP_SCHEMA_VERSION,
    exportedAt: '2026-11-27T20:00:00.000Z',
    downloadedMedia: [{ mediaKey: '1_1', tweetId: '1', username: 'test' }],
    queueItems: [],
    profileCheckpoints: [{ username: 'test', totalDownloaded: 1 }],
    settings: { concurrency: 3 }
  };

  const summary = validateBackupPayload(validPayload);
  assert.equal(summary.valid, true);
  assert.equal(summary.downloadedCount, 1);
  assert.equal(summary.profileCount, 1);

  assert.throws(() => validateBackupPayload({ app: 'OtherApp' }), /app kimliği/);
  assert.throws(
    () => validateBackupPayload({ app: BACKUP_APP_ID, schemaVersion: 99, downloadedMedia: [] }),
    /Desteklenmeyen yedek sürümü/
  );
  assert.throws(
    () => validateBackupPayload({ app: BACKUP_APP_ID, schemaVersion: 1 }),
    /downloadedMedia/
  );

  assert.equal(generateBackupFilename(''), 'xvault-database.json');
  assert.equal(generateBackupFilename('chrome'), 'xvault-database-chrome.json');
  assert.equal(generateBackupFilename('edge'), 'xvault-database-edge.json');
  assert.equal(detectBrowserSlug('Mozilla/5.0 Chrome/131.0.0.0 Edg/131.0.0.0', []), 'edge');
  assert.equal(detectBrowserSlug('Mozilla/5.0 Chrome/131.0.0.0 OPR/116.0.0.0', []), 'opera');
  assert.equal(detectBrowserSlug('Mozilla/5.0 Chrome/131.0.0.0 Safari/537.36', []), 'chrome');

  assert.equal(compareVersions('1.8.0', '1.7.4'), 1);
  assert.equal(compareVersions('v2.0.0', '1.9.9'), 1);
  assert.equal(compareVersions('v1.8.0', '1.8.0'), 0);
  assert.equal(compareVersions('1.7.3', '1.8.0'), -1);
  assert.equal(resolveTheme('light'), 'light');
  assert.equal(resolveTheme('dark'), 'dark');
  assert.equal(DEFAULT_SETTINGS.theme, 'auto');

  // Store-managed detection & gentle milestone support reminder
  assert.equal(isStoreManagedExtension(), false);
  const now = 1_700_000_000_000;
  const day = 24 * 60 * 60 * 1000;
  assert.equal(evaluateSupportMilestone(50, {}, now).needed, false);
  assert.equal(evaluateSupportMilestone(120, {}, now).needed, true);
  assert.equal(evaluateSupportMilestone(120, {}, now).milestone, 100);
  // Dismissing 100 hides until next milestone AND 30-day cooldown
  assert.equal(evaluateSupportMilestone(150, { lastDismissedMilestone: 100, lastDismissedAt: now - 40 * day }, now).needed, false);
  assert.equal(evaluateSupportMilestone(550, { lastDismissedMilestone: 100, lastDismissedAt: now - 10 * day }, now).needed, false);
  assert.equal(evaluateSupportMilestone(550, { lastDismissedMilestone: 100, lastDismissedAt: now - 35 * day }, now).needed, true);
  // Clicking Buy Me a Coffee pauses for 90 days
  assert.equal(evaluateSupportMilestone(2000, { lastDismissedMilestone: 500, lastDismissedAt: now - 40 * day, lastClickedAt: now - 40 * day }, now).needed, false);
  assert.equal(evaluateSupportMilestone(2000, { lastDismissedMilestone: 500, lastDismissedAt: now - 95 * day, lastClickedAt: now - 95 * day }, now).needed, true);
});

test('extension UI files contain no CSP-violating inline event handlers', () => {
  const uiFiles = [
    'popup/popup.html',
    'popup/popup.js',
    'sidepanel/sidepanel.html',
    'sidepanel/sidepanel.js',
    'dashboard/dashboard.html',
    'dashboard/dashboard.js'
  ];
  const inlineHandlerRe = /\son(error|click|load|change|input|submit)\s*=/i;
  for (const rel of uiFiles) {
    const content = fs.readFileSync(path.resolve(rel), 'utf8');
    assert.equal(inlineHandlerRe.test(content), false, `Inline event handler found in ${rel}`);
  }

  // Enforce Chrome Web Store limits on _locales/*/messages.json
  for (const loc of ['en', 'tr']) {
    const msgs = JSON.parse(fs.readFileSync(path.resolve(`_locales/${loc}/messages.json`), 'utf8'));
    assert.ok(msgs.extName.message.length <= 75, `${loc} extName exceeds 75 chars`);
    assert.ok(msgs.extDescription.message.length <= 132, `${loc} extDescription exceeds 132 chars (${msgs.extDescription.message.length})`);
  }

  // Ensure XVault NEVER registers onDeterminingFilename anywhere in background (prevents conflicts with other download extensions)
  const swSource = fs.readFileSync(path.resolve('background/service-worker.js'), 'utf8');
  const qmSource = fs.readFileSync(path.resolve('background/queue-manager.js'), 'utf8');
  assert.equal(/onDeterminingFilename\s*\.\s*addListener/.test(swSource), false, 'service-worker.js must not register onDeterminingFilename.addListener');
  assert.equal(/onDeterminingFilename\s*\.\s*addListener/.test(qmSource), false, 'queue-manager.js must not register onDeterminingFilename.addListener');

  // Verify Direct Folder path normalization avoids duplicate root folder nesting & strips traversal segments
  assert.deepEqual(
    resolveDirectRelativePath('XVault/nasa/nasa_2026-11-29_123_01.mp4', 'XVault', 'XVault'),
    { dirs: ['nasa'], filename: 'nasa_2026-11-29_123_01.mp4' }
  );
  assert.deepEqual(
    resolveDirectRelativePath('XVault/nasa/nasa_2026-11-29_123_01.mp4', 'Arsiv', 'XVault'),
    { dirs: ['XVault', 'nasa'], filename: 'nasa_2026-11-29_123_01.mp4' }
  );
  assert.deepEqual(
    resolveDirectRelativePath('XVault/../_Backups/xvault-database-chrome.json', 'XVault', 'XVault'),
    { dirs: ['_Backups'], filename: 'xvault-database-chrome.json' }
  );

  // Verify Standard-mode extension conflict path mismatch detection
  assert.equal(
    isDownloadPathMismatched(
      'XVault/nasa/nasa_2026-11-29_123_01.mp4',
      'C:\\Users\\user\\Downloads\\XVault\\nasa\\nasa_2026-11-29_123_01.mp4'
    ),
    false
  );
  assert.equal(
    isDownloadPathMismatched(
      'XVault/nasa/nasa_2026-11-29_123_01.mp4',
      'C:\\Users\\user\\Downloads\\random_flattened_file.mp4'
    ),
    true
  );

  // Verify universal language-independent folder path builder for Copy Folder Path
  assert.equal(
    buildCopyableFolderPath('XVault/nasa/nasa_2026-11-29_123_01.mp4', { platform: 'Win32' }),
    '%USERPROFILE%\\Downloads\\XVault\\nasa'
  );
  assert.equal(
    buildCopyableFolderPath('Downloads/XVault/nasa/nasa_2026-11-29_123_01.mp4', { platform: 'Win32' }),
    '%USERPROFILE%\\Downloads\\XVault\\nasa'
  );
  assert.equal(
    buildCopyableFolderPath('XVault/nasa/nasa_2026-11-29_123_01.mp4', { platform: 'MacIntel' }),
    '~/Downloads/XVault/nasa'
  );
});

test('workspace contains no Chrome-illegal system files (desktop.ini, Thumbs.db, .DS_Store)', () => {
  const illegalNames = new Set(['desktop.ini', 'thumbs.db', '.ds_store']);
  const found = [];
  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === '.git' || entry.name === 'node_modules') continue;
      const full = path.join(dir, entry.name);
      if (illegalNames.has(entry.name.toLowerCase())) {
        found.push(full);
      }
      if (entry.isDirectory()) walk(full);
    }
  }
  walk(path.resolve('.'));
  assert.deepEqual(found, [], `Illegal Chrome extension files found: ${found.join(', ')}`);
});

test('QueueManager isolates per-tab bulk scans without cross-tab interference', () => {
  const qm = new QueueManager();
  // Prevent broadcastState from touching IndexedDB in Node test env
  qm.scheduleBroadcast = () => {};
  qm.updateKeepAliveAlarm = () => {};

  qm.updateBulkScanState({ active: true, paused: false, username: 'alice', scannedCount: 10, queuedCount: 5, skippedCount: 2 }, 101);
  qm.updateBulkScanState({ active: true, paused: false, username: 'bob', scannedCount: 20, queuedCount: 8, skippedCount: 1 }, 102);

  assert.equal(qm.getActiveBulkScans().length, 2);
  const summaryBoth = qm.bulkScanState;
  assert.equal(summaryBoth.active, true);
  assert.equal(summaryBoth.activeCount, 2);
  assert.equal(summaryBoth.scannedCount, 30);
  assert.equal(summaryBoth.queuedCount, 13);
  assert.equal(summaryBoth.skippedCount, 3);

  // Closing Tab 101 must NOT affect Tab 102
  qm.handleTabRemoved(101);
  assert.equal(qm.getActiveBulkScans().length, 1);
  assert.equal(qm.bulkScanState.active, true);
  assert.equal(qm.bulkScanState.tabId, 102);
  assert.equal(qm.bulkScanState.username, 'bob');

  // Hard reload of Tab 102 cleans up Tab 102
  qm.handleTabContentInit(102);
  assert.equal(qm.getActiveBulkScans().length, 0);
  assert.equal(qm.bulkScanState.active, false);
});

test('Diagnostic logger sanitizes sensitive tokens and builds GitHub-ready bug reports', () => {
  const sanitized = sanitizeDiagValue({
    authorization: 'Bearer SECRET_TOKEN_123',
    'x-csrf-token': 'abc123csrf',
    cookie: 'ct0=secret_ct0_val; auth_token=xyz',
    note: 'Failed with Bearer AAA.BBB.CCC and ct0=deadbeef',
    username: 'nasa'
  });

  assert.equal(sanitized.authorization, '[REDACTED]');
  assert.equal(sanitized['x-csrf-token'], '[REDACTED]');
  assert.equal(sanitized.cookie, '[REDACTED]');
  assert.equal(sanitized.username, 'nasa');
  assert.equal(sanitized.note.includes('AAA.BBB.CCC'), false);
  assert.equal(sanitized.note.includes('deadbeef'), false);

  const { jsonReport, markdown, issueUrl } = buildDiagnosticReport({
    snapshot: {
      isPaused: false,
      activeCount: 1,
      directFolderState: { status: 'granted', folderName: 'MyPrivateFolder' },
      bulkScans: [{ tabId: 42, username: 'secret_user', paused: false }],
      stats: { totalDownloaded: 120, queueStats: { pending: 2, downloading: 1, failed: 1, completed: 5 } },
      settings: { downloadMode: 'direct_folder', scanEngine: 'hybrid', concurrency: 2 },
      queueItems: [{ mediaKey: '123_456', mediaType: 'video', username: 'secret_user', status: 'failed', error: 'HTTP 403 on C:\\Users\\bulen\\Downloads\\file.mp4' }]
    },
    logs: [
      {
        id: '1',
        ts: Date.now(),
        level: 'error',
        source: 'FS',
        code: 'DIRECT_DOWNLOAD_FAILED',
        message: 'Failed for @secret_user (contact@example.com) at C:\\Users\\bulen\\XVault',
        tabId: 42,
        details: { username: 'secret_user', pathname: '/secret_user/media' }
      }
    ],
    userNote: 'Video failed on https://x.com/secret_user/media'
  });

  assert.equal(jsonReport.app, 'XVault');
  assert.equal(jsonReport.privacyRedacted, true);
  assert.equal(jsonReport.logSummary.errors, 1);
  assert.equal(jsonReport.recentFailedItems.length, 1);
  assert.equal(markdown.includes('secret_user'), false, 'Real username must be anonymized in report');
  assert.equal(markdown.includes('bulen'), false, 'OS user path must be anonymized in report');
  assert.equal(markdown.includes('contact@example.com'), false, 'Email must be anonymized in report');
  assert.equal(markdown.includes('MyPrivateFolder'), false, 'Custom folder name must not leak in report');
  assert.ok(markdown.includes('DIRECT_DOWNLOAD_FAILED'));
  assert.ok(markdown.includes('@user_1'));
  assert.ok(markdown.includes('C:\\Users\\<USER>'));
  assert.ok(issueUrl && issueUrl.startsWith('https://github.com/BulentBt5/XVault/issues/new?'));
});
