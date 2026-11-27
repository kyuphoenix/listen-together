const express = require('express');
const os = require('os');
const router = express.Router();
const configService = require('../services/configService');
const roomManager = require('../services/roomManager');
const { ConfigValidationError } = require('../services/upstreamUrl');

// 校验后台路径有效性
router.post('/verify-path', (req, res) => {
  const { path: candidatePath } = req.body;
  const isValid = configService.verifyPath(candidatePath);
  res.json({ success: true, valid: isValid });
});

// 管理端鉴权中间件
const adminAuthMiddleware = (req, res, next) => {
  const authHeader = req.headers['authorization'] || '';
  const token = authHeader.startsWith('Bearer ')
    ? authHeader.slice(7).trim()
    : (req.headers['x-admin-token'] || req.query.token);

  if (!configService.validateToken(token)) {
    return res.status(401).json({ success: false, message: '管理鉴权失败，请先登录' });
  }
  next();
};

// 管理员登录
router.post('/login', (req, res) => {
  const { password } = req.body;
  if (!password) {
    return res.status(400).json({ success: false, message: '请输入管理员密码' });
  }

  if (!configService.verifyPassword(password)) {
    return res.status(401).json({ success: false, message: '密码错误，拒绝访问' });
  }

  const { token, expiresAt } = configService.createToken();
  res.json({
    success: true,
    message: '登录成功',
    token,
    expiresAt
  });
});

// 检查鉴权态
router.get('/check-auth', adminAuthMiddleware, (req, res) => {
  res.json({ success: true, authenticated: true });
});

// 退出登录
router.post('/logout', (req, res) => {
  const authHeader = req.headers['authorization'] || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : req.headers['x-admin-token'];
  configService.revokeToken(token);
  res.json({ success: true, message: '已注销' });
});

// Never cache authenticated configuration responses.
router.use('/config', (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });

// 获取配置
router.get('/config', adminAuthMiddleware, (req, res) => {
  res.json({ success: true, config: configService.getPublicConfig() });
});

// 更新配置
router.post('/config', adminAuthMiddleware, (req, res) => {
  try {
    const updated = configService.updateConfig(req.body);
    res.json({ success: true, message: '配置已更新保存', config: updated });
  } catch (err) {
    if (err instanceof ConfigValidationError) return res.status(400).json({ success: false, message: err.message });
    res.status(500).json({ success: false, message: '配置保存失败，请检查配置目录权限和磁盘空间。' });
  }
});

// 修改密码
router.post('/change-password', adminAuthMiddleware, (req, res) => {
  const { oldPassword, newPassword } = req.body;
  const result = configService.changePassword(oldPassword, newPassword);
  res.status(result.success ? 200 : 400).json(result);
});

// 获取房间运维列表
router.get('/rooms', adminAuthMiddleware, (req, res) => {
  const roomsDetails = [];
  for (const [id, room] of roomManager.rooms.entries()) {
    roomsDetails.push(roomManager.getRoomState(room));
  }
  res.json({ success: true, rooms: roomsDetails });
});

// 解散房间
router.delete('/rooms/:id', adminAuthMiddleware, (req, res) => {
  const roomId = req.params.id;
  const room = roomManager.getRoom(roomId);
  if (!room) {
    return res.status(404).json({ success: false, message: '房间不存在' });
  }

  if (roomManager.io) {
    roomManager.io.to(`room:${room.id}`).emit('system_notice', { message: '房间已被管理员解散' });
    roomManager.io.to(`room:${room.id}`).emit('room_dissolved');
    roomManager.io.in(`room:${room.id}`).socketsLeave(`room:${room.id}`);
  }
  roomManager.dissolveRoom(room.id);
  if (roomManager.io) {
    roomManager.io.emit('rooms_updated', roomManager.listRooms());
  }

  res.json({ success: true, message: `房间 ${room.id} 已解散` });
});

// 清空房间歌单
router.post('/rooms/:id/clear', adminAuthMiddleware, (req, res) => {
  const roomId = req.params.id;
  const room = roomManager.clearRoomPlaylist(roomId);
  if (!room) {
    return res.status(404).json({ success: false, message: '房间不存在' });
  }

  if (roomManager.io) {
    roomManager.io.to(`room:${room.id}`).emit('room_state', roomManager.getRoomState(room));
    roomManager.io.to(`room:${room.id}`).emit('system_notice', { message: '歌单已被管理员清空' });
  }

  res.json({ success: true, message: `房间 ${room.id} 歌单已清空` });
});

// 系统监控状态
router.get('/status', adminAuthMiddleware, (req, res) => {
  let totalMembers = 0;
  for (const r of roomManager.rooms.values()) {
    totalMembers += r.members.size;
  }

  res.json({
    success: true,
    status: {
      uptimeSeconds: Math.floor(process.uptime()),
      nodeVersion: process.version,
      platform: `${os.type()} ${os.arch()}`,
      memory: {
        rssMB: (process.memoryUsage().rss / 1024 / 1024).toFixed(1),
        heapUsedMB: (process.memoryUsage().heapUsed / 1024 / 1024).toFixed(1),
        heapTotalMB: (process.memoryUsage().heapTotal / 1024 / 1024).toFixed(1)
      },
      roomCount: roomManager.rooms.size,
      onlineMembers: totalMembers
    }
  });
});

module.exports = router;
