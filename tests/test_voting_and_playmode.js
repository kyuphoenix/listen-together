const assert = require('node:assert/strict');
const { withServer, operation, nextEvent } = require('./harness');
const songStore = require('../services/songStore');

withServer(async ({ guest, connect, roomManager }) => {
  const ownerCookie = await guest('房主');
  const owner = await connect(ownerCookie);

  const m1Cookie = await guest('听友1');
  const m1 = await connect(m1Cookie);

  const m2Cookie = await guest('听友2');
  const m2 = await connect(m2Cookie);

  // 1. 创建房间，指定 voteThreshold 为 60，loopMode 为 'consume'
  const { roomId } = await operation(owner, 'create_room', {
    roomName: '投票与单次播放测试室',
    isVisible: true,
    isTemporary: false,
    bitrate: 320000,
    voteThreshold: 60,
    loopMode: 'consume'
  }, 'created_room_success');

  // 2. 验证房间创建属性
  const initialRoom = roomManager.getRoom(roomId);
  assert.equal(initialRoom.voteThreshold, 60);
  assert.equal(initialRoom.loopMode, 'consume');

  // 3. 听友1与听友2加入房间
  await operation(m1, 'join_room', { roomId }, 'room_state');
  await operation(m2, 'join_room', { roomId }, 'room_state');

  const stateNow = roomManager.getRoomState(initialRoom);
  assert.equal(stateNow.members.length, 3);
  assert.equal(stateNow.voteThreshold, 60);
  assert.equal(stateNow.loopMode, 'consume');

  // 4. 房主添加3首歌到歌单
  const add1 = await owner.timeout(5000).emitWithAck('add_to_playlist', {
    roomId, song: { id: 101, name: '歌曲A', duration: 200 }
  });
  const add2 = await owner.timeout(5000).emitWithAck('add_to_playlist', {
    roomId, song: { id: 102, name: '歌曲B', duration: 180 }
  });
  const add3 = await owner.timeout(5000).emitWithAck('add_to_playlist', {
    roomId, song: { id: 103, name: '歌曲C', duration: 240 }
  });
  assert.equal(add1.success, true);
  assert.equal(add2.success, true);
  assert.equal(add3.success, true);

  assert.equal(initialRoom.playlist.length, 3);
  assert.equal(initialRoom.currentIndex, 0);

  // 5. 房主更新房间设置：修改 voteThreshold 为 50，修改 loopMode 为 'list'
  const updatedState = await operation(owner, 'update_room_settings', {
    roomId,
    settings: {
      name: '更新后的房间',
      voteThreshold: 50,
      loopMode: 'list'
    }
  }, 'room_state', owner, s => s.voteThreshold === 50 && s.loopMode === 'list');
  assert.equal(updatedState.voteThreshold, 50);
  assert.equal(updatedState.loopMode, 'list');
  assert.equal(initialRoom.voteThreshold, 50);
  assert.equal(initialRoom.loopMode, 'list');

  // 6. 普通成员发起切歌投票 (type: 'skip')
  // 房间目前3人，门槛50%。发起人m1投赞成（1/3 = 33.3% < 50%），因此不会立刻通过，会广播 vote_started
  const voteStartedPromise = nextEvent(m2, 'vote_started');
  m1.emit('initiate_vote', { roomId, type: 'skip' });
  const voteStartData = await voteStartedPromise;
  assert.equal(voteStartData.type, 'skip');
  assert.equal(voteStartData.targetSongName, '歌曲A');
  assert.equal(voteStartData.initiatorName, '听友1');
  assert.equal(voteStartData.currentApprovals, 1);
  assert.equal(voteStartData.totalMembers, 3);
  assert.equal(voteStartData.voteThreshold, 50);

  // 7. m2 进行投票表决 (approve) -> 赞成人数达到 2/3 (66.7% >= 50%) -> 投票通过并切歌
  const voteEndedPromise = nextEvent(owner, 'vote_ended');
  const songChangedPromise = nextEvent(owner, 'song_changed');
  m2.emit('cast_vote', {
    roomId,
    voteId: voteStartData.voteId,
    decision: 'approve'
  });
  const voteEndData = await voteEndedPromise;
  assert.equal(voteEndData.passed, true);
  assert.equal(voteEndData.type, 'skip');

  const songChangedData = await songChangedPromise;
  assert.equal(songChangedData.currentIndex, 1);
  assert.equal(initialRoom.currentIndex, 1);
  assert.equal(songChangedData.currentSong.name, '歌曲B');

  // 8. 测试删歌投票：m2 发起移出第3首歌（歌曲C）的投票
  const songCUid = add3.songItem.uid;
  const voteRemoveStartedPromise = nextEvent(m1, 'vote_started');
  m2.emit('initiate_vote', { roomId, type: 'remove_song', songUid: songCUid });
  const voteRemoveData = await voteRemoveStartedPromise;
  assert.equal(voteRemoveData.type, 'remove_song');
  assert.equal(voteRemoveData.targetSongName, '歌曲C');

  // 9. 投票未达标/超时结束测试：手动触发 concludeVote 模拟倒计时结束未达标
  const voteTimeoutEndedPromise = nextEvent(m1, 'vote_ended');
  roomManager.concludeVote(roomId, voteRemoveData.voteId, 'timeout');
  const voteTimeoutResult = await voteTimeoutEndedPromise;
  assert.equal(voteTimeoutResult.passed, false);
  // 歌曲C仍然留在歌单中
  assert.equal(initialRoom.playlist.some(s => s.uid === songCUid), true);

  // 10. 重新发起删歌投票并通过
  const voteRemove2StartedPromise = nextEvent(m1, 'vote_started');
  m2.emit('initiate_vote', { roomId, type: 'remove_song', songUid: songCUid });
  const voteRemove2Data = await voteRemove2StartedPromise;

  const voteRemove2EndedPromise = nextEvent(owner, 'vote_ended');
  m1.emit('cast_vote', {
    roomId,
    voteId: voteRemove2Data.voteId,
    decision: 'approve'
  });
  const voteRemove2Result = await voteRemove2EndedPromise;
  assert.equal(voteRemove2Result.passed, true);
  // 歌曲C已被移出歌单，歌单剩余2首
  assert.equal(initialRoom.playlist.some(s => s.uid === songCUid), false);
  assert.equal(initialRoom.playlist.length, 2);

  // 10.5 普通成员添加歌曲，并直接移除自己添加的歌曲（无需投票）
  const add4 = await m1.timeout(5000).emitWithAck('add_to_playlist', {
    roomId, song: { id: 104, name: '歌曲D', duration: 150 }
  });
  assert.equal(add4.success, true);
  const songDUid = add4.songItem.uid;
  assert.equal(initialRoom.playlist.some(s => s.uid === songDUid), true);

  // m2 (普通成员) 尝试直接移出 m1 添加的歌曲D -> 权限不足拒绝
  const errRemoveOther = await operation(m2, 'remove_song', { roomId, songUid: songDUid }, 'error_message');
  assert.match(errRemoveOther.message, /权限/);
  assert.equal(initialRoom.playlist.some(s => s.uid === songDUid), true);

  // m1 (普通成员本人) 直接移出自己添加的歌曲D -> 成功移出，无需投票
  const stateAfterSelfRemove = await operation(m1, 'remove_song', { roomId, songUid: songDUid }, 'room_state');
  assert.equal(stateAfterSelfRemove.playlist.some(s => s.uid === songDUid), false);
  assert.equal(initialRoom.playlist.some(s => s.uid === songDUid), false);

  // 11. 测试 consume 模式（播完即删）
  // 将播放模式改回 'consume'
  initialRoom.loopMode = 'consume';
  assert.equal(initialRoom.playlist.length, 2);
  // 当前正在播放第1首（歌曲B），设置其 duration = 10，anchorSeconds = 10，使其达到自然播放完成条件
  const songB = initialRoom.playlist[initialRoom.currentIndex];
  songStore.upsert({ id: songB.id, duration: 10 });
  initialRoom.anchorSeconds = 10;
  initialRoom.anchorTimestamp = Date.now() - 11000;
  initialRoom.isPlaying = true;

  // 模拟触发时钟 tick
  roomManager.onClockTick();

  // 歌曲B播完被移出歌单，此时歌单只剩下 歌曲A
  assert.equal(initialRoom.playlist.length, 1);
  const remainingSong = roomManager.hydrateSong(initialRoom, initialRoom.playlist[0]);
  assert.equal(remainingSong.name, '歌曲A');

  // 让最后剩下的歌曲A也自然播完
  const songA = initialRoom.playlist[0];
  songStore.upsert({ id: songA.id, duration: 5 });
  initialRoom.anchorSeconds = 5;
  initialRoom.anchorTimestamp = Date.now() - 6000;
  initialRoom.isPlaying = true;

  roomManager.onClockTick();

  // 歌单应该彻底变空，播放停止
  assert.equal(initialRoom.playlist.length, 0);
  assert.equal(initialRoom.currentIndex, -1);
  assert.equal(initialRoom.isPlaying, false);

  console.log('✅ All voting and playback mode tests passed successfully!');
}).catch(err => {
  console.error(err);
  process.exitCode = 1;
});
