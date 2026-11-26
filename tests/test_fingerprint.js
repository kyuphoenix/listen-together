/**
 * 浏览器指纹算法与用户标识一致性/差异性测试
 */

const assert = require('assert');

// 导入或模拟指纹模块中的哈希与算法逻辑
function murmurHash3(key, seed = 0) {
  let remainder = key.length & 3;
  let bytes = key.length - remainder;
  let h1 = seed;
  const c1 = 0xcc9e2d51;
  const c2 = 0x1b873593;
  let i = 0;

  while (i < bytes) {
    let k1 =
      (key.charCodeAt(i) & 0xff) |
      ((key.charCodeAt(++i) & 0xff) << 8) |
      ((key.charCodeAt(++i) & 0xff) << 16) |
      ((key.charCodeAt(++i) & 0xff) << 24);
    ++i;

    k1 = Math.imul(k1, c1);
    k1 = (k1 << 15) | (k1 >>> 17);
    k1 = Math.imul(k1, c2);

    h1 ^= k1;
    h1 = (h1 << 13) | (h1 >>> 19);
    h1 = Math.imul(h1, 5) + 0xe6546b64;
  }

  let k1 = 0;
  switch (remainder) {
    case 3:
      k1 ^= (key.charCodeAt(i + 2) & 0xff) << 16;
    case 2:
      k1 ^= (key.charCodeAt(i + 1) & 0xff) << 8;
    case 1:
      k1 ^= key.charCodeAt(i) & 0xff;
      k1 = Math.imul(k1, c1);
      k1 = (k1 << 15) | (k1 >>> 17);
      k1 = Math.imul(k1, c2);
      h1 ^= k1;
  }

  h1 ^= key.length;
  h1 ^= h1 >>> 16;
  h1 = Math.imul(h1, 0x85ebca6b);
  h1 ^= h1 >>> 13;
  h1 = Math.imul(h1, 0xc2b2ae35);
  h1 ^= h1 >>> 16;

  return h1 >>> 0;
}

function hash128(str) {
  const h1 = murmurHash3(str, 0).toString(16).padStart(8, '0');
  const h2 = murmurHash3(str, 0x12345678).toString(16).padStart(8, '0');
  const h3 = murmurHash3(str, 0x9abcdef0).toString(16).padStart(8, '0');
  const h4 = murmurHash3(str, 0xdeadbeef).toString(16).padStart(8, '0');
  return h1 + h2 + h3 + h4;
}

function buildSimulatedFingerprint(profile) {
  const combined = [
    `ENV:${profile.userAgent};;${profile.platform};;${profile.languages};;${profile.cores};;${profile.memory};;${profile.timezone}`,
    `SCREEN:${profile.screen}`,
    `CANVAS:${profile.canvasData}`,
    `WEBGL:${profile.webglRenderer}`
  ].join('###');

  const hash = hash128(combined);
  const userId = `fp_${hash}`;
  const shortId = hash.slice(0, 8);
  const numSeed = (parseInt(shortId, 16) % 9000) + 1000;
  const defaultUsername = `听友_${numSeed}`;

  return { hash, userId, shortId, defaultUsername };
}

