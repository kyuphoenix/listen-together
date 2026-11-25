/**
 * 一起听 (Listen Together) 前端交互逻辑
 */

// 状态管理
const state = {
  socket: null,
  currentRoomId: null,
  roomState: null,
  username: localStorage.getItem('listen_username') || `听友_${Math.floor(1000 + Math.random() * 9000)}`,
  audioUnlocked: false,
  isSeekingLocally: false,
  pendingSeekTime: 0,
  lastSeekTimestamp: 0,
  usingStreamProxy: false,
  adminToken: localStorage.getItem('admin_token') || sessionStorage.getItem('admin_token') || null
};

// DOM 元素引用
const elements = {
  // 顶栏
  brandLogo: document.getElementById('brandLogo'),
  cfgAdminPath: document.getElementById('cfgAdminPath'),
  userProfileArea: document.getElementById('userProfileArea'),
  headerAvatar: document.getElementById('headerAvatar'),
  headerUsername: document.getElementById('headerUsername'),
  leaveRoomBtn: document.getElementById('leaveRoomBtn'),
  toastContainer: document.getElementById('toastContainer'),

  // 大厅视图
  lobbyView: document.getElementById('lobbyView'),
  createRoomName: document.getElementById('createRoomName'),
  createNickname: document.getElementById('createNickname'),
  createRoomBtn: document.getElementById('createRoomBtn'),
  joinRoomId: document.getElementById('joinRoomId'),
  joinNickname: document.getElementById('joinNickname'),
  joinRoomBtn: document.getElementById('joinRoomBtn'),
  refreshRoomsBtn: document.getElementById('refreshRoomsBtn'),
  roomsList: document.getElementById('roomsList'),

  // 房间视图
  roomView: document.getElementById('roomView'),
  roomTitle: document.getElementById('roomTitle'),
  roomDisplayId: document.getElementById('roomDisplayId'),
  roomIdBadge: document.getElementById('roomIdBadge'),
  memberCountBadge: document.getElementById('memberCountBadge'),
  syncStatusBadge: document.getElementById('syncStatusBadge'),
  copyInviteBtn: document.getElementById('copyInviteBtn'),
  autoplayBanner: document.getElementById('autoplayBanner'),
  enableAudioBtn: document.getElementById('enableAudioBtn'),

  // 播放器组件
  audioPlayer: document.getElementById('audioPlayer'),
  vinylDisc: document.getElementById('vinylDisc'),
  playerCover: document.getElementById('playerCover'),
  playerSongTitle: document.getElementById('playerSongTitle'),
  playerArtist: document.getElementById('playerArtist'),
  playerAlbum: document.getElementById('playerAlbum'),
  currentTimeLabel: document.getElementById('currentTimeLabel'),
  totalTimeLabel: document.getElementById('totalTimeLabel'),
  progressBarBg: document.getElementById('progressBarBg'),
  progressBarFill: document.getElementById('progressBarFill'),
  progressBarThumb: document.getElementById('progressBarThumb'),
  playPauseBtn: document.getElementById('playPauseBtn'),
  prevSongBtn: document.getElementById('prevSongBtn'),
  nextSongBtn: document.getElementById('nextSongBtn'),
  volumeSlider: document.getElementById('volumeSlider'),
  streamUrlLink: document.getElementById('streamUrlLink'),

  // 歌单与搜索选项卡
  tabPlaylistBtn: document.getElementById('tabPlaylistBtn'),
  tabSearchBtn: document.getElementById('tabSearchBtn'),
  tabPlaylistContent: document.getElementById('tabPlaylistContent'),
  tabSearchContent: document.getElementById('tabSearchContent'),
  playlistCount: document.getElementById('playlistCount'),
  playlistContainer: document.getElementById('playlistContainer'),
  emptySearchPromptBtn: document.getElementById('emptySearchPromptBtn'),

  // 搜索相关
  searchInput: document.getElementById('searchInput'),
  searchBtn: document.getElementById('searchBtn'),
  searchResultsContainer: document.getElementById('searchResultsContainer'),

  // 管理后台视图
  adminView: document.getElementById('adminView'),
  adminLoginBox: document.getElementById('adminLoginBox'),
  adminPasswordInput: document.getElementById('adminPasswordInput'),
  adminLoginBtn: document.getElementById('adminLoginBtn'),
  adminDashboardBox: document.getElementById('adminDashboardBox'),
  adminStatusPills: document.getElementById('adminStatusPills'),
  adminLogoutBtn: document.getElementById('adminLogoutBtn'),
  cfgPreferBitrate: document.getElementById('cfgPreferBitrate'),
  cfgEnableUnblock: document.getElementById('cfgEnableUnblock'),
  cfgCookie: document.getElementById('cfgCookie'),
  cfgCustomApi: document.getElementById('cfgCustomApi'),
  cfgDefaultRoomName: document.getElementById('cfgDefaultRoomName'),
  cfgMaxPlaylist: document.getElementById('cfgMaxPlaylist'),
  saveConfigBtn: document.getElementById('saveConfigBtn'),
  refreshAdminRoomsBtn: document.getElementById('refreshAdminRoomsBtn'),
  adminRoomsTableContainer: document.getElementById('adminRoomsTableContainer'),
  oldAdminPwd: document.getElementById('oldAdminPwd'),
  newAdminPwd: document.getElementById('newAdminPwd'),
  confirmNewAdminPwd: document.getElementById('confirmNewAdminPwd'),
  changePwdBtn: document.getElementById('changePwdBtn')
};

// ==================== 初始化与连接 ====================

