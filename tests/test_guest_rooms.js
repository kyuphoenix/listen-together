// Standalone: node tests/test_guest_rooms.js (Node with node:sqlite support).
const assert = require('node:assert/strict');
const { fork } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { io } = require('socket.io-client');

const ROOT = path.resolve(__dirname, '..');
const TIMEOUT = 8000;

if (process.argv[2] === '--serve') {
  // Run the actual app in a separate process. Ask the OS for a free port,
  // then report the bound port rather than guessing or parsing a log message.
  process.on('disconnect', () => process.exit(0));
  const { server } = require('../server');
  const ready = () => process.send(server.address().port);
  if (server.listening) ready(); else server.once('listening', ready);
} else {
  main().catch(err => { console.error(err); process.exitCode = 1; });
}

// Register before the action: the ack and room_state often arrive together.
function event(socket, name, predicate = () => true) {
  return new Promise((resolve, reject) => {
    const cleanup = () => { clearTimeout(timer); socket.off(name, listener); };
    const listener = data => {
      if (!predicate(data)) return;
      cleanup();
      resolve(data);
    };
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`Timed out waiting for ${name} on ${socket.id || 'unconnected socket'}`));
    }, TIMEOUT);
    socket.on(name, listener);
  });
}

function emitFor(socket, action, data, ...events) {
  const pending = Promise.all(events.map(name => event(socket, name)));
  socket.emit(action, data);
  return pending;
}

async function expectError(socket, action, data) {
  const [error] = await emitFor(socket, action, data, 'error_message');
  assert.equal(typeof error.message, 'string', `${action}: missing error message`);
  assert.ok(error.message.trim());
}

function assertMember(state, socket, username, role) {
  const member = state.members.find(m => m.socketId === socket.id);
  assert.ok(member, `Missing ${username} in room ${state.id}`);
  assert.equal(member.username, username);
  assert.equal(member.role, role);
}

