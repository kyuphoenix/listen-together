/**
 * 房间专属 Cookie 池管理模块
 * 功能：
 * 1. 查看当前房间已贡献的 Cookie 列表及有效/失效状态（不含 Cookie 原文）
 * 2. 粘贴 Cookie -> 服务端校验有效性并解析账号信息 -> 渲染确认卡片
 * 3. 用户确认后贡献至当前房间专属 Cookie 池（严格仅限本房间使用）
 * 4. 用户可随时移除自己贡献的 Cookie（不再贡献）
 */

import { state, elements } from './state.js';
import { escapeHtml, showToast } from './utils.js';

const DEFAULT_AVATAR = 'https://images.unsplash.com/photo-1511671782779-c97d3d27a1d4?w=120&auto=format&fit=crop';

let pendingVerifyToken = null;
let pendingRoomId = null;

function formatVipBadge(vipType) {
  const vt = Number(vipType || 0);
  if (vt >= 11) return '<span class="cookie-vip-badge vip-black">黑胶VIP</span>';
  if (vt > 0) return '<span class="cookie-vip-badge vip-normal">VIP</span>';
  return '<span class="cookie-vip-badge vip-none">普通用户</span>';
}

export function updateCookiePoolBadge(totalCount = 0, validCount = 0) {
  if (!elements.cookiePoolCountLabel) return;
  const total = Number(totalCount) || 0;
  const valid = Number(validCount) || 0;
  elements.cookiePoolCountLabel.textContent = total > 0 ? `${valid}/${total}` : '0';
}

function clearPendingPreview() {
  pendingVerifyToken = null;
  pendingRoomId = null;
  if (elements.cookieVerifyPreview) {
    elements.cookieVerifyPreview.classList.add('hidden');
    elements.cookieVerifyPreview.innerHTML = '';
  }
}

export function resetCookiePoolModal() {
  clearPendingPreview();
  if (elements.roomCookieInput) elements.roomCookieInput.value = '';
  if (elements.cookiePoolModal) elements.cookiePoolModal.classList.add('hidden');
  updateCookiePoolBadge(0, 0);
}

function renderCookieList(cookies = []) {
  if (!elements.cookiePoolList) return;
  if (!Array.isArray(cookies) || cookies.length === 0) {
    elements.cookiePoolList.innerHTML = '<div class="empty-hint" style="padding: 18px 0;">当前房间暂无已贡献的 Cookie</div>';
    return;
  }

  elements.cookiePoolList.innerHTML = cookies.map(entry => {
    const avatar = escapeHtml(entry.avatarUrl || DEFAULT_AVATAR);
    const nickname = escapeHtml(entry.nickname || '网易云用户');
    const accountId = escapeHtml(entry.accountId || '-');
    const contributor = escapeHtml(entry.contributorName || '房内听友');
    const statusHtml = entry.isValid
      ? '<span class="cookie-status-pill is-valid">● 有效</span>'
      : `<span class="cookie-status-pill is-invalid" title="${escapeHtml(entry.invalidReason || '解析失败，Cookie 已失效')}">● 已失效</span>`;
    const removeBtn = entry.isMine
      ? `<button type="button" class="btn btn-secondary btn-sm cookie-remove-btn" data-cookie-id="${escapeHtml(entry.id)}">不再贡献</button>`
      : '';
    const invalidHint = !entry.isValid && entry.invalidReason
      ? `<div class="cookie-invalid-reason">${escapeHtml(entry.invalidReason)}</div>`
      : '';

    return `
      <div class="cookie-pool-item ${entry.isValid ? '' : 'is-invalid'}">
        <img class="cookie-avatar" src="${avatar}" alt="${nickname}" onerror="this.onerror=null;this.src='${DEFAULT_AVATAR}';">
        <div class="cookie-item-info">
          <div class="cookie-item-title">
            <strong>${nickname}</strong>
            ${formatVipBadge(entry.vipType)}
            ${statusHtml}
          </div>
          <div class="cookie-item-meta">
            <span>UID: ${accountId}</span>
            <span>贡献者: ${contributor}${entry.isMine ? ' (我)' : ''}</span>
          </div>
          ${invalidHint}
        </div>
        <div class="cookie-item-actions">
          ${removeBtn}
        </div>
      </div>
    `;
  }).join('');

  elements.cookiePoolList.querySelectorAll('.cookie-remove-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      const cookieId = btn.dataset.cookieId;
      if (!cookieId || !state.currentRoomId) return;
      btn.disabled = true;
      try {
        const res = await fetch(`/api/room/${encodeURIComponent(state.currentRoomId)}/cookies/${encodeURIComponent(cookieId)}`, {
          method: 'DELETE',
          credentials: 'same-origin'
        });
        const data = await res.json();
        if (!res.ok || !data.success) {
          showToast(data.message || '移除 Cookie 失败', 'error');
          return;
        }
        updateCookiePoolBadge(data.totalCount, data.validCount);
        renderCookieList(data.cookies);
        showToast('已移除你贡献的 Cookie', 'success');
      } catch {
        showToast('网络异常，移除 Cookie 失败', 'error');
      } finally {
        btn.disabled = false;
      }
    });
  });
}

