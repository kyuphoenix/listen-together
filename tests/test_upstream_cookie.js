// Run via tests/run.js (disposable config, DB and server port). No live provider.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const { once } = require('node:events');
const { withServer } = require('./harness');

const first = 'MUSIC_U=fixture-cookie-one';
const second = 'MUSIC_U=fixture-cookie-two';
const guestHeaders = { cookie: 'guest_session=guest-fixture', authorization: 'Bearer guest-fixture', 'x-client-test': 'guest-fixture' };

// Fail closed even if remote-mode dispatch regresses to the SDK or a hardcoded fetch URL.
const sdkId = require.resolve('@neteasecloudmusicapienhanced/api');
let sdkCalls = 0;
require.cache[sdkId] = { id: sdkId, filename: sdkId, loaded: true, exports: new Proxy({}, {
  get: () => () => { sdkCalls++; throw Error('Remote mode must not use the SDK'); }
}) };
const localFetch = globalThis.fetch;
const origins = new Set();
globalThis.fetch = (input, opts) => {
  assert.ok(origins.has(new URL(input.url || input).origin), 'Only the application and mock origins are allowed');
  return localFetch(input, opts);
};

async function mockUpstream() {
  const mock = { calls: [], redirect: '', expired: false, noDirectUrl: false };
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks).toString();
    const url = new URL(req.url, mock.origin);
    mock.calls.push({ method: req.method, url: req.url, headers: req.headers, raw });
    if (mock.redirect) {
      res.writeHead(307, { Location: mock.redirect }).end();
      return;
    }
    const media = `${mock.origin}/fixture.mp3`;
    let status = 200, body;
    if (mock.expired) { status = 401; body = { code: 401, msg: 'fixture session expired' }; }
    else if (url.pathname.endsWith('/cloudsearch')) body = { code: 200, result: { songCount: 1, songs: [{ id: 42, name: 'Loopback Song', ar: [{ name: 'Fixture' }], dt: 123000 }] } };
    else if (url.pathname.endsWith('/song/url/v1') || url.pathname.endsWith('/song/url')) body = { code: 200, data: [{ url: mock.noDirectUrl ? null : media, br: 192000, level: 'exhigh' }] };
    else if (url.pathname.endsWith('/song/url/match')) body = { code: 200, data: media };
    else { status = 404; body = { code: 404 }; }
    res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  mock.origin = `http://127.0.0.1:${server.address().port}`;
  origins.add(mock.origin);
  mock.close = () => new Promise(resolve => server.close(resolve));
  return mock;
}

function checkPublic(json, hasCookie) {
  assert.equal(json.success, true);
  assert.equal(json.config.api.hasCookie, hasCookie);
  assert.ok(!Object.hasOwn(json.config.api, 'cookie'), 'even an empty or masked cookie field should not be returned');
  assert.doesNotMatch(JSON.stringify(json), /fixture-cookie-(one|two)/);
  return json.config;
}

let prevTimestamp = 0;
function checkCall(mock, path, credential) {
  // Consume from the front: missing, extra or out-of-order requests are failures.
  const call = mock.calls.shift();
  assert.ok(call, `expected ${path} on ${mock.origin}`);
  const url = new URL(call.url, mock.origin);
  assert.equal(url.pathname, path);
  assert.equal(call.method, 'POST');
  assert.match(call.headers['content-type'] || '', /application\/json/i);
  assert.doesNotMatch(decodeURIComponent(call.url), /fixture-cookie|MUSIC_U|guest-fixture/i);
  assert.ok(!url.searchParams.has('cookie'));
  const timestamp = Number(url.searchParams.get('timestamp'));
  assert.ok(Number.isSafeInteger(timestamp) && timestamp > prevTimestamp, 'each upstream URL needs a fresh timestamp');
  prevTimestamp = timestamp;
  for (const name of ['cookie', 'authorization', 'x-client-test']) assert.ok(!Object.hasOwn(call.headers, name), `unexpected ${name} header`);
  assert.doesNotMatch(JSON.stringify(call.headers), /fixture-cookie|guest-fixture/);
  assert.doesNotMatch(call.raw, /guest-fixture/);
  const body = JSON.parse(call.raw);
  if (credential) assert.equal(body.cookie, credential);
  else assert.doesNotMatch(call.raw, /fixture-cookie|MUSIC_U/);
  return body;
}

