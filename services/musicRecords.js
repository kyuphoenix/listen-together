// Only project these public fields; never forward a provider response or request URL verbatim.
const { CHKSZ_BASE_URL } = require('./musicProviderConstants');
const apiHost = new URL(CHKSZ_BASE_URL).hostname;
const lyricFields = ['lrc', 'tlyric', 'romalrc', 'yrc', 'ytlrc', 'yromalrc', 'klyric'];

function validId(id) {
  if (typeof id === 'number') return Number.isSafeInteger(id) && id > 0;
  return typeof id === 'string' && /^[1-9]\d*$/.test(id) && Number.isSafeInteger(Number(id));
}

// Check metadata as well as URL fields: some providers return request URLs as text.
function publicText(value, key) {
  if (typeof value !== 'string') return '';
  let decoded = value;
  for (let i = 0; i < 4; i++) {
    if ((key && decoded.includes(key)) || decoded.toLowerCase().includes(apiHost) || /[?&]apikey=/i.test(decoded)) return '';
    const next = decoded.replace(/%([a-f\d]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
    if (next === decoded) return value;
    decoded = next;
  }
  return ''; // don't pass through opaque, repeatedly encoded URLs
}

function publicUrl(value, key) {
  if (!publicText(value, key)) return '';
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
        url.hostname.toLowerCase().replace(/\.$/, '') === apiHost || !publicText(url.href, key)) return '';
    // 强制将网易云图床图片升级为 HTTPS，避免前端在 HTTPS/Cloudflare Tunnel 下报混合内容不安全警告
    if (url.protocol === 'http:' && (url.hostname.endsWith('music.126.net') || url.hostname.endsWith('163.com'))) {
      url.protocol = 'https:';
    }
    return url.href;
  } catch { return ''; }
}

function nonnegativeInt(value) {
  if (typeof value !== 'number' && !(typeof value === 'string' && /^\d+$/.test(value))) return undefined;
  const n = Number(value);
  return Number.isSafeInteger(n) && n >= 0 ? n : undefined;
}

function seconds(ms) {
  return Math.round((nonnegativeInt(ms) || 0) / 1000);
}

function songRecords(list, key) {
  if (!Array.isArray(list)) throw new Error('Invalid track list');
  return list.filter(song => validId(song?.id)).map(song => ({
    id: song.id,
    name: publicText(song.name, key),
    artists: (Array.isArray(song.ar) ? song.ar.map(a => publicText(a?.name, key)).filter(Boolean).join(' / ') : publicText(song.artists, key)) || '未知歌手',
    album: publicText(song.al?.name ?? song.album, key) || '未知专辑',
    cover: publicUrl(song.al?.picUrl ?? song.picUrl, key),
    duration: seconds(song.dt),
    fee: nonnegativeInt(song.fee)
  }));
}

function playlistRecord(data, key) {
  if (!validId(data?.id) || typeof data.name !== 'string') throw new Error('Invalid playlist');
  const tracks = songRecords(data.tracks, key);
  return {
    id: data.id, name: publicText(data.name, key), cover: publicUrl(data.coverImgUrl, key),
    trackCount: nonnegativeInt(data.trackCount) ?? tracks.length,
    creator: publicText(data.creator?.nickname, key), tracks
  };
}

function albumRecord(data, key) {
  const albumData = (data?.album && typeof data.album === 'object') ? data.album : data;
  if (!validId(albumData?.id) || typeof albumData.name !== 'string') throw new Error('Invalid album');
  const songList = (Array.isArray(data?.songs) && data.songs.length > 0)
    ? data.songs
    : (Array.isArray(albumData?.songs) ? albumData.songs : []);
  const tracks = songRecords(songList, key);
  const artistName = albumData.artist?.name || (Array.isArray(albumData.artists) ? albumData.artists.map(a => a?.name).filter(Boolean).join(' / ') : '');
  return {
    id: albumData.id,
    name: publicText(albumData.name, key),
    cover: publicUrl(albumData.picUrl, key),
    artist: publicText(artistName, key) || '未知歌手',
    trackCount: nonnegativeInt(albumData.size) ?? tracks.length,
    tracks
  };
}

function lyricRecord(data, key) {
  const lyrics = Object.fromEntries(lyricFields.map(field => {
    const raw = data?.[field];
    return [field, publicText(raw?.lyric ?? raw, key)];
  }));
  if (!Object.values(lyrics).some(text => text.trim())) throw new Error('No lyrics');
  return lyrics;
}

function audioRecord(data, key) {
  const url = publicUrl(data?.url, key);
  if (!url) throw new Error('Invalid media URL');
  const duration = seconds(data.time ?? data.dt);
  const type = typeof data.type === 'string' && /^[a-z0-9]{1,8}$/i.test(data.type) ? publicText(data.type, key) : '';
  return {
    url, br: nonnegativeInt(data.br), size: nonnegativeInt(data.size),
    type: type || (['lossless', 'hires', 'jymaster', 'sky', 'jyeffect'].includes(data.level) || Number(data.br) >= 999000 ? 'flac' : 'mp3'),
    ...(duration ? { duration } : {})
  };
}

function albumListRecords(list, key) {
  if (!Array.isArray(list)) return [];
  return list.filter(item => validId(item?.id)).map(item => ({
    id: item.id,
    name: publicText(item.name, key) || '未知专辑',
    artist: publicText(item.artist?.name || (Array.isArray(item.artists) ? item.artists.map(a => a?.name).filter(Boolean).join(' / ') : ''), key) || '未知歌手',
    cover: publicUrl(item.picUrl || item.blurPicUrl, key),
    size: nonnegativeInt(item.size) ?? 0,
    publishTime: item.publishTime ? new Date(item.publishTime).toLocaleDateString() : ''
  }));
}

function artistListRecords(list, key) {
  if (!Array.isArray(list)) return [];
  return list.filter(item => validId(item?.id)).map(item => ({
    id: item.id,
    name: publicText(item.name, key) || '未知歌手',
    avatar: publicUrl(item.picUrl || item.img1v1Url, key),
    alias: Array.isArray(item.alias) ? item.alias.map(a => publicText(a, key)).filter(Boolean).join(' / ') : '',
    albumSize: nonnegativeInt(item.albumSize) ?? 0,
    musicSize: nonnegativeInt(item.musicSize) ?? 0
  }));
}

module.exports = { validId, publicUrl, nonnegativeInt, songRecords, playlistRecord, albumRecord, albumListRecords, artistListRecords, lyricRecord, audioRecord };
