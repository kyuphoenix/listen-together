/**
 * 房间主交互、权限控制与渲染模块
 */

import { state, elements } from './state.js';
import { copyText, escapeHtml, showToast, formatBitrateLevel, formatQualityBadge } from './utils.js';
import { requireNickname } from './guest.js';
import { forgetRecoveryCode, updateRecoveryButton } from './recovery.js';
import {
  unlockAudio, updateProgressBar, updateVinylAnimation, reportMissingDuration,
  preloadNextSong, stopPrefetch, schedulePlaybackStart, getEstimatedServerTime
} from './audioPlayer.js';
import { renderPlaylist } from './playlist.js';
import { saveJoinedRoom } from './localRooms.js';
import { updateSearchCapabilities } from './search.js';
import { loadSongLyrics, resetLyrics, toggleLyricsView, downloadCurrentLyrics } from './lyrics.js';
import { updateCookiePoolBadge } from './cookiePool.js';

export function joinRoom(roomId, password) {
  requireNickname(() => state.socket.emit('join_room', { roomId, password: password || undefined }));
}

let currentVoteId = null;
let voteCountdownTimer = null;

function disableVoteButtons(statusText) {
  if (elements.voteApproveBtn) {
    elements.voteApproveBtn.disabled = true;
    elements.voteApproveBtn.style.opacity = '0.5';
  }
  if (elements.voteRejectBtn) {
    elements.voteRejectBtn.disabled = true;
    elements.voteRejectBtn.style.opacity = '0.5';
  }
  if (statusText) {
    showToast(statusText, 'info');
  }
}

function resetVoteButtons() {
  if (elements.voteApproveBtn) {
    elements.voteApproveBtn.disabled = false;
    elements.voteApproveBtn.style.opacity = '1';
    elements.voteApproveBtn.textContent = '✅ 同意通过';
  }
  if (elements.voteRejectBtn) {
    elements.voteRejectBtn.disabled = false;
    elements.voteRejectBtn.style.opacity = '1';
    elements.voteRejectBtn.textContent = '❌ 拒绝通过';
  }
}

export function resetVoteModal() {
  if (voteCountdownTimer) {
    clearInterval(voteCountdownTimer);
    voteCountdownTimer = null;
  }
  currentVoteId = null;
  if (elements.voteModal) {
    elements.voteModal.classList.add('hidden');
  }
}

export function handleVoteStarted(data) {
  currentVoteId = data.voteId;
  resetVoteButtons();
  if (voteCountdownTimer) {
    clearInterval(voteCountdownTimer);
    voteCountdownTimer = null;
  }

  const isSkip = data.type === 'skip';
  elements.voteModalTitle.textContent = isSkip ? '🗳️ 全员切歌投票' : '🗳️ 移出歌曲投票';
  elements.voteModalDesc.textContent = isSkip
    ? `听友【${escapeHtml(data.initiatorName)}】发起了切歌投票，提议跳过当前歌曲《${escapeHtml(data.targetSongName)}》。是否同意？`
    : `听友【${escapeHtml(data.initiatorName)}】发起了移出歌曲投票，提议移出《${escapeHtml(data.targetSongName)}》。是否同意？`;

  const threshold = data.voteThreshold || 50;
  elements.voteThresholdSpan.textContent = `${threshold}%`;
  elements.voteAgreeCount.textContent = data.currentApprovals || 1;
  elements.voteTotalCount.textContent = data.totalMembers || 1;

  const ratio = Math.round(((data.currentApprovals || 1) / (data.totalMembers || 1)) * 100);
  elements.voteRatioSpan.textContent = `当前达成率: ${ratio}%`;
  elements.voteProgressBarFill.style.width = `${Math.min(ratio, 100)}%`;

  if (data.initiatorSocketId && data.initiatorSocketId === state.socket.id) {
    elements.voteApproveBtn.disabled = true;
    elements.voteRejectBtn.disabled = true;
    elements.voteApproveBtn.style.opacity = '0.5';
    elements.voteRejectBtn.style.opacity = '0.5';
    elements.voteApproveBtn.textContent = '已同意 (发起人) ✅';
  }

  let remaining = data.duration || 20;
  elements.voteCountdownSpan.textContent = `⏱️ 倒计时: ${remaining}s`;
  voteCountdownTimer = setInterval(() => {
    remaining--;
    if (remaining <= 0) {
      clearInterval(voteCountdownTimer);
      voteCountdownTimer = null;
      elements.voteCountdownSpan.textContent = '⏱️ 投票已结束';
    } else {
      elements.voteCountdownSpan.textContent = `⏱️ 倒计时: ${remaining}s`;
    }
  }, 1000);

  elements.voteModal.classList.remove('hidden');
}

