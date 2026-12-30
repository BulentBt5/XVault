/**
 * XVault — MAIN World Network Interceptor & Direct GraphQL Pagination Engine
 * 1. Passively captures X/Twitter GraphQL API responses (UserMedia, UserTweets,
 *    TweetDetail, HomeTimeline, Bookmarks, Likes, SearchTimeline) for original-res
 *    photos and highest-bitrate MP4 videos/GIFs.
 * 2. Captures live GraphQL endpoint URLs, auth headers, and bottom cursors so
 *    Hybrid / Fast API Mode can paginate a full profile, Bookmarks, or Likes
 *    WITHOUT scrolling — even when the tab is in the background or minimized!
 */

(() => {
  if (window.__XVAULT_INTERCEPTOR_INSTALLED__) return;
  window.__XVAULT_INTERCEPTOR_INSTALLED__ = true;

  const API_PATTERN = /(\/i\/api\/|api\.(x|twitter)\.com\/)/i;
  const API_IGNORE_PATTERN = /\/(live_pipeline|client_event|jot|ces|onboarding)\b/i;
  const PAGINABLE_OP_PATTERN =
    /(?:\/i\/api|api\.(?:x|twitter)\.com)\/graphql\/[^/]+\/(UserMedia|ProfileMediaTimeline|UserTweets|UserTweetsAndReplies|ProfileTweetsTimeline|Bookmarks|BookmarksTimeline|Likes|LikesTimeline|ProfileLikesTimeline)\b/i;
  const TWEET_RESULT_OP_PATTERN = /(?:\/i\/api|api\.(?:x|twitter)\.com)\/graphql\/[^/]+\/TweetResultByRestId\b/i;
  const TWEET_DETAIL_OP_PATTERN = /(?:\/i\/api|api\.(?:x|twitter)\.com)\/graphql\/[^/]+\/TweetDetail\b/i;
  // Standard X Web App public OAuth2 client bearer token (used only if no live request header has been captured yet)
  const FALLBACK_WEB_BEARER =
    'Bearer AAAAAAAAAAAAAAAAAAAAANRILgAAAAAAnNwIzUejRCOuH5E6I8xnZz4puTs%3D1Zv7ttfk8LF81IUq16cHjhLTvJu4FA33AGWWjCpTnA';
  const AUTH_HEADER_ALLOWLIST = new Set([
    'authorization',
    'x-csrf-token',
    'x-twitter-active-user',
    'x-twitter-auth-type',
    'x-twitter-client-language'
  ]);

  // Captured live GraphQL endpoints keyed by category: 'profile_media' | 'profile_tweets' | 'bookmarks' | 'likes'
  const capturedEndpoints = new Map();
  let capturedTweetResultUrl = null;
  let capturedTweetDetailUrl = null;
  let lastAuthHeaders = {};

  // Rolling replay buffer so batches captured at document_start are replayed when content.js loads at document_idle
  const MAX_RECENT_BATCHES = 40;
  const recentBatches = [];

  // Active API pagination controller
  const apiRunner = {
    active: false,
    paused: false,
    runId: 0,
    abortController: null
  };

  function getCsrfTokenFromCookie() {
    const match = document.cookie.match(/(?:^|;\s*)ct0=([^;]+)/);
    return match ? decodeURIComponent(match[1]) : null;
  }

  function extractHeadersObject(headersInit) {
    const out = {};
    if (!headersInit) return out;
    try {
      if (headersInit instanceof Headers) {
        headersInit.forEach((val, key) => {
          const k = key.toLowerCase();
          if (AUTH_HEADER_ALLOWLIST.has(k)) out[k] = val;
        });
      } else if (Array.isArray(headersInit)) {
        for (const [key, val] of headersInit) {
          const k = String(key).toLowerCase();
          if (AUTH_HEADER_ALLOWLIST.has(k)) out[k] = String(val);
        }
      } else if (typeof headersInit === 'object') {
        for (const [key, val] of Object.entries(headersInit)) {
          const k = key.toLowerCase();
          if (AUTH_HEADER_ALLOWLIST.has(k)) out[k] = String(val);
        }
      }
    } catch {
      // ignore
    }
    return out;
  }

  function opNameToCategory(opName) {
    const lower = String(opName || '').toLowerCase();
    if (lower === 'usermedia' || lower === 'profilemediatimeline') return 'profile_media';
    if (lower === 'usertweets' || lower === 'usertweetsandreplies' || lower === 'profiletweetstimeline') {
      return 'profile_tweets';
    }
    if (lower === 'bookmarks' || lower === 'bookmarkstimeline') return 'bookmarks';
    if (lower === 'likes' || lower === 'likestimeline' || lower === 'profilelikestimeline') return 'likes';
    return null;
  }

  function pickBestVideoUrl(videoInfo) {
    if (!videoInfo || !Array.isArray(videoInfo.variants)) return null;
    const mp4s = videoInfo.variants
      .filter((v) => v && v.content_type === 'video/mp4' && v.url)
      .sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0));
    return mp4s.length > 0 ? mp4s[0].url : null;
  }

  function toHighResPhotoUrl(rawUrl) {
    if (!rawUrl) return rawUrl;
    try {
      const u = new URL(rawUrl);
      if (u.hostname.includes('pbs.twimg.com') && u.pathname.includes('/media/')) {
        const extMatch = u.pathname.match(/\.([a-z0-9]{2,5})$/i);
        if (extMatch) {
          const ext = extMatch[1].toLowerCase();
          u.pathname = u.pathname.replace(/\.[a-z0-9]{2,5}$/i, '');
          u.searchParams.set('format', ext === 'jpeg' ? 'jpg' : ext);
        }
        u.searchParams.set('name', 'orig');
        return u.toString();
      }
    } catch {
      // ignore
    }
    return rawUrl;
  }

  function extractBottomCursor(json) {
    let cursor = null;
    const visited = new WeakSet();
    function walk(node) {
      if (cursor || !node || typeof node !== 'object') return;
      if (visited.has(node)) return;
      visited.add(node);
      if (Array.isArray(node)) {
        for (let i = 0; i < node.length; i++) {
          walk(node[i]);
          if (cursor) return;
        }
        return;
      }
      if (
        (node.cursorType === 'Bottom' || node.cursor_type === 'Bottom') &&
        typeof node.value === 'string' &&
        node.value.length > 0
      ) {
        cursor = node.value;
        return;
      }
      if (
        typeof node.entryId === 'string' &&
        node.entryId.startsWith('cursor-bottom-') &&
        typeof node.content?.value === 'string' &&
        node.content.value.length > 0
      ) {
        cursor = node.content.value;
        return;
      }
      const keys = Object.keys(node);
      for (let i = 0; i < keys.length; i++) {
        const val = node[keys[i]];
        if (val && typeof val === 'object') {
          walk(val);
          if (cursor) return;
        }
      }
    }
    walk(json);
    return cursor;
  }

  function decodeRelayRestId(relayId) {
    if (!relayId || typeof relayId !== 'string') return null;
    try {
      const decoded = atob(relayId);
      const m = decoded.match(/:(\d+)$/);
      return m ? m[1] : null;
    } catch {
      return null;
    }
  }

  function extractCardMediaEntities(cardObj) {
    if (!cardObj || typeof cardObj !== 'object') return [];
    const out = [];
    const bv = cardObj.legacy?.binding_values || cardObj.binding_values;
    if (!bv) return out;

    const entries = Array.isArray(bv)
      ? bv.map((x) => [x?.key, x?.value])
      : Object.entries(bv);

    for (const [key, val] of entries) {
      if (key === 'unified_card' && typeof val?.string_value === 'string') {
        try {
          const parsed = JSON.parse(val.string_value);
          if (parsed?.media_entities && typeof parsed.media_entities === 'object') {
            for (const m of Object.values(parsed.media_entities)) {
              if (m && typeof m === 'object') out.push(m);
            }
          }
        } catch {
          // ignore malformed unified_card
        }
      }
    }
    return out;
  }

  function extractMediaFromJson(json) {
    const results = [];
    const seenKeys = new Set();

    function extractFromTweetResult(tweetObj, parentRestId = null) {
      if (!tweetObj || typeof tweetObj !== 'object') return;
      const tweet = tweetObj.tweet ? tweetObj.tweet : tweetObj;
      const legacy = tweet.legacy && typeof tweet.legacy === 'object' ? tweet.legacy : {};

      const rtResult =
        legacy.retweeted_status_result?.result ||
        tweet.retweeted_status_results?.result ||
        tweet.retweeted_status_result?.result;
      if (rtResult) {
        extractFromTweetResult(rtResult);
      }
      const qtResult = tweet.quoted_status_result?.result || tweet.quoted_status_results?.result;
      if (qtResult) {
        extractFromTweetResult(qtResult);
      }
      // REST v1.1 statuses/show.json retweet/quote support
      if (tweet.retweeted_status) extractFromTweetResult(tweet.retweeted_status);
      if (tweet.quoted_status) extractFromTweetResult(tweet.quoted_status);

      const tweetId =
        tweet.rest_id ||
        legacy.id_str ||
        tweet.id_str ||
        parentRestId ||
        decodeRelayRestId(tweet.id);
      if (!tweetId) return;

      const userResult = tweet.core?.user_results?.result;
      const userLegacy = userResult?.legacy || tweet.user || {};
      const userCore = userResult?.core || {};
      const username = (userCore.screen_name || userLegacy.screen_name || '').trim();
      const displayName = (userCore.name || userLegacy.name || username || 'unknown').trim();
      const avatarUrl = (userResult?.avatar?.image_url || userLegacy.profile_image_url_https || '').trim();

      const cardMedia = extractCardMediaEntities(tweet.card || legacy.card);

      // Support X's 2026 Relay schema (media_entities2 / media_entities), REST v1.1, unified_card, and legacy schema
      const mediaList =
        (Array.isArray(tweet.media_entities2) && tweet.media_entities2.length > 0 && tweet.media_entities2) ||
        (Array.isArray(tweet.media_entities) && tweet.media_entities.length > 0 && tweet.media_entities) ||
        (Array.isArray(legacy.extended_entities?.media) && legacy.extended_entities.media.length > 0 && legacy.extended_entities.media) ||
        (Array.isArray(tweet.extended_entities?.media) && tweet.extended_entities.media.length > 0 && tweet.extended_entities.media) ||
        (Array.isArray(legacy.entities?.media) && legacy.entities.media.length > 0 && legacy.entities.media) ||
        (Array.isArray(tweet.entities?.media) && tweet.entities.media.length > 0 && tweet.entities.media) ||
        cardMedia;
      if (!Array.isArray(mediaList) || mediaList.length === 0) return;

      const tweetDate =
        legacy.created_at ||
        tweet.created_at ||
        tweet.core?.created_at ||
        tweet.details?.created_at ||
        (tweet.details?.created_at_ms ? Number(tweet.details.created_at_ms) : null) ||
        null;
      const tweetText =
        legacy.full_text ||
        tweet.full_text ||
        tweet.text ||
        tweet.details?.full_text ||
        tweet.details?.text ||
        tweet.note_tweet?.note_tweet_results?.result?.text ||
        '';

      for (let idx = 0; idx < mediaList.length; idx++) {
        const media = mediaList[idx];
        if (!media || typeof media !== 'object') continue;
        const mediaType = media.type || 'photo';
        const mediaId = media.id_str || `${tweetId}_${idx}`;
        const mediaKey = `${tweetId}_${mediaId}`;
        if (seenKeys.has(mediaKey)) continue;

        const thumbnailUrl = media.media_url_https || media.media_url || '';
        const downloadUrl =
          mediaType === 'video' || mediaType === 'animated_gif'
            ? pickBestVideoUrl(media.video_info)
            : toHighResPhotoUrl(thumbnailUrl);

        if (!downloadUrl) continue;

        const sourceTweetId = media.source_status_id_str ? String(media.source_status_id_str) : null;

        seenKeys.add(mediaKey);
        results.push({
          mediaKey,
          tweetId: String(tweetId),
          sourceTweetId,
          mediaId: String(mediaId),
          mediaIndex: idx,
          username: (username || 'unknown').toLowerCase(),
          displayName: displayName || username || 'unknown',
          avatarUrl,
          mediaType,
          url: downloadUrl,
          thumbnailUrl,
          tweetDate,
          tweetText: tweetText.slice(0, 160),
          durationMs: media.video_info?.duration_millis || null,
          width: media.original_info?.width || null,
          height: media.original_info?.height || null
        });
      }
    }

    const visited = new WeakSet();
    function walk(node) {
      if (!node || typeof node !== 'object') return;
      if (visited.has(node)) return;
      visited.add(node);

      if (Array.isArray(node)) {
        for (let i = 0; i < node.length; i++) walk(node[i]);
        return;
      }

      // Pass outer tweet_results.rest_id down if inner fragment omitted rest_id
      if (node.tweet_results && typeof node.tweet_results === 'object' && node.tweet_results.result) {
        extractFromTweetResult(
          node.tweet_results.result,
          node.tweet_results.rest_id || decodeRelayRestId(node.tweet_results.id)
        );
      }

      if (
        node.__typename === 'Tweet' ||
        node.__typename === 'TweetWithVisibilityResults' ||
        node.__isTweetResult === 'Tweet' ||
        ((node.rest_id || node.id_str) &&
          (Array.isArray(node.media_entities2) ||
            Array.isArray(node.media_entities) ||
            node.extended_entities ||
            node.legacy?.extended_entities ||
            node.legacy?.entities))
      ) {
        extractFromTweetResult(node);
      }

      const keys = Object.keys(node);
      for (let i = 0; i < keys.length; i++) {
        const val = node[keys[i]];
        if (val && typeof val === 'object') walk(val);
      }
    }

    walk(json);
    return results;
  }

  function captureAuthAndTemplates(reqUrl, reqHeaders) {
    if (reqHeaders && Object.keys(reqHeaders).length > 0) {
      lastAuthHeaders = { ...lastAuthHeaders, ...reqHeaders };
    }
    if (!reqUrl) return;
    if (TWEET_RESULT_OP_PATTERN.test(reqUrl)) {
      capturedTweetResultUrl = reqUrl;
    } else if (TWEET_DETAIL_OP_PATTERN.test(reqUrl)) {
      capturedTweetDetailUrl = reqUrl;
    }
  }

  function recordPaginableEndpoint(reqUrl, reqHeaders, json) {
    try {
      captureAuthAndTemplates(reqUrl, reqHeaders);
      const match = reqUrl.match(PAGINABLE_OP_PATTERN);
      if (!match) return;
      const category = opNameToCategory(match[1]);
      if (!category) return;

      const cursor = extractBottomCursor(json);
      const mergedHeaders = { ...lastAuthHeaders, ...(reqHeaders || {}) };

      capturedEndpoints.set(category, {
        url: reqUrl,
        headers: mergedHeaders,
        cursor,
        capturedAt: Date.now(),
        pathname: window.location.pathname.toLowerCase()
      });
    } catch {
      // ignore
    }
  }

  function dispatchExtracted(json, url, reqHeaders = {}) {
    try {
      recordPaginableEndpoint(url, reqHeaders, json);
      const items = extractMediaFromJson(json);
      if (items.length > 0) {
        const batch = {
          endpoint: url,
          capturedPath: window.location.pathname.toLowerCase(),
          items
        };
        recentBatches.push(batch);
        while (recentBatches.length > MAX_RECENT_BATCHES) {
          recentBatches.shift();
        }
        window.postMessage(
          {
            source: 'XVAULT_INTERCEPTOR',
            type: 'MEDIA_BATCH',
            ...batch
          },
          '*'
        );
      }
    } catch {
      // Never break host page
    }
  }

  // ============================================================
  // DIRECT GRAPHQL CURSOR PAGINATION ENGINE (No Scrolling Needed)
  // ============================================================
  function getPathProfileSlug(pathname) {
    const parts = String(pathname || '').toLowerCase().split('/').filter(Boolean);
    return parts[0] || '';
  }

  function pickEndpointForContext(contextKind) {
    const currentPath = window.location.pathname.toLowerCase();
    if (contextKind === 'bookmarks') {
      const ep = capturedEndpoints.get('bookmarks');
      if (!ep) return null;
      const p = ep.pathname || '';
      if (p.startsWith('/i/bookmarks') || (p.startsWith('/i/history') && !p.endsWith('/likes'))) {
        return ep;
      }
      return null;
    }
    if (contextKind === 'likes') {
      const ep = capturedEndpoints.get('likes');
      if (!ep) return null;
      return (ep.pathname || '').endsWith('/likes') ? ep : null;
    }
    // Profile or own_posts: strictly match the current profile's username so a previously
    // visited profile's endpoint can NEVER be reused after SPA navigation!
    const currentSlug = getPathProfileSlug(currentPath);
    if (!currentSlug) return null;
    const mediaEp = capturedEndpoints.get('profile_media');
    const tweetsEp = capturedEndpoints.get('profile_tweets');
    const mediaMatches = mediaEp && getPathProfileSlug(mediaEp.pathname) === currentSlug;
    const tweetsMatches = tweetsEp && getPathProfileSlug(tweetsEp.pathname) === currentSlug;

    if (/\/(?:media|photos|videos)$/i.test(currentPath) && mediaMatches) return mediaEp;
    if (mediaMatches && mediaEp.pathname === currentPath) return mediaEp;
    if (tweetsMatches && tweetsEp.pathname === currentPath) return tweetsEp;
    if (mediaMatches) return mediaEp;
    if (tweetsMatches) return tweetsEp;
    return null;
  }

  function buildNextCursorUrl(baseUrl, cursor) {
    const u = new URL(baseUrl, window.location.origin);
    const varsStr = u.searchParams.get('variables');
    if (!varsStr) return null;
    const vars = JSON.parse(varsStr);
    vars.cursor = cursor;
    u.searchParams.set('variables', JSON.stringify(vars));
    return u.toString();
  }

  async function sleepCancellable(ms, myRunId) {
    const step = 150;
    let elapsed = 0;
    while (elapsed < ms) {
      if (!apiRunner.active || apiRunner.runId !== myRunId) return false;
      await new Promise((r) => setTimeout(r, Math.min(step, ms - elapsed)));
      elapsed += step;
    }
    return apiRunner.active && apiRunner.runId === myRunId;
  }

  async function waitWhilePaused(myRunId) {
    while (apiRunner.active && apiRunner.paused && apiRunner.runId === myRunId) {
      await new Promise((r) => setTimeout(r, 200));
    }
    return apiRunner.active && apiRunner.runId === myRunId;
  }

  const originalFetch = window.fetch;

  async function runApiPagination({ contextKind, delayMs = 950 }) {
    if (apiRunner.abortController) {
      try {
        apiRunner.abortController.abort();
      } catch {
        // ignore
      }
    }
    apiRunner.runId++;
    const myRunId = apiRunner.runId;
    const controller = new AbortController();
    apiRunner.abortController = controller;
    apiRunner.active = true;
    apiRunner.paused = false;

    const ep = pickEndpointForContext(contextKind);
    if (!ep || !ep.url || !ep.cursor) {
      apiRunner.active = false;
      window.postMessage(
        { source: 'XVAULT_INTERCEPTOR', type: 'API_FALLBACK', reason: 'NO_ENDPOINT' },
        '*'
      );
      return;
    }

    const headers = { ...lastAuthHeaders, ...(ep.headers || {}) };
    if (!headers['x-csrf-token']) {
      const ct0 = getCsrfTokenFromCookie();
      if (ct0) headers['x-csrf-token'] = ct0;
    }

    if (!headers.authorization || !headers['x-csrf-token']) {
      apiRunner.active = false;
      window.postMessage(
        { source: 'XVAULT_INTERCEPTOR', type: 'API_FALLBACK', reason: 'NO_AUTH' },
        '*'
      );
      return;
    }

    let nextCursor = ep.cursor;
    let emptyPages = 0;

    while (apiRunner.active && apiRunner.runId === myRunId && nextCursor) {
      if (!(await waitWhilePaused(myRunId))) return;

      const reqUrl = buildNextCursorUrl(ep.url, nextCursor);
      if (!reqUrl) {
        apiRunner.active = false;
        window.postMessage(
          { source: 'XVAULT_INTERCEPTOR', type: 'API_FALLBACK', reason: 'BAD_URL' },
          '*'
        );
        return;
      }

      try {
        const res = await originalFetch.call(window, reqUrl, {
          method: 'GET',
          headers,
          credentials: 'include',
          signal: controller.signal
        });

        if (!apiRunner.active || apiRunner.runId !== myRunId) return;

        if (!res.ok) {
          apiRunner.active = false;
          window.postMessage(
            {
              source: 'XVAULT_INTERCEPTOR',
              type: 'API_FALLBACK',
              reason: `HTTP_${res.status}`
            },
            '*'
          );
          return;
        }

        const data = await res.json();
        if (!apiRunner.active || apiRunner.runId !== myRunId) return;

        const items = extractMediaFromJson(data);
        if (items.length > 0) {
          emptyPages = 0;
          window.postMessage(
            {
              source: 'XVAULT_INTERCEPTOR',
              type: 'MEDIA_BATCH',
              endpoint: reqUrl,
              capturedPath: window.location.pathname.toLowerCase(),
              fromApiRunner: true,
              items
            },
            '*'
          );
        } else {
          emptyPages++;
        }

        const newCursor = extractBottomCursor(data);
        if (!newCursor || newCursor === nextCursor || emptyPages >= 4) {
          apiRunner.active = false;
          window.postMessage(
            {
              source: 'XVAULT_INTERCEPTOR',
              type: 'API_SCAN_COMPLETE',
              reason: 'Profil sonuna ulaşıldı ✓'
            },
            '*'
          );
          return;
        }

        nextCursor = newCursor;
        ep.cursor = newCursor;

        if (!(await sleepCancellable(Math.max(550, Number(delayMs) || 950), myRunId))) {
          return;
        }
      } catch (err) {
        if (err?.name === 'AbortError' || !apiRunner.active || apiRunner.runId !== myRunId) {
          return;
        }
        apiRunner.active = false;
        window.postMessage(
          { source: 'XVAULT_INTERCEPTOR', type: 'API_FALLBACK', reason: 'NETWORK_ERROR' },
          '*'
        );
        return;
      }
    }
  }

  function buildTweetLookupUrls(tweetId) {
    const idStr = String(tweetId);
    const urls = [];

    if (capturedTweetResultUrl) {
      try {
        const u = new URL(capturedTweetResultUrl, window.location.origin);
        const vars = JSON.parse(u.searchParams.get('variables') || '{}');
        if ('restId' in vars) vars.restId = idStr;
        else if ('tweetId' in vars) vars.tweetId = idStr;
        else vars.restId = idStr;
        u.searchParams.set('variables', JSON.stringify(vars));
        urls.push(u.toString());
      } catch {
        // ignore
      }
    }

    if (capturedTweetDetailUrl) {
      try {
        const u = new URL(capturedTweetDetailUrl, window.location.origin);
        const vars = JSON.parse(u.searchParams.get('variables') || '{}');
        if ('focalTweetId' in vars) vars.focalTweetId = idStr;
        else if ('restId' in vars) vars.restId = idStr;
        else vars.focalTweetId = idStr;
        delete vars.cursor;
        u.searchParams.set('variables', JSON.stringify(vars));
        urls.push(u.toString());
      } catch {
        // ignore
      }
    }

    // Built-in Relay TweetResultByRestId & TweetDetail fallbacks + REST 1.1 statuses/show
    const relayVars = JSON.stringify({
      restId: idStr,
      withFocalTweet: true,
      __relay_internal__pv__xclientsfeaturesappviewerisloggedinrelayprovider: true,
      __relay_internal__pv__replydownvoteenabledrelayprovider: false,
      __relay_internal__pv__xclientsfeaturestweetcomponentspostctapostctafetchenabledrelayprovider: false,
      __relay_internal__pv__xclientsfeaturestweetcomponentsgrokanalyzepostrelayprovider: true,
      __relay_internal__pv__xclientsfeaturestranslationgroktranslatedpostenabledrelayprovider: true,
      __relay_internal__pv__xclientsfeaturestranslationnoteautotranslationenabledrelayprovider: true,
      __relay_internal__pv__xclientsfeaturestweetliveeventpostcontextliveeventpostcontextenabledrelayprovider: true,
      __relay_internal__pv__xclientsfeaturestweetsportspostcontextenabledrelayprovider: true
    });
    urls.push(`https://api.x.com/graphql/KJx23lgF_dPw0AUrzzMXrg/TweetResultByRestId?variables=${encodeURIComponent(relayVars)}`);
    urls.push(`https://api.x.com/1.1/statuses/show.json?id=${encodeURIComponent(idStr)}&tweet_mode=extended&include_entities=true`);

    return [...new Set(urls)];
  }

  async function resolveTweetMediaOnDemand(tweetId, requestId) {
    const idStr = String(tweetId || '').trim();
    if (!idStr || typeof originalFetch !== 'function') {
      window.postMessage(
        { source: 'XVAULT_INTERCEPTOR', type: 'RESOLVE_TWEET_MEDIA_RESULT', requestId, tweetId: idStr, items: [] },
        '*'
      );
      return;
    }

    const headers = { ...lastAuthHeaders };
    if (!headers['x-csrf-token']) {
      const ct0 = getCsrfTokenFromCookie();
      if (ct0) headers['x-csrf-token'] = ct0;
    }
    if (!headers.authorization) {
      headers.authorization = FALLBACK_WEB_BEARER;
    }
    if (!headers['x-twitter-active-user']) headers['x-twitter-active-user'] = 'yes';
    if (!headers['x-twitter-auth-type'] && headers['x-csrf-token']) {
      headers['x-twitter-auth-type'] = 'OAuth2Session';
    }

    const candidates = buildTweetLookupUrls(idStr);
    let resolvedItems = [];

    for (const candidateUrl of candidates) {
      try {
        const res = await originalFetch.call(window, candidateUrl, {
          method: 'GET',
          headers,
          credentials: 'include'
        });
        if (!res.ok) continue;
        const data = await res.json();
        dispatchExtracted(data, candidateUrl, headers);
        const allExtracted = extractMediaFromJson(data);
        const exact = allExtracted.filter(
          (it) => it.tweetId === idStr || it.sourceTweetId === idStr
        );
        resolvedItems = exact.length > 0 ? exact : allExtracted;
        if (resolvedItems.length > 0) break;
      } catch {
        // try next candidate
      }
    }

    window.postMessage(
      {
        source: 'XVAULT_INTERCEPTOR',
        type: 'RESOLVE_TWEET_MEDIA_RESULT',
        requestId,
        tweetId: idStr,
        items: resolvedItems
      },
      '*'
    );
  }

  // Listen for API scan & on-demand resolve commands from ISOLATED content.js
  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    const msg = event.data;
    if (!msg || msg.source !== 'XVAULT_CONTENT') return;

    if (msg.type === 'CONTENT_READY') {
      for (const batch of recentBatches) {
        window.postMessage(
          {
            source: 'XVAULT_INTERCEPTOR',
            type: 'MEDIA_BATCH',
            ...batch
          },
          '*'
        );
      }
    } else if (msg.type === 'RESOLVE_TWEET_MEDIA') {
      resolveTweetMediaOnDemand(msg.tweetId, msg.requestId);
    } else if (msg.type === 'API_SCAN_START') {
      runApiPagination(msg.payload || {});
    } else if (msg.type === 'API_SCAN_PAUSE') {
      apiRunner.paused = true;
    } else if (msg.type === 'API_SCAN_RESUME') {
      apiRunner.paused = false;
    } else if (msg.type === 'API_SCAN_STOP') {
      apiRunner.active = false;
      apiRunner.paused = false;
      apiRunner.runId++;
      if (apiRunner.abortController) {
        try {
          apiRunner.abortController.abort();
        } catch {
          // ignore
        }
        apiRunner.abortController = null;
      }
    }
  });

  // ============================================================
  // HOOK window.fetch & XMLHttpRequest
  // ============================================================
  if (typeof originalFetch === 'function') {
    window.fetch = async function (...args) {
      let reqUrl = '';
      let reqHeaders = {};
      try {
        if (typeof args[0] === 'string') {
          reqUrl = args[0];
          reqHeaders = extractHeadersObject(args[1]?.headers);
        } else if (args[0] && typeof args[0] === 'object') {
          reqUrl = args[0].url || args[0].href || String(args[0] || '');
          reqHeaders = {
            ...extractHeadersObject(args[0].headers),
            ...extractHeadersObject(args[1]?.headers)
          };
        }
        if (API_PATTERN.test(reqUrl) && !API_IGNORE_PATTERN.test(reqUrl)) {
          captureAuthAndTemplates(reqUrl, reqHeaders);
        }
      } catch {
        // ignore
      }

      const response = await originalFetch.apply(this, args);
      try {
        if (API_PATTERN.test(reqUrl) && !API_IGNORE_PATTERN.test(reqUrl) && response.ok) {
          const cloned = response.clone();
          cloned
            .json()
            .then((data) => dispatchExtracted(data, reqUrl, reqHeaders))
            .catch(() => {});
        }
      } catch {
        // ignore
      }
      return response;
    };
  }

  const origOpen = XMLHttpRequest.prototype.open;
  const origSetHeader = XMLHttpRequest.prototype.setRequestHeader;
  const origSend = XMLHttpRequest.prototype.send;

  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    this.__xvaultUrl = typeof url === 'string' ? url : String(url || '');
    this.__xvaultHeaders = {};
    return origOpen.apply(this, [method, url, ...rest]);
  };

  XMLHttpRequest.prototype.setRequestHeader = function (name, value) {
    try {
      const k = String(name || '').toLowerCase();
      if (AUTH_HEADER_ALLOWLIST.has(k) && this.__xvaultHeaders) {
        this.__xvaultHeaders[k] = String(value);
      }
    } catch {
      // ignore
    }
    return origSetHeader.apply(this, [name, value]);
  };

  XMLHttpRequest.prototype.send = function (...args) {
    if (this.__xvaultUrl && API_PATTERN.test(this.__xvaultUrl) && !API_IGNORE_PATTERN.test(this.__xvaultUrl)) {
      captureAuthAndTemplates(this.__xvaultUrl, this.__xvaultHeaders || {});
      this.addEventListener('load', function () {
        try {
          if (this.status >= 200 && this.status < 300) {
            const text =
              this.responseType === '' || this.responseType === 'text'
                ? this.responseText
                : null;
            if (text && text.trim().startsWith('{')) {
              const data = JSON.parse(text);
              dispatchExtracted(data, this.__xvaultUrl, this.__xvaultHeaders || {});
            } else if (this.responseType === 'json' && this.response) {
              dispatchExtracted(this.response, this.__xvaultUrl, this.__xvaultHeaders || {});
            }
          }
        } catch {
          // ignore
        }
      });
    }
    return origSend.apply(this, args);
  };
})();
