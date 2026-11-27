import { elements, state } from './state.js';
import { requireNickname } from './guest.js';
import { copyText, showToast } from './utils.js';

// Private replies only. Never put these in room snapshots, history, URLs or storage.
const codes = new Map();

function showCode(roomId) {
  if (!codes.has(roomId)) return;
  elements.recoveryRoomLabel.textContent = roomId;
  elements.privateRecoveryCode.value = codes.get(roomId);
  if (!elements.recoveryDialog.open) elements.recoveryDialog.showModal();
}

export function receiveRecoveryCode(roomId, recoveryCode) {
  if (!roomId || !recoveryCode) return;
  codes.set(roomId, recoveryCode);
  showCode(roomId);
}

export function forgetRecoveryCode(roomId) {
  codes.delete(roomId);
  if (elements.recoveryRoomLabel.textContent === roomId) elements.recoveryDialog.close();
}

export function updateRecoveryButton() {
  elements.showRecoveryBtn.classList.toggle('hidden', state.myRole !== 'owner' || !codes.has(state.currentRoomId));
}

export function setupRecoveryListeners() {
  elements.recoverRoomBtn.addEventListener('click', () => {
    const roomId = elements.joinRoomId.value.trim().toUpperCase();
    const recoveryCode = elements.recoverCode.value.trim();
    if (!roomId || !recoveryCode) return showToast('请输入房间号和房主恢复码', 'error');
    requireNickname(() => {
      elements.recoverCode.value = '';
      state.socket.emit('recover_room', { roomId, recoveryCode });
    });
  });
  elements.showRecoveryBtn.addEventListener('click', () => showCode(state.currentRoomId));
  elements.closeRecoveryBtn.addEventListener('click', () => elements.recoveryDialog.close());
  elements.recoveryDialog.addEventListener('close', () => { elements.privateRecoveryCode.value = ''; });
  elements.copyRecoveryBtn.addEventListener('click', () => copyText(elements.privateRecoveryCode.value, '恢复码'));
}
