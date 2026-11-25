const express = require('express');
const http = require('http');
const https = require('https');
const path = require('path');
const { Server } = require('socket.io');
const neteaseService = require('./services/neteaseApi');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: '*',
    methods: ['GET', 'POST']
  }
});

const PORT = process.env.PORT || 3000;

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

/**
 * 房间数据管理
 * Map<roomId, Room>
 */
class RoomManager {
  constructor() {
    this.rooms = new Map();
    // 启动全局播放计时钟，每秒刷新一次各房间状态并广播
    this.startGlobalClock();
  }

  generateRoomId() {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let id = '';
    for (let i = 0; i < 6; i++) {
      id += chars.charAt(Math.floor(Math.random() * chars.length));
    }
    return this.rooms.has(id) ? this.generateRoomId() : id;
  }

  createRoom(name, hostName = '房主') {
    const id = this.generateRoomId();
    const room = {
      id,
      name: name && name.trim() ? name.trim() : `音乐空间 ${id}`,
      createdAt: Date.now(),
      members: new Map(), // socketId -> { socketId, username }
      playlist: [], // 歌曲列表
      currentIndex: -1, // 当前正在播放歌曲的索引
      isPlaying: false, // 播放状态
      currentSeconds: 0, // 当前播放秒数
      lastUpdateTimestamp: Date.now(),
      loopMode: 'list' // 'list' (列表循环), 'single' (单曲循环)
    };
    this.rooms.set(id, room);
    console.log(`[RoomManager] Room created: ${room.name} (${id})`);
    return room;
  }

  getRoom(roomId) {
    if (!roomId) return null;
    return this.rooms.get(roomId.toUpperCase()) || this.rooms.get(roomId) || null;
  }

  listRooms() {
    const list = [];
    for (const [id, room] of this.rooms.entries()) {
      const currentSong = room.currentIndex >= 0 ? room.playlist[room.currentIndex] : null;
      list.push({
        id: room.id,
        name: room.name,
        memberCount: room.members.size,
        songCount: room.playlist.length,
        currentSong: currentSong ? {
          name: currentSong.name,
          artists: currentSong.artists,
          cover: currentSong.cover
        } : null,
        isPlaying: room.isPlaying,
        createdAt: room.createdAt
      });
    }
    return list.sort((a, b) => b.createdAt - a.createdAt);
  }

  addMember(roomId, socketId, username) {
    const room = this.getRoom(roomId);
    if (!room) return null;
    room.members.set(socketId, {
      socketId,
      username: username || `听友_${socketId.slice(0, 4)}`
    });
    return room;
  }

  removeMember(socketId) {
    for (const [roomId, room] of this.rooms.entries()) {
      if (room.members.has(socketId)) {
        const member = room.members.get(socketId);
        room.members.delete(socketId);
        console.log(`[RoomManager] User ${member.username} left room ${roomId}`);
        return { room, member };
      }
    }
    return null;
  }

  /**
   * 格式化并获取下发给客户端的房间全量状态
   */
  getRoomState(room) {
    if (!room) return null;
    const currentSong = room.currentIndex >= 0 && room.currentIndex < room.playlist.length
      ? room.playlist[room.currentIndex]
      : null;

    return {
      id: room.id,
      name: room.name,
      memberCount: room.members.size,
      members: Array.from(room.members.values()),
      playlist: room.playlist,
      currentIndex: room.currentIndex,
      currentSong,
      currentSeconds: room.currentSeconds,
      isPlaying: room.isPlaying,
      timestamp: Date.now()
    };
  }

  /**
   * 添加歌曲到歌单
   */
  async addSong(roomId, songData, username = '房内听友') {
    const room = this.getRoom(roomId);
    if (!room) throw new Error('房间不存在');

    // 向API获取歌曲直链
    console.log(`[NeteaseAPI] Fetching direct URL for song: ${songData.name} (ID: ${songData.id})`);
    const urlResult = await neteaseService.getSongUrl(songData.id);

    const songItem = {
      uid: `${songData.id}_${Date.now()}_${Math.random().toString(36).substr(2, 5)}`,
      id: songData.id,
      name: songData.name,
      artists: songData.artists,
      album: songData.album,
      cover: songData.cover,
      duration: songData.duration || 180,
      url: urlResult.url,
      streamUrl: `/api/stream?id=${songData.id}`,
      isFallback: !!urlResult.isFallback,
      isMatched: !!urlResult.isMatched,
      addedBy: username,
      addedAt: Date.now()
    };

    room.playlist.push(songItem);

    // 如果当前没有播放中的歌曲，自动开始播放这首新添加的歌曲
    if (room.currentIndex === -1 || !room.isPlaying) {
      room.currentIndex = room.playlist.length - 1;
      room.currentSeconds = 0;
      room.isPlaying = true;
      room.lastUpdateTimestamp = Date.now();
    }

    return { room, songItem };
  }

