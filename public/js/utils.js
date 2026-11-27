/**
 * 工具函数模块
 */

import { elements } from './state.js';

export function formatTime(seconds) {
  if (isNaN(seconds) || seconds < 0) return '00:00';
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins < 10 ? '0' : ''}${mins}:${secs < 10 ? '0' : ''}${secs}`;
}

export function escapeHtml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function showToast(message, type = 'info') {
  if (!elements.toastContainer) return;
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

export async function copyText(value, label) {
  try {
    await navigator.clipboard.writeText(value);
    showToast(`${label}已复制`, 'success');
  } catch {
    window.prompt(`请手动复制${label}：`, value);
  }
}

export function switchView(viewName) {
  elements.userProfileArea.classList.toggle('hidden', viewName === 'admin');
  elements.lobbyView?.classList.add('hidden');
  elements.roomView?.classList.add('hidden');
  elements.adminView?.classList.add('hidden');
  elements.lobbyView?.classList.remove('active-view');
  elements.roomView?.classList.remove('active-view');
  elements.adminView?.classList.remove('active-view');

  if (viewName === 'room') {
    elements.roomView?.classList.remove('hidden');
    elements.roomView?.classList.add('active-view');
    elements.leaveRoomBtn?.classList.remove('hidden');
  } else if (viewName === 'admin') {
    elements.adminView?.classList.remove('hidden');
    elements.adminView?.classList.add('active-view');
    elements.leaveRoomBtn?.classList.add('hidden');
  } else {
    elements.lobbyView?.classList.remove('hidden');
    elements.lobbyView?.classList.add('active-view');
    elements.leaveRoomBtn?.classList.add('hidden');
  }
}

export function updateUrlRoom(roomId) {
  const url = new URL(window.location);
  if (roomId) {
    url.searchParams.set('room', roomId);
  } else {
    url.searchParams.delete('room');
  }
  window.history.replaceState({}, '', url);
}

export function formatRelativeTime(timestamp) {
  if (!timestamp) return '';
  const diffSec = Math.floor((Date.now() - timestamp) / 1000);
  if (diffSec < 60) return '刚刚';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`;
  if (diffSec < 2592000) return `${Math.floor(diffSec / 86400)} 天前`;
  return new Date(timestamp).toLocaleDateString();
}
