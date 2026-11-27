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

class NeteaseService {
  getApiConfig() { return configService.getRawConfig().api || {}; }

  async searchSongs(keywords, limit = 20, page = 1) {
    if (typeof keywords !== 'string' || !keywords.trim()) {
      return { success: false, message: '搜索关键词不能为空', songs: [] };
    }
    if (!validId(limit) || !validId(page) || !Number.isSafeInteger((page - 1) * limit)) {
      return { success: false, message: '搜索分页参数无效', songs: [] };
    }
    try {
      const cfg = this.getApiConfig();
      const result = await provider(cfg.searchProvider).search(cfg, keywords.trim(), Number(limit), (page - 1) * limit);
      // 搜索结果顺带写入全局歌曲缓存，后续房间按 ID 就能取到名称与封面。
      songStore.upsertMany(result.songs);
      return { success: true, ...result };
    } catch (error) {
      return { ...failure(error, '搜索失败，请检查音乐服务配置或稍后重试'), songs: [] };
    }
  }

  // 乐观缓存：命中就直接下发，不校验时效；force 跳过快取，用于直链失效后的重新解析。
  async getSongUrl(songId, br, options = {}) {
    if (!validId(songId)) return { success: false, message: '歌曲 ID 无效' };
    try {
      const cfg = this.getApiConfig();
      const bitrate = br ?? cfg.preferBitrate ?? 320000;
      if (!options.force) {
        const cached = songStore.getAudio(songId, bitrate);
        if (cached?.url) return { success: true, ...cached, cached: true };
      }
      const result = await provider(cfg.downloadProvider).songUrl(cfg, songId, bitrate);
      if (result?.url) songStore.putAudio(songId, bitrate, result);
      return { success: true, ...result };
    } catch (error) { return failure(error, '获取播放地址失败，请检查音乐服务配置或稍后重试'); }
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
