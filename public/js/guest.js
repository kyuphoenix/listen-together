import { state, elements } from './state.js';

// One pending action (including an invitation); cancel never submits it.
let afterNaming = null;

export function generateRandomHandle() {
  const chars = '0123456789ABCDEF';
  let code = '';
  for (let i = 0; i < 4; i++) {
    code += chars[Math.floor(Math.random() * chars.length)];
  }
  return `听友_${code}`;
}

export function applyGuest({ username, userId }) {
  if (userId && typeof userId === 'string') state.userId = userId;
  if (typeof username !== 'string') return;
  const firstName = !state.username && Boolean(username);
  state.username = username;
  elements.headerUsername.textContent = username || '听友...';
  if (firstName && elements.nicknameDialog.open) elements.nicknameDialog.close();
  if (username && afterNaming) {
    const resume = afterNaming;
    afterNaming = null;
    resume();
  }
}

export async function initializeGuest() {
  async function bootstrap() {
    const res = await fetch('/api/guest', { cache: 'no-store' });
    const data = await res.json();
    if (!res.ok || typeof data.username !== 'string') throw new Error('访客会话初始化失败，请刷新重试');
    if (!data.username) {
      data.username = generateRandomHandle();
      fetch('/api/guest', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: data.username })
      }).catch(() => {});
    }
    applyGuest(data);
  }
  // Serialize cookie creation across tabs when the browser supports Web Locks.
  return navigator.locks ? navigator.locks.request('listen-guest-bootstrap', bootstrap) : bootstrap();
}

export function editNickname() {
  if (elements.nicknameDialog.open) return;
  elements.guestNickname.value = state.username;
  elements.nicknameError.textContent = '';
  elements.nicknameDialog.showModal();
  elements.guestNickname.focus();
}

export function requireNickname(action) {
  if (!state.username) {
    state.username = generateRandomHandle();
    applyGuest({ username: state.username });
  }
  if (typeof action === 'function') action();
}

export function setupGuestListeners() {
  elements.userProfileArea.addEventListener('click', editNickname);
  elements.cancelNicknameBtn.addEventListener('click', () => {
    afterNaming = null;
    elements.nicknameDialog.close();
  });
  elements.nicknameDialog.addEventListener('cancel', () => { afterNaming = null; });
  elements.nicknameForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (elements.saveNicknameBtn.disabled) return;
    const username = elements.guestNickname.value.trim();
    if (!username || [...username].length > 12) {
      elements.nicknameError.textContent = '请输入 1–12 个字符的昵称';
      elements.guestNickname.focus();
      return;
    }
    elements.saveNicknameBtn.disabled = true;
    try {
      const res = await fetch('/api/guest', {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username })
      });
      const data = await res.json();
      if (!res.ok || !data.username) throw new Error(data.message || '昵称保存失败，请重试');
      applyGuest(data);
      elements.nicknameDialog.close();
    } catch (error) {
      elements.nicknameError.textContent = error.message;
    } finally {
      elements.saveNicknameBtn.disabled = false;
    }
  });
}