export function handleVoteProgress(data) {
  if (!currentVoteId || currentVoteId !== data.voteId) return;
  elements.voteAgreeCount.textContent = data.currentApprovals;
  elements.voteTotalCount.textContent = data.totalMembers;
  elements.voteRatioSpan.textContent = `当前达成率: ${data.ratio}%`;
  elements.voteProgressBarFill.style.width = `${Math.min(data.ratio, 100)}%`;
}

export function handleVoteEnded(data) {
  if (voteCountdownTimer) {
    clearInterval(voteCountdownTimer);
    voteCountdownTimer = null;
  }
  if (elements.voteModal) {
    elements.voteModal.classList.add('hidden');
  }
  currentVoteId = null;
  if (data.passed) {
    showToast(`🗳️ ${data.reason || '投票已通过并执行！'}`, 'success');
  } else {
    showToast(`🗳️ ${data.reason || '投票未通过'}`, 'info');
  }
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

  const sTime = room.serverTime || room.timestamp;
  if (sTime) {
    state.serverTimeOffset = Date.now() - sTime;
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
    level: room.level,
    bitrate: room.bitrate,
    hasPassword: Boolean(room.hasPassword)
  });

  // 角色徽标更新
  elements.myRoleBadge.className = `badge badge-role role-${state.myRole}`;
  elements.myRoleBadge.textContent = state.myRole === 'owner' ? '👑 房主' : (state.myRole === 'admin' ? '🛡️ 管理员' : '👤 成员');

  // 房间属性徽标
  if (elements.roomTypeBadge) {
    elements.roomTypeBadge.textContent = room.isTemporary ? '⚡ 临时房间' : '💾 长期房间';
    elements.roomTypeBadge.className = `badge badge-type`;
  }
  if (elements.roomVisibleBadge) {
    elements.roomVisibleBadge.textContent = room.isVisible !== false ? '🌐 公开' : '🔒 私密';
  }
  if (elements.roomBitrateBadge) {
    elements.roomBitrateBadge.textContent = `🎧 ${formatBitrateLevel(room.level || room.bitrate)}`;
  }
  if (elements.roomPlayModeBadge) {
    elements.roomPlayModeBadge.textContent = room.loopMode === 'consume' ? '🗑️ 播完即删' : '🔁 循环播放';
  }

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

  // 播放控制权限与普通成员切歌按钮
  const canControl = state.myRole === 'owner' || state.myRole === 'admin';
  if (canControl) {
    // 房主和管理员：显示播放、暂停、上一首、下一首按钮组
    if (elements.playerControls) elements.playerControls.classList.remove('hidden');
    elements.prevSongBtn.classList.remove('hidden');
    elements.playPauseBtn.classList.remove('hidden');
    elements.nextSongBtn.classList.remove('hidden');
    elements.nextSongBtn.title = '下一首';
    elements.memberControlNotice.classList.add('hidden');
    elements.playlistHintText.textContent = '💡 可点击上下箭头或拖动调整播放顺序';
    elements.progressBarBg.style.cursor = 'pointer';
  } else {
    // 普通成员：封面下方显示下一首按钮（可发起投票切歌），上一首与暂停保持隐藏
    if (elements.playerControls) elements.playerControls.classList.remove('hidden');
    elements.prevSongBtn.classList.add('hidden');
    elements.playPauseBtn.classList.add('hidden');
    elements.nextSongBtn.classList.remove('hidden');
    elements.nextSongBtn.title = '发起投票切到下一首';
    elements.memberControlNotice.classList.remove('hidden');
    elements.memberControlNotice.textContent = 'ℹ️ 听歌模式（点击⏭或列表✕可发起投票切歌/删歌）';
    elements.playlistHintText.textContent = '💡 成员听歌模式（可搜歌添加，点击✕可发起投票移出）';
    elements.progressBarBg.style.cursor = 'default';
  }

  elements.playlistCount.textContent = room.playlist.length;
  updateCookiePoolBadge(room.cookiePoolCount || 0, room.cookiePoolValidCount || 0);

  const currentSong = room.currentSong;
  const audio = elements.audioPlayer;

  if (currentSong) {
    elements.playerSongTitle.textContent = currentSong.name;
    elements.playerArtist.textContent = currentSong.artists;
    elements.playerAlbum.textContent = currentSong.album ? `专辑: ${currentSong.album}` : '';
    elements.playerCover.onerror = () => {
      elements.playerCover.src = 'https://images.unsplash.com/photo-1511671782779-c97d3d27a1d4?w=500&auto=format&fit=crop';
    };
    elements.playerCover.src = currentSong.cover || 'https://images.unsplash.com/photo-1511671782779-c97d3d27a1d4?w=500&auto=format&fit=crop';

    // 实际音质徽标展示
    const badgeInfo = formatQualityBadge(currentSong.actualBitrate || room.bitrate, currentSong.mediaType);
    if (badgeInfo && elements.playerQualityBadge) {
      elements.playerQualityBadge.textContent = badgeInfo.text;
      elements.playerQualityBadge.className = `badge badge-quality ${badgeInfo.className}`;
      elements.playerQualityBadge.title = badgeInfo.title;
      elements.playerQualityBadge.classList.remove('hidden');
    } else if (elements.playerQualityBadge) {
      elements.playerQualityBadge.classList.add('hidden');
    }

    // 下载歌曲与歌词按钮展示
    if (currentSong.url || currentSong.id) {
      if (elements.downloadSongBtn) elements.downloadSongBtn.classList.remove('hidden');
      if (elements.downloadLyricBtn) elements.downloadLyricBtn.classList.remove('hidden');
      if (elements.downloadLyricBarBtn) elements.downloadLyricBarBtn.classList.remove('hidden');
      if (elements.streamUrlLink) elements.streamUrlLink.classList.remove('hidden');
    } else {
      if (elements.downloadSongBtn) elements.downloadSongBtn.classList.add('hidden');
      if (elements.downloadLyricBtn) elements.downloadLyricBtn.classList.add('hidden');
      if (elements.downloadLyricBarBtn) elements.downloadLyricBarBtn.classList.add('hidden');
      if (elements.streamUrlLink) elements.streamUrlLink.classList.add('hidden');
    }

    // 动态拉取并同步显示当前歌曲歌词
    loadSongLyrics(currentSong.id);

    if (audio.dataset.uid !== currentSong.uid) {
      console.log(`[Audio] Switching song to: ${currentSong.name}`);
      const isInitialJoinSync = !state.hasInitialRoomSync;
      state.hasInitialRoomSync = true;
      try {
        audio.pause();
        audio.currentTime = 0;
      } catch (e) {}
      audio.dataset.uid = currentSong.uid;
      state.usingStreamProxy = false;
      state.bufferedReadySongUid = null;
      const now = getEstimatedServerTime();
      const isLeadIn = room.isPlaying && now < state.anchorTimestamp;

      if (isInitialJoinSync && !isLeadIn) {
        // 仅在首次刚加入房间时，根据服务端锚点对齐当前房间播放进度
        state.startedFromZeroLock = false;
        const elapsed = Math.max(0, (now - (state.anchorTimestamp || now)) / 1000);
        state.pendingSeekTime = room.isPlaying
          ? Math.min((state.anchorSeconds || 0) + elapsed, currentSong.duration || Infinity)
          : (state.anchorSeconds || 0);
      } else {
        // 房间内任何形式的切歌、播完下一首、点歌起播，强制锁定从第 0 秒开始播放
        state.startedFromZeroLock = true;
        state.pendingSeekTime = 0;
      }
      state.lastSeekTimestamp = Date.now();

      // 在 HTTPS 访问下（如 Cloudflare Tunnel），将直链中的 http:// 自动转为 https://
      let songUrl = currentSong.url;
      if (window.location.protocol === 'https:' && typeof songUrl === 'string' && songUrl.startsWith('http://')) {
        songUrl = songUrl.replace(/^http:\/\//i, 'https://');
      }
      if (typeof songUrl === 'string' && songUrl.includes('outer/url')) {
        songUrl = '';
      }

      audio.src = songUrl || currentSong.streamUrl || `/api/stream?id=${currentSong.id}`;
      audio.load();

      if (room.isPlaying) {
        schedulePlaybackStart(state.anchorTimestamp, currentSong.uid);
      }
    } else {
      reportMissingDuration(); // The eligible reporter may have changed after a member left.
      if (room.isPlaying && audio.paused && state.audioUnlocked) {
        const now = getEstimatedServerTime();
        if (now >= (state.anchorTimestamp || now)) {
          audio.play().then(() => {
            updateVinylAnimation(true);
          }).catch(() => {});
        } else {
          schedulePlaybackStart(state.anchorTimestamp, currentSong.uid);
        }
      } else if (!room.isPlaying) {
        if (state.scheduledPlayTimer) {
          clearTimeout(state.scheduledPlayTimer);
          state.scheduledPlayTimer = null;
        }
        if (!audio.paused) {
          audio.pause();
        }
      }
    }

    const now = getEstimatedServerTime();
    const isLeadIn = room.isPlaying && now < state.anchorTimestamp;
    const currentDisplayTime = isLeadIn ? 0 : (audio.currentTime > 0 ? audio.currentTime : (room.currentSeconds || 0));
    updateProgressBar(currentDisplayTime, currentSong.duration);
    elements.playPauseBtn.textContent = room.isPlaying ? '⏸' : '▶';
    updateVinylAnimation(room.isPlaying && !isLeadIn && !audio.paused);
  } else {
    state.hasInitialRoomSync = true;
    state.startedFromZeroLock = false;
    elements.playerSongTitle.textContent = '暂无播放歌曲';
    elements.playerArtist.textContent = '请在右侧搜索并添加歌曲到歌单';
    elements.playerAlbum.textContent = '';
    elements.playerCover.src = 'https://images.unsplash.com/photo-1511671782779-c97d3d27a1d4?w=500&auto=format&fit=crop';
    if (elements.playerQualityBadge) elements.playerQualityBadge.classList.add('hidden');
    if (elements.downloadSongBtn) elements.downloadSongBtn.classList.add('hidden');
    if (elements.downloadLyricBtn) elements.downloadLyricBtn.classList.add('hidden');
    if (elements.downloadLyricBarBtn) elements.downloadLyricBarBtn.classList.add('hidden');
    if (elements.streamUrlLink) elements.streamUrlLink.classList.add('hidden');
    resetLyrics('请在右侧搜索并添加歌曲到歌单');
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

  // 若房间存在进行中的投票，同步弹窗与进度
  if (room.activeVote && room.activeVote.duration > 0) {
    if (currentVoteId !== room.activeVote.voteId) {
      handleVoteStarted({
        voteId: room.activeVote.voteId,
        type: room.activeVote.type,
        targetSongName: room.activeVote.targetSongName,
        initiatorName: room.activeVote.initiatorName,
        initiatorSocketId: null,
        duration: room.activeVote.duration,
        voteThreshold: room.activeVote.voteThreshold,
        currentApprovals: room.activeVote.currentApprovals,
        totalMembers: room.activeVote.totalMembers
      });
    } else {
      handleVoteProgress({
        voteId: room.activeVote.voteId,
        currentApprovals: room.activeVote.currentApprovals,
        totalMembers: room.activeVote.totalMembers,
        ratio: Math.round((room.activeVote.currentApprovals / room.activeVote.totalMembers) * 100)
      });
    }
  } else if (!room.activeVote && currentVoteId) {
    resetVoteModal();
  }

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
    const curLevel = state.roomState.level || (state.roomState.bitrate >= 1999000 ? 'hires' : (state.roomState.bitrate > 320000 ? 'lossless' : (state.roomState.bitrate > 128000 ? 'exhigh' : 'standard')));
    elements.setRoomBitrate.value = curLevel;
    elements.setRoomVisible.value = state.roomState.isVisible !== false ? 'true' : 'false';
    if (elements.setRoomPlayMode) {
      elements.setRoomPlayMode.value = state.roomState.loopMode || 'list';
    }
    const vt = state.roomState.voteThreshold ?? 50;
    if (elements.setRoomVoteThreshold) {
      elements.setRoomVoteThreshold.value = vt;
    }
    if (elements.setRoomVoteThresholdVal) {
      elements.setRoomVoteThresholdVal.textContent = `${vt}%`;
    }
    elements.roomSettingsModal.classList.remove('hidden');
  });

  elements.setRoomVoteThreshold?.addEventListener('input', (e) => {
    if (elements.setRoomVoteThresholdVal) {
      elements.setRoomVoteThresholdVal.textContent = `${e.target.value}%`;
    }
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
    const levelVal = elements.setRoomBitrate.value;
    const levelMap = { standard: 128000, exhigh: 320000, lossless: 999000, hires: 1999000 };
    const level = levelMap[levelVal] ? levelVal : (parseInt(levelVal) > 999000 ? 'hires' : parseInt(levelVal) > 320000 ? 'lossless' : parseInt(levelVal) > 128000 ? 'exhigh' : 'standard');
    const bitrate = levelMap[level] || parseInt(levelVal) || 320000;
    const isVisible = elements.setRoomVisible.value === 'true';
    const loopMode = elements.setRoomPlayMode ? elements.setRoomPlayMode.value : 'list';
    const voteThreshold = elements.setRoomVoteThreshold ? parseInt(elements.setRoomVoteThreshold.value) : 50;

    state.socket.emit('update_room_settings', {
      roomId: state.currentRoomId,
      settings: { name, level, bitrate, isVisible, loopMode, voteThreshold }
    });
    elements.roomSettingsModal.classList.add('hidden');
    showToast('已更新房间设置', 'success');
  });

  // 房间投票表决按钮事件绑定
  elements.voteApproveBtn?.addEventListener('click', () => {
    if (!currentVoteId || !state.currentRoomId) return;
    state.socket.emit('cast_vote', {
      roomId: state.currentRoomId,
      voteId: currentVoteId,
      decision: 'approve'
    });
    disableVoteButtons('已同意 ✅');
  });

  elements.voteRejectBtn?.addEventListener('click', () => {
    if (!currentVoteId || !state.currentRoomId) return;
    state.socket.emit('cast_vote', {
      roomId: state.currentRoomId,
      voteId: currentVoteId,
      decision: 'reject'
    });
    disableVoteButtons('已拒绝 ❌');
  });

  elements.closeVoteModalBtn?.addEventListener('click', () => {
    elements.voteModal?.classList.add('hidden');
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
    const canControl = state.myRole === 'owner' || state.myRole === 'admin';
    if (canControl) {
      state.socket.emit('skip_song', {
        roomId: state.currentRoomId,
        direction: 1
      });
    } else {
      const curSongName = state.roomState?.currentSong?.name;
      const promptText = curSongName
        ? `是否发起全员投票切到下一首（跳过当前歌曲《${curSongName}》）？\n投票通过率达标后将自动切歌。`
        : '是否发起全员投票切到下一首？\n投票通过率达标后将自动切歌。';
      if (confirm(promptText)) {
        state.socket.emit('initiate_vote', {
          roomId: state.currentRoomId,
          type: 'skip'
        });
      }
    }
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
    updateSearchCapabilities();
  });

  elements.emptySearchPromptBtn?.addEventListener('click', () => {
    elements.tabSearchBtn.click();
    elements.searchInput.focus();
  });

  // 下载当前歌曲（优先利用浏览器缓存读取 Blob 直接保存，避免重新请求 CDN）
  elements.downloadSongBtn?.addEventListener('click', (e) => {
    e.preventDefault();
    downloadCurrentSong();
  });

  // 下载当前歌曲歌词 (.lrc)
  elements.downloadLyricBtn?.addEventListener('click', (e) => {
    e.preventDefault();
    downloadCurrentLyrics();
  });
  elements.downloadLyricBarBtn?.addEventListener('click', (e) => {
    e.preventDefault();
    downloadCurrentLyrics();
  });

  // 歌词视图切换（点击歌词条展开/收起，或点击完整歌词面板右上角的 ✕ 关闭）
  elements.playerLyricsBar?.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleLyricsView();
  });

  elements.closeLyricsBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleLyricsView();
  });

  elements.toggleLyricsBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleLyricsView();
  });
}

