const assert = require('node:assert/strict');
const { withServer, operation, nextEvent } = require('./harness');

withServer(async ({ guest, connect, request }) => {
  const owner = await connect(await guest('用户A'));
  const member = await connect(await guest('用户B'));
  const { roomId } = await operation(owner, 'create_room', { roomName: '同步测试房间' }, 'created_room_success');
  const rooms = await (await request('/api/rooms')).json();
  assert.equal(rooms.success, true);
  assert.ok(rooms.rooms.some(r => r.id === roomId));
  const joined = await operation(member, 'join_room', { roomId }, 'room_state');
  assert.equal(joined.memberCount, 2);

  for (const song of [{ id: 11, name: '晴天', duration: 0 }, { id: 22, name: '海阔天空', duration: 324 }]) {
    const [state, ack] = await Promise.all([
      nextEvent(member, 'room_state', s => String(s.playlist.at(-1)?.id) === String(song.id)),
      owner.timeout(5000).emitWithAck('add_to_playlist', { roomId, song })
    ]);
    assert.equal(ack.success, true);
    assert.equal(ack.songItem.addedBy, '用户A');
    assert.ok(state.currentSong.url);
    assert.equal(state.currentSong.id, '11');
  }
  const uid = (await operation(owner, 'toggle_playback', { roomId, isPlaying: true }, 'playback_sync', member)).songUid;
  const timed = await operation(owner, 'report_duration', { songUid: uid, duration: 270 }, 'room_state', member, s => s.currentSong?.duration === 270);
  assert.equal(timed.currentSong.id, '11');
  const reordered = await operation(owner, 'reorder_playlist', { roomId, fromIndex: 1, toIndex: 0 }, 'room_state', member);
  assert.deepEqual(reordered.playlist.map(s => s.id), ['22', '11']);
  assert.equal(reordered.currentSong.id, '11');
  const sync = await operation(owner, 'seek_playback', { roomId, seconds: 5 }, 'playback_sync', member);
  assert.equal(sync.songUid, reordered.currentSong.uid);
  assert.equal(sync.anchorSeconds, 5);

  const summary = (await (await request(`/api/room/${roomId}`)).json()).state;
  assert.equal(summary.id, roomId);
  assert.equal(summary.name, joined.name);
  for (const field of ['playlist', 'members', 'currentSong', 'ownerUserId', 'passwordHash', 'recoveryCode']) {
    assert.ok(!(field in summary), `public preview must not expose ${field}`);
  }
}).catch(err => { console.error(err); process.exitCode = 1; });
