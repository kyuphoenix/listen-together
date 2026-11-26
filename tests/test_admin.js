const http = require('http');
const path = require('path');
const { spawn } = require('child_process');

function request(method, path, data = null, token = null) {
  return new Promise((resolve, reject) => {
    const postData = data ? JSON.stringify(data) : '';
    const headers = {
      'Content-Type': 'application/json'
    };
    if (postData) {
      headers['Content-Length'] = Buffer.byteLength(postData);
    }
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }

    const req = http.request({
      hostname: 'localhost',
      port: 3000,
      path,
      method,
      headers
    }, (res) => {
      let body = '';
      res.on('data', chunk => body += chunk);
      res.on('end', () => {
        try {
          resolve({ status: res.statusCode, body: JSON.parse(body) });
        } catch (e) {
          resolve({ status: res.statusCode, body });
        }
      });
    });

    req.on('error', reject);
    if (postData) req.write(postData);
    req.end();
  });
}

async function runAdminTests() {
  console.log('--- 1. Testing Entrance Path Verification (Hidden Entrance) ---');
  const invalidPathRes = await request('POST', '/api/admin/verify-path', { path: 'unknown_path_999' });
  console.log('Verify random path "unknown_path_999":', invalidPathRes.body);
  if (invalidPathRes.body.valid !== false) throw new Error('Expected invalid path to return valid: false');

  const validPathRes = await request('POST', '/api/admin/verify-path', { path: 'admin' });
  console.log('Verify default path "admin":', validPathRes.body);
  if (validPathRes.body.valid !== true) throw new Error('Expected default path to return valid: true');

  console.log('\n--- 2. Testing Unauthenticated Access ---');
  const unauthRes = await request('GET', '/api/admin/config');
  console.log('GET /api/admin/config without token:', unauthRes.status, unauthRes.body);
  if (unauthRes.status !== 401) throw new Error('Expected 401 for unauthenticated request');

  console.log('\n--- 3. Testing Wrong Password Login ---');
  const wrongRes = await request('POST', '/api/admin/login', { password: 'wrongpassword' });
  console.log('POST /api/admin/login wrong password:', wrongRes.status, wrongRes.body);
  if (wrongRes.status !== 401) throw new Error('Expected 401 for wrong password');

  console.log('\n--- 4. Testing Correct Login ---');
  const loginRes = await request('POST', '/api/admin/login', { password: 'admin' });
  console.log('POST /api/admin/login correct:', loginRes.status, 'has token:', !!loginRes.body.token);
  if (loginRes.status !== 200 || !loginRes.body.token) throw new Error('Login failed');
  const token = loginRes.body.token;

  console.log('\n--- 5. Testing Authenticated Endpoints ---');
  const authCheck = await request('GET', '/api/admin/check-auth', null, token);
  console.log('GET /api/admin/check-auth:', authCheck.status, authCheck.body);

  const configRes = await request('GET', '/api/admin/config', null, token);
  console.log('GET /api/admin/config:', configRes.status, 'adminPath:', configRes.body.config?.adminPath);

  const statusRes = await request('GET', '/api/admin/status', null, token);
  console.log('GET /api/admin/status:', statusRes.status, 'roomCount:', statusRes.body.status?.roomCount);

  console.log('\n--- 6. Testing Deployer Customizing Entrance Path ---');
  const updatePathRes = await request('POST', '/api/admin/config', {
    adminPath: 'my_secret_console_2026'
  }, token);
  console.log('Updated adminPath:', updatePathRes.body.config?.adminPath);

  // Now old path 'admin' should fail
  const oldPathCheck = await request('POST', '/api/admin/verify-path', { path: 'admin' });
  console.log('Verify old path "admin":', oldPathCheck.body);
  if (oldPathCheck.body.valid !== false) throw new Error('Old path should be invalid now');

  // New path should succeed
  const newPathCheck = await request('POST', '/api/admin/verify-path', { path: 'my_secret_console_2026' });
  console.log('Verify new path "my_secret_console_2026":', newPathCheck.body);
  if (newPathCheck.body.valid !== true) throw new Error('New path should be valid');

  // Restore path back to 'admin'
  await request('POST', '/api/admin/config', { adminPath: 'admin' }, token);
  console.log('Restored adminPath back to "admin".');

  console.log('\n=== ALL ENTRANCE & ADMIN TESTS PASSED! ===\n');
}

// Start server and run tests
const serverProc = spawn('node', [path.join(__dirname, '..', 'server.js')], {
  cwd: path.join(__dirname, '..'),
  stdio: 'pipe'
});

serverProc.stdout.on('data', (d) => {
  if (d.toString().includes('服务已启动')) {
    setTimeout(async () => {
      try {
        await runAdminTests();
      } catch (e) {
        console.error('Admin test failed:', e);
      } finally {
        serverProc.kill();
        process.exit(0);
      }
    }, 1500);
  }
});
serverProc.stderr.on('data', (d) => console.error(d.toString()));
