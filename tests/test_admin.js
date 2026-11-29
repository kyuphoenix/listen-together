const assert = require('node:assert/strict');
const { withServer } = require('./harness');

withServer(async ({ request }) => {
  async function api(endpoint, data, token, status = 200) {
    const response = await request(`/api/admin/${endpoint}`, {
      method: data ? 'POST' : 'GET', body: data && JSON.stringify(data),
      headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) }
    });
    assert.equal(response.status, status, endpoint);
    return response.json();
  }
  const valid = async path => (await api('verify-path', { path })).valid;
  assert.equal(await valid('unknown_path_999'), false);
  assert.equal(await valid('admin'), true);
  await api('config', null, null, 401);
  await api('login', { password: 'wrong' }, null, 401);
  const { token } = await api('login', { password: 'admin' });
  assert.ok(token);
  assert.equal((await api('check-auth', null, token)).authenticated, true);
  assert.equal((await api('config', null, token)).config.adminPath, 'admin');
  assert.equal((await api('config', null, token)).config.port, 3000);
  assert.equal((await api('status', null, token)).status.roomCount, 0);
  assert.equal((await api('config', { adminPath: 'my_secret', port: 8080 }, token)).config.adminPath, 'my_secret');
  assert.equal((await api('config', null, token)).config.port, 8080);
  await api('config', { port: 99999 }, token, 400);
  await api('config', { port: 'invalid' }, token, 400);
  assert.equal(await valid('admin'), false);
  assert.equal(await valid('my_secret'), true);
  await api('logout', {}, token);
  await api('check-auth', null, token, 401);
}).catch(err => { console.error(err); process.exitCode = 1; });
