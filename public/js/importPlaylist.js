/**
 * 歌单 / 专辑导入：后端解析链接与曲目，前端勾选后批量入队。
 * 上游来源与凭据不会出现在浏览器；这里只提交歌单 ID 或网易云官方链接。
 */
import { state, elements } from './state.js';
import { escapeHtml, formatTime, showToast } from './utils.js';
import { unlockAudio } from './audioPlayer.js';

const modes = {
  playlist: {
    title: '导入歌单',
    desc: '粘贴网易云网页版歌单链接或直接输入歌单 ID，解析后可选择部分或全部歌曲添加到当前歌单。',
    placeholder: '如 24381616 或 https://music.163.com/playlist?id=24381616'
  },
  album: {
    title: '导入专辑',
    desc: '粘贴网易云网页版专辑链接或直接输入专辑 ID，解析后可选择部分或全部歌曲添加到当前歌单。',
    placeholder: '如 32311 或 https://music.163.com/album?id=32311'
  },
  song: {
    title: '按歌曲 ID 添加',
    desc: '输入网易云歌曲 ID 或链接，先核对解析出的歌曲信息，确认后再添加到当前歌单。',
    placeholder: '如 186016 或 https://music.163.com/song?id=186016'
  }
};

let currentKind = 'playlist';
let previewTracks = [];
let selectedIndexes = new Set();
let parsing = false;

function setError(message = '') {
  elements.importError.textContent = message;
}

function setParsing(busy) {
  parsing = busy;
  elements.importParseBtn.disabled = busy;
  elements.importParseBtn.textContent = busy ? '解析中...' : '解析';
}

function resetPreview() {
  previewTracks = [];
  selectedIndexes = new Set();
  elements.importPreview.classList.add('hidden');
  elements.importTracks.innerHTML = '';
  elements.importCover.removeAttribute('src');
  elements.importCover.style.visibility = 'hidden';
  elements.importSelectRow.classList.remove('hidden');
  elements.importSelectAll.checked = false;
  elements.importSelectAll.indeterminate = false;
  elements.importAddBtn.disabled = true;
  elements.importAddBtn.textContent = '添加所选';
  updateSelectionLabel();
}

function updateSelectionLabel() {
  const count = selectedIndexes.size;
  const isSingle = currentKind === 'song';
  elements.importSelectedCount.textContent = count ? `已选 ${count} / ${previewTracks.length} 首` : `已选 0 / ${previewTracks.length} 首`;
  elements.importAddBtn.disabled = count === 0;
  elements.importAddBtn.textContent = isSingle ? '确认添加' : (count ? `添加所选 (${count})` : '添加所选');
  elements.importSelectAll.checked = count > 0 && count === previewTracks.length;
  elements.importSelectAll.indeterminate = count > 0 && count < previewTracks.length;
}

function modeLabel(kind) {
  return kind === 'album' ? '专辑' : kind === 'song' ? '单曲' : '歌单';
}

function renderPreview(data) {
  previewTracks = Array.isArray(data.tracks) ? data.tracks : [];
  selectedIndexes = new Set();
  // 链接类型可能覆盖按钮选项（粘贴专辑链接但点了「导入歌单」）。
  currentKind = data.kind === 'album' || data.kind === 'song' ? data.kind : 'playlist';
  elements.importDialogTitle.textContent = modes[currentKind].title;
  if (previewTracks.length === 0) {
    setError(`该${modeLabel(data.kind)}没有可导入的歌曲`);
    return;
  }

  if (data.cover) {
    elements.importCover.src = data.cover;
    elements.importCover.style.visibility = 'visible';
  } else {
    elements.importCover.removeAttribute('src');
    elements.importCover.style.visibility = 'hidden';
  }
  elements.importName.textContent = data.name || '未命名';
  const owner = currentKind === 'album' ? data.artist : currentKind === 'song' ? previewTracks[0].artists : data.creator;
  const meta = currentKind === 'song'
    ? ['网易云单曲', owner ? `歌手：${owner}` : '', previewTracks[0].duration ? `时长 ${formatTime(previewTracks[0].duration)}` : '']
    : [`网易云${modeLabel(currentKind)}`, owner ? `${currentKind === 'album' ? '歌手' : '创建者'}：${owner}` : '', `共 ${previewTracks.length} 首`];
  elements.importMeta.textContent = meta.filter(Boolean).join(' · ');
  // 单曲解析结果直接勾选，用户核对信息后一键确认。
  const single = currentKind === 'song';
  elements.importSelectRow.classList.toggle('hidden', single);
  if (single) selectedIndexes.add(0);

  const fragment = document.createDocumentFragment();
  previewTracks.forEach((track, index) => {
    const row = document.createElement('label');
    row.className = 'import-track';
    row.dataset.index = String(index);
    row.innerHTML = `
      <input type="checkbox" data-index="${index}"${single ? ' checked' : ''}>
      <span class="import-track-index">${index + 1}</span>
      <span class="import-track-info">
        <span class="import-track-name">${escapeHtml(track.name) || '未知歌曲'}</span>
        <span class="import-track-artist">${escapeHtml(track.artists) || '未知歌手'}${track.album ? ` · 《${escapeHtml(track.album)}》` : ''}</span>
      </span>
      <span class="import-track-meta">${track.duration ? formatTime(track.duration) : '—'}</span>
    `;
    fragment.appendChild(row);
  });
  elements.importTracks.innerHTML = '';
  elements.importTracks.appendChild(fragment);
  if (single) elements.importTracks.querySelector('.import-track')?.classList.add('checked');
  elements.importPreview.classList.remove('hidden');
  updateSelectionLabel();
}

