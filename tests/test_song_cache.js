// Run via tests/run.js. Stub the music service boundary and verify the global
// song cache: rooms share one record per song id, playlists persist only ids,
// the next track is prefetched, and a broken URL refresh replaces the shared entry.
const assert = require('node:assert/strict');
const { withServer, nextEvent } = require('./harness');

const serviceId = require.resolve('../services/neteaseApi');
const calls = [];
require.cache[serviceId] = { id: serviceId, filename: serviceId, loaded: true, exports: {
  async getSongUrl(songId, br, options = {}) {
    calls.push({ id: String(songId), br, force: !!options.force });
    return { success: true, url: `http://media.invalid/${songId}/${calls.length}.mp3`, br };
  }
} };

const songStore = require('../services/songStore');
const db = require('../services/db');

const shared = { id: 501, name: '共享歌曲', artists: '共享歌手', album: '共享专辑', cover: 'https://cover.invalid/501.jpg', duration: 200 };
const shortSongs = [
  { id: 601, name: '短歌一', artists: '短歌手', album: '短专辑', cover: 'https://cover.invalid/601.jpg', duration: 2 },
  { id: 602, name: '短歌二', artists: '短歌手', album: '短专辑', cover: 'https://cover.invalid/602.jpg', duration: 2 }
];

withServer(async ({ guest, connect, roomManager }) => {
  // ---- 1. 跨房间共享同一首歌的缓存 ----
  const roomA = roomManager.createRoom('缓存房间A', '房主A', { isTemporary: true }, 'socket_a', 'guest_a');
  await roomManager.addMember(roomA.id, 'socket_a', '房主A', 'guest_a');
  await roomManager.addSongs(roomA.id, [shared]);
  assert.equal(calls.length, 1, 'first play resolves once');
  const urlA = roomManager.getRoomState(roomA).currentSong.url;
  assert.equal(urlA, 'http://media.invalid/501/1.mp3');

  const roomB = roomManager.createRoom('缓存房间B', '房主B', { isTemporary: true }, 'socket_b', 'guest_b');
  await roomManager.addSongs(roomB.id, [shared]);
  assert.equal(calls.length, 1, 'second room must reuse the shared cache');
  const stateB = roomManager.getRoomState(roomB);
  assert.equal(stateB.currentSong.url, urlA);
  assert.equal(stateB.currentSong.name, shared.name);
  assert.equal(stateB.currentSong.cover, shared.cover);
  assert.equal(stateB.currentSong.duration, shared.duration);
  // 歌单条目只保存引用（运行期可能带一条解析结果，但绝不存歌曲元数据）。
  assert.ok(!('name' in roomB.playlist[0]) && !('cover' in roomB.playlist[0]) && !('artists' in roomB.playlist[0]));
  assert.equal(roomB.playlist[0].id, '501');

  // ---- 2. 长期房间落库只保存歌曲 ID，重启后按 ID 水合 ----
  const persistent = roomManager.createRoom('持久房间', '房主P', { isTemporary: false }, 'socket_p', 'guest_p');
  await roomManager.addSongs(persistent.id, [shared, shortSongs[1]]);
  roomManager.savePersistentRooms();
  const stored = db.getPersistentRooms().find(r => r.id === persistent.id);
  assert.deepEqual(stored.playlist.map(item => item.id), ['501', '602']);
  for (const item of stored.playlist) {
    assert.ok(!('name' in item) && !('url' in item) && !('cover' in item), 'playlist rows carry references only');
  }
  // 进程内缓存清空后仍能从 SQLite 恢复元数据
  songStore.clearMemory();
  roomManager.rooms.delete(persistent.id);
  roomManager.loadPersistentRooms();
  const restored = roomManager.getRoom(persistent.id);
  const restoredState = roomManager.getRoomState(restored);
  assert.equal(restoredState.playlist[0].name, shared.name);
  assert.equal(restoredState.playlist[0].cover, shared.cover);
  assert.equal(restoredState.playlist[0].duration, 200);
  assert.equal(restoredState.playlist[0].url, urlA, 'cached direct URL is reused after restart');

  // ---- 3. 直链刷新会覆盖全局缓存，其他房间立即受益 ----
  const before = calls.length;
  await roomManager.refreshSongUrl(roomA.id, roomA.playlist[0].uid, 'socket_a');
  assert.equal(calls.length, before + 1);
  assert.equal(calls.at(-1).force, true, 'refresh must bypass the optimistic cache');
  const refreshedUrl = roomManager.getRoomState(roomA).currentSong.url;
  assert.notEqual(refreshedUrl, urlA);
  const roomC = roomManager.createRoom('缓存房间C', '房主C', { isTemporary: true }, 'socket_c', 'guest_c');
  await roomManager.addSongs(roomC.id, [shared]);
  assert.equal(calls.length, before + 1, 'refreshed URL is served from cache');
  assert.equal(roomManager.getRoomState(roomC).currentSong.url, refreshedUrl);

  // ---- 4. 快播完时预取下一首并广播，切歌复用预取结果 ----
  const owner = await connect(await guest('预取房主'));
  const created = nextEvent(owner, 'created_room_success');
  owner.emit('create_room', { roomName: '预取房间', isTemporary: true, bitrate: 320000 });
  const roomId = (await created).roomId;
  const songCallsBefore = calls.length;
  const prefetched = nextEvent(owner, 'song_url_prefetched', payload => payload.songId === String(shortSongs[1].id));
  await roomManager.addSongs(roomId, shortSongs, '预取房主', owner.id);
  const prefetch = await prefetched;
  assert.ok(prefetch.url, 'prefetched payload carries a direct URL');
  assert.equal(prefetch.streamUrl, `/api/stream?id=${shortSongs[1].id}&br=320000`);
  assert.equal(calls.length, songCallsBefore + 2, 'current song plus one prefetch');
  const prefetchState = roomManager.getRoomState(roomManager.getRoom(roomId));
  assert.equal(prefetchState.playlist[1].url, prefetch.url);

  // 自然播完后切到下一首，应直接复用预取结果，不再请求上游。
  const switched = nextEvent(owner, 'song_changed', payload => String(payload.currentSong?.id) === String(shortSongs[1].id));
  const songChanged = await switched;
  assert.equal(songChanged.currentSong.url, prefetch.url);
  assert.equal(calls.length, songCallsBefore + 2, 'switch reuses the prefetched URL');
  owner.disconnect();

  // ---- 5. 预取不重复发起上游请求 ----
  const roomD = roomManager.createRoom('预取去重', '房主D', { isTemporary: true }, 'socket_d', 'guest_d');
  await roomManager.addSongs(roomD.id, shortSongs);
  const cachedCalls = calls.length;
  await roomManager.prefetchNextSong(roomD, 1);
  assert.equal(calls.length, cachedCalls, 'prefetch prefers the shared cache');
  assert.equal(songStore.stats().songs > 0, true);
});
