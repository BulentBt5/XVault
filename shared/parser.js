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

  function extractFromTweetResult(tweetObj, parentRestId = null) {
    if (!tweetObj || typeof tweetObj !== 'object') return;

    // Unwrap TweetWithVisibilityResults
    const tweet = tweetObj.tweet ? tweetObj.tweet : tweetObj;
    const legacy = tweet.legacy && typeof tweet.legacy === 'object' ? tweet.legacy : {};

    // Handle Retweets: recurse into retweeted_status_result(s)
    const rtResult =
      legacy.retweeted_status_result?.result ||
      tweet.retweeted_status_results?.result ||
      tweet.retweeted_status_result?.result;
    if (rtResult) {
      extractFromTweetResult(rtResult);
    }

    // Handle Quoted Tweets: recurse into quoted_status_result(s)
    const qtResult = tweet.quoted_status_result?.result || tweet.quoted_status_results?.result;
    if (qtResult) {
      extractFromTweetResult(qtResult);
    }

    if (tweet.retweeted_status) extractFromTweetResult(tweet.retweeted_status);
    if (tweet.quoted_status) extractFromTweetResult(tweet.quoted_status);

    const tweetId =
      tweet.rest_id ||
      legacy.id_str ||
      tweet.id_str ||
      parentRestId ||
      decodeRelayRestId(tweet.id);
    if (!tweetId) return;

    // Extract author info (supports Relay core, REST v1.1, and legacy user_results shapes)
    const userResult = tweet.core?.user_results?.result;
    const userLegacy = userResult?.legacy || tweet.user || {};
    const userCore = userResult?.core || {};
    const username = (userCore.screen_name || userLegacy.screen_name || '').trim();
    const displayName = (userCore.name || userLegacy.name || username || 'unknown').trim();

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

    if (node.tweet_results && typeof node.tweet_results === 'object' && node.tweet_results.result) {
      extractFromTweetResult(
        node.tweet_results.result,
        node.tweet_results.rest_id || decodeRelayRestId(node.tweet_results.id)
      );
    }

    // Check if node looks like a tweet result (2026 Relay schema, REST v1.1, and legacy GraphQL)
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
