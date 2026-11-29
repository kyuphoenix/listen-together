/**
 * 工具函数模块
 */

import { elements } from './state.js';

export function formatBitrateLevel(bitrate) {
  if (typeof bitrate === 'string') {
    const s = bitrate.trim().toLowerCase();
    if (s === 'hires') return 'Hi-Res(hires)';
    if (s === 'lossless') return '无损(lossless)';
    if (s === 'exhigh') return '极高(exhigh)';
    if (s === 'standard') return '标准(standard)';
  }
  const br = Number(bitrate) || 320000;
  if (br >= 1999000) return 'Hi-Res(hires)';
  if (br > 320000) return '无损(lossless)';
  if (br > 128000) return '极高(exhigh)';
  return '标准(standard)';
}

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

/**
 * 解析并格式化歌曲实际音质徽标
 */
export function formatQualityBadge(bitrate, mediaType) {
  const levelStr = typeof bitrate === 'string' ? bitrate.trim().toLowerCase() : '';
  const br = Number(bitrate) || (levelStr === 'hires' ? 1999000 : levelStr === 'lossless' ? 999000 : levelStr === 'exhigh' ? 320000 : levelStr === 'standard' ? 128000 : 0);
  const type = String(mediaType || '').toLowerCase();
  if (levelStr === 'hires' || br >= 1999000 || type === 'hr' || type === 'hires') {
    return {
      text: 'Hi-Res',
      className: 'quality-hires',
      title: `Hi-Res 无损品质 (${br ? Math.round(br / 1000) + 'k' : '24bit'}${type ? ' ' + type : ''})`
    };
  }
  if (levelStr === 'lossless' || br > 320000 || type === 'flac') {
    return {
      text: '无损 FLAC',
      className: 'quality-lossless',
      title: `无损品质 (${br ? Math.round(br / 1000) + 'k' : 'FLAC'})`
    };
  }
  if (levelStr === 'exhigh' || br > 128000 || br === 320000) {
    return {
      text: '极高 320K',
      className: 'quality-exhigh',
      title: `极高品质 (${Math.round(br / 1000)}k MP3)`
    };
  }
  if (levelStr === 'standard' || br > 0) {
    return {
      text: '标准 128K',
      className: 'quality-standard',
      title: `标准品质 (${Math.round(br / 1000)}k)`
    };
  }
  return null;
}