function init() {
  elements.headerUsername.textContent = state.username;
  elements.createNickname.value = state.username;
  elements.joinNickname.value = state.username;

  state.socket = io();

  setupSocketListeners();
  setupUIEventListeners();
  setupAudioPlayer();
  setupAdminListeners();

  // 监听 Hash 路由变化，支持 /#/admin
  window.addEventListener('hashchange', handleRoute);
  handleRoute();
}

/**
 * 客户端 Hash 路由解析（管理后台入口由部署者配置，不暴露在前台）
 */
async function handleRoute() {
  const hash = window.location.hash || '#/';
  console.log('[Route] Current hash:', hash);

  const candidatePath = hash.replace(/^#\/?/, '').trim();

  // 若访问了非空 hash 路径，向后端验证是否为部署者配置的管理后台入口
  if (candidatePath && !candidatePath.startsWith('room=')) {
    try {
      const verifyRes = await fetch('/api/admin/verify-path', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: candidatePath })
      });
      const verifyData = await verifyRes.json();
      if (verifyData.valid) {
        // 验证为部署者配置的管理入口，进入管理后台视图
        elements.lobbyView.classList.add('hidden');
        elements.roomView.classList.add('hidden');
        elements.adminView.classList.remove('hidden');
        elements.leaveRoomBtn.classList.add('hidden');

        checkAdminAuth();
        return;
      }
    } catch (e) {
      console.warn('[Route] verify-path error:', e);
    }
  }

  // 前台正常路由（未匹配后台路径时保持隐藏）
  elements.adminView.classList.add('hidden');
  if (state.currentRoomId) {
    switchView('room');
  } else {
    switchView('lobby');
    const urlParams = new URLSearchParams(window.location.search);
    const roomParam = urlParams.get('room');
    if (roomParam) {
      elements.joinRoomId.value = roomParam.toUpperCase();
      joinRoom(roomParam.toUpperCase());
    } else {
      loadActiveRooms();
    }
  }
}

// ==================== Socket 事件监听 ====================

function setupSocketListeners() {
  const socket = state.socket;

  socket.on('connect', () => {
    console.log('[Socket] Connected to server:', socket.id);
  });

  socket.on('joined_room_success', ({ roomId }) => {
    state.currentRoomId = roomId;
    switchView('room');
    updateUrlRoom(roomId);
    showToast(`成功加入房间 ${roomId}`, 'success');
  });

  socket.on('created_room_success', ({ roomId }) => {
    state.currentRoomId = roomId;
    switchView('room');
    updateUrlRoom(roomId);
    showToast(`房间创建成功！房间号: ${roomId}`, 'success');
  });

  socket.on('room_state', (roomState) => {
    state.roomState = roomState;
    renderRoomState(roomState);
  });

  socket.on('playback_sync', (syncData) => {
    handlePlaybackSync(syncData);
  });

  socket.on('song_changed', ({ currentIndex, currentSong }) => {
    showToast(`🎵 开始播放：《${currentSong.name}》`, 'info');
  });

  socket.on('system_notice', ({ message }) => {
    showToast(message, 'info');
  });

  socket.on('error_message', ({ message }) => {
    showToast(message, 'error');
  });

  socket.on('room_dissolved', () => {
    showToast('当前房间已被管理员解散', 'error');
    state.currentRoomId = null;
    state.roomState = null;
    elements.audioPlayer.pause();
    elements.audioPlayer.src = '';
    updateUrlRoom(null);
    switchView('lobby');
    loadActiveRooms();
  });

  socket.on('rooms_updated', (rooms) => {
    if (!state.currentRoomId && !window.location.hash.startsWith('#/admin')) {
      renderActiveRooms(rooms);
    }
  });
}

// ==================== UI 事件监听绑定 ====================

