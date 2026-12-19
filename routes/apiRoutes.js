const express = require('express');
const crypto = require('crypto');
const http = require('http');
const https = require('https');
const router = express.Router();
const neteaseService = require('../services/neteaseApi');
const roomManager = require('../services/roomManager');
const songStore = require('../services/songStore');
const guests = require('../services/guestService');
const { parseImportInput, ImportInputError } = require('../services/musicLink');

// 短期暂存待用户确认贡献的 Cookie 验证令牌（严格绑定 roomId 与 userId，5 分钟过期，不对外暴露原文）
const pendingCookieVerifications = new Map();
const COOKIE_VERIFY_TTL_MS = 5 * 60 * 1000;

function prunePendingCookies() {
  const now = Date.now();
  for (const [token, item] of pendingCookieVerifications.entries()) {
    if (!item || item.expiresAt <= now) pendingCookieVerifications.delete(token);
  }
}

// 公开房间列表
router.get('/rooms', (req, res) => {
  res.json({ success: true, rooms: roomManager.listRooms() });
});

// 随机获取公开且无密码的房间（优先有在线用户的房间）
router.get('/rooms/random', (req, res) => {
  const rooms = roomManager.listRooms().filter(r => r.isVisible !== false && !r.hasPassword);
  if (!rooms.length) {
    return res.json({ success: false, message: '暂无免密的公开房间' });
  }
  const withMembers = rooms.filter(r => (r.memberCount || 0) > 0);
  const candidates = withMembers.length > 0 ? withMembers : rooms;
  const room = candidates[Math.floor(Math.random() * candidates.length)];
  res.json({ success: true, room });
});

// 公开预览只返回加入前所需的信息；完整状态仅通过房间频道发送给成员
router.get('/room/:id', (req, res) => {
  const roomId = req.params.id ? req.params.id.toUpperCase() : '';
  const room = roomManager.getRoom(roomId);
  if (!room) {
    if (roomManager.deletedRoomIds && (roomManager.deletedRoomIds.has(roomId) || roomManager.deletedRoomIds.has(req.params.id))) {
      return res.status(404).json({ success: false, message: '该房间已删除', code: 'ROOM_DELETED' });
    }
    return res.status(404).json({ success: false, message: '找不到该房间', code: 'ROOM_NOT_FOUND' });
  }
  res.json({ success: true, state: { id: room.id, name: room.name, hasPassword: room.hasPassword, isTemporary: room.isTemporary } });
});

// 房间专属 Cookie 池接口：严格按房间隔离，仅返回脱敏元信息，永不下发 Cookie 原文
router.get('/room/:id/cookies', (req, res) => {
  res.set('Cache-Control', 'no-store');
  const guest = guests.fromCookie(req.headers.cookie);
  if (!guest) return res.status(401).json({ success: false, message: '会话已失效，请刷新页面' });
  const room = roomManager.getRoom(req.params.id);
  if (!room) return res.status(404).json({ success: false, message: '找不到该房间' });
  return res.json({
    success: true,
    ...roomManager.getCookiePoolSummary(room),
    cookies: roomManager.getPublicCookiePool(room, guest.id)
  });
});

router.post('/room/:id/cookies/verify', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const guest = guests.fromCookie(req.headers.cookie);
  if (!guest) return res.status(401).json({ success: false, message: '会话已失效，请刷新页面' });
  const room = roomManager.getRoom(req.params.id);
  if (!room) return res.status(404).json({ success: false, message: '找不到该房间' });
  const rawCookie = typeof req.body?.cookie === 'string' ? req.body.cookie : '';
  if (!rawCookie.trim()) return res.status(400).json({ success: false, message: '请先粘贴网易云音乐 Cookie' });

  const result = await neteaseService.verifyCookieAccount(rawCookie);
  if (!result.success) {
    return res.status(400).json({ success: false, message: result.message || 'Cookie 无效或已过期' });
  }

  prunePendingCookies();
  const verifyToken = crypto.randomBytes(24).toString('base64url');
  pendingCookieVerifications.set(verifyToken, {
    roomId: room.id,
    userId: guest.id,
    cookie: result.cookie,
    account: result.account,
    expiresAt: Date.now() + COOKIE_VERIFY_TTL_MS
  });

  return res.json({
    success: true,
    verifyToken,
    account: result.account
  });
});

