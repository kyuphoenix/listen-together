/**
 * 管理后台 (部署者配置与房间监控) 模块
 */

import { state, elements } from './state.js';
import { formatTime, escapeHtml, showToast } from './utils.js';

// Keep only the redacted server snapshot; null means it is not safe to save yet.
let savedApi = null;

const NETEASE_COOKIE_KEYS = ['MUSIC_U', '__csrf', '__remember_me', 'MUSIC_A', 'os', 'appver'];
const SET_COOKIE_ATTRS = new Set([
  'path', 'domain', 'expires', 'max-age', 'samesite', 'httponly', 'secure', 'priority', 'partitioned'
]);

/**
 * 解析并过滤浏览器粘贴的完整 Cookie（支持标准键值对、Cookie: 前缀、JSON 导出格式）
 * 仅提取网易云登录必需字段，自动剔除无关追踪 Cookie
 */
function filterNeteaseCookie(raw) {
  const trimmed = (raw || '').trim();
  if (!trimmed) return { cookie: '', matchedKeys: [], totalCount: 0 };

  let rawPairs = [];
  if ((trimmed.startsWith('[') && trimmed.endsWith(']')) || (trimmed.startsWith('{') && trimmed.endsWith('}'))) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        rawPairs = parsed
          .filter(item => item && typeof item.name === 'string' && item.value !== undefined && item.value !== null)
          .map(item => [item.name.trim(), String(item.value).trim()]);
      } else if (parsed && typeof parsed === 'object') {
        rawPairs = Object.entries(parsed)
          .filter(([k, v]) => typeof k === 'string' && v !== undefined && v !== null)
          .map(([k, v]) => [k.trim(), String(v).trim()]);
      }
    } catch {
      rawPairs = [];
    }
  }

  if (rawPairs.length === 0) {
    const cleaned = trimmed
      .replace(/^(?:cookie|set-cookie)\s*:\s*/i, '')
      .replace(/[\r\n\t]+/g, ' ');
    for (const part of cleaned.split(';')) {
      const seg = part.trim();
      if (!seg) continue;
      const eqIdx = seg.indexOf('=');
      if (eqIdx <= 0) continue;
      const name = seg.slice(0, eqIdx).trim();
      if (SET_COOKIE_ATTRS.has(name.toLowerCase())) continue;
      let val = seg.slice(eqIdx + 1).trim();
      if (val.length >= 2 && val.startsWith('"') && val.endsWith('"')) val = val.slice(1, -1);
      rawPairs.push([name, val]);
    }
  }

  const pairMap = new Map();
  for (const [name, val] of rawPairs) {
    if (/^[!#$%&'*+.^_`|~A-Za-z0-9-]+$/.test(name)) {
      pairMap.set(name, val);
    }
  }

  const matchedKeys = NETEASE_COOKIE_KEYS.filter(k => pairMap.has(k) && pairMap.get(k) !== '');
  if (matchedKeys.length > 0) {
    return {
      cookie: matchedKeys.map(k => `${k}=${pairMap.get(k)}`).join('; '),
      matchedKeys,
      totalCount: pairMap.size
    };
  }

  return { cookie: trimmed, matchedKeys: [], totalCount: pairMap.size };
}

function clearCredentialDrafts() {
  elements.cfgCookie.value = '';
  elements.cfgClearCookie.checked = false;
  elements.cfgChkszApiKey.value = '';
  elements.cfgClearChkszApiKey.checked = false;
}

function providerSelection() {
  const searchProvider = elements.cfgSearchProvider.value;
  const downloadProvider = elements.cfgDownloadProvider.value;
  return {
    searchProvider, downloadProvider,
    usesEnhanced: searchProvider === 'enhanced' || downloadProvider === 'enhanced',
    usesChksz: searchProvider === 'chksz' || downloadProvider === 'chksz'
  };
}

function updateProviderFields() {
  const { usesEnhanced, usesChksz, downloadProvider } = providerSelection();
  elements.cfgEnhancedSection.hidden = !usesEnhanced;
  elements.cfgChkszSection.hidden = !usesChksz;
  elements.cfgUnblockGroup.classList.toggle('hidden', downloadProvider !== 'enhanced');
  elements.cfgClearChkszGroup.hidden = usesChksz || !savedApi?.hasChkszApiKey;
  elements.cfgChkszApiKey.required = usesChksz && !savedApi?.hasChkszApiKey;

  if (!usesEnhanced) {
    elements.cfgCookie.value = '';
    elements.cfgClearCookie.checked = false;
    elements.cfgCustomApi.value = savedApi?.address || '';
  }
  if (downloadProvider !== 'enhanced') elements.cfgEnableUnblock.checked = savedApi?.enableUnblockMatch ?? true;
  if (!usesChksz) elements.cfgChkszApiKey.value = '';
  if (elements.cfgClearChkszGroup.hidden) elements.cfgClearChkszApiKey.checked = false;
}

