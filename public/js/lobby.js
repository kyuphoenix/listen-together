/**
 * 大厅房间列表与创建/加入逻辑模块
 */

import { state, elements } from './state.js';
import { escapeHtml, showToast } from './utils.js';
import { unlockAudio } from './audioPlayer.js';
import { joinRoom } from './room.js';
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
        <img class="room-card-playing-cover" src="${r.currentSong?.cover || 'https://images.unsplash.com/photo-1511671782779-c97d3d27a1d4?w=100&auto=format&fit=crop'}" alt="cover">
        <div class="room-card-song-info">
          <div class="room-card-song-name">${r.currentSong ? escapeHtml(r.currentSong.name) : '暂无播放歌曲'}</div>
          <div class="room-card-song-artist">${r.currentSong ? escapeHtml(r.currentSong.artists) : '歌单空闲中'}</div>
        </div>
      </div>
      <div class="room-card-meta">
        <span>👥 ${r.memberCount} 人 · ${r.isTemporary ? '⚡临时' : '💾长期'}</span>
        <span>🎧 ${Math.round((r.bitrate || 320000) / 1000)}k</span>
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

  // 清空本地浏览器保存的已加入房间历史
  elements.clearMyRoomsBtn?.addEventListener('click', () => {
    if (confirm('确认清空当前浏览器中保存的所有已加入房间记录吗？')) {
      clearAllJoinedRooms();
    }
  });

  // 创建房间
  elements.createRoomBtn.addEventListener('click', () => {
    const nickname = elements.createNickname.value.trim();
    const roomName = elements.createRoomName.value.trim();
    const isTemporary = elements.createRoomType.value === 'true';
    const isVisible = elements.createRoomVisible.value === 'true';
    const bitrate = parseInt(elements.createRoomBitrate.value);
    const needPassword = elements.createRoomNeedPwd?.checked;
    const password = needPassword ? elements.createRoomPassword.value.trim() : undefined;

    if (needPassword && !password) {
      return showToast('请为房间设置访问密码，或取消勾选密码保护', 'error');
    }

    if (nickname) {
      state.username = nickname;
      localStorage.setItem('listen_username', nickname);
      elements.headerUsername.textContent = nickname;
    }

    unlockAudio();
    state.socket.emit('create_room', {
      roomName: roomName || undefined,
      username: state.username,
      userId: state.userId,
      isTemporary,
      isVisible,
      bitrate,
      password: password || undefined
    });
  });

  // 加入已有房间
  elements.joinRoomBtn.addEventListener('click', () => {
    const roomId = elements.joinRoomId.value.trim().toUpperCase();
    const nickname = elements.joinNickname.value.trim();
    const password = elements.joinRoomPassword?.value.trim() || undefined;

    if (!roomId) {
      return showToast('请输入有效的6位房间号', 'error');
    }

    if (nickname) {
      state.username = nickname;
      localStorage.setItem('listen_username', nickname);
      elements.headerUsername.textContent = nickname;
    }

    unlockAudio();
    joinRoom(roomId, password);
  });
}
