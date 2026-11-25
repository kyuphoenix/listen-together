const api = require('@neteasecloudmusicapienhanced/api');

/**
 * 封装网易云音乐接口交互
 */
class NeteaseService {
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

    try {
      const offset = (page - 1) * limit;
      const res = await api.cloudsearch({
        keywords: keywords.trim(),
        type: 1, // 1 为单曲
        limit,
        offset
      });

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
          fee: song.fee // 0: 免费, 1: VIP, 4: 购买专辑, 8: 非会员可免费听低音质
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
   * @param {number} br 码率，默认 320000 (320kbps)
   */
  async getSongUrl(songId, br = 320000) {
    try {
      const res = await api.song_url({
        id: songId,
        br
      });

      const data = res.body?.data?.[0];
      let url = data?.url || null;

      // 如果直链存在但是是 http 协议，可保留或使用
      if (url) {
        return {
          success: true,
          url,
          br: data.br,
          size: data.size,
          type: data.type || 'mp3'
        };
      }

      // 如果没有返回直链（部分版权限制），尝试外链地址回退
      const fallbackUrl = `https://music.126.net/song/media/outer/url?id=${songId}.mp3`;
      return {
        success: true,
        url: fallbackUrl,
        isFallback: true,
        type: 'mp3'
      };
    } catch (err) {
      console.error(`[NeteaseService] getSongUrl error for id ${songId}:`, err);
      // 降级使用外链
      return {
        success: true,
        url: `https://music.126.net/song/media/outer/url?id=${songId}.mp3`,
        isFallback: true,
        type: 'mp3'
      };
    }
  }
}

module.exports = new NeteaseService();