async function join(socket, roomId, payload = {}) {
  const [ack, state] = await emitFor(socket, 'join_room', { roomId, ...payload },
    'joined_room_success', 'room_state');
  assert.equal(ack.roomId, roomId);
  assert.equal(state.id, roomId);
  return state;
}

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guest-rooms-'));
  const configPath = path.join(dir, 'config.json');
  const clients = new Set();
  let child, base;

  async function start() {
    child = fork(__filename, ['--serve'], {
      cwd: ROOT,
      env: { ...process.env, PORT: '0', DB_PATH: path.join(dir, 'test.db'), CONFIG_PATH: configPath },
      stdio: ['ignore', 'ignore', 'inherit', 'ipc']
    });
    const signal = AbortSignal.timeout(20000);
    const [port] = await Promise.race([
      once(child, 'message', { signal }),
      once(child, 'exit', { signal }).then(([code]) => { throw new Error(`Server exited before ready: ${code}`); })
    ]);
    assert.ok(Number.isInteger(port) && port > 0);
    base = `http://127.0.0.1:${port}`;
  }

  async function stop() {
    for (const socket of clients) socket.disconnect();
    clients.clear();
    if (child && child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit', { signal: AbortSignal.timeout(TIMEOUT) });
      const force = setTimeout(() => child.kill('SIGKILL'), 2000);
      try { child.kill(); await exited; } finally { clearTimeout(force); }
    }
    child = null;
  }

  function request(route, cookie, data) {
    return fetch(base + route, {
      method: data === undefined ? 'GET' : 'PUT',
      headers: { ...(cookie && { Cookie: cookie }), ...(data && { 'Content-Type': 'application/json' }) },
      body: data === undefined ? undefined : JSON.stringify(data),
      signal: AbortSignal.timeout(TIMEOUT)
    });
  }

  async function json(route, cookie, data) {
    const res = await request(route, cookie, data);
    assert.equal(res.status, 200, `${route}: ${res.statusText}`);
    return res.json();
  }

  async function newGuest() {
    const res = await request('/api/guest');
    assert.equal(res.status, 200, 'GET /api/guest');
    const guest = await res.json();
    assert.deepEqual(Object.keys(guest), ['username']);
    assert.ok(guest.username === '' || guest.username === null, 'New guest must be unnamed');
    const [setCookie] = res.headers.getSetCookie();
    assert.match(setCookie, /; HttpOnly(?:;|$)/i);
    assert.match(setCookie, /; SameSite=Lax(?:;|$)/i);
    const cookie = setCookie.split(';')[0];
    assert.ok(cookie, 'GET /api/guest did not issue a cookie');
    return cookie;
  }

  async function rename(cookie, username) {
    assert.deepEqual(await json('/api/guest', cookie, { username }), { username });
  }

  async function connect(cookie, rejectHandshake = false) {
    const socket = io(base, {
      forceNew: true, autoConnect: false, reconnection: false, transports: ['websocket'],
      extraHeaders: cookie ? { Cookie: cookie } : {}
    });
    clients.add(socket);
    const result = event(socket, rejectHandshake ? 'connect_error' : 'connect');
    socket.connect();
    await result;
    if (rejectHandshake) assert.equal(socket.connected, false);
    return socket;
  }

  try {
    fs.copyFileSync(path.join(ROOT, 'config.example.json'), configPath);
    await start();
    const ownerCookie = await newGuest();
    const otherCookie = await newGuest();
    assert.notEqual(otherCookie, ownerCookie);
    const owner = await connect(ownerCookie);
    await connect(undefined, true);
    assert.equal((await request('/api/guest', null, { username: 'River' })).status, 401);
    for (const username of ['   ', 'a'.repeat(13), ['invalid']]) {
      assert.equal((await request('/api/guest', ownerCookie, { username })).status, 400);
    }
    const forged = { username: 'payload-name', userId: 'shared-client-id' };
    // 未设置昵称时创建房间不再强制要求设置，而是自动生成代号
    const [unnamedCreated, unnamedState] = await emitFor(owner, 'create_room', {
      roomName: 'Unnamed', ...forged
    }, 'created_room_success', 'room_state');
    assert.match(unnamedState.members.find(m => m.socketId === owner.id)?.username, /^听友_[A-Z0-9]{4}$/);
    await emitFor(owner, 'leave_room', {});
    await rename(ownerCookie, 'River');
    const [created, firstState] = await emitFor(owner, 'create_room', {
      roomName: 'Persistent', isTemporary: false, ...forged
    }, 'created_room_success', 'room_state');
    const { roomId, recoveryCode } = created;
    assert.equal(typeof roomId, 'string');
    assert.ok(roomId && typeof recoveryCode === 'string' && recoveryCode.trim());
    assert.equal(firstState.id, roomId);
    assertMember(firstState, owner, 'River', 'owner');
    assert.ok(!JSON.stringify(firstState).includes(recoveryCode), 'Creation code leaked in room_state');

    const other = await connect(otherCookie);
    // 未设置昵称时加入房间自动生成代号
    const autoJoined = await join(other, roomId, forged);
    assert.match(autoJoined.members.find(m => m.socketId === other.id)?.username, /^听友_[A-Z0-9]{4}$/);
    // Same nickname is not the same guest. Even identical legacy identity
    // payloads must not displace the first socket or inherit its ownership.
    const [renamedState] = await Promise.all([
      event(other, 'room_state', s => s.members.some(m => m.socketId === other.id && m.username === 'River')),
      rename(otherCookie, 'River')
    ]);
    assertMember(renamedState, owner, 'River', 'owner');
    assertMember(renamedState, other, 'River', 'member');
    assert.ok(!JSON.stringify(renamedState).includes(recoveryCode));
    assert.deepEqual(await json(`/api/room/${roomId}`), {
      success: true, state: { id: roomId, name: 'Persistent', hasPassword: false, isTemporary: false }
    });

    const promoted = event(other, 'room_state');
    owner.emit('set_admin', { roomId, targetSocketId: other.id });
    assertMember(await promoted, other, 'River', 'admin');

    // Two tabs with one cookie in different rooms. The HTTP rename must
    // refresh both guest views, and be visible to another guest in the room.
    const tab = await connect(ownerCookie);
    const [temp, tempState] = await emitFor(tab, 'create_room', {
      roomName: 'Temporary', isTemporary: true
    }, 'created_room_success', 'room_state');
    assert.equal(Object.hasOwn(temp, 'recoveryCode'), false, 'Temporary room issued a recovery code');
    assert.notEqual(temp.roomId, roomId);
    assert.equal(tempState.id, temp.roomId);
    assertMember(tempState, tab, 'River', 'owner');
    const renamed = 'Brook';
    const [update1, update2, persistentState, temporaryState] = await Promise.all([
      event(owner, 'guest_updated'), event(tab, 'guest_updated'),
      event(other, 'room_state'), event(tab, 'room_state'), rename(ownerCookie, renamed)
    ]);
    assert.equal(update1.username, renamed);
    assert.equal(update2.username, renamed);
    assertMember(persistentState, owner, renamed, 'owner');
    assertMember(persistentState, other, 'River', 'admin');
    assertMember(temporaryState, tab, renamed, 'owner');
    assert.deepEqual(await json('/api/guest', otherCookie), { username: 'River' });

    // A real restart drops all sockets. Neither the client ID nor an in-memory
    // room/guest map can be responsible for restoring these roles or names.
    await stop();
    await start();
    assert.deepEqual(await json('/api/guest', ownerCookie), { username: renamed });
    const admin = await connect(otherCookie);
    assertMember(await join(admin, roomId), admin, 'River', 'admin');
    const previousOwner = await connect(ownerCookie);
    assertMember(await join(previousOwner, roomId), previousOwner, renamed, 'owner');

    const freshCookie = await newGuest();
    await rename(freshCookie, 'Spring');
    const fresh = await connect(freshCookie);
    const [rotated] = await emitFor(fresh, 'recover_room', { roomId, recoveryCode }, 'recovery_success');
    assert.equal(rotated.roomId, roomId);
    assert.ok(typeof rotated.recoveryCode === 'string' && rotated.recoveryCode.trim());
    assert.notEqual(rotated.recoveryCode, recoveryCode);
    // Recovery transfers ownership but does not itself enter the room.
    await expectError(fresh, 'update_room_settings', { roomId, settings: { name: 'Not yet joined' } });
    const recovered = await join(fresh, roomId);
    assertMember(recovered, fresh, 'Spring', 'owner');
    assert.notEqual(recovered.members.find(m => m.socketId === previousOwner.id)?.role, 'owner');
    assert.ok(!JSON.stringify(recovered).includes(rotated.recoveryCode));
    await expectError(previousOwner, 'recover_room', { roomId, recoveryCode });
    const [again] = await emitFor(previousOwner, 'recover_room', {
      roomId, recoveryCode: rotated.recoveryCode
    }, 'recovery_success');
    assert.equal(again.roomId, roomId);
    assert.ok(again.recoveryCode && again.recoveryCode !== rotated.recoveryCode);
    console.log('Guest identity, room roles, rename, summaries and recovery passed.');
  } finally {
    await stop();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}
