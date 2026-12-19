const assert = require('node:assert/strict');
const { withServer } = require('./harness');
const neteaseService = require('../services/neteaseApi');
const roomManager = require('../services/roomManager');
const db = require('../services/db');

async function main() {
  console.log('=== test_room_cookie_pool (offline) ===');

  // Stub verifyCookieAccount and getSongUrl cleanly for deterministic offline verification
  const origVerify = neteaseService.verifyCookieAccount;
  const origGetSongUrl = neteaseService.getSongUrl;

  const usedCookies = [];
  let failingCookies = new Set();

  neteaseService.verifyCookieAccount = async (raw) => {
    if (String(raw).includes('INVALID')) {
      return { success: false, bizCode: 301, message: 'Cookie 无效或已过期，请重新登录网易云音乐后复制' };
    }
    if (String(raw).includes('ALICE_TOKEN')) {
      return {
        success: true,
        cookie: 'MUSIC_U=ALICE_TOKEN; __csrf=a1',
        account: { accountId: '10001', nickname: 'Alice账号', avatarUrl: 'https://example.com/a.jpg', vipType: 11, signature: 'Hi from Alice' }
      };
    }
    if (String(raw).includes('BOB_TOKEN')) {
      return {
        success: true,
        cookie: 'MUSIC_U=BOB_TOKEN; __csrf=b2',
        account: { accountId: '10002', nickname: 'Bob账号', avatarUrl: 'https://example.com/b.jpg', vipType: 0, signature: 'Hi from Bob' }
      };
    }
    return { success: false, message: 'Unknown cookie fixture' };
  };

  neteaseService.getSongUrl = async (songId, level, opts = {}) => {
    const ck = opts?.cookieOverride || 'SERVER_DEFAULT';
    usedCookies.push({ songId: String(songId), cookie: ck });
    if (failingCookies.has(ck)) {
      return { success: false, bizCode: 301, message: 'Cookie 登录态已失效或过期' };
    }
    return { success: true, url: `https://audio.test/${songId}.mp3?from=${encodeURIComponent(ck)}`, br: 320000, duration: 180 };
  };

  try {
    await withServer(async ({ request }) => {
      // Create two distinct guest sessions: Alice and Bob
      const bootstrapGuest = async (name) => {
        const res = await request('/api/guest');
        const cookieHeader = res.headers.get('set-cookie').split(';')[0];
        await request('/api/guest', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json', Cookie: cookieHeader },
          body: JSON.stringify({ username: name })
        });
        return { Cookie: cookieHeader };
      };

      const alice = await bootstrapGuest('Alice');
      const bob = await bootstrapGuest('Bob');

      // Create Room A (persistent) and Room B (temporary)
      const roomA = roomManager.createRoom('Cookie池房间A', 'Alice', { isTemporary: false }, 's_a', 'user_a');
      const roomB = roomManager.createRoom('Cookie池房间B', 'Bob', { isTemporary: true }, 's_b', 'user_b');

      // 1. Unauthenticated request is rejected
      const unauth = await request(`/api/room/${roomA.id}/cookies`);
      assert.equal(unauth.status, 401);

      // 2. Invalid cookie fails verification
      const badVerify = await request(`/api/room/${roomA.id}/cookies/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...alice },
        body: JSON.stringify({ cookie: 'MUSIC_U=INVALID' })
      });
      assert.equal(badVerify.status, 400);

      // 3. Alice verifies & previews her account card, then confirms for Room A
      const aliceVerify = await request(`/api/room/${roomA.id}/cookies/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...alice },
        body: JSON.stringify({ cookie: 'MUSIC_U=ALICE_TOKEN; _ntes_nnid=junk,123' })
      });
      assert.equal(aliceVerify.status, 200);
      const aliceVerifyData = await aliceVerify.json();
      assert.equal(aliceVerifyData.success, true);
      assert.equal(aliceVerifyData.account.nickname, 'Alice账号');
      assert.equal(aliceVerifyData.account.vipType, 11);
      assert.ok(aliceVerifyData.verifyToken);
      assert.doesNotMatch(JSON.stringify(aliceVerifyData), /ALICE_TOKEN/);

      // Cannot confirm Alice's token into Room B (strict room isolation!)
      const crossRoomConfirm = await request(`/api/room/${roomB.id}/cookies/confirm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...alice },
        body: JSON.stringify({ verifyToken: aliceVerifyData.verifyToken })
      });
      assert.equal(crossRoomConfirm.status, 400);

      // Confirm into Room A
      const aliceConfirm = await request(`/api/room/${roomA.id}/cookies/confirm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...alice },
        body: JSON.stringify({ verifyToken: aliceVerifyData.verifyToken })
      });
      assert.equal(aliceConfirm.status, 200);
      const aliceConfirmData = await aliceConfirm.json();
      assert.equal(aliceConfirmData.totalCount, 1);
      assert.equal(aliceConfirmData.validCount, 1);
      assert.equal(aliceConfirmData.cookies[0].isMine, true);
      assert.doesNotMatch(JSON.stringify(aliceConfirmData), /ALICE_TOKEN/);
      const aliceCookieId = aliceConfirmData.cookies[0].id;

      // Room B pool remains completely empty (isolated)
      const roomBList = await (await request(`/api/room/${roomB.id}/cookies`, { headers: bob })).json();
      assert.equal(roomBList.totalCount, 0);

      // 4. Bob sees Alice's entry with isMine=false and CANNOT delete it
      const bobList = await (await request(`/api/room/${roomA.id}/cookies`, { headers: bob })).json();
      assert.equal(bobList.cookies.length, 1);
      assert.equal(bobList.cookies[0].isMine, false);
      assert.doesNotMatch(JSON.stringify(bobList), /ALICE_TOKEN/);

      const bobDeleteAlice = await request(`/api/room/${roomA.id}/cookies/${aliceCookieId}`, {
        method: 'DELETE',
        headers: bob
      });
      assert.equal(bobDeleteAlice.status, 403);

      // 5. Bob contributes his cookie to Room A
      const bobVerifyData = await (await request(`/api/room/${roomA.id}/cookies/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...bob },
        body: JSON.stringify({ cookie: 'MUSIC_U=BOB_TOKEN' })
      })).json();
      const bobConfirmData = await (await request(`/api/room/${roomA.id}/cookies/confirm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...bob },
        body: JSON.stringify({ verifyToken: bobVerifyData.verifyToken })
      })).json();
      assert.equal(bobConfirmData.totalCount, 2);
      assert.equal(bobConfirmData.validCount, 2);
      const bobCookieId = bobConfirmData.cookies.find(c => c.isMine).id;

      // 6. Round-robin rotation in Room A
      usedCookies.length = 0;
      await roomManager.resolveSongAudio(roomA, { uid: 'u1', id: '501' });
      await roomManager.resolveSongAudio(roomA, { uid: 'u2', id: '502' });
      await roomManager.resolveSongAudio(roomA, { uid: 'u3', id: '503' });
      assert.equal(usedCookies[0].cookie, 'MUSIC_U=ALICE_TOKEN; __csrf=a1');
      assert.equal(usedCookies[1].cookie, 'MUSIC_U=BOB_TOKEN; __csrf=b2');
      assert.equal(usedCookies[2].cookie, 'MUSIC_U=ALICE_TOKEN; __csrf=a1');

      // Room B does NOT use Room A's cookies
      usedCookies.length = 0;
      await roomManager.resolveSongAudio(roomB, { uid: 'u4', id: '504' });
      assert.equal(usedCookies[0].cookie, 'SERVER_DEFAULT');

      // 7. Cookie invalidation on parse failure + automatic failover to next valid cookie
      failingCookies.add('MUSIC_U=BOB_TOKEN; __csrf=b2');
      usedCookies.length = 0;
      const resolved = await roomManager.resolveSongAudio(roomA, { uid: 'u5', id: '505' });
      assert.equal(resolved.success, true);
      assert.ok(resolved.url.includes('ALICE_TOKEN'), 'should fail over to Alice valid cookie when Bob cookie fails');

      const afterFailList = await (await request(`/api/room/${roomA.id}/cookies`, { headers: alice })).json();
      assert.equal(afterFailList.totalCount, 2);
      assert.equal(afterFailList.validCount, 1);
      const bobEntry = afterFailList.cookies.find(c => c.id === bobCookieId);
      assert.equal(bobEntry.isValid, false);
      assert.match(bobEntry.invalidReason, /301|失效/);

      // 8. Persistent room cookies are persisted in SQLite and cleaned up on room deletion
      const persistedRows = db.getRoomCookies(roomA.id);
      assert.equal(persistedRows.length, 2);
      assert.equal(persistedRows.find(r => r.id === bobCookieId).isValid, false);

      // 9. Owner of cookie can delete their own cookie
      const aliceDel = await request(`/api/room/${roomA.id}/cookies/${aliceCookieId}`, {
        method: 'DELETE',
        headers: alice
      });
      assert.equal(aliceDel.status, 200);
      const aliceDelData = await aliceDel.json();
      assert.equal(aliceDelData.totalCount, 1);
      assert.equal(db.getRoomCookies(roomA.id).length, 1);

      // Deleting Room A cleans up remaining DB rows
      roomManager.deleteRoom(roomA.id);
      assert.equal(db.getRoomCookies(roomA.id).length, 0);
    });

    console.log('✔ Room cookie pool isolation, verify-preview-confirm, round-robin, auto-invalidation and deletion passed!');
  } finally {
    neteaseService.verifyCookieAccount = origVerify;
    neteaseService.getSongUrl = origGetSongUrl;
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
