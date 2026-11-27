const { normalizeUpstreamUrl } = require('./upstreamUrl');
const { audioRecord, albumRecord, lyricRecord, nonnegativeInt, playlistRecord, publicUrl, songRecords } = require('./musicRecords');

// An empty customApiUrl selects the local SDK. A remote server receives only fixed POST routes.
const routes = { cloudsearch: 'cloudsearch', song_url: 'song/url', song_url_match: 'song/url/match',
  lyric: 'lyric', playlist_detail: 'playlist/detail', playlist_track_all: 'playlist/track/all', album: 'album',
  song_detail: 'song/detail' };
let lastTimestamp = 0;

async function call(cfg, operation, params) {
  const payload = { ...params };
  if (operation !== 'song_url_match' && cfg.cookie) payload.cookie = cfg.cookie;
  const base = normalizeUpstreamUrl(cfg.customApiUrl || '');
  let body;
  if (!base) {
    const sdk = require('@neteasecloudmusicapienhanced/api');
    body = (await sdk[operation](payload)).body;
  } else {
    const url = new URL(routes[operation], base.replace(/\/?$/, '/'));
    // The upstream caches by URL, not by POST body. A concurrent request might carry a different cookie.
    lastTimestamp = Math.max(Date.now(), lastTimestamp + 1);
    url.searchParams.set('timestamp', String(lastTimestamp));
    const response = await fetch(url, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload), redirect: 'error', signal: AbortSignal.timeout(12000)
    });
    if (!response.ok) throw new Error('上游请求失败');
    body = await response.json();
  }
  if (!body || (body.code !== undefined && Number(body.code) !== 200)) throw new Error('上游业务请求失败');
  return body;
}

async function search(cfg, keywords, limit, offset) {
  const body = await call(cfg, 'cloudsearch', { keywords, type: 1, limit, offset });
  const songs = songRecords(body.result?.songs || [], cfg.chkszApiKey);
  return { songs, total: nonnegativeInt(body.result?.songCount) ?? songs.length };
}

async function lyrics(cfg, id) {
  return { lyrics: lyricRecord(await call(cfg, 'lyric', { id }), cfg.chkszApiKey) };
}

async function playlist(cfg, id) {
  const body = await call(cfg, 'playlist_detail', { id });
  return { playlist: playlistRecord(body.playlist, cfg.chkszApiKey) };
}

// 歌单详情只带一部分曲目；导入时用 track/all 分页补全剩余曲目。
async function playlistTracks(cfg, id, trackCount) {
  const pageSize = 500;
  const tracks = [];
  for (let offset = 0; offset < trackCount; offset += pageSize) {
    const body = await call(cfg, 'playlist_track_all', { id, limit: pageSize, offset });
    const page = songRecords(body.songs, cfg.chkszApiKey);
    tracks.push(...page);
    if (page.length < pageSize) break;
  }
  return tracks;
}

async function album(cfg, id) {
  return { album: albumRecord((await call(cfg, 'album', { id })).album, cfg.chkszApiKey) };
}

async function songDetail(cfg, id) {
  const song = songRecords((await call(cfg, 'song_detail', { ids: id })).songs, cfg.chkszApiKey)[0];
  if (!song) throw new Error('Invalid song');
  return { song };
}

async function songUrl(cfg, id, br) {
  // Keep the historical Enhanced-only fallbacks. No CHKSZ request, key or URL is involved.
  let body;
  const level = br > 999000 ? 'hires' : (br <= 128000 ? 'standard' : br <= 320000 ? 'exhigh' : 'lossless');
  try {
    body = await call(cfg, 'song_url', { id, br, level });
    if (!body?.data?.[0]?.url && !cfg.customApiUrl && br > 999000) {
      try {
        const v1Res = await sdk.song_url_v1({ id, level, cookie: cfg.cookie });
        if (v1Res?.body?.data?.[0]?.url) body = v1Res.body;
      } catch { /* ignore */ }
    }
  } catch { /* public outer link below */ }
  const data = body?.data?.[0];
  if (data?.url) return audioRecord(data, cfg.chkszApiKey);
  if (body && cfg.enableUnblockMatch !== false) {
    let match;
    try { match = await call(cfg, 'song_url_match', { id }); } catch { /* public outer link below */ }
    const matchedUrl = match?.data || match?.proxyUrl;
    if (typeof matchedUrl === 'string' && matchedUrl) {
      return { ...audioRecord({ url: matchedUrl }, cfg.chkszApiKey), isMatched: true };
    }
  }
  const url = publicUrl(`http://music.163.com/song/media/outer/url?id=${id}.mp3`, cfg.chkszApiKey);
  if (!url) throw new Error('Invalid public URL');
  return { url, isFallback: true, type: 'mp3' };
}

module.exports = { search, lyrics, playlist, playlistTracks, album, songDetail, songUrl };