async function runTests() {
  console.log('--- 1. Testing Consistency: Same Browser Produces Identical Info ---');

  const browserA_Profile = {
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130.0.0.0 Safari/537.36',
    platform: 'Win32',
    languages: 'zh-CN,zh,en',
    cores: 16,
    memory: 16,
    timezone: 'Asia/Shanghai',
    screen: '2560x1440x2560x1400x24x24x1.25',
    canvasData: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAARgAAAA8CAYAAABz...',
    webglRenderer: 'Google Inc. (NVIDIA)~ANGLE (NVIDIA, NVIDIA GeForce RTX 4070 Direct3D11 vs_5_0 ps_5_0)'
  };

  const run1 = buildSimulatedFingerprint(browserA_Profile);
  const run2 = buildSimulatedFingerprint(browserA_Profile);
  const run3 = buildSimulatedFingerprint(browserA_Profile);

  console.log('Run 1:', run1);
  console.log('Run 2:', run2);
  console.log('Run 3:', run3);

  assert.strictEqual(run1.userId, run2.userId, 'Same browser must produce identical userId');
  assert.strictEqual(run1.defaultUsername, run2.defaultUsername, 'Same browser must produce identical defaultUsername');
  assert.strictEqual(run2.userId, run3.userId);
  console.log('✅ Consistency check passed: Same browser visits always yield identical user identity!');

  console.log('\n--- 2. Testing Uniqueness: Different Users/Browsers Produce Distinct Identifiers ---');

  // 用户 B: macOS + Safari + Apple M2
  const browserB_Mac = {
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari/605.1.15',
    platform: 'MacIntel',
    languages: 'zh-CN,zh-Hans;q=0.9',
    cores: 8,
    memory: 8,
    timezone: 'Asia/Shanghai',
    screen: '1440x900x1440x875x30x30x2',
    canvasData: 'data:image/png;base64,AAPL_M2_CANVAS_SUBPIXEL_HASH_987...',
    webglRenderer: 'Apple~Apple M2'
  };

  // 用户 C: Android + Chrome Mobile + Adreno 740
  const browserC_Android = {
    userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/130.0.0 Mobile Safari/537.36',
    platform: 'Linux armv8l',
    languages: 'en-US,en;q=0.9',
    cores: 8,
    memory: 8,
    timezone: 'America/New_York',
    screen: '412x915x412x915x24x24x2.625',
    canvasData: 'data:image/png;base64,ANDROID_CANVAS_AA_HASH_654...',
    webglRenderer: 'Qualcomm~Adreno (TM) 740'
  };

  // 用户 D: 同一 Windows 机器换用 Firefox (Canvas & WebGL 渲染特征不同)
  const browserD_Firefox = {
    ...browserA_Profile,
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:132.0) Gecko/20100101 Firefox/132.0',
    canvasData: 'data:image/png;base64,FIREFOX_SKIA_FONT_RENDER_HASH_321...',
    webglRenderer: 'Mozilla~Direct3D11 (NVIDIA GeForce RTX 4070)'
  };

  const userA = run1;
  const userB = buildSimulatedFingerprint(browserB_Mac);
  const userC = buildSimulatedFingerprint(browserC_Android);
  const userD = buildSimulatedFingerprint(browserD_Firefox);

  console.log('User A (Win Chrome):', userA.userId, userA.defaultUsername);
  console.log('User B (Mac Safari):', userB.userId, userB.defaultUsername);
  console.log('User C (Android Chrome):', userC.userId, userC.defaultUsername);
  console.log('User D (Win Firefox):', userD.userId, userD.defaultUsername);

  const ids = [userA.userId, userB.userId, userC.userId, userD.userId];
  const uniqueIds = new Set(ids);
  assert.strictEqual(uniqueIds.size, 4, 'All different browsers/users must produce distinct userIds');
  console.log('✅ Uniqueness check passed: 4 different browsers produced 4 distinct unique user identifiers!');

  console.log('\n--- 3. Testing RoomManager Identity Recognition via Fingerprint ---');
  const roomManager = require('../services/roomManager');
  const testRoom = roomManager.createRoom('指纹测试房间', '房主听友', {}, 'socket_host_01', userA.userId);
  await roomManager.addMember(testRoom.id, 'socket_host_01', userA.defaultUsername, userA.userId);

  console.log('Created room. Owner userId:', testRoom.ownerUserId);
  assert.strictEqual(testRoom.ownerUserId, userA.userId);

  // User B joins
  await roomManager.addMember(testRoom.id, 'socket_b_01', userB.defaultUsername, userB.userId);
  console.log('User B joined. Current members count:', testRoom.members.size);

  // Promote User B to admin
  roomManager.setAdmin(testRoom.id, 'socket_host_01', 'socket_b_01');
  const roleB = roomManager.getMemberRole(testRoom, 'socket_b_01');
  console.log('User B role after promote:', roleB);
  assert.strictEqual(roleB, 'admin');

  // Simulate User B refreshing the browser (reconnecting with new socket_b_02 but same userB.userId fingerprint)
  console.log('\nSimulating User B refreshing browser (new socket, same fingerprint)...');
  await roomManager.addMember(testRoom.id, 'socket_b_02', userB.defaultUsername, userB.userId);

  const reconnectedRoleB = roomManager.getMemberRole(testRoom, 'socket_b_02');
  console.log('User B role after refresh reconnect:', reconnectedRoleB);
  assert.strictEqual(reconnectedRoleB, 'admin', 'User B should still be recognized as admin via fingerprint userId');

  // Verify old socket was pruned (no ghost members)
  assert.strictEqual(testRoom.members.has('socket_b_01'), false, 'Old dead socket should be cleaned up');
  assert.strictEqual(testRoom.members.has('socket_b_02'), true, 'New socket should be active');
  console.log('✅ Reconnect check passed: Same browser fingerprint retains admin role without duplicate entries!');

  // Cleanup
  roomManager.dissolveRoom(testRoom.id);

  console.log('\n=== ALL BROWSER FINGERPRINT IDENTIFIER TESTS PASSED! ===\n');
  process.exit(0);
}

runTests().catch(err => {
  console.error('Test failed:', err);
  process.exit(1);
});