  /**
   * 调整歌单顺序
   * @param {string} roomId 
   * @param {number} fromIndex 
   * @param {number} toIndex 
   */
  reorderPlaylist(roomId, fromIndex, toIndex) {
    const room = this.getRoom(roomId);
    if (!room) throw new Error('房间不存在');
    if (fromIndex < 0 || fromIndex >= room.playlist.length || toIndex < 0 || toIndex >= room.playlist.length) {
      throw new Error('移动索引超出范围');
    }

    const currentPlayingSong = room.currentIndex >= 0 ? room.playlist[room.currentIndex] : null;

    // 移动元素
    const [movedItem] = room.playlist.splice(fromIndex, 1);
    room.playlist.splice(toIndex, 0, movedItem);

    // 重新校准当前播放歌曲的索引
    if (currentPlayingSong) {
      room.currentIndex = room.playlist.findIndex(item => item.uid === currentPlayingSong.uid);
    }

    return room;
  }

  /**
   * 从歌单删除歌曲
   */
  removeSong(roomId, songUid) {
    const room = this.getRoom(roomId);
    if (!room) throw new Error('房间不存在');

    const index = room.playlist.findIndex(s => s.uid === songUid);
    if (index === -1) return room;

    const isCurrentPlaying = index === room.currentIndex;
    room.playlist.splice(index, 1);

    if (room.playlist.length === 0) {
      room.currentIndex = -1;
      room.isPlaying = false;
      room.currentSeconds = 0;
    } else if (isCurrentPlaying) {
      if (room.currentIndex >= room.playlist.length) {
        room.currentIndex = 0;
      }
      room.currentSeconds = 0;
      room.lastUpdateTimestamp = Date.now();
    } else if (index < room.currentIndex) {
      room.currentIndex -= 1;
    }

    return room;
  }

  /**
   * 切换播放指定歌曲
   */
  playSongAt(roomId, index) {
    const room = this.getRoom(roomId);
    if (!room) throw new Error('房间不存在');
    if (index < 0 || index >= room.playlist.length) {
      throw new Error('歌曲索引超出范围');
    }

    room.currentIndex = index;
    room.currentSeconds = 0;
    room.isPlaying = true;
    room.lastUpdateTimestamp = Date.now();

    return room;
  }

  /**
   * 切换播放/暂停
   */
  togglePlayback(roomId, shouldPlay) {
    const room = this.getRoom(roomId);
    if (!room) throw new Error('房间不存在');
    if (room.currentIndex === -1 && room.playlist.length > 0) {
      room.currentIndex = 0;
    }

    room.isPlaying = typeof shouldPlay === 'boolean' ? shouldPlay : !room.isPlaying;
    room.lastUpdateTimestamp = Date.now();
    return room;
  }

  /**
   * 进度拖拽/快进
   */
  seekPlayback(roomId, seconds) {
    const room = this.getRoom(roomId);
    if (!room) throw new Error('房间不存在');
    const currentSong = room.playlist[room.currentIndex];
    const maxDuration = currentSong ? currentSong.duration : 0;

    room.currentSeconds = Math.max(0, Math.min(seconds, maxDuration));
    room.lastUpdateTimestamp = Date.now();
    return room;
  }

  /**
   * 切歌：下一首/上一首
   */
  skipSong(roomId, direction = 1) {
    const room = this.getRoom(roomId);
    if (!room || room.playlist.length === 0) return room;

    let nextIndex = room.currentIndex + direction;
    if (nextIndex >= room.playlist.length) {
      nextIndex = 0; // 列表循环
    } else if (nextIndex < 0) {
      nextIndex = room.playlist.length - 1;
    }

    room.currentIndex = nextIndex;
    room.currentSeconds = 0;
    room.isPlaying = true;
    room.lastUpdateTimestamp = Date.now();
    return room;
  }

  /**
   * 后端全局时钟：每秒滴答一次，更新房间播放秒数并同步给客户端
   */
  startGlobalClock() {
    setInterval(() => {
      for (const [roomId, room] of this.rooms.entries()) {
        if (!room.isPlaying || room.currentIndex === -1 || room.playlist.length === 0) {
          continue;
        }

        const currentSong = room.playlist[room.currentIndex];
        if (!currentSong) continue;

        // 秒数累加
        room.currentSeconds += 1;

        // 播放结束判定
        if (room.currentSeconds >= currentSong.duration) {
          // 自动播放下一首
          if (room.playlist.length > 1) {
            room.currentIndex = (room.currentIndex + 1) % room.playlist.length;
          }
          room.currentSeconds = 0;
          room.lastUpdateTimestamp = Date.now();

          // 歌曲切换广播全量状态
          io.to(`room:${roomId}`).emit('room_state', this.getRoomState(room));
          io.to(`room:${roomId}`).emit('song_changed', {
            currentIndex: room.currentIndex,
            currentSong: room.playlist[room.currentIndex]
          });
        } else {
          // 下发当前房间播放的音乐秒数和同步数据
          io.to(`room:${roomId}`).emit('playback_sync', {
            songUid: currentSong.uid,
            songId: currentSong.id,
            currentSeconds: room.currentSeconds,
            duration: currentSong.duration,
            isPlaying: room.isPlaying,
            timestamp: Date.now()
          });
        }
      }
    }, 1000);
  }
}

