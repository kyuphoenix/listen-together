/**
 * 歌单列表与排序管理模块
 */

import { state, elements } from './state.js';
import { formatTime, escapeHtml, showToast } from './utils.js';
import { unlockAudio } from './audioPlayer.js';

export function renderPlaylist(playlist, currentIndex, canControl) {
  const container = elements.playlistContainer;
  container.innerHTML = '';

  if (!playlist || playlist.length === 0) {
    container.innerHTML = `
      <div class="empty-state">
        <span class="empty-icon">🎵</span>
        <p>歌单还是空的</p>
        <button class="btn btn-secondary btn-sm" id="emptySearchPromptBtn">立即搜索添加歌曲</button>
      </div>
    `;
    document.getElementById('emptySearchPromptBtn')?.addEventListener('click', () => {
      elements.tabSearchBtn.click();
      elements.searchInput.focus();
    });
    return;
  }

  let draggedItemIndex = null;

  playlist.forEach((song, idx) => {
    const isPlaying = idx === currentIndex;
    const item = document.createElement('div');
    item.className = `playlist-item ${isPlaying ? 'active' : ''}`;
    item.draggable = canControl;
    item.dataset.index = idx;
    item.dataset.uid = song.uid;

    const reorderControlsHtml = canControl ? `
      <div class="reorder-controls">
        <button class="order-btn move-up" title="上移" ${idx === 0 ? 'disabled style="opacity:0.2;"' : ''}>▲</button>
        <button class="order-btn move-down" title="下移" ${idx === playlist.length - 1 ? 'disabled style="opacity:0.2;"' : ''}>▼</button>
      </div>
    ` : '';

    const isMySong = Boolean(
      (song.addedByUserId && state.userId && song.addedByUserId === state.userId) ||
      (song.addedBy && state.username && song.addedBy === state.username)
    );

    let actionsHtml = '';
    if (canControl) {
      actionsHtml = `
        <div class="playlist-item-actions">
          ${!isPlaying ? `<button class="action-icon-btn play-this-btn" title="播放此歌曲">▶</button>` : ''}
          <button class="action-icon-btn remove-btn" title="移出歌单">✕</button>
        </div>
      `;
    } else if (isMySong) {
      actionsHtml = `
        <div class="playlist-item-actions">
          <button class="action-icon-btn remove-btn" title="移出我添加的歌曲（无需投票）">✕</button>
        </div>
      `;
    } else {
      actionsHtml = `
        <div class="playlist-item-actions">
          <button class="action-icon-btn remove-btn vote-remove-btn" title="发起投票移出此歌曲">✕</button>
        </div>
      `;
    }

    item.innerHTML = `
      ${reorderControlsHtml}
      <div class="playlist-item-index">${idx + 1}</div>
      <img class="playlist-item-cover" src="${escapeHtml(song.cover) || 'https://images.unsplash.com/photo-1511671782779-c97d3d27a1d4?w=100&auto=format&fit=crop'}" alt="cover" onerror="this.onerror=null;this.src='https://images.unsplash.com/photo-1511671782779-c97d3d27a1d4?w=100&auto=format&fit=crop';">
      <div class="playlist-item-info">
        <div class="playlist-item-name">
          ${escapeHtml(song.name)}
          ${isPlaying ? '<span class="playing-tag">正在播放</span>' : ''}
        </div>
        <div class="playlist-item-artist">${escapeHtml(song.artists)} · ${formatTime(song.duration)}</div>
      </div>
      ${actionsHtml}
    `;

    item.querySelector('.remove-btn')?.addEventListener('click', (e) => {
      e.stopPropagation();
      if (canControl || isMySong) {
        state.socket.emit('remove_song', {
          roomId: state.currentRoomId,
          songUid: song.uid
        });
      } else {
        if (confirm(`是否发起全员投票移出歌曲《${song.name}》？\n投票通过率达标后将自动从歌单移出。`)) {
          state.socket.emit('initiate_vote', {
            roomId: state.currentRoomId,
            type: 'remove_song',
            songUid: song.uid
          });
        }
      }
    });

    if (canControl) {
      item.querySelector('.play-this-btn')?.addEventListener('click', (e) => {
        e.stopPropagation();
        unlockAudio();
        state.socket.emit('play_song_at', {
          roomId: state.currentRoomId,
          index: idx
        });
      });

      item.querySelector('.move-up')?.addEventListener('click', (e) => {
        e.stopPropagation();
        if (idx > 0) reorderPlaylist(idx, idx - 1);
      });

      item.querySelector('.move-down')?.addEventListener('click', (e) => {
        e.stopPropagation();
        if (idx < playlist.length - 1) reorderPlaylist(idx, idx + 1);
      });

      // HTML5 Drag and Drop 排序
      item.addEventListener('dragstart', (e) => {
        draggedItemIndex = idx;
        item.classList.add('dragging');
        e.dataTransfer.effectAllowed = 'move';
      });

      item.addEventListener('dragover', (e) => {
        e.preventDefault();
        item.classList.add('drag-over');
      });

      item.addEventListener('dragleave', () => {
        item.classList.remove('drag-over');
      });

      item.addEventListener('drop', (e) => {
        e.preventDefault();
        item.classList.remove('drag-over');
        if (draggedItemIndex !== null && draggedItemIndex !== idx) {
          reorderPlaylist(draggedItemIndex, idx);
        }
      });

      item.addEventListener('dragend', () => {
        item.classList.remove('dragging');
        document.querySelectorAll('.playlist-item').forEach(el => el.classList.remove('drag-over'));
        draggedItemIndex = null;
      });
    }

    container.appendChild(item);
  });
}

export function reorderPlaylist(fromIndex, toIndex) {
  if (!state.currentRoomId) return;
  state.socket.emit('reorder_playlist', {
    roomId: state.currentRoomId,
    fromIndex,
    toIndex
  });
}
