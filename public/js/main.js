import { state, elements } from './state.js';
import { showToast, switchView, updateUrlRoom } from './utils.js';
import { setupAudioPlayer, restoreSavedVolume, handlePlaybackSync, applyRefreshedSongUrl, applyPrefetchedSongUrl, stopPrefetch } from './audioPlayer.js';
import { setupSearchListeners } from './search.js';
import { setupImportListeners } from './importPlaylist.js';
import { setupLobbyListeners, loadActiveRooms, renderActiveRooms } from './lobby.js';
import { setupRoomListeners, renderRoomState, joinRoom, handleVoteStarted, handleVoteProgress, handleVoteEnded, resetVoteModal } from './room.js';
import { setupAdminListeners, checkAdminAuth } from './admin.js';
import { removeJoinedRoom, removeCreatedRoom } from './localRooms.js';
import { applyGuest, editNickname, initializeGuest, setupGuestListeners } from './guest.js';
import { forgetRecoveryCode, receiveRecoveryCode, setupRecoveryListeners, updateRecoveryButton } from './recovery.js';
import { setupCookiePoolListeners, handleRoomCookiesUpdated, resetCookiePoolModal } from './cookiePool.js';

let publicReady;
let pendingPasswordRoomId = null;

async function initPublic() {
  // The handshake must carry the anonymous session cookie established by this request.
  await initializeGuest();
  state.socket = io();
  setupSocketListeners();
  setupGuestListeners();
  setupRecoveryListeners();
  setupUIEventListeners();
  setupAudioPlayer();
  setupLobbyListeners();
  setupRoomListeners();
  setupSearchListeners();
  setupImportListeners();
  setupCookiePoolListeners();
}

async function handleRoute() {
  const { pathname, hash, search } = window.location;
  const adminPath = pathname.startsWith('/admin/') ? pathname.slice(7) :
    (/^#\/?admin(?:\/|$)/.test(hash) ? hash.replace(/^#\/?(?:admin\/)?/, '') : '');
  if (adminPath) {
    elements.lobbyView.classList.add('hidden');
    try {
      const res = await fetch('/api/admin/verify-path', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: adminPath.replace(/\/+$/, '').toLowerCase() })
      });
      if ((await res.json()).valid) {
        if (elements.nicknameDialog.open) elements.cancelNicknameBtn.click();
        switchView('admin');
        checkAdminAuth();
        return;
      }
    } catch { /* Fall back to the public lobby. */ }
  }

  try {
    publicReady ??= initPublic();
    await publicReady;
  } catch {
    publicReady = null;
    showToast('访客会话初始化失败，请刷新页面重试', 'error');
    return;
  }
  if (state.currentRoomId) return switchView('room');
  switchView('lobby');
  loadActiveRooms();
  const invitation = new URLSearchParams(search).get('room')?.trim().toUpperCase();
  if (invitation) {
    elements.joinRoomId.value = invitation;
    joinRoom(invitation);
  }
}

function resetSnapshot() {
  state.roomVersion = 0;
  state.roomState = null;
  state.myRole = 'member';
  state.hasInitialRoomSync = false;
  state.startedFromZeroLock = false;
  state.pendingSeekTime = 0;
  state.usingStreamProxy = false;
  state.failedUrls.clear();
  state.refreshAttempts.clear();
  stopPrefetch();
  elements.audioPlayer.pause();
  elements.audioPlayer.removeAttribute('src');
  elements.audioPlayer.removeAttribute('data-uid');
  elements.audioPlayer.load();
  elements.roomSettingsModal.classList.add('hidden');
  elements.membersModal.classList.add('hidden');
  resetVoteModal();
  resetCookiePoolModal();
  if (elements.importDialog?.open) elements.importDialog.close();
  elements.autoplayBanner?.classList?.add('hidden');
  updateRecoveryButton();
}

function enterRoom(roomId) {
  state.currentRoomId = roomId;
  resetSnapshot();
  restoreSavedVolume();
  elements.roomView.inert = true; // Wait for this room's fresh snapshot and role.
  switchView('room');
  updateUrlRoom(roomId);
}

function returnToLobby() {
  state.currentRoomId = null;
  pendingPasswordRoomId = null;
  elements.passwordPromptModal.classList.add('hidden');
  elements.recoveryDialog.close();
  resetSnapshot();
  updateUrlRoom(null);
  switchView('lobby');
  loadActiveRooms();
}

