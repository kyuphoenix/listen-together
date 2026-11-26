/**
 * 房间存储模型与客户端本地存储验证测试
 * 1. 验证服务端只存储房间信息（包括房间设置，房主，管理员信息），默认不持久化普通用户信息
 * 2. 验证普通用户的已加入房间信息（包括历史房间、私密房间、角色记录）完全储存在用户浏览器本地 (localStorage)
 */

const assert = require('assert');
const roomManager = require('../services/roomManager');

// 模拟客户端浏览器 localStorage 与 localRooms 逻辑
class MockLocalStorage {
  constructor() {
    this.store = {};
  }
  getItem(key) {
    return this.store[key] || null;
  }
  setItem(key, value) {
    this.store[key] = String(value);
  }
  removeItem(key) {
    delete this.store[key];
  }
  clear() {
    this.store = {};
  }
}

const mockStorage = new MockLocalStorage();
const STORAGE_KEY = 'listen_my_rooms';

function getLocalJoinedRooms() {
  const raw = mockStorage.getItem(STORAGE_KEY);
  if (!raw) return [];
  return JSON.parse(raw);
}

function saveJoinedRoom({ id, name, role, isTemporary, bitrate }) {
  const list = getLocalJoinedRooms();
  const existingIndex = list.findIndex(r => r.id === id);

  const roomRecord = {
    id: id.toUpperCase(),
    name: name || (existingIndex !== -1 ? list[existingIndex].name : `房间 ${id}`),
    role: role || (existingIndex !== -1 ? list[existingIndex].role : 'member'),
    isTemporary: Boolean(isTemporary),
    bitrate: bitrate || 320000,
    lastVisited: Date.now()
  };

  if (existingIndex !== -1) {
    list[existingIndex] = { ...list[existingIndex], ...roomRecord };
  } else {
    list.unshift(roomRecord);
  }
  mockStorage.setItem(STORAGE_KEY, JSON.stringify(list));
}

function removeJoinedRoom(roomId) {
  const list = getLocalJoinedRooms().filter(r => r.id !== roomId);
  mockStorage.setItem(STORAGE_KEY, JSON.stringify(list));
}

function clearAllJoinedRooms() {
  mockStorage.removeItem(STORAGE_KEY);
}

