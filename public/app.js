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
  usingStreamProxy: false
};

// DOM 元素引用
const elements = {
  // 顶栏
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
  searchResultsContainer: document.getElementById('searchResultsContainer')
};

// ==================== 初始化与连接 ====================

function init() {
  // 设置用户名展示
  elements.headerUsername.textContent = state.username;
  elements.createNickname.value = state.username;
  elements.joinNickname.value = state.username;

  // 初始化 Socket.IO
  state.socket = io();

  setupSocketListeners();
  setupUIEventListeners();
  setupAudioPlayer();

  // 检查 URL 中是否有房间参数直接进入
  const urlParams = new URLSearchParams(window.location.search);
  const roomParam = urlParams.get('room');
  if (roomParam) {
    elements.joinRoomId.value = roomParam.toUpperCase();
    joinRoom(roomParam.toUpperCase());
  } else {
    loadActiveRooms();
  }
}

// ==================== Socket 事件监听 ====================

function setupSocketListeners() {
  const socket = state.socket;

  socket.on('connect', () => {
    console.log('[Socket] Connected to server:', socket.id);
  });

  // 加入房间成功
  socket.on('joined_room_success', ({ roomId }) => {
    state.currentRoomId = roomId;
    switchView('room');
    updateUrlRoom(roomId);
    showToast(`成功加入房间 ${roomId}`, 'success');
  });

  // 创建房间成功
  socket.on('created_room_success', ({ roomId }) => {
    state.currentRoomId = roomId;
    switchView('room');
    updateUrlRoom(roomId);
    showToast(`房间创建成功！房间号: ${roomId}`, 'success');
  });

  // 收到房间全量状态（歌单、当前歌曲、秒数、播放状态）
  socket.on('room_state', (roomState) => {
    console.log('[Socket] Received room_state:', roomState);
    state.roomState = roomState;
    renderRoomState(roomState);
  });

  // 收到后端时钟的播放秒数同步广播
  socket.on('playback_sync', (syncData) => {
    handlePlaybackSync(syncData);
  });

  // 歌曲切换广播
  socket.on('song_changed', ({ currentIndex, currentSong }) => {
    showToast(`🎵 开始播放：《${currentSong.name}》`, 'info');
  });

  // 系统通知
  socket.on('system_notice', ({ message }) => {
    showToast(message, 'info');
  });

  // 错误提示
  socket.on('error_message', ({ message }) => {
    showToast(message, 'error');
  });

  // 大厅房间更新广播
  socket.on('rooms_updated', (rooms) => {
    if (!state.currentRoomId) {
      renderActiveRooms(rooms);
    }
  });
}

// ==================== UI 事件监听绑定 ====================

function setupUIEventListeners() {
  // 任何页面点击均尝试激活用户手势（接触音频自动播放限制）
  document.addEventListener('click', () => {
    unlockAudio();
  }, { once: false });

  // 昵称变动保存
  const saveNickname = (name) => {
    if (name && name.trim()) {
      state.username = name.trim();
      localStorage.setItem('listen_username', state.username);
      elements.headerUsername.textContent = state.username;
    }
  };

  elements.createNickname.addEventListener('change', (e) => saveNickname(e.target.value));
  elements.joinNickname.addEventListener('change', (e) => saveNickname(e.target.value));

  // 创建房间
  elements.createRoomBtn.addEventListener('click', () => {
    unlockAudio();
    saveNickname(elements.createNickname.value);
    const roomName = elements.createRoomName.value.trim();
    state.socket.emit('create_room', {
      roomName: roomName || `${state.username} 的音乐室`,
      username: state.username
    });
  });

  // 加入房间
  elements.joinRoomBtn.addEventListener('click', () => {
    unlockAudio();
    saveNickname(elements.joinNickname.value);
    const roomId = elements.joinRoomId.value.trim().toUpperCase();
    if (!roomId) {
      return showToast('请输入房间号', 'error');
    }
    joinRoom(roomId);
  });

  // 退出房间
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

  // 刷新大厅房间
  elements.refreshRoomsBtn.addEventListener('click', loadActiveRooms);

  // 复制房间号与邀请链接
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

  // 启用自动播放音频横幅
  elements.enableAudioBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    state.audioUnlocked = true;
    elements.autoplayBanner.classList.add('hidden');
    elements.audioPlayer.play().catch(e => console.warn('Unlock audio play error:', e));
  });

  // 播放器控制按钮：优先保证本地声音发声，再同步全房间
  elements.playPauseBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (!state.roomState || !state.roomState.currentSong) {
      return showToast('当前歌单为空，请先搜索添加歌曲', 'info');
    }

    const audio = elements.audioPlayer;

    // 如果服务端在播放，但本地由于浏览器限制处于暂停状态，点击优先唤醒本地播放
    if (state.roomState.isPlaying && audio.paused) {
      unlockAudio();
      audio.play().then(() => {
        elements.autoplayBanner.classList.add('hidden');
        elements.playPauseBtn.textContent = '⏸';
      }).catch(err => console.warn('Play attempt failed:', err));
      return;
    }

    // 正常切换房间播放/暂停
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

  // 音量控制
  elements.volumeSlider.addEventListener('input', (e) => {
    const val = parseFloat(e.target.value);
    elements.audioPlayer.volume = val;
  });

  // 进度条拖拽/点击快进快退（同步给房间所有人）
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

  // 标签页切换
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

  // 搜索输入与回车
  elements.searchBtn.addEventListener('click', performSearch);
  elements.searchInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') performSearch();
  });

  // 热搜标签点击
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

  // 本地音频播放进度实时更新进度条
  audio.addEventListener('timeupdate', () => {
    if (!state.isSeekingLocally && state.roomState && state.roomState.currentSong) {
      updateProgressBar(audio.currentTime, state.roomState.currentSong.duration);
    }
  });

  // 当音频元数据加载完毕后，安全恢复待跳转秒数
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

  // 当音频遇到网络或直链解析错误时，自动尝试通过服务端代理通道播放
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

