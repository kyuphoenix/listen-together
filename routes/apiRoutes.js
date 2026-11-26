const express = require('express');
const http = require('http');
const https = require('https');
const router = express.Router();
const neteaseService = require('../services/neteaseApi');
const roomManager = require('../services/roomManager');

// 公开房间列表
router.get('/rooms', (req, res) => {
  res.json({ success: true, rooms: roomManager.listRooms() });
});

// 获取房间全量状态
router.get('/room/:id', (req, res) => {
  const roomId = req.params.id ? req.params.id.toUpperCase() : '';
  const room = roomManager.getRoom(roomId);
  if (!room) {
    if (roomManager.deletedRoomIds && (roomManager.deletedRoomIds.has(roomId) || roomManager.deletedRoomIds.has(req.params.id))) {
      return res.status(404).json({ success: false, message: '该房间已删除', code: 'ROOM_DELETED' });
    }
    return res.status(404).json({ success: false, message: '找不到该房间', code: 'ROOM_NOT_FOUND' });
  }
  res.json({ success: true, state: roomManager.getRoomState(room) });
});

// 音乐搜索接口
router.get('/search', async (req, res) => {
  const { keywords, limit = 20, page = 1 } = req.query;
  const result = await neteaseService.searchSongs(keywords, parseInt(limit), parseInt(page));
  res.json(result);
});

// 获取音乐直链接口
router.get('/song/url', async (req, res) => {
  const { id, br } = req.query;
  if (!id) return res.status(400).json({ success: false, message: '缺少歌曲ID' });
  const result = await neteaseService.getSongUrl(id, br ? parseInt(br) : undefined);
  res.json(result);
});

// 高可用音频分段代理流（HTTP Range 206）
router.get('/stream', async (req, res) => {
  try {
    const { id, url: customUrl, br } = req.query;
    let targetUrl = customUrl;

    if (!targetUrl && id) {
      const songInfo = await neteaseService.getSongUrl(id, br ? parseInt(br) : undefined);
      targetUrl = songInfo.url;
    }

    if (!targetUrl) {
      return res.status(404).send('Audio stream not found');
    }

    const headers = {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      'Accept': '*/*'
    };
    if (req.headers.range) {
      headers['Range'] = req.headers.range;
    }

    const fetchStream = (streamUrl, redirectCount = 0) => {
      if (redirectCount > 5) {
        return res.status(502).send('Too many redirects');
      }

      const client = streamUrl.startsWith('https') ? https : http;
      const proxyReq = client.get(streamUrl, { headers }, (proxyRes) => {
        if ([301, 302, 307, 308].includes(proxyRes.statusCode) && proxyRes.headers.location) {
          return fetchStream(proxyRes.headers.location, redirectCount + 1);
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

        res.writeHead(proxyRes.statusCode, responseHeaders);
        proxyRes.pipe(res);
      });

      proxyReq.on('error', (err) => {
        console.error('[StreamProxy] Fetch error:', err.message);
        if (!res.headersSent) {
          res.status(502).send('Stream fetch error: ' + err.message);
        }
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