function setupSocketListeners() {
  const socket = state.socket;
  socket.on('connect', () => {
    if (state.currentRoomId) joinRoom(state.currentRoomId);
  });
  socket.on('connect_error', () => {
    if (!socket.active) showToast('会话连接失败，请刷新页面重新连接', 'error');
  });
  socket.on('disconnect', (reason) => {
    if (state.currentRoomId) {
      resetSnapshot();
      elements.roomView.inert = true;
      showToast(reason === 'io server disconnect' ? '会话已断开，请刷新页面重新连接' : '连接已断开，重连后将重新加入房间');
    }
  });
  socket.on('guest_updated', applyGuest);
  socket.on('joined_room_success', ({ roomId }) => {
    enterRoom(roomId);
    showToast(`成功加入房间 ${roomId}`, 'success');
  });
  socket.on('created_room_success', ({ roomId, recoveryCode }) => {
    enterRoom(roomId);
    receiveRecoveryCode(roomId, recoveryCode);
    showToast(`房间创建成功！房间号: ${roomId}`, 'success');
  });
  socket.on('recovery_success', ({ roomId, recoveryCode }) => {
    receiveRecoveryCode(roomId, recoveryCode);
    joinRoom(roomId); // Recovery transfers ownership; it does not join the socket.
  });
  socket.on('room_state', room => {
    renderRoomState(room);
    if (state.roomState) elements.roomView.inert = false;
  });
  socket.on('playback_sync', handlePlaybackSync);
  socket.on('song_url_refreshed', applyRefreshedSongUrl);
  socket.on('song_url_prefetched', applyPrefetchedSongUrl);
  socket.on('room_cookies_updated', handleRoomCookiesUpdated);
  socket.on('rooms_updated', renderActiveRooms);
  socket.on('song_changed', ({ currentSong }) => showToast(`🎵 开始播放：《${currentSong.name}》`));
  socket.on('vote_started', handleVoteStarted);
  socket.on('vote_progress', handleVoteProgress);
  socket.on('vote_ended', handleVoteEnded);
  socket.on('system_notice', ({ message }) => showToast(message));
  socket.on('error_message', ({ message, code, roomId }) => {
    if (roomId && (code === 'ROOM_DELETED' || code === 'ROOM_NOT_FOUND')) {
      forgetRecoveryCode(roomId);
      removeCreatedRoom(roomId);
      removeJoinedRoom(roomId);
      if (roomId === state.currentRoomId) returnToLobby();
    }
    showToast(message || '操作失败', 'error');
  });
  socket.on('password_required', ({ code, roomId }) => {
    pendingPasswordRoomId = roomId;
    elements.pwdModalDesc.textContent = code === 'WRONG_PASSWORD'
      ? `密码错误！请输入房间 ${roomId} 的正确密码：`
      : `该房间设有访问密码，请输入密码进入房间 ${roomId}：`;
    elements.promptRoomPassword.value = '';
    elements.passwordPromptModal.classList.remove('hidden');
    elements.promptRoomPassword.focus();
  });
  socket.on('room_deleted', ({ roomId, message }) => {
    forgetRecoveryCode(roomId);
    removeCreatedRoom(roomId);
    removeJoinedRoom(roomId);
    if (state.currentRoomId === roomId) returnToLobby();
    showToast(message || '房主已删除该房间', 'error');
  });
  socket.on('room_dissolved', () => {
    forgetRecoveryCode(state.currentRoomId);
    returnToLobby();
    showToast('当前房间已被销毁或解散', 'error');
  });
}

function setupUIEventListeners() {
  const closePasswordModal = () => {
    elements.passwordPromptModal.classList.add('hidden');
    if (pendingPasswordRoomId && pendingPasswordRoomId === state.currentRoomId) returnToLobby();
    pendingPasswordRoomId = null;
  };
  elements.closePwdModalBtn.addEventListener('click', closePasswordModal);
  elements.cancelPromptPasswordBtn.addEventListener('click', closePasswordModal);
  elements.submitPromptPasswordBtn.addEventListener('click', () => {
    const pwd = elements.promptRoomPassword.value.trim();
    if (!pwd) return showToast('请输入房间密码', 'error');
    if (pendingPasswordRoomId) joinRoom(pendingPasswordRoomId, pwd);
    pendingPasswordRoomId = null;
    elements.promptRoomPassword.value = '';
    elements.passwordPromptModal.classList.add('hidden');
  });
  elements.promptRoomPassword.addEventListener('keydown', e => {
    if (e.key === 'Enter') elements.submitPromptPasswordBtn.click();
  });
  elements.leaveRoomBtn.addEventListener('click', () => {
    if (!state.currentRoomId) return;
    if (state.socket.connected) state.socket.emit('leave_room', { roomId: state.currentRoomId });
    returnToLobby();
  });
}

function init() {
  setupAdminListeners();
  elements.brandLogo.addEventListener('click', () => {
    if (!elements.adminView.classList.contains('hidden')) window.location.assign('/');
    else if (state.currentRoomId) elements.leaveRoomBtn.click();
    else if (state.socket) returnToLobby();
  });
  window.addEventListener('popstate', handleRoute);
  handleRoute();
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
else init();