/**
 * 接收后端时钟下发的播放秒数同步（防频繁重复 seek 导致的卡顿与缓冲死循环）
 */
function handlePlaybackSync({ songUid, songId, currentSeconds, duration, isPlaying }) {
  if (!state.roomState) return;

  state.roomState.currentSeconds = currentSeconds;
  state.roomState.isPlaying = isPlaying;

  const audio = elements.audioPlayer;
  const currentSong = state.roomState.currentSong;

  if (currentSong && currentSong.uid === songUid) {
    // 检查是否满足校准条件：
    // 1. readyState >= 2 (音频已成功加载并缓冲可播放数据)
    // 2. 当前没有在进行拖拽或快进
    // 3. 距离上次 seek 已经过去至少 3 秒，避免频繁重新触发缓冲
    const isReady = audio.readyState >= 2;
    const isNotSeeking = !audio.seeking && !state.isSeekingLocally;
    const seekCooldown = Date.now() - state.lastSeekTimestamp > 3000;

    const drift = Math.abs(audio.currentTime - currentSeconds);

    if (isReady && isNotSeeking && seekCooldown && drift > 2.5) {
      console.log(`[Sync] Audio time drift (${drift.toFixed(2)}s) detected, syncing to ${currentSeconds}s`);
      state.lastSeekTimestamp = Date.now();
      audio.currentTime = currentSeconds;
    }

    // 同步播放与暂停状态
    if (isPlaying && audio.paused && state.audioUnlocked) {
      audio.play().catch(() => {
        elements.autoplayBanner.classList.remove('hidden');
      });
    } else if (!isPlaying && !audio.paused) {
      audio.pause();
    }
  }

  // 更新进度条和黑胶旋转动效
  if (!state.isSeekingLocally) {
    const displaySeconds = audio.currentTime > 0 ? audio.currentTime : currentSeconds;
    updateProgressBar(displaySeconds, duration || (currentSong ? currentSong.duration : 0));
  }
  updateVinylAnimation(isPlaying);
}

/**
 * 渲染全量房间状态（歌单、当前歌曲、直链、播放器）
 */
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
    
    // 直链展示
    if (currentSong.url) {
      elements.streamUrlLink.href = currentSong.url;
      elements.streamUrlLink.classList.remove('hidden');
    } else {
      elements.streamUrlLink.classList.add('hidden');
    }

    // 检查 audio src 是否需要切换
    if (audio.dataset.uid !== currentSong.uid) {
      console.log(`[Audio] Switching song to: ${currentSong.name}`);
      audio.dataset.uid = currentSong.uid;
      state.usingStreamProxy = false;
      state.pendingSeekTime = room.currentSeconds || 0;
      state.lastSeekTimestamp = Date.now();

      // 设置播放源（若直链可用先用直链，否则用代理通道）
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
      // 歌曲相同，平滑更新状态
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
    // 歌单为空时重置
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

  // 渲染歌单列表
  renderPlaylist(room.playlist, room.currentIndex);
}

/**
 * 渲染歌单（包含拖拽排序与上下移动控制）
 */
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

    // 上移按钮
    item.querySelector('.move-up').addEventListener('click', (e) => {
      e.stopPropagation();
      if (idx > 0) {
        reorderPlaylist(idx, idx - 1);
      }
    });

    // 下移按钮
    item.querySelector('.move-down').addEventListener('click', (e) => {
      e.stopPropagation();
      if (idx < playlist.length - 1) {
        reorderPlaylist(idx, idx + 1);
      }
    });

    // 播放该首歌曲
    item.querySelector('.play-this-btn')?.addEventListener('click', (e) => {
      e.stopPropagation();
      unlockAudio();
      state.socket.emit('play_song_at', {
        roomId: state.currentRoomId,
        index: idx,
        username: state.username
      });
    });

    // 移除歌曲
    item.querySelector('.remove-btn').addEventListener('click', (e) => {
      e.stopPropagation();
      state.socket.emit('remove_song', {
        roomId: state.currentRoomId,
        songUid: song.uid,
        username: state.username
      });
    });

    // 拖拽排序事件 (Drag & Drop)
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

/**
 * 调整歌单顺序并上报给后端
 */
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