const roomManager = new RoomManager();

// 创建默认体验房间（添加经典歌曲起风了）
const initialRoom = roomManager.createRoom('🎵 默认音乐大厅', '系统');
neteaseService.searchSongs('起风了 买辣椒也用券', 1).then(async res => {
  if (res.songs && res.songs.length > 0) {
    try {
      await roomManager.addSong(initialRoom.id, res.songs[0], '系统');
      console.log('[Init] Default room song added successfully');
    } catch (e) {
      console.warn('[Init] Could not add default song:', e.message);
    }
  }
}).catch(e => console.warn('[Init] Search default song failed:', e.message));

// ======================= REST API =======================

// 房间列表
app.get('/api/rooms', (req, res) => {
  res.json({ success: true, rooms: roomManager.listRooms() });
});

// 获取房间信息
app.get('/api/room/:id', (req, res) => {
  const room = roomManager.getRoom(req.params.id);
  if (!room) {
    return res.status(404).json({ success: false, message: '房间不存在' });
  }
  res.json({ success: true, state: roomManager.getRoomState(room) });
});

// 音乐搜索接口
app.get('/api/search', async (req, res) => {
  const { keywords, limit = 20, page = 1 } = req.query;
  const result = await neteaseService.searchSongs(keywords, parseInt(limit), parseInt(page));
  res.json(result);
});

// 获取音乐直链
app.get('/api/song/url', async (req, res) => {
  const { id } = req.query;
  if (!id) return res.status(400).json({ success: false, message: '缺少歌曲ID' });
  const result = await neteaseService.getSongUrl(id);
  res.json(result);
});