router.post('/room/:id/cookies/confirm', (req, res) => {
  res.set('Cache-Control', 'no-store');
  const guest = guests.fromCookie(req.headers.cookie);
  if (!guest) return res.status(401).json({ success: false, message: '会话已失效，请刷新页面' });
  const room = roomManager.getRoom(req.params.id);
  if (!room) return res.status(404).json({ success: false, message: '找不到该房间' });

  const verifyToken = typeof req.body?.verifyToken === 'string' ? req.body.verifyToken.trim() : '';
  prunePendingCookies();
  const pending = pendingCookieVerifications.get(verifyToken);
  if (!pending || pending.roomId !== room.id || pending.userId !== guest.id) {
    return res.status(400).json({ success: false, message: '验证凭证已过期或无效，请重新检测 Cookie' });
  }
  pendingCookieVerifications.delete(verifyToken);

  roomManager.upsertRoomCookie(room.id, guest.id, guest.username || '房内听友', pending.account, pending.cookie);
  return res.json({
    success: true,
    ...roomManager.getCookiePoolSummary(room),
    cookies: roomManager.getPublicCookiePool(room, guest.id)
  });
});

router.delete('/room/:id/cookies/:cookieId', (req, res) => {
  res.set('Cache-Control', 'no-store');
  const guest = guests.fromCookie(req.headers.cookie);
  if (!guest) return res.status(401).json({ success: false, message: '会话已失效，请刷新页面' });
  const room = roomManager.getRoom(req.params.id);
  if (!room) return res.status(404).json({ success: false, message: '找不到该房间' });

  try {
    roomManager.removeRoomCookie(room.id, req.params.cookieId, guest.id);
    return res.json({
      success: true,
      ...roomManager.getCookiePoolSummary(room),
      cookies: roomManager.getPublicCookiePool(room, guest.id)
    });
  } catch (err) {
    return res.status(err.statusCode || 400).json({ success: false, message: err.message });
  }
});

// 音乐搜索接口
router.get('/search', async (req, res) => {
  const { keywords, limit = 20, page = 1, type = 'song' } = req.query;
  const result = await neteaseService.search(keywords, parseInt(limit), parseInt(page), type);
  res.json(result);
});

// 获取搜索源功能特性
router.get('/search/capabilities', (req, res) => {
  const cfg = neteaseService.getApiConfig();
  const searchProvider = cfg.searchProvider || 'enhanced';
  res.json({
    success: true,
    searchProvider,
    supportsAlbumSearch: searchProvider === 'enhanced',
    supportsArtistSearch: searchProvider === 'enhanced'
  });
});

// 获取歌手热门单曲
router.get('/artist/top-songs', async (req, res) => {
  const { id } = req.query;
  if (!validId(id)) return res.status(400).json({ success: false, message: '请输入有效的歌手 ID' });
  const result = await neteaseService.getArtistTopSongs(id);
  res.status(result.success ? 200 : 502).json(result);
});

const { validId } = require('../services/musicRecords');

// 搜索、歌词和歌单共用资料来源；浏览器不能通过参数覆盖来源或密钥。
for (const [path, operation] of [['/lyric', 'getLyrics'], ['/lyrics', 'getLyrics'], ['/playlist/detail', 'getPlaylist']]) {
  router.get(path, async (req, res) => {
    if (!validId(req.query.id)) return res.status(400).json({ success: false, message: '请输入有效的网易云 ID' });
    const result = await neteaseService[operation](req.query.id);
    res.status(result.success ? 200 : 502).json(result);
  });
}

// 歌单/专辑导入预览：链接只在这里解析，上游 ID 与密钥不返回给浏览器。
router.get('/import/preview', async (req, res) => {
  let parsed;
  try { parsed = parseImportInput(req.query.input, req.query.kind); }
  catch (error) {
    if (!(error instanceof ImportInputError)) throw error;
    return res.status(400).json({ success: false, message: error.message });
  }
  const result = await neteaseService.getImportSource(parsed.kind, parsed.id);
  res.status(result.success ? 200 : 502).json(result);
});

// 下载直链与播放使用同一解析来源；维持早期 /song/url 客户端兼容。
router.get(['/download', '/song/url'], async (req, res) => {
  const { id } = req.query;
  if (!validId(id)) return res.status(400).json({ success: false, message: '请输入有效的网易云歌曲 ID' });
  const level = req.query.level;
  const br = req.query.br ?? req.query.bitrate;
  const qualityTarget = level || (br ? Number(br) : undefined);
  const result = await neteaseService.getSongUrl(id, qualityTarget);
  res.set('Cache-Control', 'no-store').status(result.success ? 200 : 502).json(result);
});

