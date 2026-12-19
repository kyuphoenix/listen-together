const { normalizeUpstreamUrl } = require('./upstreamUrl');
const { audioRecord, albumRecord, albumListRecords, artistListRecords, lyricRecord, nonnegativeInt, playlistRecord, publicUrl, songRecords } = require('./musicRecords');

// An empty customApiUrl selects the local SDK. A remote server receives only fixed POST routes.
const routes = { cloudsearch: 'cloudsearch', song_url: 'song/url', song_url_v1: 'song/url/v1', song_url_match: 'song/url/match',
  lyric: 'lyric', playlist_detail: 'playlist/detail', playlist_track_all: 'playlist/track/all', album: 'album',
  song_detail: 'song/detail', artist_top_song: 'artist/top/song', login_status: 'login/status' };
let lastTimestamp = 0;
let configInitialized = false;

async function ensureSdkConfig() {
  if (configInitialized) return;
  try {
    const generateConfig = require('@neteasecloudmusicapienhanced/api/generateConfig');
    await generateConfig();
    configInitialized = true;
  } catch (_) {
    // 允许离线或无外网环境下平滑跳过初始化
  }
}

async function call(cfg, operation, params) {
  const payload = { ...params };
  if (operation !== 'song_url_match' && cfg.cookie) payload.cookie = cfg.cookie;
  const base = normalizeUpstreamUrl(cfg.customApiUrl || '');
  let body;
  if (!base) {
    await ensureSdkConfig();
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
    if (!response.ok) {
      const err = new Error('上游请求失败');
      err.statusCode = response.status;
      throw err;
    }
    body = await response.json();
  }
  if (!body || (body.code !== undefined && Number(body.code) !== 200)) {
    const err = new Error('上游业务请求失败');
    if (body?.code !== undefined) err.bizCode = Number(body.code);
    throw err;
  }
  return body;
}

async function loginStatus(cfg) {
  const body = await call(cfg, 'login_status', {});
  const data = body?.data || body;
  const bizCode = data?.code !== undefined ? Number(data.code) : 200;
  const account = data?.account;
  const profile = data?.profile;
  if (bizCode !== 200 || !account || !profile || account.anonimousUser) {
    const err = new Error('Cookie 无效或已过期，未检测到有效登录账号');
    err.bizCode = bizCode !== 200 ? bizCode : 301;
    throw err;
  }
  return {
    accountId: String(account.id ?? profile.userId ?? ''),
    nickname: String(profile.nickname || account.userName || '网易云用户'),
    avatarUrl: publicUrl(profile.avatarUrl || '', cfg.chkszApiKey) || '',
    vipType: Number(profile.vipType ?? account.vipType ?? 0),
    signature: String(profile.signature || '')
  };
}

async function search(cfg, keywords, limit, offset, type = 'song') {
  const typeMap = { song: 1, album: 10, artist: 100 };
  const targetType = typeMap[type] || 1;
  const body = await call(cfg, 'cloudsearch', { keywords, type: targetType, limit, offset });
  if (targetType === 10) {
    const albums = albumListRecords(body.result?.albums || [], cfg.chkszApiKey);
    return { type: 'album', albums, total: nonnegativeInt(body.result?.albumCount) ?? albums.length };
  }
  if (targetType === 100) {
    const artists = artistListRecords(body.result?.artists || [], cfg.chkszApiKey);
    return { type: 'artist', artists, total: nonnegativeInt(body.result?.artistCount) ?? artists.length };
  }
  const songs = songRecords(body.result?.songs || [], cfg.chkszApiKey);
  return { type: 'song', songs, total: nonnegativeInt(body.result?.songCount) ?? songs.length };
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
  const body = await call(cfg, 'album', { id });
  return { album: albumRecord(body, cfg.chkszApiKey) };
}

async function songDetail(cfg, id) {
  const song = songRecords((await call(cfg, 'song_detail', { ids: id })).songs, cfg.chkszApiKey)[0];
  if (!song) throw new Error('Invalid song');
  return { song };
}

async function songUrl(cfg, id, br) {
  // Keep the historical Enhanced-only fallbacks. No CHKSZ request, key or URL is involved.
  let body;
  const level = typeof br === 'string' && ['standard', 'exhigh', 'lossless', 'hires'].includes(br.toLowerCase())
    ? br.toLowerCase()
    : (br > 999000 ? 'hires' : (br <= 128000 ? 'standard' : br <= 320000 ? 'exhigh' : 'lossless'));
  
  let lastErr = null;
  // 所有音质等级统一使用现代专属 song_url_v1 接口（支持 standard, exhigh, lossless, hires 等）
  try {
    body = await call(cfg, 'song_url_v1', { id, level });
  } catch (err) {
    lastErr = err;
    // 仅当 v1 请求发生异常时（如老旧自建镜像缺少 v1 路由），降级尝试经典 song_url
    try {
      body = await call(cfg, 'song_url', { id, br, level });
    } catch (fallbackErr) {
      lastErr = fallbackErr || lastErr;
    }
  }

  const data = body?.data?.[0];
  if (data?.url) return audioRecord(data, cfg.chkszApiKey);
  if (data?.code === 301 || data?.code === 401 || lastErr?.bizCode === 301 || lastErr?.statusCode === 401) {
    const authErr = new Error('Cookie 登录态已失效或过期');
    authErr.bizCode = data?.code || lastErr?.bizCode || 301;
    authErr.statusCode = lastErr?.statusCode;
    throw authErr;
  }
  if (body && cfg.enableUnblockMatch !== false && !cfg.skipUnblockMatch) {
    let match;
    try { match = await call(cfg, 'song_url_match', { id }); } catch { /* ignore */ }
    const matchedUrl = match?.data || match?.proxyUrl;
    if (typeof matchedUrl === 'string' && matchedUrl && !matchedUrl.includes('outer/url') && !matchedUrl.includes('/404')) {
      return { ...audioRecord({ url: matchedUrl }, cfg.chkszApiKey), isMatched: true };
    }
  }
  const failErr = new Error('当前歌曲暂无可用播放源或需要VIP/无版权');
  if (lastErr?.bizCode !== undefined) failErr.bizCode = lastErr.bizCode;
  if (lastErr?.statusCode !== undefined) failErr.statusCode = lastErr.statusCode;
  if (data?.code !== undefined) failErr.dataCode = Number(data.code);
  throw failErr;
}

async function artistTopSongs(cfg, id) {
  const body = await call(cfg, 'artist_top_song', { id });
  const songs = songRecords(body.songs || [], cfg.chkszApiKey);
  return { songs };
}

module.exports = { search, lyrics, playlist, playlistTracks, album, songDetail, songUrl, artistTopSongs, loginStatus };
