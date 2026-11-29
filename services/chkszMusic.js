const { CHKSZ_BASE_URL } = require('./musicProviderConstants');
const { audioRecord, lyricRecord, nonnegativeInt, playlistRecord, songRecords } = require('./musicRecords');

const messages = {
  401: 'Chksz API Key 缺失或无效，请检查配置',
  402: 'Chksz 调用额度已用尽',
  403: 'Chksz 拒绝访问，请检查账户权限',
  429: 'Chksz 请求过于频繁，请稍后再试'
};

// Only exceptions constructed here carry user-facing text. Fetch/JSON/parser
// exceptions may include the authenticated request URL and must not escape.
class ChkszError extends Error {
  constructor(status) { super(messages[status] || 'Chksz 音乐服务请求失败，请稍后再试'); }
}

async function get(key, path, params) {
  if (!key) throw new ChkszError(401);
  const url = new URL(path, CHKSZ_BASE_URL);
  url.search = new URLSearchParams({ ...params, apikey: key });
  const response = await fetch(url, {
    method: 'GET', redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(12000)
  });
  if (!response.ok || response.redirected) throw new ChkszError(response.status);
  const body = await response.json();
  // Only the documented playlist response omits the business code.
  if (body?.code === undefined && path === '/api/163_playlist') return body?.data;
  if (Number(body?.code) !== 200) throw new ChkszError(Number(body?.code));
  return body.data;
}

async function search({ chkszApiKey: key }, keywords, limit, offset) {
  const songs = songRecords(await get(key, '/api/163_search', { keyword: keywords, limit, offset }), key);
  // This endpoint returns a page of songs, not a catalogue-wide count.
  return { songs, total: songs.length };
}

async function lyrics({ chkszApiKey: key }, id) {
  return { lyrics: lyricRecord(await get(key, '/api/163_lyric', { id }), key) };
}

async function playlist({ chkszApiKey: key }, id) {
  return { playlist: playlistRecord(await get(key, '/api/163_playlist', { id }), key) };
}

const LEVEL_TO_BR = { standard: 128000, exhigh: 320000, lossless: 999000, hires: 1999000 };
async function songUrl({ chkszApiKey: key }, id, br) {
  let level = typeof br === 'string' && LEVEL_TO_BR[br.toLowerCase()] ? br.toLowerCase() : null;
  const bitrate = nonnegativeInt(br) || (level ? LEVEL_TO_BR[level] : null);
  if (!bitrate && !level) throw new Error('Invalid bitrate');
  if (!level) level = bitrate > 999000 ? 'hires' : (bitrate <= 128000 ? 'standard' : bitrate <= 320000 ? 'exhigh' : 'lossless');
  return audioRecord(await get(key, '/api/163_music', { id, level, type: 'json' }), key);
}

module.exports = { search, lyrics, playlist, songUrl, ChkszError };
