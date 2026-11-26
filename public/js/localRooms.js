/**
 * 本地已加入房间存储与管理模块 (Local Joined Rooms)
 * 服务端默认不保存普通用户历史信息，已加入房间完全储存在用户浏览器本地 (localStorage)
 */

import { elements } from './state.js';
import { escapeHtml, formatRelativeTime, showToast } from './utils.js';
import { unlockAudio } from './audioPlayer.js';
import { joinRoom } from './room.js';

const STORAGE_KEY = 'listen_my_rooms';
const MAX_LOCAL_ROOMS = 50;

/**
 * 获取本地浏览器储存的所有已加入房间列表
 * @returns {Array<{id: string, name: string, role: string, isTemporary: boolean, bitrate: number, lastVisited: number}>}
 */
export function getLocalJoinedRooms() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const list = JSON.parse(raw);
    if (!Array.isArray(list)) return [];
    return list.sort((a, b) => (b.lastVisited || 0) - (a.lastVisited || 0));
  } catch (e) {
    console.warn('[LocalRooms] Failed to read local joined rooms:', e);
    return [];
  }
}

/**
 * 记录或更新已加入的房间至浏览器本地
 */
export function saveJoinedRoom({ id, name, role, isTemporary, bitrate }) {
  if (!id) return;
  try {
    const list = getLocalJoinedRooms();
    const existingIndex = list.findIndex(r => r.id === id);

    const roomRecord = {
      id: id.toUpperCase(),
      name: name || (existingIndex !== -1 ? list[existingIndex].name : `房间 ${id}`),
      role: role || (existingIndex !== -1 ? list[existingIndex].role : 'member'),
      isTemporary: isTemporary !== undefined ? Boolean(isTemporary) : (existingIndex !== -1 ? list[existingIndex].isTemporary : false),
      bitrate: bitrate || (existingIndex !== -1 ? list[existingIndex].bitrate : 320000),
      lastVisited: Date.now()
    };

    if (existingIndex !== -1) {
      list[existingIndex] = { ...list[existingIndex], ...roomRecord };
    } else {
      list.unshift(roomRecord);
    }

    // 限制最多保存数量
    if (list.length > MAX_LOCAL_ROOMS) {
      list.length = MAX_LOCAL_ROOMS;
    }

    localStorage.setItem(STORAGE_KEY, JSON.stringify(list));

    // 如果大厅已加入房间列表在视图中，即时刷新渲染
    if (elements.myRoomsList) {
      renderLocalRooms();
    }
  } catch (e) {
    console.warn('[LocalRooms] Failed to save joined room to localStorage:', e);
  }
}

/**
 * 从本地浏览器存储中移除指定房间
 */
export function removeJoinedRoom(roomId) {
  if (!roomId) return;
  try {
    const list = getLocalJoinedRooms().filter(r => r.id !== roomId);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
    renderLocalRooms();
    showToast(`已从本地历史中移除房间 ${roomId}`, 'info');
  } catch (e) {
    console.warn('[LocalRooms] Failed to remove room from localStorage:', e);
  }
}

/**
 * 清空本地所有已加入房间记录
 */
export function clearAllJoinedRooms() {
  try {
    localStorage.removeItem(STORAGE_KEY);
    renderLocalRooms();
    showToast('已清空本地加入过的房间记录', 'info');
  } catch (e) {
    console.warn('[LocalRooms] Failed to clear local rooms:', e);
  }
}

/**
 * 渲染本地已加入房间列表至大厅面板
 */
export function renderLocalRooms() {
  const container = elements.myRoomsList;
  if (!container) return;

  const rooms = getLocalJoinedRooms();
  container.innerHTML = '';

  if (rooms.length === 0) {
    container.innerHTML = `
      <div class="empty-hint" style="grid-column: 1 / -1; padding: 24px 16px; text-align: center;">
        <span style="font-size: 16px; display: block; margin-bottom: 6px;">🕒 暂无已加入的房间记录</span>
        <span style="font-size: 12px; color: var(--text-dim);">创建或加入过的房间将自动安全保存在此浏览器，方便随时再次进入</span>
      </div>
    `;
    return;
  }

  rooms.forEach(r => {
    const card = document.createElement('div');
    card.className = 'my-room-card glass-card';

    const roleName = r.role === 'owner' ? '👑 房主' : (r.role === 'admin' ? '🛡️ 管理员' : '👤 成员');
    const roleClass = `role-${r.role || 'member'}`;
    const bitrateLabel = `${Math.round((r.bitrate || 320000) / 1000)}k`;

    card.innerHTML = `
      <div class="my-room-head">
        <div class="my-room-title-area">
          <span class="my-room-name" title="${escapeHtml(r.name)}">${escapeHtml(r.name)}</span>
          <span class="badge badge-role ${roleClass}" style="font-size: 10px; padding: 1px 6px;">
            ${roleName}
          </span>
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
          <span class="tag-chip">🎧${bitrateLabel}</span>
        </div>
        <button class="btn btn-primary btn-xs btn-enter-room" data-id="${r.id}">立即进入 ➔</button>
      </div>
    `;

    // 点击卡片或进入按钮直接进入房间
    card.addEventListener('click', (e) => {
      if (e.target.closest('.btn-remove-local')) return;
      unlockAudio();
      elements.joinRoomId.value = r.id;
      joinRoom(r.id);
    });

    // 移除单条记录
    card.querySelector('.btn-remove-local')?.addEventListener('click', (e) => {
      e.stopPropagation();
      removeJoinedRoom(r.id);
    });

    container.appendChild(card);
  });
}
