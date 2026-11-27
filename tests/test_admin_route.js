const assert = require('node:assert/strict');
const { withServer } = require('./harness');
const config = require('../services/configService');

withServer(async ({ request }) => {
  for (const path of ['admin', '/admin', '/admin/admin', '/admin/admin/', 'admin/', 'ADMIN', '/admin/ADMIN']) {
    assert.equal(config.verifyPath(path), true, path);
  }
  for (const path of ['not_admin', '', null]) assert.equal(config.verifyPath(path), false);
  const entry = await request('/admin/admin');
  assert.equal(entry.status, 200);
  assert.match(await entry.text(), /一起听/);
  assert.equal((await request('/admin/wrong')).status, 404);
  assert.equal((await request('/admin')).status, 404);
  config.updateConfig({ adminPath: 'my_secret_2026' });
  assert.equal((await request('/admin/my_secret_2026')).status, 200);
  assert.equal((await request('/admin/admin')).status, 404);
  config.updateConfig({ adminPath: 'admin' });
  assert.equal((await request('/admin/admin')).status, 200);
}).catch(err => { console.error(err); process.exitCode = 1; });