// A fresh instance must recover the configured cookie from disposable server storage,
// not from the live instance. Existing Express routes keep their original references.
function freshService() {
  const ids = ['../services/configService', '../services/neteaseApi'].map(name => require.resolve(name));
  const saved = ids.map(id => require.cache[id]);
  try {
    for (const id of ids) delete require.cache[id];
    return require(ids[1]);
  } finally {
    ids.forEach((id, i) => { require.cache[id] = saved[i]; });
  }
}

async function main() {
  const a = await mockUpstream(), b = await mockUpstream();
  try {
    await withServer(async ({ base, request }) => {
      origins.add(base);
      const post = (url, body, token) => request(url, { method: 'POST', headers: {
        'Content-Type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {})
      }, body: JSON.stringify(body) });
      const login = await post('/api/admin/login', { password: 'admin' });
      assert.equal(login.status, 200);
      const { token } = await login.json();
      assert.ok(token);
      const configUrl = '/api/admin/config';
      const save = api => post(configUrl, { api }, token);
      const getConfig = async hasCookie => {
        const res = await request(configUrl, { headers: { authorization: `Bearer ${token}` } });
        assert.equal(res.status, 200);
        return checkPublic(await res.json(), hasCookie);
      };
      const update = async (api, hasCookie) => {
        const res = await save(api);
        assert.equal(res.status, 200);
        return checkPublic(await res.json(), hasCookie);
      };
      const search = async () => (await request('/api/search?keywords=offline&limit=2&page=3', { headers: guestHeaders })).json();
      const songUrl = async () => (await request('/api/song/url?id=42', { headers: guestHeaders })).json();

      await getConfig(false);
      const badJson = await request(configUrl, { method: 'POST', headers: { 'Content-Type': 'application/json', authorization: `Bearer ${token}` }, body: '{"cookie":fixture-cookie-one}' });
      assert.equal(badJson.status, 400);
      assert.doesNotMatch(await badJson.text(), /fixture-cookie/);
      assert.equal((await request(configUrl)).status, 401);
      assert.equal((await post(configUrl, { api: { cookie: first } })).status, 401);
      await getConfig(false);

      const baseA = `${a.origin}/api/v1`, prefix = '/api/v1';
      await update({ customApiUrl: baseA, cookie: first, enableUnblockMatch: true }, true);
      await getConfig(true);
      assert.doesNotMatch(fs.readFileSync(process.env.CONFIG_PATH, 'utf8'), /fixture-cookie-one/);
      await update({ preferBitrate: 192000 }, true); // ordinary admin save omits the secret
      // The upstream caches by URL. A plain Date.now() is not enough if two
      // requests arrive in one millisecond (especially across cookie rotations).
      const realNow = Date.now, fixedNow = realNow();
      let searchResult, url;
      try {
        Date.now = () => fixedNow;
        searchResult = await search();
        url = await songUrl();
      } finally { Date.now = realNow; }
      assert.equal(searchResult.success, true);
      assert.equal(searchResult.songs[0].name, 'Loopback Song');
      const query = checkCall(a, `${prefix}/cloudsearch`, first);
      assert.equal(query.keywords, 'offline');
      assert.equal(Number(query.offset), 4);
      assert.equal(Number(query.limit), 2);
      assert.equal(url.url, `${a.origin}/fixture.mp3`);
      const stream = checkCall(a, `${prefix}/song/url/v1`, first);
      assert.equal(String(stream.id), '42');
      assert.equal(stream.level, 'exhigh');

      // 乐观缓存会复用上一次解析结果；这里清空缓存以便重新走到解灰匹配。
      require('../services/songStore').clear();
      a.noDirectUrl = true;
      assert.equal((await songUrl()).url, `${a.origin}/fixture.mp3`);
      checkCall(a, `${prefix}/song/url/v1`, first);
      checkCall(a, `${prefix}/song/url/match`, null);
      a.noDirectUrl = false;

      a.expired = true;
      assert.equal((await search()).success, false);
      checkCall(a, `${prefix}/cloudsearch`, first);
      await getConfig(true); // presence, not a claim that the upstream accepts it
      a.expired = false;

      a.redirect = `${b.origin}/elsewhere`;
      assert.equal((await search()).success, false);
      checkCall(a, `${prefix}/cloudsearch`, first);
      assert.equal(b.calls.length, 0, 'never follow a credentialed POST redirect');
      a.redirect = '';

      for (const customApiUrl of ['/relative', 'ftp://127.0.0.1', `http://user:pass@${new URL(a.origin).host}`, `${baseA}?x=1`, `${baseA}#frag`]) {
        // Explicit clear means a rejection cannot be explained by origin-switch protection.
        assert.equal((await save({ customApiUrl, clearCookie: true })).status, 400, customApiUrl);
      }
      assert.equal((await save({ customApiUrl: b.origin })).status, 400);
      const preserved = await getConfig(true);
      assert.equal(preserved.api.customApiUrl.replace(/\/$/, ''), baseA);
      // Reload creates a separate service; allow its first request a separate clock.
      prevTimestamp = 0;
      assert.equal((await freshService().searchSongs('reload')).success, true);
      checkCall(a, `${prefix}/cloudsearch`, first);
      prevTimestamp = 0;

      await update({ customApiUrl: b.origin, cookie: second }, true);
      assert.equal((await search()).success, true);
      checkCall(b, '/cloudsearch', second);
      assert.equal((await post(configUrl, { api: { clearCookie: true } }, 'not-a-token')).status, 401);
      await getConfig(true);
      assert.equal((await save({ customApiUrl: baseA })).status, 400);
      await update({ customApiUrl: baseA, clearCookie: true }, false);
      await getConfig(false);
      assert.equal((await search()).success, true);
      checkCall(a, `${prefix}/cloudsearch`, null);
      prevTimestamp = 0;
      assert.equal((await freshService().searchSongs('reload-cleared')).success, true);
      checkCall(a, `${prefix}/cloudsearch`, null);
      assert.equal(sdkCalls, 0);
      assert.deepEqual([a.calls.length, b.calls.length], [0, 0]);

      // 验证完整浏览器 Cookie 过滤（含 Cookie: 前缀、多行、无关追踪 Cookie、含逗号的 _ntes_nnid、Set-Cookie 属性与 JSON 格式）
      const { normalizeCookie } = require('../services/configService');
      const fullBrowserCookie = `Cookie: _ntes_nnid=abcd1234,1700000000000; WM_TID=xyz;\n  NMTID=111; MUSIC_U=token_val_123; __csrf=csrf_456; __remember_me=true; Path=/; HttpOnly;`;
      assert.equal(normalizeCookie(fullBrowserCookie), 'MUSIC_U=token_val_123; __csrf=csrf_456; __remember_me=true');

      const jsonExportCookie = JSON.stringify([
        { name: '_ntes_nuid', value: 'junk,with,comma' },
        { name: 'MUSIC_U', value: 'json_token_789' },
        { name: '__csrf', value: 'json_csrf_000' }
      ]);
      assert.equal(normalizeCookie(jsonExportCookie), 'MUSIC_U=json_token_789; __csrf=json_csrf_000');

      // 通过管理后台接口直接提交完整浏览器 Cookie 也应过滤后成功保存并用于上游请求
      await update({ customApiUrl: baseA, cookie: fullBrowserCookie }, true);
      prevTimestamp = 0;
      assert.equal((await search()).success, true);
      checkCall(a, `${prefix}/cloudsearch`, 'MUSIC_U=token_val_123; __csrf=csrf_456; __remember_me=true');
    });
  } finally {
    await Promise.all([a.close(), b.close()]);
  }
}
main().catch(err => { console.error(err); process.exitCode = 1; });
