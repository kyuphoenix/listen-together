const express = require('express');
const http = require('http');
const path = require('path');
const { Server } = require('socket.io');

const roomManager = require('./services/roomManager');
const configService = require('./services/configService');
const neteaseService = require('./services/neteaseApi');

const apiRoutes = require('./routes/apiRoutes');
const adminRoutes = require('./routes/adminRoutes');
const setupRoomSocketHandlers = require('./sockets/roomSocketHandler');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: '*',
    methods: ['GET', 'POST']
  }
});

const PORT = process.env.PORT || 3000;

// 中间件与静态文件
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// 关联 Socket.IO 实例至 RoomManager
roomManager.setIo(io);

// 注册路由模块
app.use('/api/admin', adminRoutes);
app.use('/api', apiRoutes);

// 注册 WebSocket 模块
setupRoomSocketHandlers(io, roomManager);

// 初始化创建默认体验房间（公开、持久房间）
const defaultRoomName = configService.getRawConfig().room?.defaultRoomName || '🎵 默认音乐大厅';
const initialRoom = roomManager.createRoom(defaultRoomName, '系统', {
  isTemporary: false,
  isVisible: true,
  bitrate: 320000
});

neteaseService.searchSongs('起风了 买辣椒也用券', 1).then(async (res) => {
  if (res.songs && res.songs.length > 0) {
    try {
      await roomManager.addSong(initialRoom.id, res.songs[0], '系统');
      console.log('[Init] Default room song added successfully');
    } catch (e) {
      console.warn('[Init] Could not add default song:', e.message);
    }
  }
}).catch(e => console.warn('[Init] Search default song failed:', e.message));

// 启动服务
server.listen(PORT, () => {
  const currentAdminPath = configService.getRawConfig().adminPath || 'admin';
  console.log(`===============================================`);
  console.log(`🎵 一起听 (Listen Together) 服务已启动!`);
  console.log(`🌐 访问地址: http://localhost:${PORT}`);
  console.log(`⚙️ 管理后台: http://localhost:${PORT}/#/${currentAdminPath} (由部署者配置，默认密码: admin)`);
  console.log(`===============================================`);
});

module.exports = { app, server, io, roomManager };
