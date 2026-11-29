// Run via tests/run.js. Only harness HTTP goes to a socket; provider fetches stay in process.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const { withServer } = require('./harness');

const enhanced = 'https://enhanced.invalid';
const prefix = '/upstream/v2';
const chksz = 'https://api.chksz.com';
const key = 'fixture-only-chksz-7491';
const cookie = 'MUSIC_U=fixture-only-enhanced-1486';
const credentials = /fixture-only-(chksz-7491|enhanced-1486)/;
const keyword = '离线 & music';
const lyric = '[00:03.50]offline lyric';
const cover = 'https://images.invalid/album.jpg';
const songStore = require('../services/songStore');
const sdkId = require.resolve('@neteasecloudmusicapienhanced/api');
const sdkCalls = [];
require.cache[sdkId] = { id: sdkId, filename: sdkId, loaded: true, exports: new Proxy({}, {
  get(_, operation) { return () => { sdkCalls.push(operation); throw Error('Unexpected SDK call'); }; }
}) };

const ids = { enhanced: 83470, chksz: 78214 };
const paths = {
  enhanced: { search: 'cloudsearch', download: 'song/url/v1', lyric: 'lyric', playlist: 'playlist/detail',
    playlistAll: 'playlist/track/all', album: 'album', songDetail: 'song/detail', artistTopSong: 'artist/top/song' },
  chksz: { search: '163_search', download: '163_music', lyric: '163_lyric', playlist: '163_playlist' }
};
const media = (provider, id) => `https://media.invalid/${provider}/${id}.mp3`;
function track(provider) {
  return { id: ids[provider], name: `Song ${provider}`, ar: [{ name: 'Singer' }],
    al: { name: 'Album', picUrl: cover }, dt: 123000 };
}
function fixture(provider, operation, params) {
  const song = track(provider);
  // 901 的详情只返回首曲，用来验证 track/all 补全剩余曲目。
  const playlist = Number(params.id) === 901
    ? { id: 901, name: 'Long list', trackCount: 3, tracks: [song] }
    : { id: 900, name: 'Fixture list', tracks: [song] };
  if (provider === 'enhanced') {
    if (operation === 'artistTopSong') return { code: 200, songs: [song] };
    if (operation === 'search') {
      if (params.type === 10) return { code: 200, result: { albums: [{ id: 900, name: 'Fixture album', picUrl: cover, size: 10, artist: { name: 'Singer' } }], albumCount: 1 } };
      if (params.type === 100) return { code: 200, result: { artists: [{ id: 600, name: 'Singer', picUrl: cover, albumSize: 5, musicSize: 50 }], artistCount: 1 } };
      return { code: 200, result: { songs: [song], songCount: 17 } };
    }
    if (operation === 'download') return { code: 200, data: [{ url: media(provider, params.id), br: 320000 }] };
    if (operation === 'lyric') return { code: 200, lrc: { lyric } };
    if (operation === 'playlistAll') return { code: 200, songs: [song, song, song] };
    if (operation === 'album') return { code: 200, album: { id: 900, name: 'Fixture album',
      picUrl: cover, artist: { name: 'Singer' }, size: 1, songs: [], debug: key }, songs: [song] };
    if (operation === 'songDetail') return { code: 200, songs: [song] };
    return { code: 200, playlist };
  }
  // Chksz search returns a bare array of flat songs and no total; playlist tracks
  // have nested ar/al instead. The playlist envelope need not contain a business code.
  if (operation === 'search') return { code: 200, data: [{ id: song.id, name: song.name,
    artists: 'Singer', album: 'Album', picUrl: cover, debug: key }] };
  if (operation === 'download') return { code: 200, data: { id: params.id, url: media(provider, params.id),
    br: 320000, level: params.level, size: 1234567, debug: key } };
  if (operation === 'lyric') return { code: 200, data: { lrc: lyric, tlyric: 'translation', debug: key } };
  return { data: { ...playlist, trackCount: 1, coverImgUrl: cover, creator: { nickname: 'Owner' }, debug: key } };
}

