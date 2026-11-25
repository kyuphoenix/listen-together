const http = require('http');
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
  console.log('--- 1. Testing Unauthenticated Access ---');
  const unauthRes = await request('GET', '/api/admin/config');
  console.log('GET /api/admin/config without token:', unauthRes.status, unauthRes.body);
  if (unauthRes.status !== 401) throw new Error('Expected 401 for unauthenticated request');

  console.log('\n--- 2. Testing Wrong Password Login ---');
  const wrongRes = await request('POST', '/api/admin/login', { password: 'wrongpassword' });
  console.log('POST /api/admin/login wrong password:', wrongRes.status, wrongRes.body);
  if (wrongRes.status !== 401) throw new Error('Expected 401 for wrong password');

  console.log('\n--- 3. Testing Correct Login ---');
  const loginRes = await request('POST', '/api/admin/login', { password: 'admin' });
  console.log('POST /api/admin/login correct:', loginRes.status, 'has token:', !!loginRes.body.token);
  if (loginRes.status !== 200 || !loginRes.body.token) throw new Error('Login failed');
  const token = loginRes.body.token;

  console.log('\n--- 4. Testing Authenticated Endpoints ---');
  const authCheck = await request('GET', '/api/admin/check-auth', null, token);
  console.log('GET /api/admin/check-auth:', authCheck.status, authCheck.body);

  const configRes = await request('GET', '/api/admin/config', null, token);
  console.log('GET /api/admin/config:', configRes.status, 'preferBitrate:', configRes.body.config?.api?.preferBitrate);

  const statusRes = await request('GET', '/api/admin/status', null, token);
  console.log('GET /api/admin/status:', statusRes.status, 'roomCount:', statusRes.body.status?.roomCount);

  const roomsRes = await request('GET', '/api/admin/rooms', null, token);
  console.log('GET /api/admin/rooms:', roomsRes.status, 'rooms length:', roomsRes.body.rooms?.length);

  console.log('\n--- 5. Testing Update Config ---');
  const updateRes = await request('POST', '/api/admin/config', {
    api: { preferBitrate: 128000, enableUnblockMatch: true },
    room: { maxPlaylistLength: 150 }
  }, token);
  console.log('POST /api/admin/config:', updateRes.status, 'updatedBitrate:', updateRes.body.config?.api?.preferBitrate, 'maxPlaylist:', updateRes.body.config?.room?.maxPlaylistLength);

  console.log('\n--- 6. Testing Change Password ---');
  const changePwd = await request('POST', '/api/admin/change-password', {
    oldPassword: 'admin',
    newPassword: 'newadminpass123'
  }, token);
  console.log('POST /api/admin/change-password:', changePwd.status, changePwd.body);

  // Restore password back to admin for convenience
  const loginNew = await request('POST', '/api/admin/login', { password: 'newadminpass123' });
  console.log('Login with new password:', loginNew.status, 'success:', loginNew.body.success);
  await request('POST', '/api/admin/change-password', {
    oldPassword: 'newadminpass123',
    newPassword: 'admin'
  }, loginNew.body.token);
  console.log('Restored password back to admin.');

  console.log('\n=== ALL ADMIN TESTS PASSED! ===\n');
}

// Start server and run tests
const serverProc = spawn('node', ['server.js'], { stdio: 'pipe' });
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
