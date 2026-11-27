// Run via tests/run.js. Stub only the music service boundary; this suite covers
// link parsing, import preview, capacity limits and the batch socket event.
const assert = require('node:assert/strict');
const { withServer, nextEvent } = require('./harness');

const serviceId = require.resolve('../services/neteaseApi');
const cover = 'https://cover.invalid/import.jpg';
const tracks = Array.from({ length: 5 }, (_, index) => ({
  id: 1101 + index,
  name: `Import ${index + 1}`,
  artists: 'Importer Band',
  album: 'Import Album',
  cover,
  duration: 100 + index
}));
const requested = [];
let revision = 0;
require.cache[serviceId] = { id: serviceId, filename: serviceId, loaded: true, exports: {
  async getSongUrl(songId, br) {
    return { success: true, url: `http://music.invalid/${songId}/${++revision}.mp3`, br };
  },
  async getImportSource(kind, id) {
    requested.push(`${kind}:${id}`);
    if (String(id) === '404') return { success: false, message: '歌单解析失败，请检查音乐服务配置或稍后重试' };
    if (kind === 'song') {
      const song = tracks.find(track => track.id === Number(id)) || tracks[0];
      return { success: true, kind, ...song, trackCount: 1, tracks: [song] };
    }
    return {
      success: true, kind, id: Number(id), name: kind === 'album' ? 'Fixture album' : 'Fixture playlist',
      cover, ...(kind === 'album' ? { artist: 'Album Artist' } : { creator: 'List Owner' }),
      trackCount: tracks.length, tracks
    };
  }
} };

