/**
 * 大厅房间列表与创建/加入逻辑模块
 */

import { state, elements } from './state.js';
import { escapeHtml, showToast, formatBitrateLevel } from './utils.js';
import { unlockAudio } from './audioPlayer.js';
import { joinRoom } from './room.js';
import { requireNickname } from './guest.js';
import { renderLocalRooms, clearAllJoinedRooms } from './localRooms.js';

export async function loadActiveRooms() {
  // 同步渲染用户浏览器本地存储的已加入房间
  renderLocalRooms();

  elements.roomsList.innerHTML = `<div class="empty-hint">正在加载活跃公开房间...</div>`;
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

export function renderActiveRooms(rooms) {
  const container = elements.roomsList;
  container.innerHTML = '';

  if (!rooms || rooms.length === 0) {
    container.innerHTML = `<div class="empty-hint">暂无活跃公开房间，赶快创建一个吧！</div>`;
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
        <img class="room-card-playing-cover" src="${escapeHtml(r.currentSong?.cover) || 'https://images.unsplash.com/photo-1511671782779-c97d3d27a1d4?w=100&auto=format&fit=crop'}" alt="cover">
        <div class="room-card-song-info">
          <div class="room-card-song-name">${r.currentSong ? escapeHtml(r.currentSong.name) : '暂无播放歌曲'}</div>
          <div class="room-card-song-artist">${r.currentSong ? escapeHtml(r.currentSong.artists) : '歌单空闲中'}</div>
        </div>
      </div>
      <div class="room-card-meta">
        <span>👥 ${r.memberCount} 人</span>
        <span>🎧 ${formatBitrateLevel(r.level || r.bitrate)}</span>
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

export function setupLobbyListeners() {
  // 弹窗显隐控制
  elements.openCreateRoomModalBtn?.addEventListener('click', () => {
    elements.createRoomModal?.classList.remove('hidden');
    elements.createRoomName?.focus();
  });
  elements.closeCreateRoomModalBtn?.addEventListener('click', () => {
    elements.createRoomModal?.classList.add('hidden');
  });
  elements.createRoomModal?.addEventListener('click', (e) => {
    if (e.target === elements.createRoomModal) elements.createRoomModal.classList.add('hidden');
  });

  elements.openJoinRoomModalBtn?.addEventListener('click', () => {
    elements.joinRoomModal?.classList.remove('hidden');
    elements.joinRoomId?.focus();
  });
  elements.closeJoinRoomModalBtn?.addEventListener('click', () => {
    elements.joinRoomModal?.classList.add('hidden');
  });
  elements.joinRoomModal?.addEventListener('click', (e) => {
    if (e.target === elements.joinRoomModal) elements.joinRoomModal.classList.add('hidden');
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      elements.createRoomModal?.classList.add('hidden');
      elements.joinRoomModal?.classList.add('hidden');
    }
  });

  // 刷新大厅活跃房间
  elements.refreshRoomsBtn.addEventListener('click', loadActiveRooms);

  // 密码输入框显隐切换
  elements.createRoomNeedPwd?.addEventListener('change', () => {
    if (elements.createRoomPwdGroup) {
      elements.createRoomPwdGroup.classList.toggle('hidden', !elements.createRoomNeedPwd.checked);
      if (elements.createRoomNeedPwd.checked) {
        elements.createRoomPassword?.focus();
      }
    }
  });

  // 投票通过率拖动条数值显示
  elements.createRoomVoteThreshold?.addEventListener('input', (e) => {
    if (elements.createRoomVoteThresholdVal) {
      elements.createRoomVoteThresholdVal.textContent = `${e.target.value}%`;
    }
  });

  // 清空本地浏览器保存的已加入房间历史
  elements.clearMyRoomsBtn?.addEventListener('click', () => {
    if (confirm('确认清空当前浏览器中保存的所有已加入房间记录吗？')) {
      clearAllJoinedRooms();
    }
  });

  // 创建房间
  elements.createRoomBtn.addEventListener('click', () => {
    const roomName = elements.createRoomName.value.trim();
    const isTemporary = elements.createRoomType.value === 'true';
    const isVisible = elements.createRoomVisible.value === 'true';
    const levelVal = elements.createRoomBitrate.value;
    const levelMap = { standard: 128000, exhigh: 320000, lossless: 999000, hires: 1999000 };
    const level = levelMap[levelVal] ? levelVal : (parseInt(levelVal) > 999000 ? 'hires' : parseInt(levelVal) > 320000 ? 'lossless' : parseInt(levelVal) > 128000 ? 'exhigh' : 'standard');
    const bitrate = levelMap[level] || parseInt(levelVal) || 320000;
    const loopMode = elements.createRoomPlayMode?.value || 'list';
    const voteThreshold = parseInt(elements.createRoomVoteThreshold?.value) || 50;
    const needPassword = elements.createRoomNeedPwd?.checked;
    const password = needPassword ? elements.createRoomPassword.value.trim() : undefined;

    if (needPassword && !password) {
      return showToast('请为房间设置访问密码，或取消勾选密码保护', 'error');
    }

    unlockAudio();
    elements.createRoomModal?.classList.add('hidden');
    requireNickname(() => state.socket.emit('create_room', {
      roomName: roomName || undefined,
      isTemporary,
      isVisible,
      level,
      bitrate,
      loopMode,
      voteThreshold,
      password: password || undefined
    }));
  });

  // 加入已有房间
  elements.joinRoomBtn.addEventListener('click', () => {
    const roomId = elements.joinRoomId.value.trim().toUpperCase();
    const password = elements.joinRoomPassword?.value.trim() || undefined;

    if (!roomId) {
      return showToast('请输入有效的6位房间号', 'error');
    }

    unlockAudio();
    elements.joinRoomModal?.classList.add('hidden');
    joinRoom(roomId, password);
  });

  // 随机进入公开且免密的房间（优先有用户的房间）
  const handleRandomJoin = async () => {
    try {
      const res = await fetch('/api/rooms/random');
      const data = await res.json();
      if (!data.success || !data.room) {
        return showToast(data.message || '暂无免密的公开房间，快去创建一个吧！', 'info');
      }
      const targetRoom = data.room;
      unlockAudio();
      if (elements.joinRoomId) {
        elements.joinRoomId.value = targetRoom.id;
      }
      if (elements.joinRoomPassword) {
        elements.joinRoomPassword.value = '';
      }
      showToast(`正在随机进入【${targetRoom.name}】...`, 'info');
      joinRoom(targetRoom.id);
    } catch (e) {
      showToast('获取房间信息失败，请稍后重试', 'error');
    }
  };

  elements.randomRoomBtn?.addEventListener('click', handleRandomJoin);
  elements.randomRoomTopBtn?.addEventListener('click', handleRandomJoin);
  elements.randomRoomHeroBtn?.addEventListener('click', handleRandomJoin);
}
