// Replace the provider at the service boundary, before roomManager/routes load.
// Keep this preload out of test:live, which intentionally exercises the real API.
const id = require.resolve('../services/neteaseApi');
let revision = 0;
require.cache[id] = { id, filename: id, loaded: true, exports: {
  async getSongUrl(songId, br) {
    return { success: true, url: `http://music.invalid/${songId}/${++revision}`, br };
  }
} };
