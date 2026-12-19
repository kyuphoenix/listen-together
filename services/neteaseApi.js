const configService = require('./configService');
const songStore = require('./songStore');
const enhanced = require('./enhancedMusic');
const chksz = require('./chkszMusic');
const { validId } = require('./musicRecords');

function provider(name = 'enhanced') {
  if (name === 'enhanced') return enhanced;
  if (name === 'chksz') return chksz;
  throw new Error('Invalid provider');
}

function failure(error, message) {
  // Never stringify an upstream exception. It can include the key, cookie or request body.
  return { success: false, message: error instanceof chksz.ChkszError ? error.message : message };
}

const QUALITY_LEVELS = { standard: 128000, exhigh: 320000, lossless: 999000, hires: 1999000 };
function normalizeBitrateAndLevel(val, defaultBr = 320000) {
  if (typeof val === 'string') {
    const s = val.trim().toLowerCase();
    if (QUALITY_LEVELS[s]) return { level: s, bitrate: QUALITY_LEVELS[s] };
    const n = parseInt(s, 10);
    if (!isNaN(n) && n > 0) return { level: n > 999000 ? 'hires' : (n > 320000 ? 'lossless' : (n > 128000 ? 'exhigh' : 'standard')), bitrate: n };
  }
  if (typeof val === 'number' && val > 0) {
    return { level: val > 999000 ? 'hires' : (val > 320000 ? 'lossless' : (val > 128000 ? 'exhigh' : 'standard')), bitrate: val };
  }
  return { level: 'exhigh', bitrate: defaultBr };
}

class NeteaseService {
  getApiConfig() { return configService.getRawConfig().api || {}; }

  async search(keywords, limit = 20, page = 1, type = 'song') {
    if (typeof keywords !== 'string' || !keywords.trim()) {
      return { success: false, message: '搜索关键词不能为空', songs: [] };
    }
    if (!validId(limit) || !validId(page) || !Number.isSafeInteger((page - 1) * limit)) {
      return { success: false, message: '搜索分页参数无效', songs: [] };
    }
    const cleanType = ['song', 'album', 'artist'].includes(type) ? type : 'song';
    const cfg = this.getApiConfig();
    if (cfg.searchProvider === 'chksz' && cleanType !== 'song') {
      return { success: false, message: '当前搜索服务为 Chksz，不支持搜索专辑或歌手', songs: [], albums: [], artists: [] };
    }
    try {
      const activeProvider = provider(cfg.searchProvider);
      const result = await activeProvider.search(cfg, keywords.trim(), Number(limit), (page - 1) * limit, cleanType);
      if (Array.isArray(result.songs)) {
        songStore.upsertMany(result.songs);
      }
      return { success: true, ...result };
    } catch (error) {
      return { ...failure(error, '搜索失败，请检查音乐服务配置或稍后重试'), songs: [] };
    }
  }

  async searchSongs(keywords, limit = 20, page = 1) {
    return this.search(keywords, limit, page, 'song');
  }

  async getArtistTopSongs(id) {
    if (!validId(id)) return { success: false, message: '歌手 ID 无效' };
    try {
      const cfg = this.getApiConfig();
      const result = await enhanced.artistTopSongs(cfg, id);
      songStore.upsertMany(result.songs);
      return { success: true, ...result };
    } catch (error) {
      return failure(error, '获取歌手热门歌曲失败，请检查音乐服务配置或稍后重试');
    }
  }

  // 校验用户贡献的网易云 Cookie 并解析账号信息卡片（仅使用 EnhancedAPI login_status，不返回敏感原文给其他用户）
  async verifyCookieAccount(rawCookie) {
    try {
      const normalized = configService.normalizeCookie(rawCookie);
      if (!normalized) {
        return { success: false, message: '请输入有效的网易云 Cookie' };
      }
      const cfg = { ...this.getApiConfig(), cookie: normalized };
      const account = await enhanced.loginStatus(cfg);
      return { success: true, cookie: normalized, account };
    } catch (error) {
      const isConfigErr = error?.name === 'ConfigValidationError';
      return {
        success: false,
        bizCode: error?.bizCode,
        message: isConfigErr ? error.message : (error?.bizCode === 301 || error?.bizCode === 401
          ? 'Cookie 无效或已过期，请重新登录网易云音乐后复制'
          : 'Cookie 验证失败，请检查网络或上游 API 配置')
      };
    }
  }