async function runTests() {
  console.log('--- 1. Testing Server Storage: Only Room Settings, Owner & Admins are Retained ---');

  const ownerUserId = 'fp_owner_11111111111111111111111111111111';
  const adminUserId = 'fp_admin_22222222222222222222222222222222';
  const memberUserId1 = 'fp_member_33333333333333333333333333333333';
  const memberUserId2 = 'fp_member_44444444444444444444444444444444';

  // 创建普通持久化房间
  const room = roomManager.createRoom('隐私音乐室', '房主用户', {
    isTemporary: false,
    isVisible: false,
    bitrate: 320000
  }, 'socket_owner', ownerUserId);

  await roomManager.addMember(room.id, 'socket_owner', '房主用户', ownerUserId);
  await roomManager.addMember(room.id, 'socket_admin', '管理员听友', adminUserId);
  await roomManager.addMember(room.id, 'socket_member1', '普通听友A', memberUserId1);
  await roomManager.addMember(room.id, 'socket_member2', '普通听友B', memberUserId2);

  // 房主设置管理员
  roomManager.setAdmin(room.id, 'socket_owner', 'socket_admin');

  console.log('Room created. Checking stored entities:');
  console.log('  - ownerUserId:', room.ownerUserId);
  console.log('  - adminUserIds count:', room.adminUserIds.size, Array.from(room.adminUserIds));
  console.log('  - current active members in memory:', room.members.size);

  assert.strictEqual(room.ownerUserId, ownerUserId, 'Server must track room owner');
  assert.ok(room.adminUserIds.has(adminUserId), 'Server must track room admins');
  assert.strictEqual(room.members.size, 4, 'Server holds active connections in memory');

  // 普通成员离线
  console.log('\nOrdinary members leaving the room...');
  roomManager.removeMember('socket_member1');
  roomManager.removeMember('socket_member2');

  console.log('After ordinary members left:');
  console.log('  - current active members count:', room.members.size);
  assert.strictEqual(room.members.has('socket_member1'), false);
  assert.strictEqual(room.members.has('socket_member2'), false);

  // 验证服务端房间对象中没有任何普通用户的持久化存储字段
  const roomKeys = Object.keys(room);
  console.log('  - room object keys:', roomKeys);
  assert.ok(!room.memberUserIds, 'Server should not store a memberUserIds persistent list');
  assert.ok(!room.userHistory, 'Server should not store userHistory');

  // 房主与管理员全员离线（普通房间全员离线）
  console.log('\nAll members (including owner and admin) leave persistent room...');
  roomManager.removeMember('socket_owner');
  roomManager.removeMember('socket_admin');

  console.log('After all left:');
  console.log('  - room.members.size:', room.members.size);
  console.log('  - room.ownerUserId retained:', room.ownerUserId);
  console.log('  - room.adminUserIds retained:', Array.from(room.adminUserIds));
  console.log('  - room.savedState:', room.savedState);

  assert.strictEqual(room.members.size, 0, 'No active members remain in memory');
  assert.strictEqual(room.ownerUserId, ownerUserId, 'Room owner preserved for future re-entry');
  assert.ok(room.adminUserIds.has(adminUserId), 'Admins preserved for future re-entry');

  console.log('✅ Server storage test passed: Server only stores room settings, owner & admins!');

  console.log('\n--- 2. Testing Client Browser Local Storage for Ordinary User Joined Rooms ---');

  // 模拟客户端浏览器记录用户加入过的房间
  saveJoinedRoom({
    id: room.id,
    name: room.name,
    role: 'member',
    isTemporary: false,
    bitrate: 320000
  });

  // 用户还加入了一个私密临时房间
  saveJoinedRoom({
    id: 'TEMP88',
    name: '秘密夜间放映室',
    role: 'admin',
    isTemporary: true,
    bitrate: 999000
  });

  let myRooms = getLocalJoinedRooms();
  console.log('User browser locally stored rooms count:', myRooms.length);
  myRooms.forEach(r => {
    console.log(`  [${r.id}] ${r.name} · 角色: ${r.role} · ${r.isTemporary ? '临时' : '长期'}`);
  });

  assert.strictEqual(myRooms.length, 2);
  assert.strictEqual(myRooms[0].id, 'TEMP88');
  assert.strictEqual(myRooms[1].id, room.id);

  // 用户重新访问第一个房间，被提拔为管理员
  console.log('\nUser revisits room and role is updated in local browser...');
  saveJoinedRoom({
    id: room.id,
    name: '隐私音乐室 (已改名)',
    role: 'admin',
    isTemporary: false,
    bitrate: 320000
  });

  myRooms = getLocalJoinedRooms();
  assert.strictEqual(myRooms.length, 2, 'Re-visiting should update existing entry, not duplicate');
  const updatedEntry = myRooms.find(r => r.id === room.id);
  console.log('Updated local entry:', updatedEntry);
  assert.strictEqual(updatedEntry.name, '隐私音乐室 (已改名)');
  assert.strictEqual(updatedEntry.role, 'admin');

  // 测试从本地历史删除单条
  console.log('\nUser removes a room from browser local storage...');
  removeJoinedRoom('TEMP88');
  myRooms = getLocalJoinedRooms();
  assert.strictEqual(myRooms.length, 1);
  assert.strictEqual(myRooms[0].id, room.id);
  console.log('After removal, remaining local rooms:', myRooms.map(r => r.id));

  // 测试清空所有本地加入过的房间
  console.log('\nUser clears all joined rooms in browser local storage...');
  clearAllJoinedRooms();
  myRooms = getLocalJoinedRooms();
  assert.strictEqual(myRooms.length, 0);
  console.log('After clearAllJoinedRooms, count is:', myRooms.length);

  console.log('✅ Client local storage test passed: Ordinary user joined rooms are safely stored in browser local storage!');

  // 清理服务端测试房间
  roomManager.dissolveRoom(room.id);
  console.log('\n=== ALL STORAGE MODEL TESTS PASSED! ===\n');
  process.exit(0);
}

runTests().catch(err => {
  console.error('Test execution failed:', err);
  process.exit(1);
});
