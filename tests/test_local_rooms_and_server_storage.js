const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
require('./harness');
const roomManager = require('../services/roomManager');
const db = require('../services/db');

// Load the real browser ES module; stub only storage and unused DOM dependencies.
async function browserHistory() {
  const values = new Map();
  const context = vm.createContext({ console, localStorage: {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)), removeItem: key => values.delete(key)
  } });
  const file = path.join(__dirname, '../public/js/localRooms.js');
  const module = new vm.SourceTextModule(fs.readFileSync(file, 'utf8'), { context, identifier: file });
  const noop = () => {};
  const dependencies = {
    './state.js': { elements: {} }, './utils.js': { escapeHtml: noop, formatRelativeTime: noop, showToast: noop, formatBitrateLevel: noop },
    './audioPlayer.js': { unlockAudio: noop }, './room.js': { joinRoom: noop }
  };
  await module.link(name => {
    const exports = dependencies[name];
    return new vm.SyntheticModule(Object.keys(exports), function () {
      for (const [key, value] of Object.entries(exports)) this.setExport(key, value);
    }, { context });
  });
  await module.evaluate();
  return module.namespace;
}

async function browserAudioPlayer() {
  const values = new Map();
  const context = vm.createContext({ console, localStorage: {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)), removeItem: key => values.delete(key)
  } });
  const file = path.join(__dirname, '../public/js/audioPlayer.js');
  const module = new vm.SourceTextModule(fs.readFileSync(file, 'utf8'), { context, identifier: file });
  const noop = () => {};
  const fakeAudio = { volume: 0.8 };
  const fakeSlider = { value: '0.8' };
  const fakeIcon = { textContent: '🔊' };
  const dependencies = {
    './state.js': { state: {}, elements: { audioPlayer: fakeAudio, volumeSlider: fakeSlider, volumeIcon: fakeIcon } },
    './utils.js': { formatTime: noop, showToast: noop },
    './room.js': { joinRoom: noop },
    './playlist.js': { renderPlaylist: noop },
    './localRooms.js': { saveJoinedRoom: noop },
    './lyrics.js': { syncLyricsTime: noop, startLyricsRaf: noop, stopLyricsRaf: noop },
    './equalizer.js': { initEqualizerAudioChain: noop, resumeEqualizerContext: noop, setupEqualizerUI: noop }
  };
  await module.link(name => {
    const exports = dependencies[name] || {};
    return new vm.SyntheticModule(Object.keys(exports), function () {
      for (const [key, value] of Object.entries(exports)) this.setExport(key, value);
    }, { context });
  });
  await module.evaluate();
  return { ...module.namespace, fakeAudio, fakeSlider, fakeIcon, values };
}

async function test() {
  // These IDs are trusted room-manager fixtures, not client-supplied socket payloads.
  const room = roomManager.createRoom('隐私音乐室', '房主', { isTemporary: false, isVisible: false }, 's0', 'guest_owner');
  for (const [i, id] of ['guest_owner', 'guest_admin', 'guest_member_1', 'guest_member_2'].entries()) {
    await roomManager.addMember(room.id, `s${i}`, `听友${i}`, id);
  }
  roomManager.setAdmin(room.id, 's0', 's1');
  assert.equal(room.members.size, 4);
  for (const i of [2, 3, 0, 1]) roomManager.removeMember(`s${i}`);
  assert.equal(room.members.size, 0);
  const [saved] = db.getPersistentRooms();
  assert.equal(saved.ownerUserId, 'guest_owner');
  assert.deepEqual([...saved.adminUserIds], ['guest_admin']);
  assert.doesNotMatch(JSON.stringify(saved), /guest_member_[12]/, 'ordinary guest history must not be stored with rooms');

  const history = await browserHistory();
  history.saveJoinedRoom({ id: room.id, name: room.name, role: 'member', bitrate: 320000 });
  history.saveJoinedRoom({ id: 'temp88', name: '夜间放映室', role: 'admin', isTemporary: true, bitrate: 999000 });
  let rooms = history.getLocalJoinedRooms();
  assert.equal(rooms.length, 2);
  assert.equal(rooms.find(r => r.id === 'TEMP88').isTemporary, true);
  history.saveJoinedRoom({ id: room.id, name: '已改名', role: 'admin' });
  rooms = history.getLocalJoinedRooms();
  assert.equal(rooms.length, 2, 'revisit updates, not duplicates');
  const updated = rooms.find(r => r.id === room.id);
  assert.equal(updated.role, 'admin');
  assert.equal(updated.name, '已改名');
  history.removeJoinedRoom('TEMP88');
  assert.equal(history.getLocalJoinedRooms().length, 1);
  assert.equal(history.getLocalJoinedRooms()[0].id, room.id);
  history.saveJoinedRoom({ id: 'mine00', role: 'owner' });
  history.clearAllJoinedRooms();
  assert.equal(history.getLocalJoinedRooms().length, 0);
  assert.equal(history.getLocalCreatedRooms()[0].id, 'MINE00');

  // 验证浏览器播放器音量记忆功能（持久化至 localStorage，进房恢复最后调整位置）
  const audio = await browserAudioPlayer();
  assert.equal(audio.getSavedVolume(), 0.8, '初始默认音量为 0.8');
  audio.setVolume(0.35);
  assert.equal(audio.fakeAudio.volume, 0.35);
  assert.equal(audio.fakeSlider.value, '0.35');
  assert.equal(audio.values.get(audio.VOLUME_STORAGE_KEY), '0.35');
  assert.equal(audio.getSavedVolume(), 0.35);

  // 模拟换房或重进房间时恢复最后一次调整的音量
  audio.fakeAudio.volume = 1.0;
  audio.fakeSlider.value = '1.0';
  audio.restoreSavedVolume();
  assert.equal(audio.fakeAudio.volume, 0.35);
  assert.equal(audio.fakeSlider.value, '0.35');
}

test().catch(err => { console.error(err); process.exitCode = 1; }).finally(() => roomManager.stopGlobalClock());
