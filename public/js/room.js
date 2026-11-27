/**
 * 房间主交互、权限控制与渲染模块
 */

import { state, elements } from './state.js';
import { copyText, escapeHtml, showToast } from './utils.js';
import { requireNickname } from './guest.js';
import { forgetRecoveryCode, updateRecoveryButton } from './recovery.js';
import { unlockAudio, updateProgressBar, updateVinylAnimation, reportMissingDuration, preloadNextSong, stopPrefetch } from './audioPlayer.js';
import { renderPlaylist } from './playlist.js';
import { saveJoinedRoom } from './localRooms.js';

export function joinRoom(roomId, password) {
  requireNickname(() => state.socket.emit('join_room', { roomId, password: password || undefined }));
}

/**
 * 核心渲染：同步房间状态并应用权限视图规则
 */
export function renderRoomState(room) {
  if (!room || room.id !== state.currentRoomId || !state.socket.id) return;

  // 异步竞态防御：版本比本地新才更新
  if (room.version !== undefined) {
    if (state.roomVersion !== undefined && room.version < state.roomVersion) {
      console.log(`[Room] Stale room_state ignored (packet version ${room.version} < local ${state.roomVersion})`);
      return;
    }
    state.roomVersion = room.version;
  }

  state.roomState = room;
  state.anchorSeconds = room.anchorSeconds !== undefined ? room.anchorSeconds : (room.currentSeconds || 0);
  state.anchorTimestamp = room.anchorTimestamp || room.timestamp || Date.now();

  // 解析并确定本地用户在当前房间的角色
  const currentMember = room.members?.find(m => m.socketId === state.socket.id);
  state.myRole = currentMember?.role || (room.ownerSocketId === state.socket.id ? 'owner' : 'member');
  if (state.myRole !== 'owner') forgetRecoveryCode(room.id);
  updateRecoveryButton();

  elements.roomTitle.textContent = room.name;
  elements.roomDisplayId.textContent = room.id;
  elements.memberCountLabel.textContent = room.memberCount || room.members?.length || 1;

  // 将已加入房间及角色信息储存至用户浏览器本地（仅作为访问历史，不用作权限凭据）
  saveJoinedRoom({
    id: room.id,
    name: room.name,
    role: state.myRole,
    isTemporary: room.isTemporary,
    bitrate: room.bitrate,
    hasPassword: Boolean(room.hasPassword)
  });

  // 角色徽标更新
  elements.myRoleBadge.className = `badge badge-role role-${state.myRole}`;
  elements.myRoleBadge.textContent = state.myRole === 'owner' ? '👑 房主' : (state.myRole === 'admin' ? '🛡️ 管理员' : '👤 成员');

  // 房间属性徽标
  elements.roomTypeBadge.textContent = room.isTemporary ? '⚡ 临时房间' : '💾 长期房间';
  elements.roomTypeBadge.className = `badge badge-type`;
  elements.roomVisibleBadge.textContent = room.isVisible !== false ? '🌐 公开' : '🔒 私密';
  elements.roomBitrateBadge.textContent = room.bitrate >= 1999000 ? '🎧 Hi-Res' : `🎧 ${Math.round((room.bitrate || 320000) / 1000)}k`;

  // 房主专属设置按钮与删除按钮显示控制
  if (state.myRole === 'owner') {
    elements.openSettingsBtn?.classList.remove('hidden');
    elements.deleteRoomTopBtn?.classList.remove('hidden');
    elements.deleteRoomBtn?.classList.remove('hidden');
  } else {
    elements.openSettingsBtn?.classList.add('hidden');
    elements.deleteRoomTopBtn?.classList.add('hidden');
    elements.deleteRoomBtn?.classList.add('hidden');
  }

  // 播放控制权限与普通成员控件隐藏（严格落实：普通成员直接隐藏暂停播放和切歌按钮）
  const canControl = state.myRole === 'owner' || state.myRole === 'admin';
  if (canControl) {
    // 房主和管理员：显示播放、暂停、上一首、下一首按钮组
    if (elements.playerControls) elements.playerControls.classList.remove('hidden');
    elements.prevSongBtn.classList.remove('hidden');
    elements.playPauseBtn.classList.remove('hidden');
    elements.nextSongBtn.classList.remove('hidden');
    elements.memberControlNotice.classList.add('hidden');
    elements.playlistHintText.textContent = '💡 可点击上下箭头或拖动调整播放顺序';
    elements.progressBarBg.style.cursor = 'pointer';
  } else {
    // 普通成员：直接隐藏整个播放控制台及切歌暂停按钮
    if (elements.playerControls) elements.playerControls.classList.add('hidden');
    elements.prevSongBtn.classList.add('hidden');
    elements.playPauseBtn.classList.add('hidden');
    elements.nextSongBtn.classList.add('hidden');
    elements.memberControlNotice.classList.remove('hidden');
    elements.playlistHintText.textContent = '💡 成员听歌模式（可搜索并添加歌曲）';
    elements.progressBarBg.style.cursor = 'default';
  }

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
      stopPrefetch();
      const elapsed = Math.max(0, (Date.now() - (state.anchorTimestamp || Date.now())) / 1000);
      state.pendingSeekTime = room.isPlaying
        ? Math.min((state.anchorSeconds || 0) + elapsed, currentSong.duration || Infinity)
        : (state.anchorSeconds || 0);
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
      reportMissingDuration(); // The eligible reporter may have changed after a member left.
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

  renderPlaylist(room.playlist, room.currentIndex, canControl);
  // 服务端已提前解析下一首直链时，顺带预缓冲，缩短切歌空档。
  preloadNextSong();

  // 若成员弹窗正在打开，同步重绘
  if (!elements.membersModal.classList.contains('hidden')) {
    renderMembersModal();
  }
}

