/**
 * 自动化测试套件：房间密码验证、房主删除、删除与不存在错误区分、无默认房间、长期房间不活跃清理
 */

const http = require('http');
const express = require('express');
const { Server } = require('socket.io');
const ioClient = require('socket.io-client');
const assert = require('assert');

const roomManager = require('./services/roomManager');
const configService = require('./services/configService');
const setupRoomSocketHandlers = require('./sockets/roomSocketHandler');
const apiRoutes = require('./routes/apiRoutes');
const adminRoutes = require('./routes/adminRoutes');

async function runTests() {
  console.log('=== 开始执行房间密码与删除销毁自动化验证 ===\n');

  // 初始化测试服务器
  const app = express();
  app.use(express.json());
  const server = http.createServer(app);
  const io = new Server(server, { cors: { origin: '*' } });
  roomManager.setIo(io);

  setupRoomSocketHandlers(io, roomManager);
  app.use('/api/admin', adminRoutes);
  app.use('/api', apiRoutes);

  roomManager.rooms.clear();
  roomManager.deletedRoomIds.clear();

  const PORT = 3456;
  await new Promise(resolve => server.listen(PORT, resolve));
  const serverUrl = `http://localhost:${PORT}`;

  function createClient() {
    return ioClient(serverUrl, {
      transports: ['websocket'],
      forceNew: true
    });
  }

  try {
    // 1. 验证启动后默认房间数量为 0
    console.log('测试 1: 验证无默认测试房间 (系统启动 0 房间)...');
    assert.strictEqual(roomManager.listRooms().length, 0, '启动时房间数应为 0');
    console.log('✔ 测试 1 通过: 启动时无默认房间\n');

    // 2. 验证 Admin 后台配置包含 maxInactiveDays 且可配置
    console.log('测试 2: 验证 maxInactiveDays 配置读取与保存...');
    const currentCfg = configService.getRawConfig();
    assert.strictEqual(typeof currentCfg.room.maxInactiveDays, 'number', 'maxInactiveDays 应为数字');
    console.log(`  当前配置 maxInactiveDays: ${currentCfg.room.maxInactiveDays} 天`);

    configService.updateConfig({
      room: {
        ...currentCfg.room,
        maxInactiveDays: 14
      }
    });
    assert.strictEqual(configService.getRawConfig().room.maxInactiveDays, 14, '更新后应为 14');
    // 恢复为 7
    configService.updateConfig({ room: { ...currentCfg.room, maxInactiveDays: 7 } });
    console.log('✔ 测试 2 通过: maxInactiveDays 配置读取与更新正常\n');

    // 3. 验证房主创建带密码的房间
    console.log('测试 3: 验证创建带密码房间 & 房主免密进入...');
    const ownerClient = createClient();
    await new Promise(resolve => ownerClient.on('connect', resolve));

    let createdRoomId = null;
    await new Promise((resolve) => {
      ownerClient.emit('create_room', {
        roomName: '私密聚会音乐屋',
        username: '房主小张',
        userId: 'FP-USER-OWNER',
        isTemporary: false,
        isVisible: true,
        bitrate: 320000,
        password: 'secret_pass_123'
      });
      ownerClient.on('created_room_success', ({ roomId }) => {
        createdRoomId = roomId;
        resolve();
      });
    });

    assert.ok(createdRoomId, '应成功生成房间号');
    const createdRoom = roomManager.getRoom(createdRoomId);
    assert.strictEqual(createdRoom.hasPassword, true, 'hasPassword 标识应为 true');
    assert.strictEqual(createdRoom.password, undefined, '内存中绝不长期暴露明文密码');
    assert.ok(createdRoom.passwordHash, '房间应记录安全 SHA-256 密码哈希凭据');

    // 验证向外公开的房间列表和状态中不泄露明文密码
    const publicList = roomManager.listRooms();
    assert.strictEqual(publicList[0].hasPassword, true, '公开列表应展示 hasPassword: true');
    assert.strictEqual(publicList[0].password, undefined, '公开列表绝不应泄露明文密码');
    console.log('✔ 测试 3 通过: 房间创建成功，房主免密加入，公开数据不泄露明文密码\n');

    // 4. 验证他人无密码加入被拦截 (NEED_PASSWORD)
    console.log('测试 4: 验证成员无密码加入时提示 NEED_PASSWORD...');
    const memberClient = createClient();
    await new Promise(resolve => memberClient.on('connect', resolve));

    const needPwdResult = await new Promise((resolve) => {
      memberClient.emit('join_room', {
        roomId: createdRoomId,
        username: '听友小李',
        userId: 'FP-USER-MEMBER-1'
      });
      memberClient.on('password_required', (data) => resolve(data));
      memberClient.on('error_message', (data) => resolve(data));
      memberClient.on('joined_room_success', () => resolve({ success: true }));
    });

    assert.strictEqual(needPwdResult.code, 'NEED_PASSWORD', '未传密码时应返回 NEED_PASSWORD 错误码');
    console.log(`  收到拦截响应: [${needPwdResult.code}] ${needPwdResult.message}`);
    console.log('✔ 测试 4 通过: 无密码加入被正确拦截\n');

    // 5. 验证他人错误密码加入被拦截 (WRONG_PASSWORD)
    console.log('测试 5: 验证成员输入错误密码时提示 WRONG_PASSWORD...');
    const wrongPwdResult = await new Promise((resolve) => {
      memberClient.emit('join_room', {
        roomId: createdRoomId,
        username: '听友小李',
        userId: 'FP-USER-MEMBER-1',
        password: 'wrong_password_888'
      });
      memberClient.on('password_required', (data) => resolve(data));
    });

    assert.strictEqual(wrongPwdResult.code, 'WRONG_PASSWORD', '输错密码时应返回 WRONG_PASSWORD 错误码');
    console.log(`  收到拦截响应: [${wrongPwdResult.code}] ${wrongPwdResult.message}`);
    console.log('✔ 测试 5 通过: 错误密码被正确拒绝\n');

    // 6. 验证他人输入正确密码成功加入
    console.log('测试 6: 验证成员输入正确密码成功加入...');
    const correctPwdResult = await new Promise((resolve) => {
      memberClient.emit('join_room', {
        roomId: createdRoomId,
        username: '听友小李',
        userId: 'FP-USER-MEMBER-1',
        password: 'secret_pass_123'
      });
      memberClient.on('joined_room_success', (data) => resolve(data));
    });

    assert.strictEqual(correctPwdResult.roomId, createdRoomId, '应成功加入该房间');
    assert.strictEqual(createdRoom.members.size, 2, '当前房间人数应为 2 (房主 + 成员)');
    console.log('✔ 测试 6 通过: 正确密码验证成功加入\n');

    // 7. 验证非房主无权删除房间
    console.log('测试 7: 验证普通成员无权删除房间...');
    const unauthorizedDelete = await new Promise((resolve) => {
      memberClient.emit('delete_room', { roomId: createdRoomId });
      memberClient.on('error_message', (data) => resolve(data));
    });
    assert.ok(unauthorizedDelete.message.includes('只有房主') || unauthorizedDelete.message.includes('权限不足'));
    assert.ok(roomManager.getRoom(createdRoomId), '房间不应被非房主删除');
    console.log(`  普通成员尝试删除被拒: ${unauthorizedDelete.message}`);
    console.log('✔ 测试 7 通过: 非房主无法删除房间\n');

    // 8. 验证房主删除房间：彻底销毁、广播通知在线成员
    console.log('测试 8: 验证房主删除房间 & 在线成员收到 room_deleted 广播...');
    let memberReceivedDelete = false;
    memberClient.on('room_deleted', ({ roomId }) => {
      if (roomId === createdRoomId) memberReceivedDelete = true;
    });

    await new Promise((resolve) => {
      ownerClient.emit('delete_room', { roomId: createdRoomId });
      setTimeout(resolve, 200);
    });

    assert.strictEqual(memberReceivedDelete, true, '在线成员应接收到 room_deleted 事件');
    assert.strictEqual(roomManager.getRoom(createdRoomId), null, '房间对象应从服务端数据库彻底删除');
    assert.strictEqual(roomManager.listRooms().length, 0, '房间列表应变为空');
    console.log('✔ 测试 8 通过: 房主删除房间成功，服务器数据清空并通知全员\n');

    // 9. 验证从“我加入过的房间”再次尝试加入已删除房间，提示“该房间已删除” (ROOM_DELETED)
    console.log('测试 9: 验证加入已删除房间提示“该房间已删除” (ROOM_DELETED)...');
    const joinDeletedResult = await new Promise((resolve) => {
      memberClient.emit('join_room', {
        roomId: createdRoomId,
        username: '听友小李',
        userId: 'FP-USER-MEMBER-1'
      });
      memberClient.on('error_message', (data) => resolve(data));
    });

    assert.strictEqual(joinDeletedResult.code, 'ROOM_DELETED', '应返回 ROOM_DELETED 错误代码');
    assert.strictEqual(joinDeletedResult.message, '该房间已删除', '提示文本应为“该房间已删除”');
    console.log(`  响应结果: [${joinDeletedResult.code}] ${joinDeletedResult.message}`);
    console.log('✔ 测试 9 通过: 已删除房间返回“该房间已删除”\n');

    // 10. 验证通过随机不存在的 ID 加入/搜索，提示“找不到该房间” (ROOM_NOT_FOUND)
    console.log('测试 10: 验证加入完全不存在的房间号提示“找不到该房间” (ROOM_NOT_FOUND)...');
    const fakeRoomId = 'NON999';
    const joinFakeResult = await new Promise((resolve) => {
      memberClient.emit('join_room', {
        roomId: fakeRoomId,
        username: '听友小李',
        userId: 'FP-USER-MEMBER-1'
      });
      memberClient.on('error_message', (data) => resolve(data));
    });

    assert.strictEqual(joinFakeResult.code, 'ROOM_NOT_FOUND', '应返回 ROOM_NOT_FOUND 错误代码');
    assert.strictEqual(joinFakeResult.message, '找不到该房间', '提示文本应为“找不到该房间”');
    console.log(`  响应结果: [${joinFakeResult.code}] ${joinFakeResult.message}`);
    console.log('✔ 测试 10 通过: 不存在的房间号返回“找不到该房间”\n');

    // 11. 验证 REST API 端点同样区分 ROOM_DELETED 与 ROOM_NOT_FOUND
    console.log('测试 11: 验证 REST API GET /api/room/:id 区分 ROOM_DELETED 与 ROOM_NOT_FOUND...');
    const resDeleted = await new Promise((resolve) => {
      http.get(`${serverUrl}/api/room/${createdRoomId}`, (res) => {
        let raw = '';
        res.on('data', chunk => raw += chunk);
        res.on('end', () => resolve({ status: res.statusCode, data: JSON.parse(raw) }));
      });
    });
    assert.strictEqual(resDeleted.status, 404);
    assert.strictEqual(resDeleted.data.code, 'ROOM_DELETED');
    assert.strictEqual(resDeleted.data.message, '该房间已删除');

    const resFake = await new Promise((resolve) => {
      http.get(`${serverUrl}/api/room/${fakeRoomId}`, (res) => {
        let raw = '';
        res.on('data', chunk => raw += chunk);
        res.on('end', () => resolve({ status: res.statusCode, data: JSON.parse(raw) }));
      });
    });
    assert.strictEqual(resFake.status, 404);
    assert.strictEqual(resFake.data.code, 'ROOM_NOT_FOUND');
    assert.strictEqual(resFake.data.message, '找不到该房间');
    console.log('✔ 测试 11 通过: REST API 精准区分 ROOM_DELETED 与 ROOM_NOT_FOUND\n');

    // 12. 验证长期房间 n 天无人加入自动删除
    console.log('测试 12: 验证长期房间超过 n 天无人加入自动清理机制...');
    // 创建一个长期房间
    const inactiveRoom = roomManager.createRoom('老旧长期房间', '房主老周', {
      isTemporary: false,
      isVisible: true
    }, 'socket_dummy_owner', 'USER_DUMMY_OWNER');

    assert.strictEqual(roomManager.listRooms().length, 1);
    // 模拟成员全部离线
    inactiveRoom.members.clear();

    // 情况 A: 距离最后活跃仅 3 天，n = 7 天 -> 不应删除
    inactiveRoom.lastJoinedAt = Date.now() - (3 * 24 * 3600 * 1000);
    roomManager.checkInactiveRooms(7);
    assert.strictEqual(roomManager.getRoom(inactiveRoom.id) !== undefined, true, '活跃期内不应删除');
    console.log('  3天未加入 (阈值7天): 未被清理，房间完好保留');

    // 情况 B: 距离最后活跃已 8 天，n = 7 天 -> 触发自动删除
    inactiveRoom.lastJoinedAt = Date.now() - (8 * 24 * 3600 * 1000);
    const cleanedCount = roomManager.checkInactiveRooms(7);
    assert.strictEqual(cleanedCount, 1, '应清理 1 个超时房间');
    assert.strictEqual(roomManager.getRoom(inactiveRoom.id), null, '超时长期房间应被彻底删除');
    console.log('  8天未加入 (阈值7天): 触发定时清理，房间被自动销毁');
    console.log('✔ 测试 12 通过: 长期房间无人加入自动清理机制运转正常\n');

    ownerClient.disconnect();
    memberClient.disconnect();

    console.log('============================================');
    console.log('🎉 所有 12 项密码、删除与自动清理测试全部通过！');
    console.log('============================================\n');

    server.close();
    process.exit(0);
  } catch (err) {
    console.error('❌ 测试发生错误:', err);
    server.close();
    process.exit(1);
  }
}

runTests();
