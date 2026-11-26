/**
 * 一起听 (Listen Together) 前端主入口与路由调度器
 */

import { state, elements } from './state.js';
import { showToast, switchView, updateUrlRoom } from './utils.js';
import { setupAudioPlayer, handlePlaybackSync } from './audioPlayer.js';
import { setupSearchListeners } from './search.js';
import { setupLobbyListeners, loadActiveRooms } from './lobby.js';
import { setupRoomListeners, renderRoomState, joinRoom } from './room.js';
import { setupAdminListeners, checkAdminAuth } from './admin.js';
import { removeJoinedRoom, removeCreatedRoom } from './localRooms.js';

function init() {
  elements.headerUsername.textContent = state.username;
  if (elements.headerFpBadge) {
    elements.headerFpBadge.textContent = `FP: ${state.fingerprint.shortId}`;
    elements.headerFpBadge.title = `浏览器指纹标识: ${state.userId}\n(硬件/GPU/分辨率恒定识别)`;
  }
  elements.createNickname.value = state.username;
  elements.joinNickname.value = state.username;

  // 初始化 Socket.IO 客户端
  state.socket = io();

  setupSocketListeners();
  setupUIEventListeners();
  setupAudioPlayer();
  setupLobbyListeners();
  setupRoomListeners();
  setupSearchListeners();
  setupAdminListeners();

  window.addEventListener('popstate', handleRoute);
  window.addEventListener('hashchange', handleRoute);
  handleRoute();
}

function normalizeClientPath(p) {
  if (!p || typeof p !== 'string') return '';
  return p.trim().replace(/^[#/]+/, '').replace(/[#/]+$/, '').toLowerCase();
}

/**
 * 客户端路径路由解析 (支持 /admin/:secretPath 专属管理入口)
 */
async function handleRoute() {
  const pathname = window.location.pathname || '/';
  const hash = window.location.hash || '';
  console.log('[Route] Current pathname:', pathname, 'hash:', hash);

  let candidatePath = null;
  if (pathname.startsWith('/admin/')) {
    candidatePath = normalizeClientPath(pathname.slice(7));
  } else if (hash.includes('admin')) {
    candidatePath = normalizeClientPath(hash);
    if (candidatePath.startsWith('admin/')) candidatePath = candidatePath.slice(6);
  }

  // 若访问了非空管理路径，向后端验证是否为部署者配置的管理后台入口
  if (candidatePath) {
    // 立即预先隐藏大厅视图，避免网络请求验证期间首屏闪烁大厅内容
    elements.lobbyView.classList.add('hidden');
    try {
      const verifyRes = await fetch('/api/admin/verify-path', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: candidatePath })
      });
      const verifyData = await verifyRes.json();
      if (verifyData.valid) {
        switchView('admin');
        checkAdminAuth();
        return;
      }
    } catch (e) {
      console.warn('[Route] verify-path error:', e);
    }
  }

  // 前台公开业务路由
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

/**
 * 全局 Socket.IO 消息监听与分发
 */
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

  socket.on('error_message', ({ message, code, roomId }) => {
    if (code === 'ROOM_DELETED') {
      showToast(message || '该房间已删除', 'error');
      if (roomId) {
        removeJoinedRoom(roomId);
        removeCreatedRoom(roomId);
      }
    } else if (code === 'ROOM_NOT_FOUND') {
      showToast(message || '找不到该房间', 'error');
      if (roomId) {
        removeJoinedRoom(roomId);
      }
    } else {
      showToast(message || '操作失败', 'error');
    }
  });

  // 房间密码验证要求
  socket.on('password_required', ({ message, code, roomId }) => {
    pendingPasswordRoomId = roomId;
    if (elements.passwordPromptModal) {
      if (elements.pwdModalDesc) {
        elements.pwdModalDesc.textContent = code === 'WRONG_PASSWORD'
          ? `⚠️ 密码错误！请输入房间 ${roomId} 的正确密码：`
          : `🔒 该房间设有访问密码，请输入密码进入房间 ${roomId}：`;
      }
      if (elements.promptRoomPassword) {
        elements.promptRoomPassword.value = '';
      }
      elements.passwordPromptModal.classList.remove('hidden');
      elements.promptRoomPassword?.focus();
    }
    if (code === 'WRONG_PASSWORD') {
      showToast('房间密码错误，请重新输入', 'error');
    }
  });

  // 房主彻底删除并解散房间通知
  socket.on('room_deleted', ({ roomId, message }) => {
    showToast(message || '房主已删除该房间', 'error');
    if (roomId) {
      removeCreatedRoom(roomId);
      removeJoinedRoom(roomId);
    }
    if (state.currentRoomId === roomId) {
      state.currentRoomId = null;
      state.roomState = null;
      elements.audioPlayer.pause();
      elements.audioPlayer.src = '';
      updateUrlRoom(null);
      switchView('lobby');
      loadActiveRooms();
    }
  });

  socket.on('room_dissolved', () => {
    showToast('当前房间已被销毁或解散', 'error');
    state.currentRoomId = null;
    state.roomState = null;
    elements.audioPlayer.pause();
    elements.audioPlayer.src = '';
    updateUrlRoom(null);
    switchView('lobby');
    loadActiveRooms();
  });
}

let pendingPasswordRoomId = null;

/**
 * 顶部导航与公共 UI 交互
 */
function setupUIEventListeners() {
  // 密码验证弹窗事件
  const closePasswordModal = () => {
    elements.passwordPromptModal?.classList.add('hidden');
    pendingPasswordRoomId = null;
  };
  elements.closePwdModalBtn?.addEventListener('click', closePasswordModal);
  elements.cancelPromptPasswordBtn?.addEventListener('click', closePasswordModal);

  elements.submitPromptPasswordBtn?.addEventListener('click', () => {
    const pwd = elements.promptRoomPassword?.value.trim();
    if (!pwd) {
      return showToast('请输入房间密码', 'error');
    }
    if (pendingPasswordRoomId) {
      joinRoom(pendingPasswordRoomId, pwd);
      elements.passwordPromptModal?.classList.add('hidden');
    }
  });

  elements.promptRoomPassword?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      elements.submitPromptPasswordBtn?.click();
    }
  });
  // 退出房间
  elements.leaveRoomBtn.addEventListener('click', () => {
    if (state.currentRoomId) {
      state.socket.emit('leave_room', {
        roomId: state.currentRoomId,
        username: state.username,
        userId: state.userId
      });
      state.currentRoomId = null;
      state.roomState = null;
      elements.audioPlayer.pause();
      elements.audioPlayer.src = '';
      updateUrlRoom(null);
      switchView('lobby');
      loadActiveRooms();
      showToast('已退出当前房间', 'info');
    }
  });

  // 点击 Logo 返回大厅
  elements.brandLogo.addEventListener('click', () => {
    if (window.location.pathname.startsWith('/admin')) {
      window.location.href = '/';
    } else {
      if (window.location.hash) {
        window.location.hash = '';
      }
      switchView('lobby');
    }
  });

  // 修改昵称
  elements.userProfileArea.addEventListener('click', () => {
    const newName = prompt('输入新昵称：', state.username);
    if (newName && newName.trim()) {
      state.username = newName.trim().substring(0, 12);
      localStorage.setItem('listen_username', state.username);
      elements.headerUsername.textContent = state.username;
      elements.createNickname.value = state.username;
      elements.joinNickname.value = state.username;
      showToast(`昵称已更新为: ${state.username}`, 'success');
    }
  });
}

// 页面加载完成执行（兼容 DOMContentLoaded 已触发与未触发两种时序）
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}