/**
 * 渲染成员与权限管理弹窗
 */
export function renderMembersModal() {
  const container = elements.membersListContainer;
  container.innerHTML = '';

  const room = state.roomState;
  if (!room || !room.members || room.members.length === 0) {
    container.innerHTML = `<div class="empty-hint">暂无成员信息</div>`;
    return;
  }

  const isCurrentOwner = state.myRole === 'owner';

  room.members.forEach(member => {
    const isMe = member.socketId === state.socket.id;
    const row = document.createElement('div');
    row.className = 'member-row';

    const roleName = member.role === 'owner' ? '👑 房主' : (member.role === 'admin' ? '🛡️ 管理员' : '👤 成员');
    const roleClass = `role-${member.role}`;

    let actionBtnHtml = '';
    if (isCurrentOwner && !isMe) {
      if (member.role === 'admin') {
        actionBtnHtml = `<button class="btn btn-outline btn-xs btn-demote" data-id="${member.socketId}" style="color:#ef4444;border-color:rgba(239,68,68,0.4);">取消管理员</button>`;
      } else if (member.role === 'member') {
        actionBtnHtml = `<button class="btn btn-outline btn-xs btn-promote" data-id="${member.socketId}" style="color:#3b82f6;border-color:rgba(59,130,246,0.4);">设为管理员</button>`;
      }
    }

    row.innerHTML = `
      <div class="member-info">
        <span class="member-avatar">${member.role === 'owner' ? '👑' : (member.role === 'admin' ? '🛡️' : '👤')}</span>
        <span class="member-name">${escapeHtml(member.username)} ${isMe ? '<small style="color:var(--primary);">(我)</small>' : ''}</span>
        <span class="member-role-tag ${roleClass}">${roleName}</span>
      </div>
      <div class="member-actions">
        ${actionBtnHtml}
      </div>
    `;

    // 绑定设置/取消管理员事件
    row.querySelector('.btn-promote')?.addEventListener('click', () => {
      state.socket.emit('set_admin', {
        roomId: state.currentRoomId,
        targetSocketId: member.socketId
      });
    });

    row.querySelector('.btn-demote')?.addEventListener('click', () => {
      state.socket.emit('revoke_admin', {
        roomId: state.currentRoomId,
        targetSocketId: member.socketId
      });
    });

    container.appendChild(row);
  });
}

