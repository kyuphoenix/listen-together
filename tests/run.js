// Each suite gets a fresh process and its own files (node:sqlite opens on import).
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const offline = [
  'test_sqlite_storage', 'test_admin', 'test_admin_route',
  'test_passwords_and_deletion', 'test_roles_and_rooms', 'test_voting_and_playmode', 'test_server',
  'test_architectural_enhancements', 'test_local_rooms_and_server_storage',
  'test_guest_rooms', 'test_upstream_cookie', 'test_music_providers', 'test_playlist_import', 'test_song_cache',
  'test_transition_buffer', 'test_lyrics', 'test_equalizer', 'test_room_cookie_pool'
];
const live = process.argv[2] === '--live';
const selected = live ? ['test_music_live'] : process.argv.slice(2);
for (const suite of selected.length ? selected : offline) {
  if (!live && !offline.includes(suite)) throw Error(`Unknown suite: ${suite}`);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'listen-test-'));
  try {
    console.log(`\n=== ${suite} (${live ? 'LIVE NETWORK' : 'offline'}) ===`);
    // These offline integration suites intercept the upstream, not the music service.
    const realMusic = live || ['test_upstream_cookie', 'test_music_providers'].includes(suite);
    const args = realMusic ? [] : ['--require', path.join(__dirname, 'offline-music.js')];
    if (['test_local_rooms_and_server_storage', 'test_lyrics', 'test_equalizer'].includes(suite)) args.push('--experimental-vm-modules');
    const result = spawnSync(process.execPath, [...args, path.join(__dirname, `${suite}.js`)], {
      cwd: path.join(__dirname, '..'), stdio: 'inherit', timeout: live ? 60000 : 45000,
      killSignal: 'SIGKILL',
      env: { ...process.env, NODE_ENV: 'test', PORT: '0', ADMIN_PATH: 'admin', ADMIN_PASSWORD: 'admin',
        LISTEN_TEST_DIR: dir, DB_PATH: path.join(dir, 'listen.db'), CONFIG_PATH: path.join(dir, 'config.json') }
    });
    if (result.error) throw result.error;
    if (result.status !== 0) throw Error(`${suite} failed (${result.signal || result.status})`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
}
