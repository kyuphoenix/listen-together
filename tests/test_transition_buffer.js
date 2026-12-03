const assert = require('node:assert/strict');
const roomManager = require('../services/roomManager');
const music = require('../services/neteaseApi');
const songStore = require('../services/songStore');

async function testTransitionBuffer() {
  console.log('=== test_transition_buffer ===');

  // 1. 创建测试房间并加入歌曲
  const room = roomManager.createRoom('切歌缓冲测试房', '测试房主', { isTemporary: true }, 'socket_owner', 'user_owner');
  room.members.set('socket_owner', { socketId: 'socket_owner', userId: 'user_owner', role: 'owner' });
  room.playlist = [
    { uid: 'song_a', id: '1001', name: '歌曲A', duration: 10 },
    { uid: 'song_b', id: '1002', name: '歌曲B', duration: 20 }
  ];
  room.currentIndex = 0;
  room.isPlaying = true;

  // 模拟直链解析
  songStore.putAudio('1002', 320000, { url: 'http://test.local/1002.mp3', duration: 20 });

  // 2. 执行切歌，验证未来缓冲锚点
  const beforeAdvance = Date.now();
  await roomManager.resolveSongAndAdvance(room, 1);
  const afterAdvance = Date.now();

  assert.equal(room.currentIndex, 1);
  assert.equal(room.anchorSeconds, 0);
  assert.ok(room.anchorTimestamp >= beforeAdvance + 3800, 'anchorTimestamp should be ~4000ms in the future');
  assert.ok(room.anchorTimestamp <= afterAdvance + 4200, 'anchorTimestamp upper bound');

  // 3. 验证在缓冲期内，getCurrentPlaybackSeconds 始终稳定返回 0
  const curSec = roomManager.getCurrentPlaybackSeconds(room);
  assert.equal(curSec, 0, 'current playback seconds during transition buffer must be 0');

  // 4. 验证 getRoomState 下发的当前秒数与锚点
  const state = roomManager.getRoomState(room);
  assert.equal(state.currentSeconds, 0);
  assert.equal(state.anchorSeconds, 0);
  assert.equal(state.anchorTimestamp, room.anchorTimestamp);
  assert.ok(state.serverTime > 0);

  // 5. 验证单曲循环结束时，同样设立未来缓冲锚点
  room.playlist = [{ uid: 'song_single', id: '9999', name: '单曲循环', duration: 5 }];
  room.currentIndex = 0;
  room.anchorSeconds = 5;
  room.anchorTimestamp = Date.now() - 5500;
  songStore.upsert({ id: '9999', duration: 5 });

  roomManager.onClockTick();

  assert.equal(room.anchorSeconds, 0);
  assert.ok(room.anchorTimestamp > Date.now() + 2000, 'single loop should have future anchor buffer');
  assert.equal(roomManager.getCurrentPlaybackSeconds(room), 0);

  // 再次时钟 tick，因处于缓冲期（curSeconds=0 < duration），绝不会重复触发切歌
  const anchorBeforeTick = room.anchorTimestamp;
  roomManager.onClockTick();
  assert.equal(room.anchorTimestamp, anchorBeforeTick, 'subsequent clock ticks during buffer window must not retrigger advance');

  // 6. 验证封面与媒体 URL 自动升级为 HTTPS（防御 Cloudflare Tunnel Mixed Content）
  const records = require('../services/musicRecords');
  const [songMeta] = records.songRecords([{ id: 12345, name: '测试', al: { picUrl: 'http://p1.music.126.net/abc/123.jpg' } }]);
  assert.equal(songMeta.cover, 'https://p1.music.126.net/abc/123.jpg');

  // 7. 验证 playSongAt 切歌与缓冲
  await roomManager.playSongAt(room.id, 0, 'socket_owner');
  assert.equal(room.currentIndex, 0);
  assert.ok(room.anchorTimestamp > Date.now() + 2000);

  // 8. 验证 Hi-Res 音质自适应缓冲窗口与主控就绪握手（方案2）
  const hiresRoom = roomManager.createRoom('Hi-Res测试房', '房主', { isTemporary: true, level: 'hires' }, 'socket_owner', 'user_owner');
  hiresRoom.members.set('socket_owner', { socketId: 'socket_owner', userId: 'user_owner', role: 'owner' });
  hiresRoom.playlist = [
    { uid: 'song_hires_1', id: '2001', name: 'Hi-Res歌曲1', duration: 180 }
  ];
  songStore.putAudio('2001', 1999000, { url: 'http://test.local/2001.flac', duration: 180, br: 1999000 });
  await roomManager.resolveSongAndAdvance(hiresRoom, 0);
  assert.equal(hiresRoom.waitingBuffer, true, 'Hi-Res room should start in waitingBuffer state');
  assert.ok(hiresRoom.anchorTimestamp >= Date.now() + 7500, 'Hi-Res room default transition delay should be ~8000ms');

  // 主控就绪握手：客户端 canplay 上报就绪后，锚点时间应立即收敛至当前时间+500ms，并从 0 秒开播
  const readyBefore = Date.now();
  roomManager.confirmBufferReady(hiresRoom.id, 'song_hires_1', 'socket_owner');
  assert.equal(hiresRoom.waitingBuffer, false);
  assert.equal(hiresRoom.anchorSeconds, 0);
  assert.ok(hiresRoom.anchorTimestamp >= readyBefore + 450 && hiresRoom.anchorTimestamp <= readyBefore + 700, 'anchorTimestamp snapped to now+500ms on buffer ready');

  // 9. 验证激进提前预取时序（方案4：Hi-Res 提前 50 秒，标准音质提前 25 秒）
  assert.equal(roomManager.getPrefetchLeadSeconds(hiresRoom, 200), 50, 'Hi-Res should aggressively prefetch 50s in advance');
  assert.equal(roomManager.getPrefetchLeadSeconds(room, 200), 25, 'Standard should prefetch 25s in advance');
  assert.ok(roomManager.getPrefetchLeadSeconds(hiresRoom, 10) >= 15, 'Short duration songs maintain safety margin');

  // 10. 验证 favicon 与 PWA 图标及 CSP upgrade-insecure-requests 配置
  const fs = require('node:fs');
  const path = require('node:path');
  const pub = path.join(__dirname, '../public');
  assert.ok(fs.existsSync(path.join(pub, 'favicon.ico')));
  assert.ok(fs.existsSync(path.join(pub, 'favicon.svg')));
  assert.ok(fs.existsSync(path.join(pub, 'favicon-96x96.png')));
  assert.ok(fs.existsSync(path.join(pub, 'apple-touch-icon.png')));
  assert.ok(fs.existsSync(path.join(pub, 'site.webmanifest')));
  const html = fs.readFileSync(path.join(pub, 'index.html'), 'utf8');
  assert.ok(html.includes('href="/favicon.ico"'));
  assert.ok(html.includes('href="/site.webmanifest"'));
  assert.ok(html.includes('upgrade-insecure-requests'));

  console.log('✔ Transition lead-in buffer, buffer-ready handshake, and aggressive prefetch logic verified successfully!');
}

testTransitionBuffer().catch(err => {
  console.error(err);
  process.exitCode = 1;
});
