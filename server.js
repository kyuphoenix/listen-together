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

// 管理后台专属路径处理：仅在访问 /admin/:secretPath 且 secretPath 匹配时返回单页，否则一律 404
app.get('/admin/:secretPath', (req, res) => {
  const secretPath = req.params.secretPath;
  if (configService.verifyPath(secretPath)) {
    return res.sendFile(path.join(__dirname, 'public', 'index.html'));
  }
  return res.status(404).send('404 Not Found');
});

// 单独访问 /admin 直接 404（避免泄露管理入口存在）
app.get('/admin', (req, res) => {
  res.status(404).send('404 Not Found');
});

// 注册 WebSocket 模块
setupRoomSocketHandlers(io, roomManager);

// 启动服务
server.listen(PORT, () => {
  const currentAdminPath = configService.getRawConfig().adminPath || 'admin';
  console.log(`===============================================`);
  console.log(`🎵 一起听 (Listen Together) 服务已启动!`);
  console.log(`🌐 访问地址: http://localhost:${PORT}`);
  console.log(`⚙️ 管理后台: http://localhost:${PORT}/admin/${currentAdminPath} (由部署者配置，默认密码: admin)`);
  console.log(`===============================================`);
});

// 优雅退出处理
process.on('SIGINT', () => {
  server.close(() => process.exit(0));
});
process.on('SIGTERM', () => {
  server.close(() => process.exit(0));
});

module.exports = { app, server, io, roomManager };
