/**
 * 管理后台 (部署者配置与房间监控) 模块
 */

import { state, elements } from './state.js';
import { formatTime, escapeHtml, showToast } from './utils.js';

export function setupAdminListeners() {
  elements.adminLoginBtn.addEventListener('click', performAdminLogin);
  elements.adminPasswordInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') performAdminLogin();
  });

  elements.adminLogoutBtn.addEventListener('click', () => {
    fetch('/api/admin/logout', {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${state.adminToken}` }
    }).finally(() => {
      state.adminToken = null;
      localStorage.removeItem('admin_token');
      sessionStorage.removeItem('admin_token');
      elements.adminDashboardBox.classList.add('hidden');
      elements.adminLoginBox.classList.remove('hidden');
      showToast('管理员已安全退出', 'info');
    });
  });

  document.querySelectorAll('.admin-tab-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.admin-tab-btn').forEach(b => b.classList.remove('active'));
      document.querySelectorAll('.admin-tab-panel').forEach(p => p.classList.remove('active'));

      btn.classList.add('active');
      const tabKey = btn.dataset.tab;
      if (tabKey === 'config') document.getElementById('adminTabConfig').classList.add('active');
      if (tabKey === 'rooms') {
        document.getElementById('adminTabRooms').classList.add('active');
        loadAdminRooms();
      }
      if (tabKey === 'security') document.getElementById('adminTabSecurity').classList.add('active');
    });
  });

  elements.saveConfigBtn.addEventListener('click', async () => {
    let newAdminPath = elements.cfgAdminPath ? elements.cfgAdminPath.value.trim().replace(/^[#/]+/, '').replace(/[#/]+$/, '') : '';
    if (newAdminPath.startsWith('admin/')) {
      newAdminPath = newAdminPath.slice(6).replace(/^[#/]+/, '').replace(/[#/]+$/, '');
    }
    const payload = {
      adminPath: newAdminPath || 'admin',
      api: {
        preferBitrate: parseInt(elements.cfgPreferBitrate.value),
        enableUnblockMatch: elements.cfgEnableUnblock.checked,
        cookie: elements.cfgCookie.value.trim(),
        customApiUrl: elements.cfgCustomApi.value.trim()
      },
      room: {
        defaultRoomName: elements.cfgDefaultRoomName.value.trim() || '🎵 默认音乐大厅',
        maxPlaylistLength: parseInt(elements.cfgMaxPlaylist.value) || 100,
        maxInactiveDays: parseInt(elements.cfgMaxInactiveDays?.value) || 7
      }
    };

    try {
      const res = await adminFetch('/api/admin/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      if (data.success) {
        showToast('系统配置已成功保存并即时生效', 'success');
        if (newAdminPath) {
          window.location.href = '/admin/' + newAdminPath;
        }
      } else {
        showToast(`保存失败: ${data.message}`, 'error');
      }
    } catch (e) {
      showToast('保存配置网络异常', 'error');
    }
  });

  elements.refreshAdminRoomsBtn.addEventListener('click', loadAdminRooms);

  elements.changePwdBtn.addEventListener('click', async () => {
    const oldPassword = elements.oldAdminPwd.value.trim();
    const newPassword = elements.newAdminPwd.value.trim();
    const confirmPwd = elements.confirmNewAdminPwd.value.trim();

    if (!oldPassword || !newPassword) {
      return showToast('请输入完整密码信息', 'error');
    }
    if (newPassword !== confirmPwd) {
      return showToast('两次输入的新密码不一致', 'error');
    }

    try {
      const res = await adminFetch('/api/admin/change-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ oldPassword, newPassword })
      });
      const data = await res.json();
      if (data.success) {
        showToast('密码修改成功，请重新登录', 'success');
        elements.adminLogoutBtn.click();
      } else {
        showToast(`修改失败: ${data.message}`, 'error');
      }
    } catch (e) {
      showToast('修改密码请求失败', 'error');
    }
  });
}

export async function adminFetch(url, options = {}) {
  const headers = options.headers || {};
  headers['Authorization'] = `Bearer ${state.adminToken}`;
  options.headers = headers;
  const res = await fetch(url, options);
  if (res.status === 401) {
    state.adminToken = null;
    localStorage.removeItem('admin_token');
    sessionStorage.removeItem('admin_token');
    elements.adminDashboardBox.classList.add('hidden');
    elements.adminLoginBox.classList.remove('hidden');
    showToast('登录鉴权已过期，请重新登录', 'error');
    throw new Error('Unauthorized');
  }
  return res;
}

export async function performAdminLogin() {
  const password = elements.adminPasswordInput.value.trim();
  if (!password) return showToast('请输入管理员密码', 'error');

  try {
    const res = await fetch('/api/admin/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password })
    });
    const data = await res.json();
    if (data.success && data.token) {
      state.adminToken = data.token;
      localStorage.setItem('admin_token', data.token);
      sessionStorage.setItem('admin_token', data.token);
      elements.adminPasswordInput.value = '';
      showToast('管理员身份验证成功！', 'success');
      checkAdminAuth();
    } else {
      showToast(data.message || '密码错误', 'error');
    }
  } catch (e) {
    showToast('登录请求失败', 'error');
  }
}

export async function checkAdminAuth() {
  if (!state.adminToken) {
    elements.adminLoginBox.classList.remove('hidden');
    elements.adminDashboardBox.classList.add('hidden');
    return;
  }

  try {
    const res = await fetch('/api/admin/check-auth', {
      headers: { 'Authorization': `Bearer ${state.adminToken}` }
    });
    if (res.ok) {
      elements.adminLoginBox.classList.add('hidden');
      elements.adminDashboardBox.classList.remove('hidden');
      loadAdminDashboardData();
    } else {
      state.adminToken = null;
      localStorage.removeItem('admin_token');
      sessionStorage.removeItem('admin_token');
      elements.adminLoginBox.classList.remove('hidden');
      elements.adminDashboardBox.classList.add('hidden');
    }
  } catch (e) {
    elements.adminLoginBox.classList.remove('hidden');
    elements.adminDashboardBox.classList.add('hidden');
  }
}

export async function loadAdminDashboardData() {
  try {
    const resStatus = await adminFetch('/api/admin/status');
    const dataStatus = await resStatus.json();
    if (dataStatus.success) {
      const s = dataStatus.status;
      elements.adminStatusPills.innerHTML = `
        <span class="badge badge-sync">⏱ 运行: ${Math.floor(s.uptimeSeconds / 60)} 分钟</span>
        <span class="badge badge-members">👥 在线: ${s.onlineMembers} 人</span>
        <span class="badge badge-code">🏠 房间: ${s.roomCount} 个</span>
        <span class="badge badge-outline">💾 内存: ${s.memory.rssMB} MB</span>
        <span class="badge badge-outline">⚡ Node: ${s.nodeVersion}</span>
      `;
    }
  } catch (e) {}

  try {
    const resCfg = await adminFetch('/api/admin/config');
    const dataCfg = await resCfg.json();
    if (dataCfg.success && dataCfg.config) {
      const cfg = dataCfg.config;
      if (elements.cfgAdminPath) {
        elements.cfgAdminPath.value = cfg.adminPath || 'admin';
      }
      elements.cfgPreferBitrate.value = cfg.api?.preferBitrate || 320000;
      elements.cfgEnableUnblock.checked = cfg.api?.enableUnblockMatch !== false;
      elements.cfgCookie.value = cfg.api?.cookie || '';
      elements.cfgCustomApi.value = cfg.api?.customApiUrl || '';
      elements.cfgDefaultRoomName.value = cfg.room?.defaultRoomName || '🎵 默认音乐大厅';
      elements.cfgMaxPlaylist.value = cfg.room?.maxPlaylistLength || 100;
      if (elements.cfgMaxInactiveDays) {
        elements.cfgMaxInactiveDays.value = cfg.room?.maxInactiveDays || 7;
      }
    }
  } catch (e) {}
}

export async function loadAdminRooms() {
  const container = elements.adminRoomsTableContainer;
  container.innerHTML = `<div class="empty-hint">正在加载全量房间数据...</div>`;

  try {
    const res = await adminFetch('/api/admin/rooms');
    const data = await res.json();
    if (!data.success || !data.rooms || data.rooms.length === 0) {
      container.innerHTML = `<div class="empty-hint">当前系统无活跃房间</div>`;
      return;
    }

    let html = `
      <table class="admin-table">
        <thead>
          <tr>
            <th>房间ID</th>
            <th>房间名称</th>
            <th>属性</th>
            <th>在线人数</th>
            <th>歌单歌曲数</th>
            <th>当前播放</th>
            <th>状态</th>
            <th>管理操作</th>
          </tr>
        </thead>
        <tbody>
    `;

    data.rooms.forEach(r => {
      const currentName = r.currentSong ? `${r.currentSong.name} (${formatTime(r.currentSeconds)}/${formatTime(r.currentSong.duration)})` : '未播放';
      const statusBadge = r.isPlaying ? '<span class="action-badge" style="background:#10b981;color:#fff;">播放中</span>' : '<span class="action-badge" style="background:#6b7280;color:#fff;">暂停中</span>';
      const attrBadge = `${r.isTemporary ? '⚡临时' : '💾长期'} · ${r.isVisible !== false ? '公开' : '私密'}`;

      html += `
        <tr>
          <td><strong>${r.id}</strong></td>
          <td>${escapeHtml(r.name)}</td>
          <td><small>${attrBadge}</small></td>
          <td>${r.memberCount} 人</td>
          <td>${r.playlist.length} 首</td>
          <td title="${r.currentSong?.artists || ''}">${escapeHtml(currentName)}</td>
          <td>${statusBadge}</td>
          <td>
            <button class="btn btn-outline btn-xs btn-clear-room" data-id="${r.id}" style="margin-right:6px;">清空歌单</button>
            <button class="btn btn-outline btn-xs btn-dissolve-room" data-id="${r.id}" style="color:#ef4444;border-color:rgba(239,68,68,0.4);">解散</button>
          </td>
        </tr>
      `;
    });

    html += `</tbody></table>`;
    container.innerHTML = html;

    container.querySelectorAll('.btn-clear-room').forEach(btn => {
      btn.addEventListener('click', async () => {
        const roomId = btn.dataset.id;
        if (confirm(`确认清空房间 ${roomId} 的歌单吗？`)) {
          const res = await adminFetch(`/api/admin/rooms/${roomId}/clear`, { method: 'POST' });
          const data = await res.json();
          showToast(data.message, data.success ? 'success' : 'error');
          loadAdminRooms();
        }
      });
    });

    container.querySelectorAll('.btn-dissolve-room').forEach(btn => {
      btn.addEventListener('click', async () => {
        const roomId = btn.dataset.id;
        if (confirm(`确认解散房间 ${roomId} 吗？房内所有听友将被移出。`)) {
          const res = await adminFetch(`/api/admin/rooms/${roomId}`, { method: 'DELETE' });
          const data = await res.json();
          showToast(data.message, data.success ? 'success' : 'error');
          loadAdminRooms();
        }
      });
    });
  } catch (e) {
    container.innerHTML = `<div class="empty-hint">加载房间数据失败</div>`;
  }
}
