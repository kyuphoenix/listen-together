const assert = require('node:assert/strict');
const http = require('node:http');
const { once } = require('node:events');
const { withServer, operation } = require('./harness');
const music = require('../services/neteaseApi');
const db = require('../services/db');
const config = require('../services/configService');

withServer(async ({ guest, connect, request, roomManager: manager }) => {
  const owner = await connect(await guest('房主A'));
  const { roomId } = await operation(owner, 'create_room', { roomName: '时钟测试房间' }, 'created_room_success');
  const room = manager.getRoom(roomId);
  assert.equal(room.anchorSeconds, 0);
  assert.ok(room.anchorTimestamp > 0);
  room.playlist.push({ uid: 'song_1', id: 111, name: '测试歌曲', duration: 200 });
  room.currentIndex = 0;
  room.isPlaying = true;
  room.anchorSeconds = 10;
  room.anchorTimestamp = Date.now() - 5000;
  const seconds = manager.getCurrentPlaybackSeconds(room);
  assert.ok(seconds >= 15 && seconds < 15.5);
  let packets = 0;
  owner.on('playback_sync', () => packets++);
  await new Promise(resolve => setTimeout(resolve, 3100));
  assert.ok(packets <= 1, `expected only low-frequency calibration, received ${packets} packets`);

  const version = room.version;
  manager.seekPlayback(roomId, 60, owner.id);
  assert.equal(room.version, version + 1);
  assert.equal(room.anchorSeconds, 60);
  room.playlist.push({ uid: 'song_2', id: 222, duration: 180 }, { uid: 'song_3', id: 333, duration: 210 });
  // Deliberately finish the older request last. Its stale URL must never be committed.
  let finishSlow;
  const original = music.getSongUrl;
  music.getSongUrl = id => id === 222 ? new Promise(resolve => { finishSlow = resolve; }) : original(id);
  try {
    const slow = manager.resolveSongAndAdvance(room, 1);
    await manager.resolveSongAndAdvance(room, 2);
    finishSlow({ url: 'stale-url' });
    await slow;
    assert.equal(room.currentIndex, 2);
    assert.equal(room.playlist[1].url, undefined);
    assert.ok(room.playlist[2].url);
    assert.ok(room.version >= version + 3);
  } finally { music.getSongUrl = original; }

  const temp = manager.createRoom('临时房间', '房主T', { isTemporary: true }, 's1', 'guest_temp');
  manager.savePersistentRooms();
  const saved = db.getPersistentRooms();
  assert.equal(saved.find(r => r.id === roomId).playlist.length, 3);
  assert.ok(!saved.some(r => r.id === temp.id));
  manager.rooms.clear();
  manager.loadPersistentRooms();
  assert.equal(manager.rooms.size, 1);
  const restored = manager.getRoom(roomId);
  assert.equal(restored.name, '时钟测试房间');
  assert.equal(restored.playlist.length, 3);
  assert.equal(restored.isPlaying, false);

  const password = 'MyTopSecretPassword_2026';
  const secure = manager.createRoom('绝密房间', '房主S', { password }, 's2', 'guest_secure');
  assert.equal(secure.password, undefined);
  assert.match(secure.passwordHash, /^[0-9a-f]{64}$/);
  assert.notEqual(secure.passwordHash, password);
  const member = await connect(await guest('好友小张'));
  const denied = await operation(member, 'join_room', { roomId: secure.id, password: 'wrong' }, 'password_required');
  assert.equal(denied.code, 'WRONG_PASSWORD');
  assert.equal((await operation(member, 'join_room', { roomId: secure.id, password }, 'joined_room_success')).roomId, secure.id);
  assert.equal(config.verifyPassword('admin'), true);
  assert.equal(config.verifyPassword('wrong'), false);

  // The real /api/stream route, backed by a local audio origin rather than an external CDN.
  let range;
  const origin = http.createServer((req, res) => {
    range = req.headers.range;
    res.writeHead(206, { 'content-range': 'bytes 1-3/5', 'content-length': '3' });
    res.end('bcd');
  }).listen(0, '127.0.0.1');
  await once(origin, 'listening');
  try {
    music.getSongUrl = async () => ({ url: `http://127.0.0.1:${origin.address().port}/sample` });
    const response = await request('/api/stream?id=111', { headers: { Range: 'bytes=1-3' } });
    assert.equal(response.status, 206);
    assert.equal(response.headers.get('content-range'), 'bytes 1-3/5');
    assert.equal(await response.text(), 'bcd');
    assert.equal(range, 'bytes=1-3');
  } finally {
    music.getSongUrl = original;
    await new Promise(resolve => origin.close(resolve));
  }
}).catch(err => { console.error(err); process.exitCode = 1; });
