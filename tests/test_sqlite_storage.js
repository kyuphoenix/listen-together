const assert = require('assert');
const fs = require('fs');
const path = require('path');
const db = require('../services/db');
const roomManager = require('../services/roomManager');
const configService = require('../services/configService');

async function runSqliteTests() {
  console.log('=== 开始执行 SQLite 数据库持久化专项全量测试 ===\n');

  // 1. 验证 SQLite 数据库初始化
  console.log('--- 1. 验证 SQLite 数据库文件与表结构 ---');
  assert.ok(fs.existsSync(db.dbPath), `数据库文件 ${db.dbPath} 必须存在`);
  console.log(`✔ SQLite 数据库文件定位正常: ${db.dbPath}`);

  // 清空初始测试数据
  db.clearPersistentRooms();
  db.clearTokens();
  roomManager.rooms.clear();
  roomManager.deletedRoomIds.clear();

  // 2. 验证长期房间的持久化落盘与临时房间的内存隔离
  console.log('\n--- 2. 验证长期房间写入 SQLite & 临时房间排他 ---');
  const persistentRoom1 = roomManager.createRoom('摇滚派对', '小红', {
    isTemporary: false,
    bitrate: 999000,
    password: 'rock_password_123'
  }, 'socket_host_1', 'user_host_1');

  const tempRoom = roomManager.createRoom('临时聊天室', '小绿', {
    isTemporary: true
  }, 'socket_temp_1', 'user_temp_1');

  // 检查 SQLite 数据
  const roomsInDb = db.getPersistentRooms();
  assert.strictEqual(roomsInDb.length, 1, 'SQLite 库中应且仅应存在 1 个长期房间');
  const dbRoom1 = roomsInDb[0];
  assert.strictEqual(dbRoom1.id, persistentRoom1.id);
  assert.strictEqual(dbRoom1.name, '摇滚派对');
  assert.strictEqual(dbRoom1.bitrate, 999000);
  assert.strictEqual(dbRoom1.hasPassword, true);
  assert.strictEqual(dbRoom1.ownerUserId, 'user_host_1');
  assert.ok(dbRoom1.passwordHash, '数据库应存储 SHA-256 密码哈希');
  console.log('✔ 长期房间成功持久化至 SQLite，密码哈希安全存储');

  // 验证临时房间未被写入 SQLite
  assert.strictEqual(roomsInDb.some(r => r.id === tempRoom.id), false, '临时房间绝不能写入 SQLite');
  console.log('✔ 临时房间排他校验成功 (纯内存态)');

  // 3. 验证歌单与播放状态在 SQLite 中的更新
  console.log('\n--- 3. 验证歌单与关键状态同步落盘 ---');
  persistentRoom1.playlist.push({
    uid: 'song_test_1',
    id: 10001,
    name: '晴天',
    artist: '周杰伦',
    duration: 269
  });
  persistentRoom1.playlist.push({
    uid: 'song_test_2',
    id: 10002,
    name: '七里香',
    artist: '周杰伦',
    duration: 300
  });
  persistentRoom1.currentIndex = 0;
  persistentRoom1.anchorSeconds = 45;
  roomManager.savePersistentRooms();

  const updatedRoomsInDb = db.getPersistentRooms();
  const updatedDbRoom = updatedRoomsInDb.find(r => r.id === persistentRoom1.id);
  assert.strictEqual(updatedDbRoom.playlist.length, 2, '歌单应成功同步保存 2 首歌曲');
  assert.strictEqual(updatedDbRoom.currentIndex, 0);
  assert.strictEqual(updatedDbRoom.anchorSeconds, 45);
  assert.strictEqual(updatedDbRoom.playlist[0].name, '晴天');
  console.log('✔ 房间歌单、播放索引与进度锚点成功实时同步落盘至 SQLite');

  // 4. 模拟服务重启与恢复
  console.log('\n--- 4. 模拟服务崩溃/重启恢复状态 ---');
  roomManager.rooms.clear();
  assert.strictEqual(roomManager.rooms.size, 0, '内存房间数清零');

  roomManager.loadPersistentRooms();
  assert.strictEqual(roomManager.rooms.size, 1, '从 SQLite 成功恢复 1 个长期房间');
  const restoredRoom = roomManager.getRoom(persistentRoom1.id);
  assert.ok(restoredRoom);
  assert.strictEqual(restoredRoom.name, '摇滚派对');
  assert.strictEqual(restoredRoom.playlist.length, 2);
  assert.strictEqual(restoredRoom.playlist[1].name, '七里香');
  assert.strictEqual(restoredRoom.hasPassword, true);
  assert.strictEqual(restoredRoom.isPlaying, false, '重启后房间保持静止，等待成员重连');
  console.log('✔ 服务重启后完整从 SQLite 恢复房间、歌单与安全凭据');

  // 5. 验证房主删除房间时从 SQLite 数据库彻底清除
  console.log('\n--- 5. 验证房主删除房间时从 SQLite 数据库彻底清除 ---');
  // 房主重连加入房间 (免密认证加入)
  await roomManager.addMember(restoredRoom.id, 'socket_host_1', '小红', 'user_host_1');
  const deleteResult = roomManager.deleteRoom(persistentRoom1.id, 'socket_host_1');
  assert.strictEqual(deleteResult, true);
  assert.strictEqual(roomManager.getRoom(persistentRoom1.id), null, '内存中房间已删除');

  const afterDeleteDbRooms = db.getPersistentRooms();
  assert.strictEqual(afterDeleteDbRooms.length, 0, 'SQLite 数据库中房间已被彻底删除');
  console.log('✔ 房间删除后从 SQLite 数据库成功彻底清理');

  // 再次通过 ID 尝试查询已删除房间，验证抛出 ROOM_DELETED
  let caughtDeleted = false;
  try {
    roomManager.deleteRoom(persistentRoom1.id);
  } catch (err) {
    if (err.code === 'ROOM_DELETED') caughtDeleted = true;
  }
  assert.strictEqual(caughtDeleted, true, '再次请求已删除房间应识别为已删除');
  console.log('✔ 已删除房间防重复/防幽灵状态记录正常');

  // 6. 验证 Admin Token 在 SQLite 中的生命周期
  console.log('\n--- 6. 验证管理员 Token 会话在 SQLite 中的保存、验证与吊销 ---');
  const { token, expiresAt } = configService.createToken();
  assert.ok(token, '成功创建 Admin Token');
  assert.strictEqual(configService.validateToken(token), true, 'Token 校验通过');

  // 模拟重启：重新加载 tokens
  configService.tokens.clear();
  configService.loadTokens();
  assert.strictEqual(configService.validateToken(token), true, '重启后从 SQLite 恢复的 Token 校验仍然通过');

  // 吊销 Token
  configService.revokeToken(token);
  assert.strictEqual(configService.validateToken(token), false, '吊销后 Token 校验失效');

  // 重启验证吊销已同步落盘
  configService.tokens.clear();
  configService.loadTokens();
  assert.strictEqual(configService.validateToken(token), false, 'SQLite 中吊销状态保持一致');
  console.log('✔ 管理员 Token 会话在 SQLite 中增删查生命周期验证通过');

  // 7. 验证旧 JSON 文件自动迁移与清理机制
  console.log('\n--- 7. 验证旧版 JSON 文件自动平滑迁移至 SQLite ---');
  const dummyLegacyFile = path.join(__dirname, '..', 'data', 'rooms_storage.json');
  const dummyTokensFile = path.join(__dirname, '..', 'data', 'admin_tokens.json');
  
  // 清空 DB 方便测试迁移
  db.clearPersistentRooms();
  db.clearTokens();

  // 写入旧格式 JSON
  const dummyLegacyRooms = [{
    id: 'MIG001',
    name: '迁移测试房间',
    createdAt: Date.now() - 10000,
    lastJoinedAt: Date.now() - 5000,
    playlist: [{ id: 999, name: '迁移老歌', duration: 180 }],
    currentIndex: 0,
    bitrate: 320000,
    isTemporary: false
  }];
  fs.writeFileSync(dummyLegacyFile, JSON.stringify(dummyLegacyRooms, null, 2), 'utf-8');

  const dummyLegacyTokens = [{
    token: 'legacy_admin_token_test_1234567890',
    createdAt: Date.now(),
    expiresAt: Date.now() + 100000
  }];
  fs.writeFileSync(dummyTokensFile, JSON.stringify(dummyLegacyTokens, null, 2), 'utf-8');

  // 触发自动迁移
  db.migrateLegacyJson();

  // 检查 SQLite 数据
  const migratedRooms = db.getPersistentRooms();
  assert.strictEqual(migratedRooms.length, 1);
  assert.strictEqual(migratedRooms[0].id, 'MIG001');
  assert.strictEqual(migratedRooms[0].name, '迁移测试房间');
  assert.strictEqual(migratedRooms[0].playlist.length, 1);

  const migratedTokens = db.loadTokens();
  assert.strictEqual(migratedTokens.has('legacy_admin_token_test_1234567890'), true);

  // 检查旧 JSON 文件是否已安全删除
  assert.strictEqual(fs.existsSync(dummyLegacyFile), false, 'rooms_storage.json 应已被自动删除');
  assert.strictEqual(fs.existsSync(dummyTokensFile), false, 'admin_tokens.json 应已被自动删除');
  console.log('✔ 旧版 JSON 数据成功平滑迁移至 SQLite，且自动清理旧 JSON 文件');

  // 清理测试产生的数据
  db.clearPersistentRooms();
  db.clearTokens();
  roomManager.rooms.clear();

  // 停止时钟以防阻塞退出
  roomManager.stopGlobalClock();

  console.log('\n========================================');
  console.log('🎉 所有 SQLite 数据库持久化专项测试全部通过！');
  console.log('========================================\n');
  process.exit(0);
}

runSqliteTests().catch(err => {
  console.error('❌ SQLite 测试失败:', err);
  process.exit(1);
});
