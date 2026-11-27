/**
 * 网易云音乐全网搜索与添加模块
 */

import { state, elements } from './state.js';
import { formatTime, escapeHtml, showToast } from './utils.js';
import { unlockAudio } from './audioPlayer.js';

export async function performSearch() {
  const keywords = elements.searchInput.value.trim();
  if (!keywords) return showToast('请输入搜索关键词', 'error');

  const container = elements.searchResultsContainer;
  container.innerHTML = `
    <div class="empty-state">
      <span class="empty-icon">⏳</span>
      <p>正在向网易云音乐检索「${escapeHtml(keywords)}」...</p>
    </div>
  `;

  try {
    const res = await fetch(`/api/search?keywords=${encodeURIComponent(keywords)}&limit=25`);
    const data = await res.json();

    if (!data.success) throw new Error(data.message || '音乐服务请求失败');
    if (!data.songs || data.songs.length === 0) {
      container.innerHTML = `
        <div class="empty-state">
          <span class="empty-icon">🧐</span>
          <p>未找到与「${escapeHtml(keywords)}」相关的歌曲，换个词试试吧</p>
        </div>
      `;
      return;
    }

    renderSearchResults(data.songs);
  } catch (err) {
    container.innerHTML = `
      <div class="empty-state">
        <span class="empty-icon">❌</span>
        <p>搜索服务异常，请稍后再试: ${escapeHtml(err.message)}</p>
      </div>
    `;
  }
}

export function renderSearchResults(songs) {
  const container = elements.searchResultsContainer;
  container.innerHTML = '';

  songs.forEach(song => {
    const item = document.createElement('div');
    item.className = 'search-result-item';

    item.innerHTML = `
      <img class="playlist-item-cover" src="${escapeHtml(song.cover) || 'https://images.unsplash.com/photo-1511671782779-c97d3d27a1d4?w=100&auto=format&fit=crop'}" alt="cover">
      <div class="playlist-item-info">
        <div class="playlist-item-name">
          ${escapeHtml(song.name)}
          ${song.fee === 1 ? '<span class="fee-badge">VIP</span>' : ''}
        </div>
        <div class="playlist-item-artist">${escapeHtml(song.artists)} · 《${escapeHtml(song.album)}》</div>
      </div>
      <div class="playlist-item-meta">${song.duration ? formatTime(song.duration) : '—'}</div>
      <button class="btn btn-secondary btn-sm add-song-btn">➕ 添加</button>
    `;

    const addBtn = item.querySelector('.add-song-btn');
    addBtn.addEventListener('click', () => {
      unlockAudio();
      addBtn.disabled = true;
      addBtn.textContent = '解析音质中...';

      state.socket.emit('add_to_playlist', {
        roomId: state.currentRoomId,
        song
      }, (resp) => {
        if (resp && resp.success) {
          addBtn.textContent = '已添加 ✓';
          addBtn.classList.replace('btn-secondary', 'btn-primary');
          showToast(`已将《${song.name}》加入房间歌单`, 'success');
        } else {
          addBtn.disabled = false;
          addBtn.textContent = '➕ 添加';
          showToast(`添加失败: ${resp ? resp.message : '未知错误'}`, 'error');
        }
      });
    });

    container.appendChild(item);
  });
}

export function setupSearchListeners() {
  elements.searchBtn.addEventListener('click', performSearch);
  elements.searchInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') performSearch();
  });

  document.querySelectorAll('.tag-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      elements.searchInput.value = btn.dataset.query;
      performSearch();
    });
  });
}