function setupUIEventListeners() {
  document.addEventListener('click', () => {
    unlockAudio();
  }, { once: false });

  elements.brandLogo.addEventListener('click', () => {
    window.location.hash = '#/';
  });

  const saveNickname = (name) => {
    if (name && name.trim()) {
      state.username = name.trim();
      localStorage.setItem('listen_username', state.username);
      elements.headerUsername.textContent = state.username;
    }
  };

  elements.createNickname.addEventListener('change', (e) => saveNickname(e.target.value));
  elements.joinNickname.addEventListener('change', (e) => saveNickname(e.target.value));

  elements.createRoomBtn.addEventListener('click', () => {
    unlockAudio();
    saveNickname(elements.createNickname.value);
    const roomName = elements.createRoomName.value.trim();
    state.socket.emit('create_room', {
      roomName: roomName || `${state.username} 的音乐室`,
      username: state.username
    });
  });

  elements.joinRoomBtn.addEventListener('click', () => {
    unlockAudio();
    saveNickname(elements.joinNickname.value);
    const roomId = elements.joinRoomId.value.trim().toUpperCase();
    if (!roomId) {
      return showToast('请输入房间号', 'error');
    }
    joinRoom(roomId);
  });

  elements.leaveRoomBtn.addEventListener('click', () => {
    if (confirm('确定要退出当前房间吗？')) {
      state.socket.emit('leave_room');
      state.currentRoomId = null;
      state.roomState = null;
      elements.audioPlayer.pause();
      elements.audioPlayer.src = '';
      updateUrlRoom(null);
      switchView('lobby');
      loadActiveRooms();
    }
  });

  elements.refreshRoomsBtn.addEventListener('click', loadActiveRooms);

  elements.roomIdBadge.addEventListener('click', () => {
    if (state.currentRoomId) {
      navigator.clipboard.writeText(state.currentRoomId);
      showToast(`房间号 ${state.currentRoomId} 已复制`, 'success');
    }
  });

  elements.copyInviteBtn.addEventListener('click', () => {
    if (state.currentRoomId) {
      const inviteUrl = `${window.location.origin}${window.location.pathname}?room=${state.currentRoomId}`;
      navigator.clipboard.writeText(inviteUrl);
      showToast('邀请链接已复制到剪贴板！', 'success');
    }
  });

  elements.enableAudioBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    state.audioUnlocked = true;
    elements.autoplayBanner.classList.add('hidden');
    elements.audioPlayer.play().catch(e => console.warn('Unlock audio play error:', e));
  });

  elements.playPauseBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (!state.roomState || !state.roomState.currentSong) {
      return showToast('当前歌单为空，请先搜索添加歌曲', 'info');
    }

    const audio = elements.audioPlayer;

    if (state.roomState.isPlaying && audio.paused) {
      unlockAudio();
      audio.play().then(() => {
        elements.autoplayBanner.classList.add('hidden');
        elements.playPauseBtn.textContent = '⏸';
      }).catch(err => console.warn('Play attempt failed:', err));
      return;
    }

    const targetState = !state.roomState.isPlaying;
    if (targetState) {
      unlockAudio();
      audio.play().catch(() => {});
    } else {
      audio.pause();
    }

    state.socket.emit('toggle_playback', {
      roomId: state.currentRoomId,
      isPlaying: targetState,
      username: state.username
    });
  });

  elements.prevSongBtn.addEventListener('click', () => {
    if (!state.currentRoomId) return;
    state.socket.emit('skip_song', {
      roomId: state.currentRoomId,
      direction: -1,
      username: state.username
    });
  });

  elements.nextSongBtn.addEventListener('click', () => {
    if (!state.currentRoomId) return;
    state.socket.emit('skip_song', {
      roomId: state.currentRoomId,
      direction: 1,
      username: state.username
    });
  });

  elements.volumeSlider.addEventListener('input', (e) => {
    const val = parseFloat(e.target.value);
    elements.audioPlayer.volume = val;
  });

  elements.progressBarBg.addEventListener('click', (e) => {
    if (!state.roomState || !state.roomState.currentSong) return;
    const rect = elements.progressBarBg.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const targetSeconds = Math.round(ratio * (state.roomState.currentSong.duration || 0));

    state.isSeekingLocally = true;
    state.lastSeekTimestamp = Date.now();
    elements.audioPlayer.currentTime = targetSeconds;

    state.socket.emit('seek_playback', {
      roomId: state.currentRoomId,
      seconds: targetSeconds,
      username: state.username
    });

    setTimeout(() => {
      state.isSeekingLocally = false;
    }, 600);
  });

  elements.tabPlaylistBtn.addEventListener('click', () => {
    elements.tabPlaylistBtn.classList.add('active');
    elements.tabSearchBtn.classList.remove('active');
    elements.tabPlaylistContent.classList.add('active');
    elements.tabSearchContent.classList.remove('active');
  });

  elements.tabSearchBtn.addEventListener('click', () => {
    elements.tabSearchBtn.classList.add('active');
    elements.tabPlaylistBtn.classList.remove('active');
    elements.tabSearchContent.classList.add('active');
    elements.tabPlaylistContent.classList.remove('active');
  });

  elements.emptySearchPromptBtn.addEventListener('click', () => {
    elements.tabSearchBtn.click();
    elements.searchInput.focus();
  });

  elements.searchBtn.addEventListener('click', performSearch);
  elements.searchInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') performSearch();
  });

  document.querySelectorAll('.tag-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      elements.searchInput.value = btn.dataset.query;
      performSearch();
    });
  });
}

function unlockAudio() {
  if (!state.audioUnlocked) {
    state.audioUnlocked = true;
    const audio = elements.audioPlayer;
    if (audio.src && state.roomState && state.roomState.isPlaying && audio.paused) {
      audio.play().then(() => {
        elements.autoplayBanner.classList.add('hidden');
      }).catch(() => {});
    }
  }
}

function joinRoom(roomId) {
  state.socket.emit('join_room', {
    roomId,
    username: state.username
  });
}

// ==================== 音频播放器与同步逻辑 ====================

function setupAudioPlayer() {
  const audio = elements.audioPlayer;
  audio.volume = parseFloat(elements.volumeSlider.value);

  audio.addEventListener('timeupdate', () => {
    if (!state.isSeekingLocally && state.roomState && state.roomState.currentSong) {
      updateProgressBar(audio.currentTime, state.roomState.currentSong.duration);
    }
  });

  const onMetadataLoaded = () => {
    if (state.pendingSeekTime > 0) {
      console.log(`[Audio] Loaded metadata, applying pending seek to ${state.pendingSeekTime}s`);
      try {
        audio.currentTime = state.pendingSeekTime;
      } catch (e) {
        console.warn('Set currentTime on loadedmetadata error:', e);
      }
      state.pendingSeekTime = 0;
    }
  };
  audio.addEventListener('loadedmetadata', onMetadataLoaded);
  audio.addEventListener('canplay', onMetadataLoaded);

  audio.addEventListener('error', (e) => {
    console.warn('[Audio] Playback error encountered on src:', audio.src, audio.error);
    const currentSong = state.roomState?.currentSong;
    if (currentSong && !state.usingStreamProxy) {
      console.log('[Audio] Switching to backend proxy stream for song:', currentSong.name);
      state.usingStreamProxy = true;
      const proxyUrl = currentSong.streamUrl || `/api/stream?id=${currentSong.id}`;
      audio.src = proxyUrl;
      audio.load();
      if (state.roomState.isPlaying) {
        audio.play().catch(() => elements.autoplayBanner.classList.remove('hidden'));
      }
      showToast('直链访问受阻，已无缝切换至高可用代理通道', 'info');
    } else if (currentSong && state.usingStreamProxy) {
      showToast(`《${currentSong.name}》因版权或资源原因无法播放，建议切歌`, 'error');
    }
  });
}

