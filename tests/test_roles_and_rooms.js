const http = require('http');
const path = require('path');
const ioClient = require('socket.io-client');
const { spawn } = require('child_process');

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

async function runTests() {
  console.log('--- 1. Testing Room Creation with Attributes (Temporary, Private, Bitrate) ---');
  const socketOwner = ioClient('http://localhost:3000');
  const socketMember = ioClient('http://localhost:3000');

  await Promise.all([
    new Promise(res => socketOwner.on('connect', res)),
    new Promise(res => socketMember.on('connect', res))
  ]);

  let tempRoomId = null;

  // 1. Owner creates a temporary private room
  await new Promise(resolve => {
    socketOwner.emit('create_room', {
      roomName: '机密测试空间',
      username: '房主小王',
      userId: 'user_owner_01',
      isTemporary: true,
      isVisible: false,
      bitrate: 128000
    });
    socketOwner.on('created_room_success', ({ roomId }) => {
      tempRoomId = roomId;
      console.log('Created temporary private room:', roomId);
      resolve();
    });
  });

  // Verify private room is NOT in public lobby list
  const roomsList = await fetchJson('http://localhost:3000/api/rooms');
  const foundPrivate = roomsList.rooms?.find(r => r.id === tempRoomId);
  console.log('Is private room visible in public lobby?', !!foundPrivate);
  if (foundPrivate) throw new Error('Private room should not be visible in lobby');

  // Member joins the room directly by roomId
  await new Promise(resolve => {
    socketMember.emit('join_room', {
      roomId: tempRoomId,
      username: '听友小李',
      userId: 'user_member_02'
    });
    socketMember.on('joined_room_success', resolve);
  });

  // Check roles in room_state
  await new Promise(resolve => {
    socketMember.once('room_state', (state) => {
      const ownerMem = state.members.find(m => m.username === '房主小王');
      const normMem = state.members.find(m => m.username === '听友小李');
      console.log('Owner role:', ownerMem?.role, 'Member role:', normMem?.role);
      if (ownerMem?.role !== 'owner' || normMem?.role !== 'member') {
        throw new Error('Roles not assigned correctly');
      }
      resolve();
    });
  });

  console.log('\n--- 2. Testing Permission Guards for Ordinary Member ---');
  // Member tries to toggle playback -> should fail with error_message
  await new Promise(resolve => {
    socketMember.once('error_message', (err) => {
      console.log('Member toggle_playback rejected as expected:', err.message);
      resolve();
    });
    socketMember.emit('toggle_playback', {
      roomId: tempRoomId,
      isPlaying: true,
      username: '听友小李'
    });
  });

  // Member tries to skip song -> should fail
  await new Promise(resolve => {
    socketMember.once('error_message', (err) => {
      console.log('Member skip_song rejected as expected:', err.message);
      resolve();
    });
    socketMember.emit('skip_song', {
      roomId: tempRoomId,
      direction: 1,
      username: '听友小李'
    });
  });

  console.log('\n--- 3. Testing Owner Promoting and Revoking Admin ---');
  // Owner promotes Member to admin
  await new Promise(resolve => {
    socketMember.once('room_state', (state) => {
      const target = state.members.find(m => m.username === '听友小李');
      console.log('After promotion, member role is:', target?.role);
      if (target?.role !== 'admin') throw new Error('Promotion to admin failed');
      resolve();
    });

    socketOwner.emit('set_admin', {
      roomId: tempRoomId,
      targetSocketId: socketMember.id
    });
  });

  // Now Member (Admin) can toggle playback!
  const togglePromise = Promise.all([
    new Promise(resolve => {
      socketOwner.once('room_state', (state) => {
        console.log('Admin toggle_playback succeeded! isPlaying is now:', state.isPlaying);
        resolve();
      });
    }),
    new Promise(resolve => socketMember.once('room_state', () => resolve()))
  ]);
  socketMember.emit('toggle_playback', {
    roomId: tempRoomId,
    isPlaying: false,
    username: '听友小李'
  });
  await togglePromise;

  // Owner revokes admin
  await new Promise(resolve => {
    socketMember.once('room_state', (state) => {
      const target = state.members.find(m => m.username === '听友小李');
      console.log('After revoke, member role is:', target?.role);
      if (target?.role !== 'member') throw new Error('Demotion to member failed');
      resolve();
    });

    socketOwner.emit('revoke_admin', {
      roomId: tempRoomId,
      targetSocketId: socketMember.id
    });
  });

  console.log('\n--- 4. Testing Room Settings & Quality Update ---');
  // Owner changes bitrate to 999000 and visibility to true
  await new Promise(resolve => {
    socketMember.once('room_state', (state) => {
      console.log('Updated room settings: bitrate =', state.bitrate, 'isVisible =', state.isVisible);
      if (state.bitrate !== 999000 || state.isVisible !== true) throw new Error('Setting update failed');
      resolve();
    });

    socketOwner.emit('update_room_settings', {
      roomId: tempRoomId,
      settings: {
        bitrate: 999000,
        isVisible: true,
        name: '机密测试空间(已公开)'
      }
    });
  });

  // Now check public lobby: it should be visible!
  const publicRooms = await fetchJson('http://localhost:3000/api/rooms');
  const foundNow = publicRooms.rooms?.find(r => r.id === tempRoomId);
  console.log('Is room visible in public lobby after update?', !!foundNow, 'bitrate:', foundNow?.bitrate);
  if (!foundNow) throw new Error('Room should now be visible in lobby');

  console.log('\n--- 5. Testing Temporary Room Auto-Destruction ---');
  // Both members leave temporary room
  socketOwner.emit('leave_room');
  socketMember.emit('leave_room');

  await new Promise(r => setTimeout(r, 600));

  // Try to join destroyed room -> should return room not found
  await new Promise(resolve => {
    socketMember.once('error_message', (err) => {
      console.log('Join destroyed temporary room error as expected:', err.message);
      resolve();
    });
    socketMember.emit('join_room', {
      roomId: tempRoomId,
      username: '新来听友'
    });
  });

  console.log('\n--- 6. Testing Persistent Room State Save and Restore ---');
  let persistRoomId = null;
  // Create persistent room
  await new Promise(resolve => {
    socketOwner.once('created_room_success', ({ roomId }) => {
      persistRoomId = roomId;
      console.log('Created persistent room:', roomId);
      resolve();
    });
    socketOwner.emit('create_room', {
      roomName: '持久长期自留地',
      username: '老房主',
      userId: 'user_owner_persist',
      isTemporary: false,
      isVisible: true,
      bitrate: 320000
    });
  });

  // Add a song to persistent room
  await new Promise(resolve => {
    socketOwner.emit('add_to_playlist', {
      roomId: persistRoomId,
      song: {
        id: 1330348068, // 起风了
        name: '起风了',
        artists: '买辣椒也用券',
        album: '起风了',
        duration: 325
      },
      username: '老房主'
    }, resolve);
  });

  // Seek to 77 seconds
  socketOwner.emit('seek_playback', {
    roomId: persistRoomId,
    seconds: 77,
    username: '老房主'
  });
  await new Promise(r => setTimeout(r, 400));

  // Owner leaves room -> room now has 0 members, savedState is recorded!
  console.log('All members leaving persistent room...');
  socketOwner.emit('leave_room');
  await new Promise(r => setTimeout(r, 600));

  // A new member joins the persistent room -> savedState should be restored, fresh URL fetched!
  await new Promise(resolve => {
    socketMember.once('room_state', (state) => {
      console.log('Persistent room restored! isPlaying:', state.isPlaying, 'currentSeconds:', state.currentSeconds, 'song name:', state.currentSong?.name, 'has fresh url:', !!state.currentSong?.url);
      if (!state.isPlaying || state.currentSeconds < 75 || !state.currentSong?.url) {
        throw new Error('Persistent room state restoration failed');
      }
      resolve();
    });

    socketMember.emit('join_room', {
      roomId: persistRoomId,
      username: '新房客',
      userId: 'new_tenant_1'
    });
  });

  console.log('\n=== ALL PERMISSION AND ROOM ATTRIBUTE TESTS PASSED! ===\n');

  socketOwner.disconnect();
  socketMember.disconnect();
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
        await runTests();
      } catch (e) {
        console.error('Test failed:', e);
      } finally {
        serverProc.kill();
        process.exit(0);
      }
    }, 1500);
  }
});
serverProc.stderr.on('data', d => console.error(d.toString()));
