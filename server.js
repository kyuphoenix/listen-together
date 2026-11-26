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

// 支持直接在浏览器地址栏访问 /admin 等自定义后台路径，自动重定向到 Hash 路由 /#/:adminPath
app.get('/:path', (req, res, next) => {
  const reqPath = req.params.path;
  if (configService.verifyPath(reqPath)) {
    const cleanAdmin = configService.normalizePath(configService.getRawConfig().adminPath || 'admin');
    return res.redirect(`/#/${cleanAdmin}`);
  }
  next();
});

// 注册 WebSocket 模块
setupRoomSocketHandlers(io, roomManager);

// 启动服务
server.listen(PORT, () => {
  const currentAdminPath = configService.getRawConfig().adminPath || 'admin';
  console.log(`===============================================`);
  console.log(`🎵 一起听 (Listen Together) 服务已启动!`);
  console.log(`🌐 访问地址: http://localhost:${PORT}`);
  console.log(`⚙️ 管理后台: http://localhost:${PORT}/#/${currentAdminPath} (由部署者配置，默认密码: admin)`);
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