/**
 * 下载当前正在播放的歌曲
 * 机制：优先通过 fetch(audio.currentSrc, { cache: 'force-cache' }) 提取浏览器已缓冲的 Blob，
 * 直接保存到磁盘，不浪费网络带宽重新下载；若受浏览器跨域保护限制，自动降级至服务端代理下载接口。
 */
export async function downloadCurrentSong() {
  const song = state.roomState?.currentSong;
  if (!song || (!song.url && !song.id)) {
    showToast('当前没有正在播放的歌曲', 'error');
    return;
  }

  const audio = elements.audioPlayer;
  const audioSrc = audio?.currentSrc || audio?.src || song.url;
  const targetBr = state.roomState?.bitrate || song.actualBitrate || song.bitrate || 320000;
  const isLosslessOrHires = targetBr >= 999000 || (song.actualBitrate && song.actualBitrate >= 999000);
  const ext = song.mediaType ? `.${song.mediaType}` : (isLosslessOrHires || (audioSrc && audioSrc.includes('.flac')) ? '.flac' : '.mp3');
  const filename = `${song.artists ? `${song.artists} - ` : ''}${song.name}${ext}`.replace(/[\\/:*?"<>|]/g, '_');

  showToast('正在准备从浏览器缓存保存音频...', 'info');

  // 1. 优先尝试从浏览器本地缓存提取 Blob
  if (audioSrc && typeof audioSrc === 'string' && audioSrc.startsWith('http')) {
    try {
      const response = await fetch(audioSrc, {
        cache: 'force-cache',
        mode: 'cors'
      });
      if (response.ok) {
        const blob = await response.blob();
        if (blob && blob.size > 1024) {
          const blobUrl = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = blobUrl;
          a.download = filename;
          document.body.appendChild(a);
          a.click();
          document.body.removeChild(a);
          setTimeout(() => URL.revokeObjectURL(blobUrl), 10000);
          showToast(`已从缓存快速保存《${song.name}》`, 'success');
          return;
        }
      }
    } catch (e) {
      console.warn('[Download] Direct cache/CORS blob extraction blocked by browser/CDN, falling back to server stream proxy:', e);
    }
  }

  // 2. 降级方案：若 CDN 响应头缺少 Access-Control-Allow-Origin 导致跨域 Blob 无法直接读取，
  // 经由同源 /api/stream?download=1 触发浏览器原生文件下载（附带 Content-Disposition 响应头）
  // 必须透传房间当前请求的音质码率 &br=，保证 Hi-Res 与无损音质文件完整下载！
  try {
    const targetLevel = state.roomState?.level || (targetBr >= 1999000 ? 'hires' : (targetBr > 320000 ? 'lossless' : (targetBr > 128000 ? 'exhigh' : 'standard')));
    const streamUrl = `/api/stream?id=${encodeURIComponent(song.id)}&level=${targetLevel}&br=${targetBr}&download=1&filename=${encodeURIComponent(filename)}`;
    const a = document.createElement('a');
    a.href = streamUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    showToast(`正在通过服务器代理下载《${song.name}》`, 'info');
  } catch (err) {
    if (song.url) {
      window.open(song.url, '_blank');
    }
  }
}