function handlePlaybackSync({ songUid, songId, currentSeconds, duration, isPlaying }) {
  if (!state.roomState) return;

  state.roomState.currentSeconds = currentSeconds;
  state.roomState.isPlaying = isPlaying;

  const audio = elements.audioPlayer;
  const currentSong = state.roomState.currentSong;

  if (currentSong && currentSong.uid === songUid) {
    const isReady = audio.readyState >= 2;
    const isNotSeeking = !audio.seeking && !state.isSeekingLocally;
    const seekCooldown = Date.now() - state.lastSeekTimestamp > 3000;

    const drift = Math.abs(audio.currentTime - currentSeconds);

    if (isReady && isNotSeeking && seekCooldown && drift > 2.5) {
      console.log(`[Sync] Audio time drift (${drift.toFixed(2)}s) detected, syncing to ${currentSeconds}s`);
      state.lastSeekTimestamp = Date.now();
      audio.currentTime = currentSeconds;
    }

    if (isPlaying && audio.paused && state.audioUnlocked) {
      audio.play().catch(() => {
        elements.autoplayBanner.classList.remove('hidden');
      });
    } else if (!isPlaying && !audio.paused) {
      audio.pause();
    }
  }

  if (!state.isSeekingLocally) {
    const displaySeconds = audio.currentTime > 0 ? audio.currentTime : currentSeconds;
    updateProgressBar(displaySeconds, duration || (currentSong ? currentSong.duration : 0));
  }
  updateVinylAnimation(isPlaying);
}

function renderRoomState(room) {
  elements.roomTitle.textContent = room.name;
  elements.roomDisplayId.textContent = room.id;
  elements.memberCountBadge.textContent = `👥 ${room.memberCount || 1} 人在线`;
  elements.playlistCount.textContent = room.playlist.length;

  const currentSong = room.currentSong;
  const audio = elements.audioPlayer;

  if (currentSong) {
    elements.playerSongTitle.textContent = currentSong.name;
    elements.playerArtist.textContent = currentSong.artists;
    elements.playerAlbum.textContent = currentSong.album ? `专辑: ${currentSong.album}` : '';
    elements.playerCover.src = currentSong.cover || 'https://images.unsplash.com/photo-1511671782779-c97d3d27a1d4?w=500&auto=format&fit=crop';
    
    if (currentSong.url) {
      elements.streamUrlLink.href = currentSong.url;
      elements.streamUrlLink.classList.remove('hidden');
    } else {
      elements.streamUrlLink.classList.add('hidden');
    }

    if (audio.dataset.uid !== currentSong.uid) {
      console.log(`[Audio] Switching song to: ${currentSong.name}`);
      audio.dataset.uid = currentSong.uid;
      state.usingStreamProxy = false;
      state.pendingSeekTime = room.currentSeconds || 0;
      state.lastSeekTimestamp = Date.now();

      audio.src = currentSong.url || currentSong.streamUrl || `/api/stream?id=${currentSong.id}`;
      audio.load();

      if (room.isPlaying) {
        audio.play().then(() => {
          elements.autoplayBanner.classList.add('hidden');
        }).catch(() => {
          elements.autoplayBanner.classList.remove('hidden');
        });
      }
    } else {
      if (room.isPlaying && audio.paused && state.audioUnlocked) {
        audio.play().catch(() => elements.autoplayBanner.classList.remove('hidden'));
      } else if (!room.isPlaying && !audio.paused) {
        audio.pause();
      }
    }

    const currentDisplayTime = audio.currentTime > 0 ? audio.currentTime : (room.currentSeconds || 0);
    updateProgressBar(currentDisplayTime, currentSong.duration);
    elements.playPauseBtn.textContent = room.isPlaying ? '⏸' : '▶';
    updateVinylAnimation(room.isPlaying);
  } else {
    elements.playerSongTitle.textContent = '暂无播放歌曲';
    elements.playerArtist.textContent = '请在右侧搜索并添加歌曲到歌单';
    elements.playerAlbum.textContent = '';
    elements.playerCover.src = 'https://images.unsplash.com/photo-1511671782779-c97d3d27a1d4?w=500&auto=format&fit=crop';
    elements.streamUrlLink.classList.add('hidden');
    audio.pause();
    audio.src = '';
    audio.removeAttribute('data-uid');
    updateProgressBar(0, 0);
    elements.playPauseBtn.textContent = '▶';
    updateVinylAnimation(false);
  }

  renderPlaylist(room.playlist, room.currentIndex);
}