function toggleAll(checked) {
  if (currentKind === 'song') return;
  selectedIndexes = checked ? new Set(previewTracks.map((_, index) => index)) : new Set();
  elements.importTracks.querySelectorAll('input[type="checkbox"]').forEach(box => { box.checked = checked; });
  elements.importTracks.querySelectorAll('.import-track').forEach(row => row.classList.toggle('checked', checked));
  updateSelectionLabel();
}

async function parseImport() {
  if (parsing) return;
  const input = elements.importInput.value.trim();
  if (!input) return setError(`请输入${modeLabel(currentKind)}的 ID 或链接`);
  setError('');
  resetPreview();
  setParsing(true);
  try {
    const params = new URLSearchParams({ kind: currentKind, input });
    const response = await fetch(`/api/import/preview?${params}`);
    const data = await response.json().catch(() => ({}));
    if (!data.success) return setError(data.message || '解析失败，请稍后重试');
    renderPreview(data);
  } catch {
    setError('无法连接服务器，请检查网络后重试');
  } finally {
    setParsing(false);
  }
}

function openImportDialog(kind) {
  if (!state.currentRoomId) return showToast('请先进入房间再添加歌曲', 'error');
  currentKind = ['album', 'song'].includes(kind) ? kind : 'playlist';
  const mode = modes[currentKind];
  elements.importDialogTitle.textContent = mode.title;
  elements.importDialogDesc.textContent = mode.desc;
  elements.importInput.placeholder = mode.placeholder;
  elements.importInput.value = '';
  setError('');
  resetPreview();
  elements.importDialog.showModal();
  elements.importInput.focus();
}

// 单曲走既有的 add_to_playlist：立即解析直链，解析失败时当场提示。
function addSingleSong(song) {
  elements.importAddBtn.disabled = true;
  elements.importAddBtn.textContent = '解析音质中...';
  state.socket.emit('add_to_playlist', { roomId: state.currentRoomId, song }, (response) => {
    elements.importAddBtn.textContent = '确认添加';
    if (!response || !response.success) {
      elements.importAddBtn.disabled = false;
      return setError((response && response.message) || '添加失败，请稍后重试');
    }
    elements.importDialog.close();
    showToast(`已将《${song.name}》加入歌单`, 'success');
  });
}

function addSelected() {
  if (!state.socket || !state.currentRoomId) return showToast('尚未连接房间，请稍后重试', 'error');
  const songs = [...selectedIndexes].sort((a, b) => a - b).map(index => {
    const track = previewTracks[index];
    return { id: track.id, name: track.name, artists: track.artists, album: track.album, cover: track.cover, duration: track.duration };
  });
  if (songs.length === 0) return setError('请先选择要添加的歌曲');

  unlockAudio();
  if (currentKind === 'song') return addSingleSong(songs[0]);
  elements.importAddBtn.disabled = true;
  elements.importAddBtn.textContent = '添加中...';
  state.socket.emit('add_songs_to_playlist', { roomId: state.currentRoomId, songs }, (response) => {
    elements.importAddBtn.textContent = `添加所选 (${songs.length})`;
    if (!response || !response.success) {
      elements.importAddBtn.disabled = false;
      return setError((response && response.message) || '导入失败，请稍后重试');
    }
    elements.importDialog.close();
    const note = response.skipped > 0 ? `，${response.skipped} 首超出歌单上限未添加` : '';
    showToast(`已添加 ${response.added} 首歌曲${note}`, 'success');
  });
}

export function importByKindAndId(kind, id) {
  openImportDialog(kind);
  elements.importInput.value = String(id);
  parseImport();
}

export function setupImportListeners() {
  elements.importPlaylistBtn?.addEventListener('click', () => openImportDialog('playlist'));
  elements.importAlbumBtn?.addEventListener('click', () => openImportDialog('album'));
  elements.importSongBtn?.addEventListener('click', () => openImportDialog('song'));
  elements.importParseBtn?.addEventListener('click', parseImport);
  elements.importInput?.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      parseImport();
    }
  });
  elements.importCancelBtn?.addEventListener('click', () => elements.importDialog.close());
  elements.importCloseBtn?.addEventListener('click', () => elements.importDialog.close());
  elements.importDialog?.addEventListener('close', resetPreview);
  elements.importSelectAll?.addEventListener('change', () => toggleAll(elements.importSelectAll.checked));
  elements.importTracks?.addEventListener('change', (event) => {
    const box = event.target;
    if (!box.matches('input[type="checkbox"]')) return;
    const index = Number(box.dataset.index);
    if (!Number.isInteger(index)) return;
    if (box.checked) selectedIndexes.add(index); else selectedIndexes.delete(index);
    box.closest('.import-track')?.classList.toggle('checked', box.checked);
    updateSelectionLabel();
  });
  elements.importAddBtn?.addEventListener('click', addSelected);
}
