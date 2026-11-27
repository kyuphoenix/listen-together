// Optional connectivity smoke; a provider outage is a failure here, not an offline test failure.
const assert = require('node:assert/strict');
const { withServer } = require('./harness');

withServer(async ({ request }) => {
  const search = await (await request(`/api/search?keywords=${encodeURIComponent('晴天')}&limit=2`)).json();
  assert.equal(search.success, true, 'live song search failed');
  const song = search.songs[0];
  assert.ok(song?.id, 'live search returned no songs');
  const result = await (await request(`/api/song/url?id=${encodeURIComponent(song.id)}`)).json();
  assert.equal(result.success, true);
  assert.match(result.url, /^https?:\/\//);
  const stream = await request(`/api/stream?id=${encodeURIComponent(song.id)}`, { headers: { Range: 'bytes=0-31' } });
  const reader = stream.body.getReader();
  try {
    assert.ok([200, 206].includes(stream.status), `live stream returned HTTP ${stream.status}`);
    const { value } = await reader.read();
    assert.ok(value?.length, 'expected audio bytes');
  } finally {
    // Do not wait for an entire track when the origin ignores Range.
    await reader.cancel();
  }
}).then(() => process.exit(0), err => { console.error(err); process.exit(1); });
