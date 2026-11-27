const assert = require('node:assert/strict');
const { once } = require('node:events');
const path = require('node:path');
const ioClient = require('socket.io-client');

// Refuse to import any production singleton when invoked outside the isolated runner.
const dir = process.env.LISTEN_TEST_DIR;
if (!dir || process.env.DB_PATH !== path.join(dir, 'listen.db') || process.env.CONFIG_PATH !== path.join(dir, 'config.json')) {
  throw Error('Run npm test or node tests/run.js <suite> to use disposable test storage');
}

function nextEvent(socket, name, match = () => true) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(name, onEvent);
      reject(Error(`Timed out waiting for ${name}`));
    }, 5000);
    function onEvent(value) {
      if (!match(value)) return;
      clearTimeout(timer);
      socket.off(name, onEvent);
      resolve(value);
    }
    socket.on(name, onEvent);
  });
}

async function operation(socket, command, payload, reply, observer = socket, match) {
  const result = nextEvent(observer, reply, match);
  socket.emit(command, payload);
  return result;
}

async function withServer(test) {
  const { server, io, roomManager } = require('../server');
  const clients = [];
  try {
    if (!server.listening) await once(server, 'listening');
    const base = `http://127.0.0.1:${server.address().port}`;
    const request = (url, opts = {}) => fetch(base + url, { signal: AbortSignal.timeout(8000), ...opts });
    async function guest(username) {
      const boot = await request('/api/guest');
      assert.equal(boot.status, 200, 'bootstrap anonymous session');
      const cookie = boot.headers.get('set-cookie')?.split(';')[0];
      assert.ok(cookie, 'expected guest cookie');
      const update = await request('/api/guest', { method: 'PUT', headers: {
        cookie, 'Content-Type': 'application/json'
      }, body: JSON.stringify({ username }) });
      assert.equal(update.status, 200, 'save nickname');
      assert.equal((await update.json()).username, username);
      return cookie;
    }
    async function connect(cookie) {
      const socket = ioClient(base, { transports: ['websocket'], extraHeaders: { Cookie: cookie },
        autoConnect: false, reconnection: false, forceNew: true, timeout: 5000 });
      clients.push(socket);
      await new Promise((resolve, reject) => {
        socket.once('connect_error', reject).once('connect', resolve).connect();
      });
      return socket;
    }
    await test({ base, request, guest, connect, roomManager });
  } finally {
    for (const socket of clients) socket.disconnect();
    roomManager.stopGlobalClock();
    await new Promise(resolve => io.close(resolve));
  }
}

module.exports = { withServer, nextEvent, operation };
