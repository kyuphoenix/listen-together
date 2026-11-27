/**
 * 本地房间管理模块 (Local Rooms Manager)
 * 严格区分：
 * 1. 我创建的房间 (My Created Rooms)：仅由当前用户创建的房间，绝不出现在加入列表中
 * 2. 我加入过的房间 (My Joined Rooms)：当前用户加入的他人房间
 * 访问历史仅保存在浏览器 localStorage；身份与昵称由服务端管理。
 */

import { elements } from './state.js';
import { escapeHtml, formatRelativeTime, showToast } from './utils.js';
import { unlockAudio } from './audioPlayer.js';
import { joinRoom } from './room.js';

const STORAGE_CREATED_KEY = 'listen_my_created_rooms';
const STORAGE_JOINED_KEY = 'listen_my_joined_rooms';
const MAX_ROOMS = 50;

/**
 * 获取本地存储的“我创建的房间”
 */
export function getLocalCreatedRooms() {
  try {
    const raw = localStorage.getItem(STORAGE_CREATED_KEY);
    if (!raw) return [];
    const list = JSON.parse(raw);
    return Array.isArray(list) ? list.sort((a, b) => (b.lastVisited || 0) - (a.lastVisited || 0)) : [];
  } catch (e) {
    return [];
  }
}

/**
 * 获取本地存储的“我加入过的房间” (严格排除我创建的房间)
 */
export function getLocalJoinedRooms() {
  try {
    const raw = localStorage.getItem(STORAGE_JOINED_KEY);
    if (!raw) return [];
    const list = JSON.parse(raw);
    const createdIds = new Set(getLocalCreatedRooms().map(r => r.id));
    return Array.isArray(list)
      ? list.filter(r => !createdIds.has(r.id)).sort((a, b) => (b.lastVisited || 0) - (a.lastVisited || 0))
      : [];
  } catch (e) {
    return [];
  }
}

/**
 * 记录或更新房间至本地 (根据角色自动分流：房主入“我的房间”，成员/管理入“我加入过的房间”)
 */
export function saveRoomRecord({ id, name, role, isTemporary, bitrate, hasPassword }) {
  if (!id) return;
  const upperId = id.toUpperCase();
  const isOwner = role === 'owner';

  try {
    const createdList = getLocalCreatedRooms();
    const joinedList = getLocalJoinedRooms();

    if (isOwner) {
      // 1. 如果是用户创建的房间：存入“我的房间”，并确保从“加入过的房间”中移除
      const existingIdx = createdList.findIndex(r => r.id === upperId);
      const record = {
        id: upperId,
        name: name || (existingIdx !== -1 ? createdList[existingIdx].name : `房间 ${upperId}`),
        role: 'owner',
        isTemporary: isTemporary !== undefined ? Boolean(isTemporary) : (existingIdx !== -1 ? createdList[existingIdx].isTemporary : false),
        bitrate: bitrate || (existingIdx !== -1 ? createdList[existingIdx].bitrate : 320000),
        hasPassword: Boolean(hasPassword),
        lastVisited: Date.now()
      };

      if (existingIdx !== -1) {
        createdList[existingIdx] = { ...createdList[existingIdx], ...record };
      } else {
        createdList.unshift(record);
      }
      if (createdList.length > MAX_ROOMS) createdList.length = MAX_ROOMS;
      localStorage.setItem(STORAGE_CREATED_KEY, JSON.stringify(createdList));

      // 确保从加入列表中删除
      const prunedJoined = joinedList.filter(r => r.id !== upperId);
      localStorage.setItem(STORAGE_JOINED_KEY, JSON.stringify(prunedJoined));
    } else {
      // 2. 如果是加入的他人的房间：存入“我加入过的房间”，且绝不能是自己创建的房间
      // 恢复转移后，历史记录不能继续将前任房主显示为当前房主。
      if (createdList.some(r => r.id === upperId)) {
        localStorage.setItem(STORAGE_CREATED_KEY, JSON.stringify(createdList.filter(r => r.id !== upperId)));
      }

      const existingIdx = joinedList.findIndex(r => r.id === upperId);
      const record = {
        id: upperId,
        name: name || (existingIdx !== -1 ? joinedList[existingIdx].name : `房间 ${upperId}`),
        role: role || (existingIdx !== -1 ? joinedList[existingIdx].role : 'member'),
        isTemporary: isTemporary !== undefined ? Boolean(isTemporary) : (existingIdx !== -1 ? joinedList[existingIdx].isTemporary : false),
        bitrate: bitrate || (existingIdx !== -1 ? joinedList[existingIdx].bitrate : 320000),
        hasPassword: Boolean(hasPassword),
        lastVisited: Date.now()
      };

      if (existingIdx !== -1) {
        joinedList[existingIdx] = { ...joinedList[existingIdx], ...record };
      } else {
        joinedList.unshift(record);
      }
      if (joinedList.length > MAX_ROOMS) joinedList.length = MAX_ROOMS;
      localStorage.setItem(STORAGE_JOINED_KEY, JSON.stringify(joinedList));
    }

    renderAllLocalRooms();
  } catch (e) {
    console.warn('[LocalRooms] Failed to save room record:', e);
  }
}

/**
 * 兼容旧方法名称
 */
export function saveJoinedRoom(params) {
  saveRoomRecord(params);
}

/**
 * 从“我创建的房间”中移除
 */
export function removeCreatedRoom(roomId) {
  if (!roomId) return;
  const upperId = roomId.toUpperCase();
  const list = getLocalCreatedRooms().filter(r => r.id !== upperId);
  localStorage.setItem(STORAGE_CREATED_KEY, JSON.stringify(list));
  renderAllLocalRooms();
}

/**
 * 从“我加入过的房间”中移除
 */