function renderPlaylist(playlist, currentIndex) {
  const container = elements.playlistContainer;
  container.innerHTML = '';

  if (!playlist || playlist.length === 0) {
    container.innerHTML = `
      <div class="empty-state">
        <span class="empty-icon">🎵</span>
        <p>歌单还是空的</p>
        <button class="btn btn-secondary btn-sm" id="emptySearchPromptBtn">立即搜索添加歌曲</button>
      </div>
    `;
    document.getElementById('emptySearchPromptBtn')?.addEventListener('click', () => {
      elements.tabSearchBtn.click();
      elements.searchInput.focus();
    });
    return;
  }

  let draggedItemIndex = null;

  playlist.forEach((song, idx) => {
    const isPlaying = idx === currentIndex;
    const item = document.createElement('div');
    item.className = `playlist-item ${isPlaying ? 'active' : ''}`;
    item.draggable = true;
    item.dataset.index = idx;
    item.dataset.uid = song.uid;

    item.innerHTML = `
      <div class="reorder-controls">
        <button class="order-btn move-up" title="上移" ${idx === 0 ? 'disabled style="opacity:0.2;"' : ''}>▲</button>
        <button class="order-btn move-down" title="下移" ${idx === playlist.length - 1 ? 'disabled style="opacity:0.2;"' : ''}>▼</button>
      </div>
      <div class="playlist-item-index">${idx + 1}</div>
      <img class="playlist-item-cover" src="${song.cover || 'https://images.unsplash.com/photo-1511671782779-c97d3d27a1d4?w=100&auto=format&fit=crop'}" alt="cover">
      <div class="playlist-item-info">
        <div class="playlist-item-name">
          ${escapeHtml(song.name)}
          ${isPlaying ? '<span class="playing-tag">正在播放</span>' : ''}
        </div>
        <div class="playlist-item-artist">${escapeHtml(song.artists)} · ${formatTime(song.duration)}</div>
      </div>
      <div class="playlist-item-actions">
        ${!isPlaying ? `<button class="action-icon-btn play-this-btn" title="播放此歌曲">▶</button>` : ''}
        <button class="action-icon-btn remove-btn" title="移出歌单">✕</button>
      </div>
    `;

    item.querySelector('.move-up').addEventListener('click', (e) => {
      e.stopPropagation();
      if (idx > 0) {
        reorderPlaylist(idx, idx - 1);
      }
    });

    item.querySelector('.move-down').addEventListener('click', (e) => {
      e.stopPropagation();
      if (idx < playlist.length - 1) {
        reorderPlaylist(idx, idx + 1);
      }
    });

    item.querySelector('.play-this-btn')?.addEventListener('click', (e) => {
      e.stopPropagation();
      unlockAudio();
      state.socket.emit('play_song_at', {
        roomId: state.currentRoomId,
        index: idx,
        username: state.username
      });
    });

    item.querySelector('.remove-btn').addEventListener('click', (e) => {
      e.stopPropagation();
      state.socket.emit('remove_song', {
        roomId: state.currentRoomId,
        songUid: song.uid,
        username: state.username
      });
    });

    item.addEventListener('dragstart', (e) => {
      draggedItemIndex = idx;
      item.classList.add('dragging');
      e.dataTransfer.effectAllowed = 'move';
    });

    item.addEventListener('dragover', (e) => {
      e.preventDefault();
      item.classList.add('drag-over');
    });

    item.addEventListener('dragleave', () => {
      item.classList.remove('drag-over');
    });

    item.addEventListener('drop', (e) => {
      e.preventDefault();
      item.classList.remove('drag-over');
      if (draggedItemIndex !== null && draggedItemIndex !== idx) {
        reorderPlaylist(draggedItemIndex, idx);
      }
    });

    item.addEventListener('dragend', () => {
      item.classList.remove('dragging');
      document.querySelectorAll('.playlist-item').forEach(el => el.classList.remove('drag-over'));
      draggedItemIndex = null;
    });

    container.appendChild(item);
  });
}

function reorderPlaylist(fromIndex, toIndex) {
  if (!state.currentRoomId) return;
  state.socket.emit('reorder_playlist', {
    roomId: state.currentRoomId,
    fromIndex,
    toIndex,
    username: state.username
  });
}

// ==================== 搜索歌曲与添加到歌单 ====================

async function performSearch() {
  const keywords = elements.searchInput.value.trim();
  if (!keywords) return showToast('请输入搜索关键词', 'error');

  const container = elements.searchResultsContainer;
  container.innerHTML = `
    <div class="empty-state">
      <span class="empty-icon">⏳</span>
      <p>正在向网易云音乐检索「${escapeHtml(keywords)}」...</p>
    </div>
  `;

  try {
    const res = await fetch(`/api/search?keywords=${encodeURIComponent(keywords)}&limit=25`);
    const data = await res.json();

    if (!data.success || !data.songs || data.songs.length === 0) {
      container.innerHTML = `
        <div class="empty-state">
          <span class="empty-icon">🧐</span>
          <p>未找到与「${escapeHtml(keywords)}」相关的歌曲，换个词试试吧</p>
        </div>
      `;
      return;
    }

    renderSearchResults(data.songs);
  } catch (err) {
    container.innerHTML = `
      <div class="empty-state">
        <span class="empty-icon">❌</span>
        <p>搜索服务异常，请稍后再试: ${err.message}</p>
      </div>
    `;
  }
}