export function setupRoomListeners() {
  // 复制房间号与邀请链接
  elements.roomIdBadge.addEventListener('click', () => {
    if (state.currentRoomId) {
      copyText(state.currentRoomId, '房间号');
    }
  });

  elements.copyInviteBtn.addEventListener('click', () => {
    if (state.currentRoomId) {
      const url = `${window.location.origin}/?room=${state.currentRoomId}`;
      copyText(url, '邀请链接');
    }
  });

  // 打开与关闭成员模态框
  elements.openMembersBtn.addEventListener('click', () => {
    renderMembersModal();
    elements.membersModal.classList.remove('hidden');
  });

  elements.closeMembersModalBtn.addEventListener('click', () => {
    elements.membersModal.classList.add('hidden');
  });

  // 打开与关闭房主设置模态框
  elements.openSettingsBtn.addEventListener('click', () => {
    if (state.myRole !== 'owner' || !state.roomState) return;
    elements.setRoomName.value = state.roomState.name || '';
    elements.setRoomBitrate.value = state.roomState.bitrate || 320000;
    elements.setRoomVisible.value = state.roomState.isVisible !== false ? 'true' : 'false';
    elements.roomSettingsModal.classList.remove('hidden');
  });

  elements.closeSettingsModalBtn.addEventListener('click', () => {
    elements.roomSettingsModal.classList.add('hidden');
  });

  // 房主删除并解散房间
  const handleDeleteRoom = () => {
    if (!state.currentRoomId) return;
    if (state.myRole !== 'owner') {
      return showToast('权限不足：仅房主有权删除解散房间', 'error');
    }
    if (confirm(`⚠️ 危险操作：确认彻底删除并解散房间 [${state.currentRoomId}] 吗？\n删除后所有在线成员将被移出，服务端房间数据将立即永久删除！`)) {
      state.socket.emit('delete_room', {
        roomId: state.currentRoomId
      });
      elements.roomSettingsModal?.classList.add('hidden');
    }
  };

  elements.deleteRoomTopBtn?.addEventListener('click', handleDeleteRoom);
  elements.deleteRoomBtn?.addEventListener('click', handleDeleteRoom);

  // 保存房间专属设置 (房主)
  elements.saveRoomSettingsBtn.addEventListener('click', () => {
    if (state.myRole !== 'owner') return;
    const name = elements.setRoomName.value.trim();
    const bitrate = parseInt(elements.setRoomBitrate.value);
    const isVisible = elements.setRoomVisible.value === 'true';

    state.socket.emit('update_room_settings', {
      roomId: state.currentRoomId,
      settings: { name, bitrate, isVisible }
    });
    elements.roomSettingsModal.classList.add('hidden');
    showToast('已更新房间设置', 'success');
  });

  // 播放器控制按钮（鉴权：仅房主和管理员可控制）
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

    if (state.myRole !== 'owner' && state.myRole !== 'admin') {
      return showToast('权限不足：仅房主和管理员可以控制播放/暂停', 'info');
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
      isPlaying: targetState
    });
  });

  elements.prevSongBtn.addEventListener('click', () => {
    if (!state.currentRoomId) return;
    if (state.myRole !== 'owner' && state.myRole !== 'admin') {
      return showToast('权限不足：仅房主和管理员可以切歌', 'info');
    }
    state.socket.emit('skip_song', {
      roomId: state.currentRoomId,
      direction: -1
    });
  });

  elements.nextSongBtn.addEventListener('click', () => {
    if (!state.currentRoomId) return;
    if (state.myRole !== 'owner' && state.myRole !== 'admin') {
      return showToast('权限不足：仅房主和管理员可以切歌', 'info');
    }
    state.socket.emit('skip_song', {
      roomId: state.currentRoomId,
      direction: 1
    });
  });

  // 歌单与搜索 Tab 切换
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

  elements.emptySearchPromptBtn?.addEventListener('click', () => {
    elements.tabSearchBtn.click();
    elements.searchInput.focus();
  });
}