export function removeJoinedRoom(roomId) {
  if (!roomId) return;
  const upperId = roomId.toUpperCase();
  const list = getLocalJoinedRooms().filter(r => r.id !== upperId);
  localStorage.setItem(STORAGE_JOINED_KEY, JSON.stringify(list));
  renderAllLocalRooms();
  showToast(`已从加入历史中移除房间 ${upperId}`, 'info');
}

/**
 * 清空我加入过的房间历史
 */
export function clearAllJoinedRooms() {
  localStorage.removeItem(STORAGE_JOINED_KEY);
  renderAllLocalRooms();
  showToast('已清空加入过的房间历史', 'info');
}

/**
 * 渲染“我创建的房间”与“我加入过的房间”两大面板
 */
export function renderAllLocalRooms() {
  renderCreatedRoomsList();
  renderJoinedRoomsList();
}
export const renderLocalRooms = renderAllLocalRooms;

function renderCreatedRoomsList() {
  const container = elements.myCreatedRoomsList;
  const section = elements.myCreatedRoomsSection;
  if (!container) return;

  const createdRooms = getLocalCreatedRooms();
  if (createdRooms.length === 0) {
    if (section) section.classList.add('hidden');
    container.innerHTML = '';
    return;
  }

  if (section) section.classList.remove('hidden');
  container.innerHTML = '';

  createdRooms.forEach(r => {
    const card = document.createElement('div');
    card.className = 'my-room-card glass-card created-card';

    card.innerHTML = `
      <div class="my-room-head">
        <div class="my-room-title-area">
          <span class="my-room-name" title="${escapeHtml(r.name)}">${escapeHtml(r.name)}</span>
          <span class="badge badge-role role-owner" style="font-size: 10px; padding: 1px 6px;">👑 我创建的</span>
          ${r.hasPassword ? '<span class="badge badge-lock" title="设有密码">🔒</span>' : ''}
        </div>
        <button class="btn-remove-local" data-id="${r.id}" title="从我的房间列表移除此卡片">✕</button>
      </div>

      <div class="my-room-info">
        <span class="my-room-code">房间号: <strong>${r.id}</strong></span>
        <span class="my-room-time">${formatRelativeTime(r.lastVisited)}</span>
      </div>

      <div class="my-room-footer">
        <div class="my-room-tags">
          <span class="tag-chip">${r.isTemporary ? '⚡临时' : '💾长期'}</span>
          <span class="tag-chip">🎧${r.bitrate >= 1999000 ? 'Hi-Res' : `${Math.round((r.bitrate || 320000) / 1000)}k`}</span>
        </div>
        <button class="btn btn-primary btn-xs btn-enter-room" data-id="${r.id}">进入管理 ➔</button>
      </div>
    `;

    card.addEventListener('click', (e) => {
      if (e.target.closest('.btn-remove-local')) return;
      unlockAudio();
      elements.joinRoomId.value = r.id;
      joinRoom(r.id);
    });

    card.querySelector('.btn-remove-local')?.addEventListener('click', (e) => {
      e.stopPropagation();
      removeCreatedRoom(r.id);
    });

    container.appendChild(card);
  });
}

function renderJoinedRoomsList() {
  const container = elements.myJoinedRoomsList;
  if (!container) return;

  const joinedRooms = getLocalJoinedRooms();
  container.innerHTML = '';

  if (joinedRooms.length === 0) {
    container.innerHTML = `
      <div class="empty-hint" style="grid-column: 1 / -1; padding: 24px 16px; text-align: center;">
        <span style="font-size: 16px; display: block; margin-bottom: 6px;">🕒 暂无加入过的房间记录</span>
        <span style="font-size: 12px; color: var(--text-dim);">加入的他人音乐空间将保存在此，随时可快速重返</span>
      </div>
    `;
    return;
  }

  joinedRooms.forEach(r => {
    const card = document.createElement('div');
    card.className = 'my-room-card glass-card';

    const roleName = r.role === 'admin' ? '🛡️ 管理员' : '👤 成员';
    const roleClass = `role-${r.role || 'member'}`;

    card.innerHTML = `
      <div class="my-room-head">
        <div class="my-room-title-area">
          <span class="my-room-name" title="${escapeHtml(r.name)}">${escapeHtml(r.name)}</span>
          <span class="badge badge-role ${roleClass}" style="font-size: 10px; padding: 1px 6px;">
            ${roleName}
          </span>
          ${r.hasPassword ? '<span class="badge badge-lock" title="需输入密码">🔒</span>' : ''}
        </div>
        <button class="btn-remove-local" data-id="${r.id}" title="从本地历史中移除">✕</button>
      </div>

      <div class="my-room-info">
        <span class="my-room-code">房间号: <strong>${r.id}</strong></span>
        <span class="my-room-time">${formatRelativeTime(r.lastVisited)}</span>
      </div>

      <div class="my-room-footer">
        <div class="my-room-tags">
          <span class="tag-chip">${r.isTemporary ? '⚡临时' : '💾长期'}</span>
          <span class="tag-chip">🎧${r.bitrate >= 1999000 ? 'Hi-Res' : `${Math.round((r.bitrate || 320000) / 1000)}k`}</span>
        </div>
        <button class="btn btn-primary btn-xs btn-enter-room" data-id="${r.id}">立即进入 ➔</button>
      </div>
    `;

    card.addEventListener('click', (e) => {
      if (e.target.closest('.btn-remove-local')) return;
      unlockAudio();
      elements.joinRoomId.value = r.id;
      joinRoom(r.id);
    });

    card.querySelector('.btn-remove-local')?.addEventListener('click', (e) => {
      e.stopPropagation();
      removeJoinedRoom(r.id);
    });

    container.appendChild(card);
  });
}