// Verify the request outside of the service catch blocks: swallowing a failed mock assertion
// (or making a second, unexpected request for fallback) cannot produce a passing test.
const nativeFetch = globalThis.fetch;
const socketConnect = net.Socket.prototype.connect;
let appPort, blockedSockets = 0;
// Fail closed if an adapter switches to node:http(s) or another socket-based client.
net.Socket.prototype.connect = function (...args) {
  const opts = Array.isArray(args[0]) ? args[0][0] : args[0];
  if (!appPort || opts?.host !== '127.0.0.1' || String(opts.port) !== appPort) {
    blockedSockets++;
    throw Error('Only the disposable harness server may open a TCP connection');
  }
  return socketConnect.apply(this, args);
};
globalThis.fetch = () => { throw Error('Fetch before harness setup is blocked'); };
async function run({ base, request, roomManager }) {
  appPort = new URL(base).port;
  const calls = [];
  let failure = '';
  globalThis.fetch = async (input, init) => {
    const req = new Request(input, init);
    const url = new URL(req.url);
    if (url.origin === base) return nativeFetch(req, { redirect: 'error' });
    const provider = url.origin === enhanced ? 'enhanced' : url.origin === chksz ? 'chksz' : undefined;
    const operation = provider && Object.keys(paths[provider]).find(op => url.pathname ===
      `${provider === 'enhanced' ? prefix : '/api'}/${paths[provider][op]}`);
    const call = { provider, operation, req, url, body: await req.text() };
    calls.push(call);
    if (!operation) throw Error('Unknown upstream or path (blocked offline)');
    call.params = provider === 'enhanced' ? JSON.parse(call.body) : Object.fromEntries(url.searchParams);
    if (failure === 'network') throw Error(`Upstream failed at ${url.href}`);
    if (failure === 'business') return Response.json({ code: 403, msg: `Invalid credential: ${key}` });
    if (failure === 'redirect') {
      if (req.redirect === 'error') throw Error(`Redirect blocked: ${url.href}`);
      return Response.redirect('https://untrusted.invalid', 307);
    }
    if (failure === 'empty') return Response.json({ code: 200, data: { url: '' } });
    if (failure === 'unsafe-url') return Response.json({ code: 200, data: { url: `${media(provider, 1)}?apikey=${key}` } });
    return Response.json(fixture(provider, operation, call.params));
  };

  function assertCall(call, provider, operation, expected) {
    const { provider: actual, operation: op, req, url, body, params } = call;
    assert.equal(actual, provider);
    assert.equal(op, operation);
    const headers = JSON.stringify(Object.fromEntries(req.headers));
    assert.doesNotMatch(headers, credentials);
    assert.doesNotMatch(headers + url.search + body, /browser-cookie-fixture/);
    assert.ok(['error', 'manual'].includes(req.redirect), 'never follow a provider redirect');
    if (provider === 'enhanced') {
      assert.equal(req.method, 'POST');
      assert.match(req.headers.get('content-type') || '', /application\/json/i);
      assert.doesNotMatch(url.href, credentials);
      assert.ok(!body.includes(key));
      assert.equal(params.cookie, cookie);
    } else {
      assert.equal(req.method, 'GET');
      assert.equal(body, '');
      assert.deepEqual(url.searchParams.getAll('apikey'), [key]);
      assert.ok(!url.href.includes('fixture-only-enhanced'));
      assert.ok(!url.searchParams.has('cookie'));
    }
    for (const [name, value] of Object.entries(expected)) assert.equal(String(params[name]), String(value), name);
  }

  function checkCall(provider, operation, expected) {
    assert.equal(calls.length, 1, `expected exactly one upstream request for ${provider} ${operation}`);
    assertCall(calls.shift(), provider, operation, expected);
  }

  function checkCalls(...expected) {
    assert.equal(calls.length, expected.length, `expected ${expected.length} upstream requests`);
    for (const [provider, operation, params] of expected) {
      assertCall(calls.shift(), provider, operation, params);
    }
  }

  async function json(path, opts, status = 200) {
    const res = await request(path, opts);
    const text = await res.text();
    assert.doesNotMatch(text + JSON.stringify(Object.fromEntries(res.headers)), credentials, 'response leaked credential');
    if (status !== null) assert.equal(res.status, status, `${path}: ${text}`);
    assert.match(res.headers.get('content-type') || '', /application\/json/);
    return JSON.parse(text);
  }
  const post = (body, headers = {}) => ({ method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
  const publicRequest = path => json(path, { headers: { cookie: 'guest_session=browser-cookie-fixture' } });
  const searchPath = `/api/search?${new URLSearchParams({ keywords: keyword, limit: 2, page: 3 })}`;
  const searchParams = provider => ({ [provider === 'enhanced' ? 'keywords' : 'keyword']: keyword, limit: 2, offset: 4 });
  const downloadParams = (provider, id) => ({ id, level: 'exhigh', ...(provider === 'chksz' ? { type: 'json' } : {}) });
  function checkConfig(api, search, download, hasKey) {
    assert.equal(api.searchProvider, search);
    assert.equal(api.downloadProvider, download);
    assert.equal(api.chkszBaseUrl, chksz);
    assert.equal(api.hasChkszApiKey, hasKey);
    assert.ok(!Object.hasOwn(api, 'chkszApiKey'));
    assert.doesNotMatch(fs.readFileSync(process.env.CONFIG_PATH, 'utf8'), credentials);
  }
  function checkSong(song, provider, duration) {
    assert.equal(String(song.id), String(ids[provider]));
    assert.equal(song.name, `Song ${provider}`);
    assert.equal(song.artists, 'Singer');
    assert.equal(song.album, 'Album');
    assert.equal(song.cover, cover);
    assert.equal(song.duration, duration);
  }

  try {
    const { token } = await json('/api/admin/login', post({ password: 'admin' }));
    assert.ok(token);
    const auth = { authorization: `Bearer ${token}` };
    const save = (api, status) => json('/api/admin/config', post({ api }, auth), status);
    const config = async () => (await json('/api/admin/config', { headers: auth })).config.api;
    checkConfig(await config(), 'enhanced', 'enhanced', false);
    for (const name of ['searchProvider', 'downloadProvider']) {
      for (const value of ['invalid', 'chksz']) assert.equal((await save({ [name]: value }, 400)).success, false);
    }
    assert.equal((await json('/api/admin/config', post({ api: { chkszApiKey: key } }), 401)).success, false);
    checkConfig(await config(), 'enhanced', 'enhanced', false);
    const stored = await save({ chkszApiKey: key, customApiUrl: enhanced + prefix, cookie });
    checkConfig(stored.config.api, 'enhanced', 'enhanced', true);
    // A client-supplied destination can be rejected or ignored, but cannot retarget the key.
    const spoof = await json('/api/admin/config', post({ api: { chkszBaseUrl: 'https://untrusted.invalid' } }, auth), null);
    if (spoof.success) checkConfig(spoof.config.api, 'enhanced', 'enhanced', true);

    const room = roomManager.createRoom('Provider test', 'Fixture', { isTemporary: true }, 'fixture-socket', 'guest_fixture');
    for (const search of ['enhanced', 'chksz']) for (const download of ['enhanced', 'chksz']) {
      checkConfig((await save({ searchProvider: search, downloadProvider: download })).config.api, search, download, true);
      const results = await publicRequest(searchPath);
      checkCall(search, 'search', searchParams(search));
      assert.equal(results.success, true);
      assert.equal(results.total, search === 'enhanced' ? 17 : 1);
      assert.equal(results.songs.length, 1);
      checkSong(results.songs[0], search, search === 'enhanced' ? 123 : 0);
      const id = results.songs[0].id;
      for (const path of ['/api/download', '/api/song/url']) {
        songStore.clear(); // 乐观缓存会复用结果；这里逐个清空以校验来源选择
        const result = await publicRequest(`${path}?id=${id}`);
        checkCall(download, 'download', downloadParams(download, id));
        assert.equal(result.success, true);
        assert.equal(result.url, media(download, id));
        assert.equal(result.br, 320000);
        if (download === 'chksz') assert.equal(result.size, 1234567);
      }
      songStore.clear();
      const { songItem } = await roomManager.addSong(room.id, results.songs[0]);
      checkCall(download, 'download', downloadParams(download, id));
      assert.equal(songItem.url, media(download, id));
      assert.doesNotMatch(JSON.stringify(songItem), credentials);
      const lyrics = await publicRequest(`/api/lyric?id=${id}`);
      checkCall(search, 'lyric', { id });
      assert.equal(lyrics.success, true);
      assert.equal(lyrics.lyrics.lrc, lyric);
      if (search === 'chksz') assert.equal(lyrics.lyrics.tlyric, 'translation');
      const list = await publicRequest('/api/playlist/detail?id=900');
      checkCall(search, 'playlist', { id: 900 });
      assert.equal(list.success, true);
      assert.equal(list.playlist.name, 'Fixture list');
      assert.equal(list.playlist.tracks.length, 1);
      checkSong(list.playlist.tracks[0], search, 123);
      // 导入预览：链接解析在服务端完成，浏览器只提交官方链接/ID。
      const preview = await publicRequest(`/api/import/preview?kind=playlist&input=${
        encodeURIComponent('https://music.163.com/#/playlist?id=900&userid=1')}`);
      checkCall(search, 'playlist', { id: 900 });
      assert.equal(preview.success, true);
      assert.equal(preview.kind, 'playlist');
      assert.equal(preview.name, 'Fixture list');
      assert.equal(preview.tracks.length, 1);
      checkSong(preview.tracks[0], search, 123);
      // Chksz 没有专辑接口，专辑预览固定交给 EnhancedAPI。
      const albumPreview = await publicRequest(`/api/import/preview?kind=album&input=${
        encodeURIComponent('https://y.music.163.com/m/album?id=900')}`);
      checkCall('enhanced', 'album', { id: 900 });
      assert.equal(albumPreview.success, true);
      assert.equal(albumPreview.kind, 'album');
      assert.equal(albumPreview.name, 'Fixture album');
      assert.equal(albumPreview.artist, 'Singer');
      assert.equal(albumPreview.cover, cover);
      assert.equal(albumPreview.trackCount, 1);
      checkSong(albumPreview.tracks[0], 'enhanced', 123);
      // 单曲详情同样没有 Chksz 接口，固定交给 EnhancedAPI。
      const songPreview = await publicRequest(`/api/import/preview?kind=song&input=${
        encodeURIComponent('https://music.163.com/song?id=186016')}`);
      checkCall('enhanced', 'songDetail', { ids: 186016 });
      assert.equal(songPreview.success, true);
      assert.equal(songPreview.kind, 'song');
      assert.equal(songPreview.name, `Song enhanced`);
      assert.equal(songPreview.trackCount, 1);
      assert.equal(songPreview.tracks.length, 1);
      checkSong(songPreview.tracks[0], 'enhanced', 123);
      assert.equal(songPreview.cover, cover);
    }

    // 纯数字歌曲 ID 也走同一接口，不需要链接。
    const bareSong = await publicRequest('/api/import/preview?kind=song&input=186016');
    checkCall('enhanced', 'songDetail', { ids: 186016 });
    assert.equal(bareSong.kind, 'song');
    assert.equal(bareSong.id, ids.enhanced);

    // 歌单详情不全时用 track/all 补全；链接类型比按钮选项优先。
    await save({ searchProvider: 'enhanced' });

    // 测试专辑搜索与歌手搜索及歌手热门歌曲
    const capResEnhanced = await publicRequest('/api/search/capabilities');
    assert.equal(capResEnhanced.searchProvider, 'enhanced');
    assert.equal(capResEnhanced.supportsAlbumSearch, true);
    assert.equal(capResEnhanced.supportsArtistSearch, true);

    const albumSearch = await publicRequest('/api/search?keywords=Fixture&type=album');
    checkCall('enhanced', 'search', { keywords: 'Fixture', type: 10 });
    assert.equal(albumSearch.success, true);
    assert.equal(albumSearch.type, 'album');
    assert.equal(albumSearch.albums.length, 1);
    assert.equal(albumSearch.albums[0].name, 'Fixture album');

    const artistSearch = await publicRequest('/api/search?keywords=Singer&type=artist');
    checkCall('enhanced', 'search', { keywords: 'Singer', type: 100 });
    assert.equal(artistSearch.success, true);
    assert.equal(artistSearch.type, 'artist');
    assert.equal(artistSearch.artists.length, 1);
    assert.equal(artistSearch.artists[0].name, 'Singer');

    const artistSongs = await publicRequest('/api/artist/top-songs?id=600');
    checkCall('enhanced', 'artistTopSong', { id: 600 });
    assert.equal(artistSongs.success, true);
    assert.equal(artistSongs.songs.length, 1);
    const longList = await publicRequest('/api/import/preview?kind=playlist&input=901');
    checkCalls(['enhanced', 'playlist', { id: 901 }], ['enhanced', 'playlistAll', { id: 901, limit: 500, offset: 0 }]);
    assert.equal(longList.success, true);
    assert.equal(longList.trackCount, 3);
    assert.equal(longList.tracks.length, 3);
    const inferred = await publicRequest(`/api/import/preview?kind=playlist&input=${
      encodeURIComponent('https://music.163.com/album?id=900')}`);
    checkCall('enhanced', 'album', { id: 900 });
    assert.equal(inferred.kind, 'album');
    await save({ searchProvider: 'chksz' });
    const capResChksz = await publicRequest('/api/search/capabilities');
    assert.equal(capResChksz.searchProvider, 'chksz');
    assert.equal(capResChksz.supportsAlbumSearch, false);
    assert.equal(capResChksz.supportsArtistSearch, false);
    const chkszAlbumSearch = await publicRequest('/api/search?keywords=Fixture&type=album');
    assert.equal(chkszAlbumSearch.success, false);
    assert.match(chkszAlbumSearch.message, /Chksz/);
    for (const [kind, input] of [
      ['playlist', 'https://untrusted.invalid/playlist?id=1'],
      ['playlist', 'https://music.163.com/playlist?id=abc'],
      ['playlist', '随便一段文字'],
      ['album', ''],
      ['', '900'],
      ['video', 'https://music.163.com/video?id=1']
    ]) {
      const path = `/api/import/preview?kind=${encodeURIComponent(kind)}&input=${encodeURIComponent(input)}`;
      assert.equal((await json(path, {}, 400)).success, false, path);
    }
    assert.deepEqual(calls, [], 'invalid input must not reach upstream');

    // Reload from disposable disk, not a previously referenced config object.
    const ConfigService = require('../services/configService').constructor;
    const persisted = new ConfigService();
    checkConfig(persisted.getPublicConfig().api, 'chksz', 'chksz', true);
    assert.equal(persisted.getRawConfig().api.chkszApiKey, key);
    assert.equal((await publicRequest(searchPath)).success, true);
    checkCall('chksz', 'search', searchParams('chksz'));
    for (const [br, level] of [[128000, 'standard'], [999000, 'lossless'], [1999000, 'hires']]) {
      songStore.clear();
      const result = await publicRequest(`/api/download?id=${ids.chksz}&br=${br}`);
      checkCall('chksz', 'download', { id: ids.chksz, level, type: 'json' });
      assert.equal(result.url, media('chksz', ids.chksz));
    }
    assert.equal((await save({ clearChkszApiKey: true }, 400)).success, false);
    checkConfig(await config(), 'chksz', 'chksz', true);

    // Errors deliberately contain the full upstream URL or the credential itself.
    // Capture both output streams (not just console.warn); never contact a fallback.
    let logs = '';
    const stdout = process.stdout.write, stderr = process.stderr.write;
    try {
      process.stdout.write = process.stderr.write = chunk => { logs += String(chunk); return true; };
      for (failure of ['network', 'business', 'redirect', 'empty', 'unsafe-url']) {
        const id = ids.chksz;
        songStore.clear();
        const result = await json(`/api/download?id=${id}`, {}, 502);
        checkCall('chksz', 'download', downloadParams('chksz', id));
        assert.equal(result.success, false);
        assert.ok(!result.url, 'no Enhanced, match, or public outer URL fallback');
        if (['network', 'business', 'redirect'].includes(failure)) {
          assert.equal((await json(searchPath, {}, null)).success, false);
          checkCall('chksz', 'search', searchParams('chksz'));
        }
      }
    } finally {
      failure = '';
      process.stdout.write = stdout;
      process.stderr.write = stderr;
    }
    assert.doesNotMatch(logs, credentials);
    const cleared = await save({ searchProvider: 'enhanced', downloadProvider: 'enhanced', clearChkszApiKey: true });
    checkConfig(cleared.config.api, 'enhanced', 'enhanced', false);
    checkConfig(new ConfigService().getPublicConfig().api, 'enhanced', 'enhanced', false);
    assert.equal((await save({ downloadProvider: 'chksz' }, 400)).success, false);
    assert.deepEqual(sdkCalls, []);
    assert.deepEqual(calls, []);
    assert.equal(blockedSockets, 0, 'unexpected attempted network egress');
  } finally { appPort = undefined; }
}

withServer(run).finally(() => {
  globalThis.fetch = nativeFetch;
  net.Socket.prototype.connect = socketConnect;
}).catch(err => { console.error(err); process.exitCode = 1; });