function renderSearchResults(songs) {
  const container = elements.searchResultsContainer;
  container.innerHTML = '';

  songs.forEach(song => {
    const item = document.createElement('div');
    item.className = 'search-result-item';

    item.innerHTML = `
      <img class="playlist-item-cover" src="${song.cover || 'https://images.unsplash.com/photo-1511671782779-c97d3d27a1d4?w=100&auto=format&fit=crop'}" alt="cover">
      <div class="playlist-item-info">
        <div class="playlist-item-name">
          ${escapeHtml(song.name)}
          ${song.fee === 1 ? '<span class="fee-badge">VIP</span>' : ''}
        </div>
        <div class="playlist-item-artist">${escapeHtml(song.artists)} · 《${escapeHtml(song.album)}》</div>
      </div>
      <div class="playlist-item-meta">${formatTime(song.duration)}</div>
      <button class="btn btn-secondary btn-sm add-song-btn">➕ 添加</button>
    `;

    const addBtn = item.querySelector('.add-song-btn');
    addBtn.addEventListener('click', () => {
      unlockAudio();
      addBtn.disabled = true;
      addBtn.textContent = '获取直链中...';

      state.socket.emit('add_to_playlist', {
        roomId: state.currentRoomId,
        song,
        username: state.username
      }, (resp) => {
        if (resp && resp.success) {
          addBtn.textContent = '已添加 ✓';
          addBtn.classList.replace('btn-secondary', 'btn-primary');
          showToast(`已将《${song.name}》加入房间歌单`, 'success');
        } else {
          addBtn.disabled = false;
          addBtn.textContent = '➕ 添加';
          showToast(`添加失败: ${resp ? resp.message : '未知错误'}`, 'error');
        }
      });
    });

    container.appendChild(item);
  });
}

// ==================== 大厅活跃房间列表 ====================

async function loadActiveRooms() {
  elements.roomsList.innerHTML = `<div class="empty-hint">正在加载活跃房间...</div>`;
  try {
    const res = await fetch('/api/rooms');
    const data = await res.json();
    if (data.success && data.rooms) {
      renderActiveRooms(data.rooms);
    }
  } catch (e) {
    elements.roomsList.innerHTML = `<div class="empty-hint">加载房间列表失败</div>`;
  }
}

function renderActiveRooms(rooms) {
  const container = elements.roomsList;
  container.innerHTML = '';

  if (!rooms || rooms.length === 0) {
    container.innerHTML = `<div class="empty-hint">暂无活跃房间，赶快创建一个吧！</div>`;
    return;
  }

  rooms.forEach(r => {
    const card = document.createElement('div');
    card.className = 'room-card';
    card.innerHTML = `
      <div class="room-card-head">
        <span class="room-card-name" title="${escapeHtml(r.name)}">${escapeHtml(r.name)}</span>
        <span class="room-card-id">${r.id}</span>
      </div>
      <div class="room-card-body">
        <img class="room-card-playing-cover" src="${r.currentSong?.cover || 'https://images.unsplash.com/photo-1511671782779-c97d3d27a1d4?w=100&auto=format&fit=crop'}" alt="cover">
        <div class="room-card-song-info">
          <div class="room-card-song-name">${r.currentSong ? escapeHtml(r.currentSong.name) : '暂无播放歌曲'}</div>
          <div class="room-card-song-artist">${r.currentSong ? escapeHtml(r.currentSong.artists) : '歌单空闲中'}</div>
        </div>
      </div>
      <div class="room-card-meta">
        <span>👥 ${r.memberCount} 人在线</span>
        <span>🎵 ${r.songCount} 首歌曲</span>
      </div>
    `;

    card.addEventListener('click', () => {
      unlockAudio();
      elements.joinRoomId.value = r.id;
      joinRoom(r.id);
    });

    container.appendChild(card);
  });
}

// ==================== 管理后台 (/#/admin) 逻辑与鉴权 ====================

