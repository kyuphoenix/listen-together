const assert = require('node:assert/strict');
const { withServer, operation } = require('./harness');

withServer(async ({ guest, connect, request }) => {
  const owner = await connect(await guest('房主小王'));
  const memberCookie = await guest('听友小李');
  const member = await connect(memberCookie);
  const lobby = async () => (await (await request('/api/rooms')).json()).rooms;
  const { roomId } = await operation(owner, 'create_room', {
    roomName: '机密测试空间', isVisible: false, isTemporary: true, bitrate: 128000
  }, 'created_room_success');
  assert.ok(!(await lobby()).some(r => r.id === roomId));
  const joined = await operation(member, 'join_room', { roomId }, 'room_state');
  const role = (state, socket) => state.members.find(m => m.socketId === socket.id)?.role;
  assert.equal(role(joined, owner), 'owner');
  assert.equal(role(joined, member), 'member');
  for (const [cmd, details] of [['toggle_playback', { isPlaying: true }], ['skip_song', { direction: 1 }]]) {
    assert.match((await operation(member, cmd, { roomId, ...details }, 'error_message')).message, /权限/);
  }
  const promoted = await operation(owner, 'set_admin', { roomId, targetSocketId: member.id }, 'room_state', member);
  assert.equal(role(promoted, member), 'admin');
  const secondTab = await connect(memberCookie);
  const tabs = await operation(secondTab, 'join_room', { roomId }, 'room_state');
  assert.equal(role(tabs, secondTab), 'admin');
  assert.equal(role(tabs, member), 'admin', 'joining from a second tab must not evict the first');
  const resumed = await operation(member, 'toggle_playback', { roomId, isPlaying: true }, 'room_state', secondTab);
  assert.equal(resumed.isPlaying, true);
  const revoked = await operation(owner, 'revoke_admin', { roomId, targetSocketId: secondTab.id }, 'room_state', secondTab);
  assert.equal(role(revoked, member), 'member');
  assert.equal(role(revoked, secondTab), 'member');
  const settings = { name: '已公开', isVisible: true, bitrate: 1999000 };
  const updated = await operation(owner, 'update_room_settings', { roomId, settings }, 'room_state', secondTab);
  for (const [key, value] of Object.entries(settings)) assert.equal(updated[key], value);
  assert.equal((await lobby()).find(r => r.id === roomId)?.bitrate, settings.bitrate);

  // Wait for server-confirmed departures instead of sleeping between socket operations.
  for (const [socket, remaining] of [[member, 2], [secondTab, 1]]) {
    await operation(socket, 'leave_room', {}, 'room_state', owner, s => s.memberCount === remaining);
  }
  await operation(owner, 'leave_room', {}, 'rooms_updated', owner, rooms => !rooms.some(r => r.id === roomId));
  assert.equal((await operation(member, 'join_room', { roomId }, 'error_message')).code, 'ROOM_NOT_FOUND');

  const persistent = (await operation(owner, 'create_room', { roomName: '长期自留地', isTemporary: false }, 'created_room_success')).roomId;
  const add = await owner.timeout(5000).emitWithAck('add_to_playlist', {
    roomId: persistent, song: { id: 42, name: '起风了', duration: 325 }
  });
  assert.equal(add.success, true);
  const seek = await operation(owner, 'seek_playback', { roomId: persistent, seconds: 77 }, 'playback_sync');
  assert.equal(seek.anchorSeconds, 77);
  await operation(owner, 'leave_room', {}, 'rooms_updated', owner, rooms => rooms.some(r => r.id === persistent && r.memberCount === 0));
  const restored = await operation(member, 'join_room', { roomId: persistent }, 'room_state');
  assert.equal(restored.isPlaying, true);
  assert.ok(restored.currentSeconds >= 77 && restored.currentSeconds < 82);
  assert.equal(restored.currentSong.id, '42');
  assert.ok(restored.currentSong.url);
  // 直链来自全局乐观缓存：同一首歌在有效期内复用同一条地址，减少上游解析。
  assert.equal(restored.currentSong.url, add.songItem.url);
}).catch(err => { console.error(err); process.exitCode = 1; });