withServer(async ({ request, guest, connect }) => {
  const previewOf = async (kind, input) => {
    const res = await request(`/api/import/preview?kind=${encodeURIComponent(kind)}&input=${encodeURIComponent(input)}`);
    const data = await res.json();
    assert.doesNotMatch(JSON.stringify(data), /apikey|chksz|MUSIC_U/i, 'preview must not expose provider secrets');
    return { status: res.status, data };
  };

  const { status, data } = await previewOf('playlist', 'https://music.163.com/#/playlist?id=777&userid=9');
  assert.equal(status, 200, JSON.stringify(data));
  assert.equal(data.success, true);
  assert.equal(data.kind, 'playlist');
  assert.equal(data.name, 'Fixture playlist');
  assert.equal(data.creator, 'List Owner');
  assert.equal(data.cover, cover);
  assert.equal(data.tracks.length, 5);
  assert.deepEqual(data.tracks[0], tracks[0]);
  assert.deepEqual(requested, ['playlist:777']);

  const album = await previewOf('album', '分享专辑《Fixture album》: https://y.music.163.com/m/album?id=888 (来自@网易云音乐)');
  assert.equal(album.status, 200);
  assert.equal(album.data.kind, 'album');
  assert.equal(album.data.artist, 'Album Artist');
  assert.deepEqual(requested, ['playlist:777', 'album:888']);

  // 链接类型优先于按钮选项；纯数字 ID 需要先选类型。
  assert.equal((await previewOf('playlist', 'https://music.163.com/album?id=889')).data.kind, 'album');
  assert.deepEqual(requested.slice(-1), ['album:889']);
  for (const [kind, input] of [
    ['playlist', 'https://untrusted.invalid/playlist?id=1'],
    ['playlist', 'https://music.163.com/playlist?id=abc'],
    ['playlist', '随便一段文字'],
    ['playlist', ''],
    ['', '900']
  ]) {
    const rejected = await previewOf(kind, input);
    assert.equal(rejected.status, 400, `${kind}|${input}`);
    assert.equal(rejected.data.success, false);
  }
  assert.equal(requested.length, 3, 'rejected input must not reach the music service');
  const failed = await previewOf('playlist', '404');
  assert.equal(failed.status, 502);
  assert.equal(failed.data.success, false);

  const owner = await connect(await guest('导入者'));
  const outsider = await connect(await guest('围观者'));
  const createdEvent = nextEvent(owner, 'created_room_success');
  owner.emit('create_room', { roomName: '导入测试', isVisible: false, isTemporary: true, bitrate: 320000 });
  const { roomId } = await createdEvent;
  assert.ok(roomId);

  // 部分选择：只提交勾选的曲目，顺序按预览顺序。
  const selected = [tracks[1], tracks[3]];
  const roomState = nextEvent(owner, 'room_state', state => state.playlist?.length === 2);
  const ack = await owner.timeout(5000).emitWithAck('add_songs_to_playlist', { roomId, songs: selected });
  assert.equal(ack.success, true);
  assert.equal(ack.added, 2);
  assert.equal(ack.skipped, 0);
  const state = await roomState;
  assert.deepEqual(state.playlist.map(song => song.name), ['Import 2', 'Import 4']);
  assert.equal(state.currentIndex, 0, 'empty room starts at the first imported song');
  assert.equal(typeof state.playlist[0].url, 'string', 'current song resolves its stream URL');
  assert.equal(state.playlist[1].url, null, 'queued songs resolve lazily on switch');
  assert.equal(state.playlist[1].streamUrl, `/api/stream?id=${tracks[3].id}&br=320000`);
  assert.equal(state.playlist[1].addedBy, '导入者');
  assert.equal(state.playlist[1].duration, 103);

  // 非成员不能给别人的房间加歌。
  const denied = await outsider.timeout(5000).emitWithAck('add_songs_to_playlist', { roomId, songs: [tracks[0]] });
  assert.equal(denied.success, false);
  assert.match(denied.message, /权限/);

  const malformed = await owner.timeout(5000).emitWithAck('add_songs_to_playlist', { roomId, songs: [{ id: 'abc' }] });
  assert.equal(malformed.success, false);
  const oversized = await owner.timeout(5000).emitWithAck('add_songs_to_playlist', {
    roomId, songs: Array.from({ length: 501 }, (_, index) => ({ ...tracks[0], id: 5000 + index }))
  });
  assert.equal(oversized.success, false);
  assert.match(oversized.message, /500/);

  // 超出歌单上限的部分被跳过，而不是整批失败。
  require('../services/configService').updateConfig({ room: { maxPlaylistLength: 4 } });
  const truncated = nextEvent(owner, 'room_state', value => value.playlist?.length === 4);
  const partial = await owner.timeout(5000).emitWithAck('add_songs_to_playlist', { roomId, songs: tracks });
  assert.equal(partial.success, true);
  assert.equal(partial.added, 2);
  assert.equal(partial.skipped, 3);
  assert.equal((await truncated).playlist.length, 4);
  const full = await owner.timeout(5000).emitWithAck('add_songs_to_playlist', { roomId, songs: [tracks[0]] });
  assert.equal(full.success, false);
  assert.match(full.message, /上限/);

  // 单曲模式：先解析歌曲信息供确认，确认后走单曲添加（立即解析直链）。
  const singlePreview = await previewOf('song', 'https://music.163.com/song?id=1102');
  assert.equal(singlePreview.status, 200);
  assert.equal(singlePreview.data.kind, 'song');
  assert.equal(singlePreview.data.name, 'Import 2');
  assert.equal(singlePreview.data.artists, 'Importer Band');
  assert.equal(singlePreview.data.cover, cover);
  assert.equal(singlePreview.data.trackCount, 1);
  assert.deepEqual(singlePreview.data.tracks, [tracks[1]]);
  assert.deepEqual(requested.slice(-1), ['song:1102']);
  require('../services/configService').updateConfig({ room: { maxPlaylistLength: 100 } });
  const singleState = nextEvent(owner, 'room_state', value => value.playlist?.length === 5);
  const singleAck = await owner.timeout(5000).emitWithAck('add_to_playlist', { roomId, song: tracks[2] });
  assert.equal(singleAck.success, true);
  assert.ok(singleAck.songItem.url.startsWith(`http://music.invalid/${tracks[2].id}/`));
  assert.ok(singleAck.songItem.url.endsWith('.mp3'));
  assert.equal((await singleState).playlist[4].name, 'Import 3');

  // 切歌时才解析队列中未解析的直链。
  const switched = nextEvent(owner, 'song_changed', value => value.currentIndex === 1);
  owner.emit('play_song_at', { roomId, index: 1 });
  const current = (await switched).currentSong;
  assert.equal(current.name, 'Import 4');
  assert.equal(typeof current.url, 'string');

  // 直链过期自愈：任一成员上报后服务端重新解析，并广播给房间内所有成员。
  const listener = await connect(await guest('旁听者'));
  const joinedState = nextEvent(listener, 'room_state', value => value.playlist?.length === 5);
  listener.emit('join_room', { roomId });
  await joinedState;

  const refreshedForListener = nextEvent(listener, 'song_url_refreshed', value => value.songUid === current.uid);
  const refreshAck = await owner.timeout(5000).emitWithAck('refresh_song_url', { roomId, songUid: current.uid });
  const refreshed = await refreshedForListener;
  assert.equal(refreshAck.success, true);
  assert.equal(refreshAck.refreshed, true);
  assert.equal(refreshed.songId, String(tracks[3].id));
  assert.ok(refreshed.url.startsWith(`http://music.invalid/${tracks[3].id}/`));
  assert.ok(refreshed.url.endsWith('.mp3'));
  assert.notEqual(refreshed.url, current.url, 'a refresh must hand out a new direct URL');
  assert.equal(refreshed.streamUrl, `/api/stream?id=${tracks[3].id}&br=320000`);

  // 同一首歌的短时重复上报被合并，避免打爆解析额度。
  const cooled = await owner.timeout(5000).emitWithAck('refresh_song_url', { roomId, songUid: current.uid });
  assert.equal(cooled.success, true);
  assert.equal(cooled.refreshed, false);

  const unknownSong = await owner.timeout(5000).emitWithAck('refresh_song_url', { roomId, songUid: 'not-in-playlist' });
  assert.equal(unknownSong.success, false);
  assert.match(unknownSong.message, /歌单/);
  const deniedRefresh = await outsider.timeout(5000).emitWithAck('refresh_song_url', { roomId, songUid: current.uid });
  assert.equal(deniedRefresh.success, false);
  assert.match(deniedRefresh.message, /权限/);
});
