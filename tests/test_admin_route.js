const http = require('http');
const express = require('express');
const assert = require('assert');
const configService = require('../services/configService');
const roomManager = require('../services/roomManager');
const adminRoutes = require('../routes/adminRoutes');

function request(port, method, reqPath, data = null) {
  return new Promise((resolve, reject) => {
    const postData = data ? JSON.stringify(data) : '';
    const headers = {
      'Content-Type': 'application/json'
    };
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
  console.log('=== 开始执行管理后台路径路由与入口自动化测试 ===');

  // 1. 验证后台路径全量格式兼容性
  console.log('\n--- 1. 验证后台路径全量格式兼容性 ---');
  const testCases = [
    'admin',
    '/admin',
    '#/admin',
    '/#/admin',
    'admin/',
    '#/admin/',
    '/#/admin/',
    '  /#/admin/  ',
    'ADMIN',
    '/#/ADMIN'
  ];

  for (const tc of testCases) {
    const isValid = configService.verifyPath(tc);
    console.log(`  verifyPath("${tc}") => ${isValid}`);
    assert.strictEqual(isValid, true, `路径 "${tc}" 应通过验证`);
  }

  // 错误路径验证
  assert.strictEqual(configService.verifyPath('not_admin'), false);
  assert.strictEqual(configService.verifyPath(''), false);
  assert.strictEqual(configService.verifyPath(null), false);
  console.log('✔ 测试 1 通过: 各种复杂前导符、哈希符、斜杠及大小写路径均成功容错匹配');

  // 2. 启动独立轻量测试服务
  const app = express();
  app.use(express.json());
  app.use('/api/admin', adminRoutes);

  // 注册地址栏直访重定向路由
  app.get('/:path', (req, res, next) => {
    const reqPath = req.params.path;
    if (configService.verifyPath(reqPath)) {
      const cleanAdmin = configService.normalizePath(configService.getRawConfig().adminPath || 'admin');
      return res.redirect(`/#/${cleanAdmin}`);
    }
    next();
  });

  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, resolve));
  const port = server.address().port;
  console.log(`测试服务运行端口: ${port}`);

  try {
    console.log('\n--- 2. 验证 /api/admin/verify-path HTTP 校验接口 ---');
    const res1 = await request(port, 'POST', '/api/admin/verify-path', { path: '/#/admin' });
    console.log('  POST /api/admin/verify-path (path: "/#/admin"):', res1.body);
    assert.strictEqual(res1.body.valid, true);

    const res2 = await request(port, 'POST', '/api/admin/verify-path', { path: 'random_path' });
    console.log('  POST /api/admin/verify-path (path: "random_path"):', res2.body);
    assert.strictEqual(res2.body.valid, false);
    console.log('✔ 测试 2 通过: HTTP 路径验证接口与规范完全吻合');

    console.log('\n--- 3. 验证直接访问 /admin 自动重定向至 Hash 路由 ---');
    const resRedirect = await request(port, 'GET', '/admin');
    console.log(`  GET /admin 状态码: ${resRedirect.status}, Location: ${resRedirect.headers['location']}`);
    assert.strictEqual(resRedirect.status, 302);
    assert.strictEqual(resRedirect.headers['location'], '/#/admin');
    console.log('✔ 测试 3 通过: 浏览器直访 /admin 成功 302 重定向至 /#/admin');

    console.log('\n========================================================');
    console.log('🎉 管理后台路径与路由入口测试全部圆满通过！');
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