// 高可用音频分段代理流（HTTP Range 206）
router.get('/stream', async (req, res) => {
  try {
    const { id } = req.query;
    if (!validId(id)) return res.status(400).json({ success: false, message: '请输入有效的网易云歌曲 ID' });
    const level = req.query.level;
    const br = req.query.br ?? req.query.bitrate;
    const qualityTarget = level || (br ? Number(br) : undefined);
    const songInfo = await neteaseService.getSongUrl(id, qualityTarget);
    if (!songInfo.url || songInfo.url.includes('outer/url')) return res.status(502).json({ success: false, message: songInfo.message || '音频解析失败或无可用音源' });
    const targetUrl = songInfo.url;

    const headers = {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      'Accept': '*/*'
    };
    if (req.headers.range) {
      headers['Range'] = req.headers.range;
    }

    let activeRequest;
    let hasRetriedRefresh = false;
    res.once('close', () => activeRequest?.destroy());
    const fetchStream = (streamUrl, redirectCount = 0) => {
      if (res.destroyed) return;
      if (redirectCount > 5) {
        return res.status(502).send('Too many redirects');
      }

      const client = streamUrl.startsWith('https:') ? https : http;
      const proxyReq = activeRequest = client.get(streamUrl, { headers }, (proxyRes) => {
        if ([301, 302, 303, 307, 308].includes(proxyRes.statusCode) && proxyRes.headers.location) {
          proxyRes.resume();
          let next;
          try { next = new URL(proxyRes.headers.location, streamUrl); } catch { /* invalid upstream Location */ }
          if (!next || !['https:', 'http:'].includes(next.protocol) || next.username || next.password || next.href.includes('/404')) {
            return res.status(502).send('Invalid audio redirect');
          }
          return fetchStream(next.href, redirectCount + 1);
        }

        const contentType = proxyRes.headers['content-type'] || '';
        const isHtmlOrError = contentType.includes('text/html') || streamUrl.includes('/404') || [401, 403, 404].includes(proxyRes.statusCode);

        // 上游直链失效 (401/403/404 或返回 HTML 404 伪装页) 且未重试过：自动清理失效缓存并强制重新解析重试
        if (isHtmlOrError && !hasRetriedRefresh) {
          hasRetriedRefresh = true;
          proxyRes.resume();
          songStore.deleteAudio(id, br);
          neteaseService.getSongUrl(id, qualityTarget, { force: true })
            .then((fresh) => {
              if (fresh?.url && fresh.url !== streamUrl && !fresh.url.includes('/404') && !fresh.url.includes('outer/url') && !res.destroyed) {
                return fetchStream(fresh.url, 0);
              }
              if (!res.headersSent) res.status(502).send('Upstream returned invalid audio stream');
            })
            .catch(() => {
              if (!res.headersSent) res.status(502).send('Stream refresh error');
            });
          return;
        }

        if (isHtmlOrError) {
          proxyRes.resume();
          if (!res.headersSent) res.status(502).send('Upstream returned non-audio content');
          return;
        }

        const responseHeaders = {
          'Content-Type': proxyRes.headers['content-type'] || 'audio/mpeg',
          'Accept-Ranges': 'bytes',
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Headers': 'Range',
          'Access-Control-Expose-Headers': 'Content-Range, Content-Length, Accept-Ranges'
        };

        if (proxyRes.headers['content-length']) {
          responseHeaders['Content-Length'] = proxyRes.headers['content-length'];
        }
        if (proxyRes.headers['content-range']) {
          responseHeaders['Content-Range'] = proxyRes.headers['content-range'];
        }
        if (req.query.download) {
          const dlName = req.query.filename || 'music.mp3';
          responseHeaders['Content-Disposition'] = `attachment; filename*=UTF-8''${encodeURIComponent(dlName)}`;
        }

        res.writeHead(proxyRes.statusCode, responseHeaders);
        proxyRes.pipe(res);
      });

      proxyReq.setTimeout(15000, () => proxyReq.destroy(new Error('Audio timeout')));
      proxyReq.on('error', () => {
        if (res.destroyed) return;
        if (!res.headersSent) res.status(502).send('Stream fetch error');
        else res.destroy();
      });
    };

    fetchStream(targetUrl);
  } catch (err) {
    console.error('[StreamProxy] General error:', err.message);
    if (!res.headersSent) {
      res.status(500).send('Internal stream error');
    }
  }
});

module.exports = router;