function renderPreviewCard(account) {
  if (!elements.cookieVerifyPreview) return;
  const avatar = escapeHtml(account.avatarUrl || DEFAULT_AVATAR);
  const nickname = escapeHtml(account.nickname || '网易云用户');
  const accountId = escapeHtml(account.accountId || '-');
  const sig = account.signature ? `<div class="cookie-preview-sig">${escapeHtml(account.signature)}</div>` : '';

  elements.cookieVerifyPreview.innerHTML = `
    <div class="cookie-preview-card">
      <div class="cookie-preview-header">
        <img class="cookie-avatar cookie-avatar-lg" src="${avatar}" alt="${nickname}" onerror="this.onerror=null;this.src='${DEFAULT_AVATAR}';">
        <div class="cookie-preview-meta">
          <div class="cookie-item-title">
            <strong>${nickname}</strong>
            ${formatVipBadge(account.vipType)}
          </div>
          <div class="cookie-item-meta"><span>UID: ${accountId}</span><span>✅ 检测有效</span></div>
          ${sig}
        </div>
      </div>
      <div class="cookie-preview-actions">
        <button type="button" class="btn btn-primary btn-sm" id="confirmContributeCookieBtn">✅ 确认贡献到当前房间</button>
        <button type="button" class="btn btn-secondary btn-sm" id="cancelContributeCookieBtn">取消</button>
      </div>
    </div>
  `;
  elements.cookieVerifyPreview.classList.remove('hidden');

  document.getElementById('cancelContributeCookieBtn')?.addEventListener('click', clearPendingPreview);
  document.getElementById('confirmContributeCookieBtn')?.addEventListener('click', confirmCookieContribution);
}

async function loadRoomCookiePool() {
  if (!state.currentRoomId) return;
  if (elements.cookiePoolList) {
    elements.cookiePoolList.innerHTML = '<div class="empty-hint" style="padding: 16px 0;">正在加载 Cookie 池...</div>';
  }
  try {
    const res = await fetch(`/api/room/${encodeURIComponent(state.currentRoomId)}/cookies`, {
      credentials: 'same-origin'
    });
    const data = await res.json();
    if (!res.ok || !data.success) {
      if (elements.cookiePoolList) {
        elements.cookiePoolList.innerHTML = `<div class="empty-hint" style="padding: 16px 0;">${escapeHtml(data.message || '加载失败')}</div>`;
      }
      return;
    }
    updateCookiePoolBadge(data.totalCount, data.validCount);
    renderCookieList(data.cookies);
  } catch {
    if (elements.cookiePoolList) {
      elements.cookiePoolList.innerHTML = '<div class="empty-hint" style="padding: 16px 0;">网络异常，无法加载 Cookie 池</div>';
    }
  }
}

async function verifyCookieInput() {
  if (!state.currentRoomId || !elements.roomCookieInput) return;
  const raw = elements.roomCookieInput.value.trim();
  if (!raw) return showToast('请先粘贴你的网易云音乐 Cookie', 'info');

  clearPendingPreview();
  if (elements.verifyRoomCookieBtn) {
    elements.verifyRoomCookieBtn.disabled = true;
    elements.verifyRoomCookieBtn.textContent = '检测中...';
  }
  try {
    const res = await fetch(`/api/room/${encodeURIComponent(state.currentRoomId)}/cookies/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ cookie: raw })
    });
    const data = await res.json();
    if (!res.ok || !data.success) {
      showToast(data.message || 'Cookie 检测失败，请检查是否已过期', 'error');
      return;
    }
    pendingVerifyToken = data.verifyToken;
    pendingRoomId = state.currentRoomId;
    renderPreviewCard(data.account);
  } catch {
    showToast('网络异常，Cookie 检测失败', 'error');
  } finally {
    if (elements.verifyRoomCookieBtn) {
      elements.verifyRoomCookieBtn.disabled = false;
      elements.verifyRoomCookieBtn.textContent = '🔍 检测并预览账号';
    }
  }
}

async function confirmCookieContribution() {
  if (!pendingVerifyToken || !pendingRoomId || pendingRoomId !== state.currentRoomId) {
    clearPendingPreview();
    return showToast('验证信息已过期，请重新检测 Cookie', 'error');
  }
  const btn = document.getElementById('confirmContributeCookieBtn');
  if (btn) btn.disabled = true;
  try {
    const res = await fetch(`/api/room/${encodeURIComponent(state.currentRoomId)}/cookies/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ verifyToken: pendingVerifyToken })
    });
    const data = await res.json();
    if (!res.ok || !data.success) {
      showToast(data.message || '贡献失败，请重新检测', 'error');
      return;
    }
    clearPendingPreview();
    if (elements.roomCookieInput) elements.roomCookieInput.value = '';
    updateCookiePoolBadge(data.totalCount, data.validCount);
    renderCookieList(data.cookies);
    showToast('✅ 已成功贡献 Cookie 到当前房间！', 'success');
  } catch {
    showToast('网络异常，贡献失败', 'error');
  } finally {
    if (btn) btn.disabled = false;
  }
}

export function handleRoomCookiesUpdated(payload) {
  if (!payload || payload.roomId !== state.currentRoomId) return;
  updateCookiePoolBadge(payload.totalCount, payload.validCount);
  if (elements.cookiePoolModal && !elements.cookiePoolModal.classList.contains('hidden')) {
    loadRoomCookiePool();
  }
}

export function setupCookiePoolListeners() {
  elements.openCookiePoolBtn?.addEventListener('click', () => {
    if (!state.currentRoomId) return;
    clearPendingPreview();
    elements.cookiePoolModal?.classList.remove('hidden');
    loadRoomCookiePool();
  });

  const closeModal = () => {
    clearPendingPreview();
    elements.cookiePoolModal?.classList.add('hidden');
  };
  elements.closeCookiePoolModalBtn?.addEventListener('click', closeModal);
  elements.cookiePoolModal?.addEventListener('click', (e) => {
    if (e.target === elements.cookiePoolModal) closeModal();
  });

  elements.verifyRoomCookieBtn?.addEventListener('click', verifyCookieInput);
}
