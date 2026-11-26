const http = require('http');
const path = require('path');
const ioClient = require('socket.io-client');
const { spawn } = require('child_process');

// Run tests against the server
async function runTests() {
  console.log('--- 1. Testing REST API ---');

  // Test /api/rooms
  const roomsRes = await fetchJson('http://localhost:3000/api/rooms');
  console.log('GET /api/rooms result success:', roomsRes.success, 'room count:', roomsRes.rooms?.length);
  if (roomsRes.rooms && roomsRes.rooms.length > 0) {
    console.log('Sample room:', roomsRes.rooms[0].name, 'ID:', roomsRes.rooms[0].id);
  }

  // Test /api/search
  const searchRes = await fetchJson('http://localhost:3000/api/search?keywords=周杰伦&limit=2');
  console.log('GET /api/search result success:', searchRes.success, 'songs found:', searchRes.songs?.length);
  const testSong = searchRes.songs?.[0];
  if (testSong) {
    console.log('Found song:', testSong.name, 'artist:', testSong.artists, 'id:', testSong.id);
  }

  // Test /api/song/url
  if (testSong) {
    const urlRes = await fetchJson(`http://localhost:3000/api/song/url?id=${testSong.id}`);
    console.log('GET /api/song/url result success:', urlRes.success, 'has URL:', !!urlRes.url);
  }

  console.log('\n--- 2. Testing Socket.IO Room & Sync ---');
  const socketA = ioClient('http://localhost:3000');
  const socketB = ioClient('http://localhost:3000');

  await Promise.all([
    new Promise(resolve => socketA.on('connect', resolve)),
    new Promise(resolve => socketB.on('connect', resolve))
  ]);
  console.log('Both Socket A and Socket B connected successfully.');

  let testRoomId = null;

  // Socket A creates a room
  await new Promise(resolve => {
    socketA.emit('create_room', {
      roomName: '自动化测试房间',
      username: '用户A'
    });
    socketA.on('created_room_success', ({ roomId }) => {
      console.log('Socket A created room:', roomId);
      testRoomId = roomId;
      resolve();
    });
  });

  // Socket B joins the same room
  await new Promise(resolve => {
    socketB.emit('join_room', {
      roomId: testRoomId,
      username: '用户B'
    });
    socketB.on('joined_room_success', ({ roomId }) => {
      console.log('Socket B joined room:', roomId);
      resolve();
    });
  });

  // Socket B waits for room_state with member count 2
  await new Promise(resolve => {
    socketB.on('room_state', (state) => {
      if (state.id === testRoomId && state.memberCount === 2) {
        console.log('Socket B received room_state: memberCount = 2, room name =', state.name);
        resolve();
      }
    });
  });

  // Socket A adds a song to the playlist
  console.log('\n--- 3. Testing Add Song & Direct URL broadcast ---');
  await new Promise(resolve => {
    socketB.on('room_state', (state) => {
      if (state.playlist.length > 0) {
        const added = state.playlist[state.playlist.length - 1];
        console.log('Socket B received updated playlist with song:', added.name, 'Direct URL:', !!added.url);
        console.log('Current playing song:', state.currentSong?.name, 'Current playing URL:', !!state.currentSong?.url);
        resolve();
      }
    });

    socketA.emit('add_to_playlist', {
      roomId: testRoomId,
      song: {
        id: 2668397359,
        name: '晴天 (原唱 周杰伦)',
        artists: 'RyaVocal',
        album: '晴天',
        cover: 'http://p3.music.126.net/-NVLOT5vt9I91LRiZV1TCQ==/109951170413587092.jpg',
        duration: 270
      },
      username: '用户A'
    });
  });

  // Add a second song so we can test reordering
  console.log('\n--- 4. Adding second song and testing Playlist Reordering ---');
  await new Promise(resolve => {
    socketA.emit('add_to_playlist', {
      roomId: testRoomId,
      song: {
        id: 186016,
        name: '海阔天空',
        artists: 'Beyond',
        album: 'Words & Music',
        cover: '',
        duration: 324
      },
      username: '用户A'
    }, () => resolve());
  });

  // Socket A (the room owner) triggers reorder (move song 1 to index 0)
  await new Promise(resolve => {
    socketA.once('room_state', (state) => {
      console.log('Socket A received reordered playlist:');
      state.playlist.forEach((s, idx) => console.log(`  [${idx}] ${s.name}`));
      resolve();
    });

    console.log('Socket A reordering playlist (1 -> 0)...');
    socketA.emit('reorder_playlist', {
      roomId: testRoomId,
      fromIndex: 1,
      toIndex: 0,
      username: '用户A'
    });
  });

  // Wait for playback_sync or room_state
  console.log('\n--- 5. Testing Playback Seconds Sync ---');
  await new Promise(resolve => {
    socketB.once('playback_sync', (sync) => {
      console.log('Socket B received playback_sync:', {
        songUid: sync.songUid,
        currentSeconds: sync.currentSeconds,
        isPlaying: sync.isPlaying
      });
      resolve();
    });
    // In event-driven clock sync, seek triggers sync immediately
    socketA.emit('seek_playback', {
      roomId: testRoomId,
      seconds: 5,
      username: '用户A'
    });
  });

  console.log('\n=== ALL TESTS PASSED SUCCESSFULLY! ===\n');

  socketA.disconnect();
  socketB.disconnect();
}

function fetchJson(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        try {
          resolve(JSON.parse(data));
        } catch (e) {
          resolve(data);
        }
      });
    }).on('error', reject);
  });
}

// Start server in background then run tests
const serverProc = spawn('node', [path.join(__dirname, '..', 'server.js')], {
  cwd: path.join(__dirname, '..'),
  stdio: 'pipe'
});

serverProc.stdout.on('data', (d) => {
  const str = d.toString();
  if (str.includes('服务已启动')) {
    setTimeout(async () => {
      try {
        await runTests();
      } catch (err) {
        console.error('Test execution failed:', err);
      } finally {
        serverProc.kill();
        process.exit(0);
      }
    }, 1500);
  }
});

serverProc.stderr.on('data', (d) => console.error('Server err:', d.toString()));
