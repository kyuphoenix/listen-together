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
  // Browser clients must originate from this host. Non-browser clients still
  // need a valid guest cookie in the Socket.IO authentication middleware.
  allowRequest(req, done) {
    const origin = req.headers.origin;
    if (!origin) return done(null, true);
    try { done(null, new URL(origin).host === req.headers.host); }
    catch { done(null, false); }
  }
});

const envPort = process.env.PORT !== undefined && process.env.PORT !== '' ? parseInt(process.env.PORT, 10) : undefined;
const configPort = configService.getRawConfig().port;
const PORT = Number.isInteger(envPort) ? envPort : (Number.isInteger(configPort) ? configPort : 3000);

// 中间件与静态文件
app.use(express.json());
// Parser errors may quote part of a malformed request (including credentials).
app.use((err, _req, res, next) => {
  if (err.type === 'entity.parse.failed') return res.status(400).json({ success: false, message: '请求体不是有效的 JSON' });
  next(err);
});
app.use(express.static(path.join(__dirname, 'public')));

// 关联 Socket.IO 实例至 RoomManager
roomManager.setIo(io);

// 注册路由模块
require('./routes/guestRoutes')(app, io, roomManager);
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