function setupAdminListeners() {
  // 管理员登录操作
  elements.adminLoginBtn.addEventListener('click', performAdminLogin);
  elements.adminPasswordInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') performAdminLogin();
  });

  // 管理员退出
  elements.adminLogoutBtn.addEventListener('click', () => {
    fetch('/api/admin/logout', {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${state.adminToken}` }
    }).finally(() => {
      state.adminToken = null;
      localStorage.removeItem('admin_token');
      sessionStorage.removeItem('admin_token');
      elements.adminDashboardBox.classList.add('hidden');
      elements.adminLoginBox.classList.remove('hidden');
      showToast('管理员已安全退出', 'info');
    });
  });

  // 管理后台选项卡切换
  document.querySelectorAll('.admin-tab-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.admin-tab-btn').forEach(b => b.classList.remove('active'));
      document.querySelectorAll('.admin-tab-panel').forEach(p => p.classList.remove('active'));

      btn.classList.add('active');
      const tabKey = btn.dataset.tab;
      if (tabKey === 'config') document.getElementById('adminTabConfig').classList.add('active');
      if (tabKey === 'rooms') {
        document.getElementById('adminTabRooms').classList.add('active');
        loadAdminRooms();
      }
      if (tabKey === 'security') document.getElementById('adminTabSecurity').classList.add('active');
    });
  });

  // 保存 API 与服务配置
  elements.saveConfigBtn.addEventListener('click', async () => {
    const newAdminPath = elements.cfgAdminPath ? elements.cfgAdminPath.value.trim().replace(/^#?\/?/, '') : '';
    const payload = {
      adminPath: newAdminPath || 'admin',
      api: {
        preferBitrate: parseInt(elements.cfgPreferBitrate.value),
        enableUnblockMatch: elements.cfgEnableUnblock.checked,
        cookie: elements.cfgCookie.value.trim(),
        customApiUrl: elements.cfgCustomApi.value.trim()
      },
      room: {
        defaultRoomName: elements.cfgDefaultRoomName.value.trim() || '🎵 默认音乐大厅',
        maxPlaylistLength: parseInt(elements.cfgMaxPlaylist.value) || 100
      }
    };

    try {
      const res = await adminFetch('/api/admin/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      if (data.success) {
        showToast('系统配置已成功保存并即时生效', 'success');
        if (newAdminPath) {
          window.location.hash = '#/' + newAdminPath;
        }
      } else {
        showToast(`保存失败: ${data.message}`, 'error');
      }
    } catch (e) {
      showToast('保存配置网络异常', 'error');
    }
  });

  // 刷新管理端房间列表
  elements.refreshAdminRoomsBtn.addEventListener('click', loadAdminRooms);

  // 修改管理员密码
  elements.changePwdBtn.addEventListener('click', async () => {
    const oldPassword = elements.oldAdminPwd.value.trim();
    const newPassword = elements.newAdminPwd.value.trim();
    const confirmPwd = elements.confirmNewAdminPwd.value.trim();

    if (!oldPassword || !newPassword) {
      return showToast('请输入完整密码信息', 'error');
    }
    if (newPassword !== confirmPwd) {
      return showToast('两次输入的新密码不一致', 'error');
    }

    try {
      const res = await adminFetch('/api/admin/change-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ oldPassword, newPassword })
      });
      const data = await res.json();
      if (data.success) {
        showToast('密码修改成功，请重新登录', 'success');
        elements.adminLogoutBtn.click();
      } else {
        showToast(`修改失败: ${data.message}`, 'error');
      }
    } catch (e) {
      showToast('修改密码请求失败', 'error');
    }
  });
}

/**
 * 封装带鉴权 Token 的 Fetch
 */
async function adminFetch(url, options = {}) {
  const headers = options.headers || {};
  headers['Authorization'] = `Bearer ${state.adminToken}`;
  options.headers = headers;
  const res = await fetch(url, options);
  if (res.status === 401) {
    // Token 失效，强制返回登录
    state.adminToken = null;
    localStorage.removeItem('admin_token');
    sessionStorage.removeItem('admin_token');
    elements.adminDashboardBox.classList.add('hidden');
    elements.adminLoginBox.classList.remove('hidden');
    showToast('登录鉴权已过期，请重新登录', 'error');
    throw new Error('Unauthorized');
  }
  return res;
}

/**
 * 登录鉴权
 */
async function performAdminLogin() {
  const password = elements.adminPasswordInput.value.trim();
  if (!password) return showToast('请输入管理员密码', 'error');

  try {
    const res = await fetch('/api/admin/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password })
    });
    const data = await res.json();
    if (data.success && data.token) {
      state.adminToken = data.token;
      localStorage.setItem('admin_token', data.token);
      sessionStorage.setItem('admin_token', data.token);
      elements.adminPasswordInput.value = '';
      showToast('管理员身份验证成功！', 'success');
      checkAdminAuth();
    } else {
      showToast(data.message || '密码错误', 'error');
    }
  } catch (e) {
    showToast('登录请求失败', 'error');
  }
}

/**
 * 检查管理后台鉴权状态并加载面板
 */
async function checkAdminAuth() {
  if (!state.adminToken) {
    elements.adminLoginBox.classList.remove('hidden');
    elements.adminDashboardBox.classList.add('hidden');
    return;
  }

  try {
    const res = await fetch('/api/admin/check-auth', {
      headers: { 'Authorization': `Bearer ${state.adminToken}` }
    });
    if (res.ok) {
      elements.adminLoginBox.classList.add('hidden');
      elements.adminDashboardBox.classList.remove('hidden');
      loadAdminDashboardData();
    } else {
      state.adminToken = null;
      localStorage.removeItem('admin_token');
      sessionStorage.removeItem('admin_token');
      elements.adminLoginBox.classList.remove('hidden');
      elements.adminDashboardBox.classList.add('hidden');
    }
  } catch (e) {
    elements.adminLoginBox.classList.remove('hidden');
    elements.adminDashboardBox.classList.add('hidden');
  }
}

/**
 * 加载管理面板数据（配置与系统状态）
 */
async function loadAdminDashboardData() {
  // 加载系统状态
  try {
    const resStatus = await adminFetch('/api/admin/status');
    const dataStatus = await resStatus.json();
    if (dataStatus.success) {
      const s = dataStatus.status;
      elements.adminStatusPills.innerHTML = `
        <span class="badge badge-sync">⏱ 运行: ${Math.floor(s.uptimeSeconds / 60)} 分钟</span>
        <span class="badge badge-members">👥 在线: ${s.onlineMembers} 人</span>
        <span class="badge badge-code">🏠 房间: ${s.roomCount} 个</span>
        <span class="badge badge-outline">💾 内存: ${s.memory.rssMB} MB</span>
        <span class="badge badge-outline">⚡ Node: ${s.nodeVersion}</span>
      `;
    }
  } catch (e) {}

  // 加载系统与API配置
  try {
    const resCfg = await adminFetch('/api/admin/config');
    const dataCfg = await resCfg.json();
    if (dataCfg.success && dataCfg.config) {
      const cfg = dataCfg.config;
      if (elements.cfgAdminPath) {
        elements.cfgAdminPath.value = cfg.adminPath || 'admin';
      }
      elements.cfgPreferBitrate.value = cfg.api?.preferBitrate || 320000;
      elements.cfgEnableUnblock.checked = cfg.api?.enableUnblockMatch !== false;
      elements.cfgCookie.value = cfg.api?.cookie || '';
      elements.cfgCustomApi.value = cfg.api?.customApiUrl || '';
      elements.cfgDefaultRoomName.value = cfg.room?.defaultRoomName || '🎵 默认音乐大厅';
      elements.cfgMaxPlaylist.value = cfg.room?.maxPlaylistLength || 100;
    }
  } catch (e) {}
}

/**
 * 加载活跃房间深度管理数据
 */
async function loadAdminRooms() {
  const container = elements.adminRoomsTableContainer;
  container.innerHTML = `<div class="empty-hint">正在加载全量房间数据...</div>`;

  try {
    const res = await adminFetch('/api/admin/rooms');
    const data = await res.json();
    if (!data.success || !data.rooms || data.rooms.length === 0) {
      container.innerHTML = `<div class="empty-hint">当前系统无活跃房间</div>`;
      return;
    }

    let html = `
      <table class="admin-table">
        <thead>
          <tr>
            <th>房间ID</th>
            <th>房间名称</th>
            <th>在线人数</th>
            <th>歌单歌曲数</th>
            <th>当前播放</th>
            <th>状态</th>
            <th>管理操作</th>
          </tr>
        </thead>
        <tbody>
    `;

    data.rooms.forEach(r => {
      const currentName = r.currentSong ? `${r.currentSong.name} (${formatTime(r.currentSeconds)}/${formatTime(r.currentSong.duration)})` : '未播放';
      const statusBadge = r.isPlaying ? '<span class="action-badge" style="background:#10b981;color:#fff;">播放中</span>' : '<span class="action-badge" style="background:#6b7280;color:#fff;">暂停中</span>';

      html += `
        <tr>
          <td><strong>${r.id}</strong></td>
          <td>${escapeHtml(r.name)}</td>
          <td>${r.memberCount} 人</td>
          <td>${r.playlist.length} 首</td>
          <td title="${r.currentSong?.artists || ''}">${escapeHtml(currentName)}</td>
          <td>${statusBadge}</td>
          <td>
            <button class="btn btn-outline btn-xs btn-clear-room" data-id="${r.id}" style="margin-right:6px;">清空歌单</button>
            <button class="btn btn-outline btn-xs btn-dissolve-room" data-id="${r.id}" style="color:#ef4444;border-color:rgba(239,68,68,0.4);">解散</button>
          </td>
        </tr>
      `;
    });

    html += `</tbody></table>`;
    container.innerHTML = html;

    // 绑定管理操作按钮事件
    container.querySelectorAll('.btn-clear-room').forEach(btn => {
      btn.addEventListener('click', async () => {
        const roomId = btn.dataset.id;
        if (confirm(`确认清空房间 ${roomId} 的歌单吗？`)) {
          const res = await adminFetch(`/api/admin/rooms/${roomId}/clear`, { method: 'POST' });
          const data = await res.json();
          showToast(data.message, data.success ? 'success' : 'error');
          loadAdminRooms();
        }
      });
    });

    container.querySelectorAll('.btn-dissolve-room').forEach(btn => {
      btn.addEventListener('click', async () => {
        const roomId = btn.dataset.id;
        if (confirm(`确认解散房间 ${roomId} 吗？房内所有听友将被移出。`)) {
          const res = await adminFetch(`/api/admin/rooms/${roomId}`, { method: 'DELETE' });
          const data = await res.json();
          showToast(data.message, data.success ? 'success' : 'error');
          loadAdminRooms();
        }
      });
    });
  } catch (e) {
    container.innerHTML = `<div class="empty-hint">加载房间数据失败</div>`;
  }
}

// ==================== 辅助函数 ====================

function switchView(viewName) {
  if (viewName === 'room') {
    elements.lobbyView.classList.remove('active-view');
    elements.lobbyView.classList.add('hidden');
    elements.roomView.classList.remove('hidden');
    elements.roomView.classList.add('active-view');
    elements.leaveRoomBtn.classList.remove('hidden');
  } else {
    elements.roomView.classList.remove('active-view');
    elements.roomView.classList.add('hidden');
    elements.lobbyView.classList.remove('hidden');
    elements.lobbyView.classList.add('active-view');
    elements.leaveRoomBtn.classList.add('hidden');
  }
}

function updateUrlRoom(roomId) {
  const url = new URL(window.location);
  if (roomId) {
    url.searchParams.set('room', roomId);
  } else {
    url.searchParams.delete('room');
  }
  window.history.replaceState({}, '', url);
}

function updateProgressBar(currentSec, totalSec) {
  const cur = Math.max(0, Math.floor(currentSec || 0));
  const tot = Math.max(0, Math.floor(totalSec || 0));
  elements.currentTimeLabel.textContent = formatTime(cur);
  elements.totalTimeLabel.textContent = formatTime(tot);

  const percent = tot > 0 ? Math.min(100, (cur / tot) * 100) : 0;
  elements.progressBarFill.style.width = `${percent}%`;
  elements.progressBarThumb.style.left = `${percent}%`;
}

function updateVinylAnimation(isPlaying) {
  if (isPlaying) {
    elements.vinylDisc.classList.add('playing');
  } else {
    elements.vinylDisc.classList.remove('playing');
  }
}

function formatTime(seconds) {
  if (isNaN(seconds) || seconds < 0) return '00:00';
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins < 10 ? '0' : ''}${mins}:${secs < 10 ? '0' : ''}${secs}`;
}

function escapeHtml(str) {
  if (!str) return '';
  return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function showToast(message, type = 'info') {
  const toast = document.createElement('div');
  toast.className = `toast toast-${type}`;
  const icon = type === 'success' ? '✅' : type === 'error' ? '❌' : 'ℹ️';
  toast.innerHTML = `<span>${icon}</span> <span>${escapeHtml(message)}</span>`;

  elements.toastContainer.appendChild(toast);
  setTimeout(() => {
    toast.style.opacity = '0';
    toast.style.transform = 'translateX(50px)';
    toast.style.transition = 'all 0.3s ease';
    setTimeout(() => toast.remove(), 300);
  }, 3500);
}

// 页面加载完成执行
window.addEventListener('DOMContentLoaded', init);