  // 乐观缓存：命中就直接下发，不校验时效；force 跳过快取，用于直链失效后的重新解析。
  async getSongUrl(songId, br, options = {}) {
    if (!validId(songId)) return { success: false, message: '歌曲 ID 无效' };
    try {
      const baseCfg = this.getApiConfig();
      const cfg = options.cookieOverride
        ? { ...baseCfg, cookie: options.cookieOverride, ...(options.skipUnblockMatch ? { skipUnblockMatch: true } : {}) }
        : baseCfg;
      const { level, bitrate } = normalizeBitrateAndLevel(br ?? cfg.preferLevel ?? cfg.preferBitrate ?? 320000);
      if (!options.force && !options.skipCache) {
        const cached = songStore.getAudio(songId, bitrate);
        if (cached?.url) return { success: true, ...cached, cached: true };
      }
      const result = await provider(cfg.downloadProvider).songUrl(cfg, songId, bitrate);
      if (result?.url && !options.skipCache) songStore.putAudio(songId, bitrate, result);
      return { success: true, ...result };
    } catch (error) {
      return {
        ...failure(error, '获取播放地址失败，请检查音乐服务配置或稍后重试'),
        ...(error?.bizCode !== undefined ? { bizCode: error.bizCode } : {}),
        ...(error?.statusCode !== undefined ? { statusCode: error.statusCode } : {})
      };
    }
  }

  async getLyrics(id) {
    if (!validId(id)) return { success: false, message: '歌曲 ID 无效' };
    try {
      const cfg = this.getApiConfig();
      return { success: true, ...await provider(cfg.searchProvider).lyrics(cfg, id) };
    } catch (error) { return failure(error, '获取歌词失败，请检查音乐服务配置或稍后重试'); }
  }

  async getPlaylist(id) {
    if (!validId(id)) return { success: false, message: '歌单 ID 无效' };
    try {
      const cfg = this.getApiConfig();
      return { success: true, ...await provider(cfg.searchProvider).playlist(cfg, id) };
    } catch (error) { return failure(error, '获取歌单失败，请检查音乐服务配置或稍后重试'); }
  }

  // 导入预览：返回歌单/专辑/单曲的封面、标题和曲目，供前端勾选后批量入队。
  async getImportSource(kind, id) {
    if (!['playlist', 'album', 'song'].includes(kind)) return { success: false, message: '请选择导入方式' };
    if (!validId(id)) return { success: false, message: kind === 'album' ? '专辑 ID 无效' : kind === 'song' ? '歌曲 ID 无效' : '歌单 ID 无效' };
    try {
      const cfg = this.getApiConfig();
      const source = provider(cfg.searchProvider);
      // Chksz 只提供搜索/歌词/歌单/直链；专辑与单曲详情固定由 EnhancedAPI 解析。
      const detail = typeof source.album === 'function' ? source : enhanced;
      if (kind === 'song') {
        const { song } = await detail.songDetail(cfg, id);
        songStore.upsert(song);
        return { success: true, kind, ...song, trackCount: 1, tracks: [song] };
      }
      if (kind === 'album') {
        const { album } = await detail.album(cfg, id);
        songStore.upsertMany(album.tracks);
        return { success: true, kind, ...album };
      }
      const { playlist } = await source.playlist(cfg, id);
      if (playlist.tracks.length >= playlist.trackCount || typeof source.playlistTracks !== 'function') {
        songStore.upsertMany(playlist.tracks);
        return { success: true, kind, ...playlist };
      }
      const tracks = await source.playlistTracks(cfg, id, playlist.trackCount);
      const merged = tracks.length ? tracks : playlist.tracks;
      songStore.upsertMany(merged);
      return { success: true, kind, ...playlist, tracks: merged };
    } catch (error) {
      const labels = { song: '歌曲解析失败', album: '专辑解析失败', playlist: '歌单解析失败' };
      return failure(error, `${labels[kind]}，请检查音乐服务配置或稍后重试`);
    }
  }
}

module.exports = new NeteaseService();
