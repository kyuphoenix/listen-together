const assert = require('node:assert/strict');
const { withServer, operation } = require('./harness');
const config = require('../services/configService');

withServer(async ({ guest, connect, request, roomManager }) => {
  assert.equal(roomManager.listRooms().length, 0, 'no default rooms');
  assert.equal(typeof config.getRawConfig().room.maxInactiveDays, 'number');
  config.updateConfig({ room: { maxInactiveDays: 14 } });
  assert.equal(config.getRawConfig().room.maxInactiveDays, 14);

  const ownerCookie = await guest('房主小张');
  const owner = await connect(ownerCookie);
  const member = await connect(await guest('听友小李'));
  const password = 'secret_pass_123';
  const { roomId } = await operation(owner, 'create_room', { roomName: '私密聚会音乐屋', password }, 'created_room_success');
  const room = roomManager.getRoom(roomId);
  assert.equal(room.hasPassword, true);
  assert.equal(room.password, undefined);
  assert.ok(room.passwordHash && room.passwordHash !== password);
  const [listed] = roomManager.listRooms();
  assert.equal(listed.hasPassword, true);
  assert.equal(listed.password, undefined);
  assert.equal(listed.passwordHash, undefined);

  const join = (fields, event) => operation(member, 'join_room', { roomId, ...fields }, event);
  assert.equal((await join({}, 'password_required')).code, 'NEED_PASSWORD');
  assert.equal((await join({ password: 'wrong' }, 'password_required')).code, 'WRONG_PASSWORD');
  assert.equal((await join({ password }, 'joined_room_success')).roomId, roomId);
  assert.equal(room.members.size, 2);
  assert.match((await operation(member, 'delete_room', { roomId }, 'error_message')).message, /房主|权限/);
  assert.ok(roomManager.getRoom(roomId));

  // A new socket can regain the owner's password exemption only with the same cookie.
  owner.disconnect();
  const returning = await connect(ownerCookie);
  assert.equal((await operation(returning, 'join_room', { roomId }, 'joined_room_success')).roomId, roomId);
  const deleted = await operation(returning, 'delete_room', { roomId }, 'room_deleted', member);
  assert.equal(deleted.roomId, roomId);
  assert.equal(roomManager.getRoom(roomId), null);
  assert.equal(roomManager.listRooms().length, 0);
  for (const [id, code, message] of [[roomId, 'ROOM_DELETED', '该房间已删除'], ['NON999', 'ROOM_NOT_FOUND', '找不到该房间']]) {
    const error = await join({ roomId: id }, 'error_message');
    assert.equal(error.code, code);
    assert.equal(error.message, message);
    const res = await request(`/api/room/${id}`);
    assert.equal(res.status, 404);
    const body = await res.json();
    assert.equal(body.code, code);
    assert.equal(body.message, message);
  }

  const inactive = roomManager.createRoom('老旧长期房间', '房主老周', { isTemporary: false }, 's1', 'guest_1');
  inactive.lastJoinedAt = Date.now() - 3 * 86400000;
  assert.equal(roomManager.checkInactiveRooms(7), 0);
  assert.ok(roomManager.getRoom(inactive.id));
  inactive.lastJoinedAt = Date.now() - 8 * 86400000;
  assert.equal(roomManager.checkInactiveRooms(7), 1);
  assert.equal(roomManager.getRoom(inactive.id), null);
}).catch(err => { console.error(err); process.exitCode = 1; });