function resetConfigState() {
  clearCredentialDrafts();
  savedApi = null;
  elements.cfgClearChkszGroup.hidden = true;
  elements.cfgChkszApiKeyStatus.textContent = '配置状态未知';
  elements.cfgCookieStatus.textContent = '配置状态未知';
  elements.saveConfigBtn.disabled = true;
}

function endAdminSession() {
  resetConfigState();
  state.adminToken = null;
  localStorage.removeItem('admin_token');
  sessionStorage.removeItem('admin_token');
  for (const input of [elements.adminPasswordInput, elements.oldAdminPwd, elements.newAdminPwd, elements.confirmNewAdminPwd]) {
    input.value = '';
  }
  elements.adminDashboardBox.classList.add('hidden');
  elements.adminLoginBox.classList.remove('hidden');
}

function upstreamOrigin(address) {
  if (!address) return ''; // Built-in SDK
  const url = new URL(address);
  const loopback = /^(localhost|127\.\d+\.\d+\.\d+|\[::1\])$/.test(url.hostname);
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) ||
      url.username || url.password || url.search || url.hash) {
    throw new Error('Unsafe upstream address');
  }
  return url.origin;
}

function applyApiSnapshot(api) {
  resetConfigState();
  if (typeof api?.hasCookie !== 'boolean' || typeof api.hasChkszApiKey !== 'boolean') {
    const message = '未获取到凭据配置状态，无法保存。请检查服务端版本并刷新。';
    elements.cfgCookieStatus.textContent = message;
    elements.cfgChkszApiKeyStatus.textContent = message;
    return;
  }
  const address = api.customApiUrl || '';
  let origin = null;
  try {
    origin = upstreamOrigin(address);
    elements.cfgCustomApi.value = address;
  } catch {
    // Do not display a legacy address that might contain credentials.
    elements.cfgCustomApi.value = '';
  }
  savedApi = {
    hasCookie: api.hasCookie, origin, address: elements.cfgCustomApi.value,
    hasChkszApiKey: api.hasChkszApiKey, enableUnblockMatch: api.enableUnblockMatch !== false
  };
  elements.cfgSearchProvider.value = api.searchProvider || 'enhanced';
  elements.cfgDownloadProvider.value = api.downloadProvider || 'enhanced';
  const levelMap = { 128000: 'standard', 320000: 'exhigh', 999000: 'lossless', 1999000: 'hires' };
  elements.cfgPreferBitrate.value = api.preferLevel || levelMap[api.preferBitrate] || api.preferBitrate || 'exhigh';
  elements.cfgEnableUnblock.checked = savedApi.enableUnblockMatch;
  elements.cfgChkszBaseUrl.value = api.chkszBaseUrl || 'https://api.chksz.com';
  elements.cfgChkszApiKeyStatus.textContent = api.hasChkszApiKey ? '已配置' : '未配置';
  updateProviderFields();
  elements.cfgCookieStatus.textContent = api.hasCookie ? '已配置（未验证登录状态）' : '未配置';
  if (origin === null) elements.cfgCookieStatus.textContent += '；旧上游地址不安全，未显示。请重新指定地址或留空使用 SDK。';
  elements.saveConfigBtn.disabled = false;
}

