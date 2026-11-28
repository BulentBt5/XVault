/**
 * XVault — Twitter/X GraphQL Response Parser
 * Recursively traverses X's GraphQL JSON responses (UserMedia, UserTweets,
 * TweetDetail, HomeTimeline, Likes, Bookmarks, SearchTimeline, etc.) and
 * extracts normalized high-resolution media items.
 */

export function extractMediaFromGraphQL(json) {
  const results = [];
  const seenKeys = new Set();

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
        // Convert /media/XXX.jpg to ?format=jpg&name=orig or set name=orig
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

  function extractFromTweetResult(tweetObj) {
    if (!tweetObj || typeof tweetObj !== 'object') return;

    // Unwrap TweetWithVisibilityResults
    const tweet = tweetObj.tweet ? tweetObj.tweet : tweetObj;
    const legacy = tweet.legacy;
    if (!legacy || typeof legacy !== 'object') return;

    // Handle Retweets: recurse into retweeted_status_result
    const rtResult = legacy.retweeted_status_result?.result;
    if (rtResult) {
      extractFromTweetResult(rtResult);
    }

    // Handle Quoted Tweets: recurse into quoted_status_result
    const qtResult = tweet.quoted_status_result?.result;
    if (qtResult) {
      extractFromTweetResult(qtResult);
    }

    const tweetId = tweet.rest_id || legacy.id_str;
    if (!tweetId) return;

    // Extract author info (supports both legacy user_results shapes)
    const userResult = tweet.core?.user_results?.result;
    const userLegacy = userResult?.legacy || {};
    const userCore = userResult?.core || {};
    const username = (userCore.screen_name || userLegacy.screen_name || '').trim();
    const displayName = (userCore.name || userLegacy.name || username || 'unknown').trim();

    const mediaList =
      legacy.extended_entities?.media ||
      legacy.entities?.media ||
      [];

    if (!Array.isArray(mediaList) || mediaList.length === 0) return;

    const tweetDate = legacy.created_at || null;
    const tweetText = legacy.full_text || '';

    mediaList.forEach((media, idx) => {
      if (!media || typeof media !== 'object') return;
      const mediaType = media.type || 'photo'; // 'photo' | 'video' | 'animated_gif'
      const mediaId = media.id_str || `${tweetId}_${idx}`;
      const mediaKey = `${tweetId}_${mediaId}`;
      if (seenKeys.has(mediaKey)) return;

      let downloadUrl = null;
      const thumbnailUrl = media.media_url_https || media.media_url || '';

      if (mediaType === 'video' || mediaType === 'animated_gif') {
        downloadUrl = pickBestVideoUrl(media.video_info);
      } else {
        downloadUrl = toHighResPhotoUrl(thumbnailUrl);
      }

      if (!downloadUrl) return;

      seenKeys.add(mediaKey);
      results.push({
        mediaKey,
        tweetId: String(tweetId),
        mediaId: String(mediaId),
        mediaIndex: idx,
        username: (username || 'unknown').toLowerCase(),
        displayName: displayName || username || 'unknown',
        mediaType,
        url: downloadUrl,
        thumbnailUrl,
        tweetDate,
        tweetText: tweetText.slice(0, 160),
        durationMs: media.video_info?.duration_millis || null,
        width: media.original_info?.width || null,
        height: media.original_info?.height || null
      });
    });
  }

  // Recursive AST walk with visited guard
  const visited = new WeakSet();
  function walk(node) {
    if (!node || typeof node !== 'object') return;
    if (visited.has(node)) return;
    visited.add(node);

    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i++) {
        walk(node[i]);
      }
      return;
    }

    // Check if node looks like a tweet result
    if (
      (node.__typename === 'Tweet' || node.__typename === 'TweetWithVisibilityResults') ||
      (node.rest_id && node.legacy && (node.legacy.extended_entities || node.legacy.entities))
    ) {
      extractFromTweetResult(node);
    }

    const keys = Object.keys(node);
    for (let i = 0; i < keys.length; i++) {
      const val = node[keys[i]];
      if (val && typeof val === 'object') {
        walk(val);
      }
    }
  }

  walk(json);
  return results;
}

/**
 * Extract the bottom pagination cursor from an X GraphQL timeline response.
 */
export function extractBottomCursorFromGraphQL(json) {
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
