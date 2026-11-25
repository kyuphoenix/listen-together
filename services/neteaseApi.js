const api = require('@neteasecloudmusicapienhanced/api');
const configService = require('./configService');

/**
 * 封装网易云音乐接口交互
 */
class NeteaseService {
  getApiConfig() {
    return configService.getRawConfig().api || {};
  }

  /**
   * 搜索单曲
   * @param {string} keywords 搜索关键词
   * @param {number} limit 返回条数
   * @param {number} page 页码（从1开始）
   */
  async searchSongs(keywords, limit = 20, page = 1) {
    if (!keywords || !keywords.trim()) {
      return { success: false, message: '搜索关键词不能为空', songs: [] };
    }

    const apiCfg = this.getApiConfig();

    try {
      const offset = (page - 1) * limit;
      const params = {
        keywords: keywords.trim(),
        type: 1, // 1 为单曲
        limit,
        offset
      };
      if (apiCfg.cookie) {
        params.cookie = apiCfg.cookie;
      }

      const res = await api.cloudsearch(params);

      const songsList = res.body?.result?.songs || [];
      const songs = songsList.map(song => {
        const artists = (song.ar || []).map(a => a.name).join(' / ') || '未知歌手';
        const album = song.al?.name || '未知专辑';
        const cover = song.al?.picUrl || '';
        const duration = Math.round((song.dt || 0) / 1000); // 毫秒转为秒

        return {
          id: song.id,
          name: song.name,
          artists,
          album,
          cover,
          duration,
          fee: song.fee
        };
      });

      return {
        success: true,
        total: res.body?.result?.songCount || songs.length,
        songs
      };
    } catch (err) {
      console.error('[NeteaseService] searchSongs error:', err);
      return {
        success: false,
        message: err.message || '搜索歌曲失败',
        songs: []
      };
    }
  }

  /**
   * 获取歌曲的直链播放地址
   * @param {number|string} songId 歌曲ID
   * @param {number} br 码率，若不提供则使用配置值，默认 320000
   */
  async getSongUrl(songId, br) {
    const apiCfg = this.getApiConfig();
    const targetBr = br || apiCfg.preferBitrate || 320000;

    try {
      // 1. 尝试直接通过官方 song_url 接口获取播放直链
      const params = { id: songId, br: targetBr };
      if (apiCfg.cookie) {
        params.cookie = apiCfg.cookie;
      }

      const res = await api.song_url(params);
      const data = res.body?.data?.[0];
      let url = data?.url || null;

      if (url) {
        return {
          success: true,
          url,
          br: data.br,
          size: data.size,
          type: data.type || 'mp3'
        };
      }

      // 2. 若返回为空且开启了解灰，调用解灰 match 工具匹配高可用直链
      if (apiCfg.enableUnblockMatch !== false) {
        console.log(`[NeteaseService] song_url is null for id ${songId}, trying song_url_match...`);
        try {
          const matchRes = await api.song_url_match({ id: songId });
          const matchedUrl = matchRes.body?.data || matchRes.body?.proxyUrl;
          if (matchedUrl) {
            console.log(`[NeteaseService] song_url_match succeeded for id ${songId}`);
            return {
              success: true,
              url: matchedUrl,
              isMatched: true,
              type: 'mp3'
            };
          }
        } catch (matchErr) {
          console.warn(`[NeteaseService] song_url_match failed for id ${songId}:`, matchErr.message);
        }
      }

      // 3. 兜底回退至网易云官方外链 (music.163.com)
      const fallbackUrl = `http://music.163.com/song/media/outer/url?id=${songId}.mp3`;
      return {
        success: true,
        url: fallbackUrl,
        isFallback: true,
        type: 'mp3'
      };
    } catch (err) {
      console.error(`[NeteaseService] getSongUrl error for id ${songId}:`, err);
      return {
        success: true,
        url: `http://music.163.com/song/media/outer/url?id=${songId}.mp3`,
        isFallback: true,
        type: 'mp3'
      };
    }
  }
}

module.exports = new NeteaseService();