// 音频流代理服务（支持 HTTP Range 206 分段播放与跨域，解决浏览器防盗链/Referer/跨域问题）
app.get('/api/stream', async (req, res) => {
  try {
    const { id, url: customUrl } = req.query;
    let targetUrl = customUrl;

    if (!targetUrl && id) {
      const songInfo = await neteaseService.getSongUrl(id);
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
        // 重定向跟随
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

// ======================= WebSocket (Socket.IO) =======================

io.on('connection', (socket) => {
  console.log(`[Socket] User connected: ${socket.id}`);

  // 加入房间
  socket.on('join_room', ({ roomId, username }) => {
    try {
      const room = roomManager.getRoom(roomId);
      if (!room) {
        return socket.emit('error_message', { message: '房间不存在，请检查房间ID' });
      }

      socket.join(`room:${room.id}`);
      roomManager.addMember(room.id, socket.id, username);

      // 下发当前房间最新完整状态（包含歌单、当前歌曲、直链、播放秒数）
      socket.emit('joined_room_success', { roomId: room.id });
      io.to(`room:${room.id}`).emit('room_state', roomManager.getRoomState(room));
      io.to(`room:${room.id}`).emit('system_notice', {
        message: `${username || '新成员'} 加入了房间`
      });
    } catch (err) {
      socket.emit('error_message', { message: err.message });
    }
  });

  // 创建房间并自动加入
  socket.on('create_room', ({ roomName, username }) => {
    try {
      const room = roomManager.createRoom(roomName, username);
      socket.join(`room:${room.id}`);
      roomManager.addMember(room.id, socket.id, username);

      socket.emit('created_room_success', { roomId: room.id });
      io.to(`room:${room.id}`).emit('room_state', roomManager.getRoomState(room));
      io.emit('rooms_updated', roomManager.listRooms());
    } catch (err) {
      socket.emit('error_message', { message: err.message });
    }
  });

  // 离开房间
  socket.on('leave_room', () => {
    const res = roomManager.removeMember(socket.id);
    if (res) {
      socket.leave(`room:${res.room.id}`);
      io.to(`room:${res.room.id}`).emit('room_state', roomManager.getRoomState(res.room));
      io.to(`room:${res.room.id}`).emit('system_notice', {
        message: `${res.member.username} 离开了房间`
      });
    }
  });

  // 搜索歌曲
  socket.on('search_music', async ({ keywords, limit = 20, page = 1 }, callback) => {
    const result = await neteaseService.searchSongs(keywords, limit, page);
    if (typeof callback === 'function') {
      callback(result);
    } else {
      socket.emit('search_result', result);
    }
  });

  // 添加歌曲到歌单
  socket.on('add_to_playlist', async ({ roomId, song, username }, callback) => {
    try {
      const { room, songItem } = await roomManager.addSong(roomId, song, username);
      const state = roomManager.getRoomState(room);

      io.to(`room:${room.id}`).emit('room_state', state);
      io.to(`room:${room.id}`).emit('system_notice', {
        message: `${username || '听友'} 添加了《${song.name}》`
      });

      if (typeof callback === 'function') {
        callback({ success: true, songItem });
      }
    } catch (err) {
      console.error('[Socket] add_to_playlist error:', err);
      if (typeof callback === 'function') {
        callback({ success: false, message: err.message });
      } else {
        socket.emit('error_message', { message: err.message });
      }
    }
  });

  // 调整歌单播放顺序
  socket.on('reorder_playlist', ({ roomId, fromIndex, toIndex, username }) => {
    try {
      const room = roomManager.reorderPlaylist(roomId, fromIndex, toIndex);
      io.to(`room:${room.id}`).emit('room_state', roomManager.getRoomState(room));
      io.to(`room:${room.id}`).emit('system_notice', {
        message: `${username || '成员'} 调整了歌单顺序`
      });
    } catch (err) {
      socket.emit('error_message', { message: err.message });
    }
  });

  // 删除歌单中的歌曲
  socket.on('remove_song', ({ roomId, songUid, username }) => {
    try {
      const room = roomManager.removeSong(roomId, songUid);
      io.to(`room:${room.id}`).emit('room_state', roomManager.getRoomState(room));
      io.to(`room:${room.id}`).emit('system_notice', {
        message: `${username || '成员'} 移除了歌曲`
      });
    } catch (err) {
      socket.emit('error_message', { message: err.message });
    }
  });

  // 播放歌单中的指定歌曲
  socket.on('play_song_at', ({ roomId, index, username }) => {
    try {
      const room = roomManager.playSongAt(roomId, index);
      io.to(`room:${room.id}`).emit('room_state', roomManager.getRoomState(room));
      io.to(`room:${room.id}`).emit('system_notice', {
        message: `${username || '成员'} 切到了《${room.playlist[index]?.name}》`
      });
    } catch (err) {
      socket.emit('error_message', { message: err.message });
    }
  });

  // 播放 / 暂停切换
  socket.on('toggle_playback', ({ roomId, isPlaying, username }) => {
    try {
      const room = roomManager.togglePlayback(roomId, isPlaying);
      io.to(`room:${room.id}`).emit('room_state', roomManager.getRoomState(room));
      io.to(`room:${room.id}`).emit('system_notice', {
        message: `${username || '成员'} ${room.isPlaying ? '恢复' : '暂停'}了播放`
      });
    } catch (err) {
      socket.emit('error_message', { message: err.message });
    }
  });

  // 切歌 (下一首 / 上一首)
  socket.on('skip_song', ({ roomId, direction, username }) => {
    try {
      const room = roomManager.skipSong(roomId, direction);
      io.to(`room:${room.id}`).emit('room_state', roomManager.getRoomState(room));
      io.to(`room:${room.id}`).emit('system_notice', {
        message: `${username || '成员'} 切歌了`
      });
    } catch (err) {
      socket.emit('error_message', { message: err.message });
    }
  });

  // 拖动进度条调整秒数
  socket.on('seek_playback', ({ roomId, seconds, username }) => {
    try {
      const room = roomManager.seekPlayback(roomId, seconds);
      io.to(`room:${room.id}`).emit('playback_sync', {
        songUid: room.playlist[room.currentIndex]?.uid,
        currentSeconds: room.currentSeconds,
        isPlaying: room.isPlaying,
        timestamp: Date.now()
      });
      io.to(`room:${room.id}`).emit('room_state', roomManager.getRoomState(room));
    } catch (err) {
      socket.emit('error_message', { message: err.message });
    }
  });

  // 断开连接处理
  socket.on('disconnect', () => {
    const res = roomManager.removeMember(socket.id);
    if (res) {
      io.to(`room:${res.room.id}`).emit('room_state', roomManager.getRoomState(res.room));
      io.to(`room:${res.room.id}`).emit('system_notice', {
        message: `${res.member.username} 离开了房间`
      });
    }
  });
});

server.listen(PORT, () => {
  console.log(`===============================================`);
  console.log(`🎵 一起听 (Listen Together) 服务已启动!`);
  console.log(`🌐 访问地址: http://localhost:${PORT}`);
  console.log(`===============================================`);
});