export function setupAdminListeners() {
  elements.adminLoginBtn.addEventListener('click', performAdminLogin);
  elements.adminPasswordInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') performAdminLogin();
  });

  elements.adminLogoutBtn.addEventListener('click', () => {
    const token = state.adminToken;
    endAdminSession();
    fetch('/api/admin/logout', {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${token}` }
    }).then(() => showToast('管理员已退出', 'info'))
      .catch(() => showToast('本地已退出，未能通知服务器', 'error'));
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

  for (const select of [elements.cfgSearchProvider, elements.cfgDownloadProvider]) {
    select.addEventListener('change', updateProviderFields);
  }

  elements.cfgCookie?.addEventListener('input', () => {
    const raw = elements.cfgCookie.value.trim();
    if (!raw) {
      elements.cfgCookieStatus.textContent = savedApi?.hasCookie ? '已配置（未验证登录状态）' : '未配置';
      return;
    }
    const { matchedKeys, totalCount } = filterNeteaseCookie(raw);
    if (matchedKeys.length > 0) {
      const ignored = Math.max(0, totalCount - matchedKeys.length);
      elements.cfgCookieStatus.textContent = `已识别有效字段：${matchedKeys.join(', ')}` +
        (ignored > 0 ? `（保存时将自动过滤 ${ignored} 个无关字段）` : '');
    } else {
      elements.cfgCookieStatus.textContent = '未检测到 MUSIC_U 等网易云登录字段，请确认粘贴内容';
    }
  });

  elements.saveConfigBtn.addEventListener('click', async () => {
    if (!savedApi || elements.saveConfigBtn.disabled) return;
    const { searchProvider, downloadProvider, usesEnhanced, usesChksz } = providerSelection();
    const prefVal = elements.cfgPreferBitrate.value;
    const levelToBr = { standard: 128000, exhigh: 320000, lossless: 999000, hires: 1999000 };
    const preferLevel = levelToBr[prefVal] ? prefVal : 'exhigh';
    const preferBitrate = levelToBr[prefVal] || Number(prefVal) || 320000;
    const api = { searchProvider, downloadProvider, preferLevel, preferBitrate };
    if (downloadProvider === 'enhanced') api.enableUnblockMatch = elements.cfgEnableUnblock.checked;
    if (usesEnhanced) {
      const rawCookie = elements.cfgCookie.value.trim();
      const filteredCookie = rawCookie ? filterNeteaseCookie(rawCookie).cookie : '';
      const clearCookie = elements.cfgClearCookie.checked;
      if (filteredCookie && clearCookie) return showToast('不能同时替换和清除 Cookie，请重新选择。', 'error');
      api.customApiUrl = elements.cfgCustomApi.value.trim();
      let origin;
      try {
        origin = upstreamOrigin(api.customApiUrl);
      } catch {
        return showToast('请使用可信 HTTPS 或本机回环地址，不含账号、密码、查询参数或片段。', 'error');
      }
      if (savedApi.hasCookie && origin !== savedApi.origin && !filteredCookie && !clearCookie) {
        return showToast('上游源已改变，请重新输入共享 Cookie 或勾选清除后保存。', 'error');
      }
      if (filteredCookie) api.cookie = filteredCookie;
      if (clearCookie) api.clearCookie = true;
    }
    if (usesChksz) {
      const key = elements.cfgChkszApiKey.value.trim();
      if (!key && !savedApi.hasChkszApiKey) return showToast('使用 Chksz 服务须填写 API Key。', 'error');
      if (key) api.chkszApiKey = key;
    } else if (savedApi.hasChkszApiKey && elements.cfgClearChkszApiKey.checked) {
      api.clearChkszApiKey = true;
    }
    clearCredentialDrafts();
    if (elements.cfgPort) {
      const p = parseInt(elements.cfgPort.value, 10);
      if (isNaN(p) || p < 1 || p > 65535) {
        return showToast('运行端口必须是 1 到 65535 之间的整数', 'error');
      }
    }
    let newAdminPath = elements.cfgAdminPath ? elements.cfgAdminPath.value.trim().replace(/^[#/]+/, '').replace(/[#/]+$/, '') : '';
    if (newAdminPath.startsWith('admin/')) {
      newAdminPath = newAdminPath.slice(6).replace(/^[#/]+/, '').replace(/[#/]+$/, '');
    }
    const payload = {
      port: elements.cfgPort ? (parseInt(elements.cfgPort.value, 10) || 3000) : 3000,
      adminPath: newAdminPath || 'admin',
      api,
      room: {
        defaultRoomName: elements.cfgDefaultRoomName.value.trim() || '🎵 默认音乐大厅',
        maxPlaylistLength: parseInt(elements.cfgMaxPlaylist.value) || 100,
        maxInactiveDays: parseInt(elements.cfgMaxInactiveDays?.value) || 7
      }
    };

    const token = state.adminToken;
    elements.saveConfigBtn.disabled = true;
    try {
      const res = await adminFetch('/api/admin/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      if (token !== state.adminToken) return;
      if (res.ok && data.success) {
        applyApiSnapshot(data.config?.api);
        showToast('系统配置已保存', 'success');
        const path = '/admin/' + encodeURIComponent(payload.adminPath);
        if (window.location.pathname !== path) window.location.href = path;
      } else {
        showToast('保存失败，请核对配置后重试。', 'error');
      }
    } catch {
      if (state.adminToken === token) {
        resetConfigState();
        showToast('保存结果未知，请刷新核对配置。', 'error');
      }
    } finally {
      if (state.adminToken === token) elements.saveConfigBtn.disabled = !savedApi;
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
  const res = await fetch(url, { ...options, cache: 'no-store' });
  if (res.status === 401 || res.status === 403) {
    endAdminSession();
    showToast('登录鉴权已过期，请重新登录', 'error');
    throw new Error('Unauthorized');
  }
  return res;
}

export async function performAdminLogin() {
  const password = elements.adminPasswordInput.value.trim();
  elements.adminPasswordInput.value = '';
  clearCredentialDrafts();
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
    endAdminSession();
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
      endAdminSession();
    }
  } catch (e) {
    endAdminSession();
  }
}

export async function loadAdminDashboardData() {
  const token = state.adminToken;
  resetConfigState();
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
    if (!token || token !== state.adminToken) return;
    const resCfg = await adminFetch('/api/admin/config');
    const dataCfg = await resCfg.json();
    if (token !== state.adminToken) return;
    if (resCfg.ok && dataCfg.success && dataCfg.config) {
      const cfg = dataCfg.config;
      if (elements.cfgAdminPath) {
        elements.cfgAdminPath.value = cfg.adminPath || 'admin';
      }
      if (elements.cfgPort) {
        elements.cfgPort.value = cfg.port || 3000;
      }
      applyApiSnapshot(cfg.api);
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
