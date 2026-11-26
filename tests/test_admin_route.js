const http = require('http');
const express = require('express');
const path = require('path');
const assert = require('assert');
const configService = require('../services/configService');
const roomManager = require('../services/roomManager');
const adminRoutes = require('../routes/adminRoutes');

function request(port, method, reqPath, data = null) {
  return new Promise((resolve, reject) => {
    const postData = data ? JSON.stringify(data) : '';
    const headers = { 'Content-Type': 'application/json' };
    if (postData) {
      headers['Content-Length'] = Buffer.byteLength(postData);
    }
    const req = http.request({
      hostname: 'localhost',
      port,
      path: reqPath,
      method,
      headers
    }, (res) => {
      let body = '';
      res.on('data', chunk => body += chunk);
      res.on('end', () => {
        try {
          resolve({ status: res.statusCode, headers: res.headers, body: JSON.parse(body) });
        } catch (e) {
          resolve({ status: res.statusCode, headers: res.headers, body });
        }
      });
    });
    req.on('error', reject);
    if (postData) req.write(postData);
    req.end();
  });
}

async function runAdminRouteTests() {
  console.log('=== 开始执行 /admin/:secretPath 路径路由与入口自动化测试 ===');

  // 1. 验证后台路径全量格式兼容性
  console.log('\n--- 1. 验证后台路径格式兼容性 ---');
  const testCases = [
    'admin',
    '/admin',
    '/admin/admin',
    '/admin/admin/',
    'admin/',
    'ADMIN',
    '/admin/ADMIN'
  ];

  for (const tc of testCases) {
    const isValid = configService.verifyPath(tc);
    console.log(`  verifyPath("${tc}") => ${isValid}`);
    assert.strictEqual(isValid, true, `路径 "${tc}" 应通过验证`);
  }

  assert.strictEqual(configService.verifyPath('not_admin'), false);
  assert.strictEqual(configService.verifyPath(''), false);
  assert.strictEqual(configService.verifyPath(null), false);
  console.log('✔ 测试 1 通过: 路径提取与比对正确');

  // 2. 启动轻量测试服务验证 /admin/:secretPath
  const app = express();
  app.use(express.json());
  app.use('/api/admin', adminRoutes);

  // 注册与 server.js 一致的 /admin 路由
  app.get('/admin/:secretPath', (req, res) => {
    const secretPath = req.params.secretPath;
    if (configService.verifyPath(secretPath)) {
      return res.sendFile(path.join(__dirname, '..', 'public', 'index.html'));
    }
    return res.status(404).send('404 Not Found');
  });

  app.get('/admin', (req, res) => {
    res.status(404).send('404 Not Found');
  });

  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, resolve));
  const port = server.address().port;
  console.log(`测试服务运行端口: ${port}`);

  try {
    console.log('\n--- 2. 验证 /admin/:secretPath HTTP 响应 ---');
    // 默认路径 /admin/admin 应返回 200 并包含 index.html
    const resDefault = await request(port, 'GET', '/admin/admin');
    console.log(`  GET /admin/admin 状态码: ${resDefault.status}, 返回HTML长度: ${resDefault.body?.length}`);
    assert.strictEqual(resDefault.status, 200);
    assert.ok(typeof resDefault.body === 'string' && resDefault.body.includes('一起听'));

    // 错误路径 /admin/wrong 应返回 404
    const resWrong = await request(port, 'GET', '/admin/wrong');
    console.log(`  GET /admin/wrong 状态码: ${resWrong.status}`);
    assert.strictEqual(resWrong.status, 404);

    // 单独访问 /admin 应返回 404
    const resBareAdmin = await request(port, 'GET', '/admin');
    console.log(`  GET /admin 状态码: ${resBareAdmin.status}`);
    assert.strictEqual(resBareAdmin.status, 404);
    console.log('✔ 测试 2 通过: /admin/admin 返回 200，其余一律 404');

    console.log('\n--- 3. 验证动态修改 adminPath 为自定义内容 ---');
    configService.updateConfig({ adminPath: 'my_secret_2026' });

    // 新路径 /admin/my_secret_2026 应成功返回 200
    const resNew = await request(port, 'GET', '/admin/my_secret_2026');
    console.log(`  GET /admin/my_secret_2026 状态码: ${resNew.status}`);
    assert.strictEqual(resNew.status, 200);

    // 旧路径 /admin/admin 应变为 404
    const resOld = await request(port, 'GET', '/admin/admin');
    console.log(`  GET /admin/admin (已失效) 状态码: ${resOld.status}`);
    assert.strictEqual(resOld.status, 404);

    // 还原配置
    configService.updateConfig({ adminPath: 'admin' });
    const resRestored = await request(port, 'GET', '/admin/admin');
    assert.strictEqual(resRestored.status, 200);
    console.log('✔ 测试 3 通过: 动态修改 adminPath 后新路径生效且旧路径立即失效');

    console.log('\n========================================================');
    console.log('🎉 /admin/:secretPath 路径与路由测试全部圆满通过！');
    console.log('========================================================\n');
  } finally {
    roomManager.stopGlobalClock();
    server.close();
  }
}

runAdminRouteTests()
  .then(() => process.exit(0))
  .catch(err => {
    console.error('❌ 测试运行失败:', err);
    process.exit(1);
  });
