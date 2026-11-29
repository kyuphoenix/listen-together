/**
 * 网易云音乐全网搜索与添加模块（支持单曲、专辑、歌手搜索）
 */

import { state, elements } from './state.js';
import { formatTime, escapeHtml, showToast } from './utils.js';
import { unlockAudio } from './audioPlayer.js';
import { importByKindAndId } from './importPlaylist.js';

let currentType = 'song';
let lastArtistResults = null;

const placeholders = {
  song: '搜索单曲 (如: 晴天、海阔天空)...',
  album: '搜索专辑 (如: 范特西、Parousia)...',
  artist: '搜索歌手 (如: 周杰伦、陈奕迅)...'
};

export async function performSearch() {
  const keywords = elements.searchInput.value.trim();
  if (!keywords) return showToast('请输入搜索关键词', 'error');

  const container = elements.searchResultsContainer;
  const typeLabel = currentType === 'album' ? '专辑' : (currentType === 'artist' ? '歌手' : '单曲');
  container.innerHTML = `
    <div class="empty-state">
      <span class="empty-icon">⏳</span>
      <p>正在检索${typeLabel}「${escapeHtml(keywords)}」...</p>
    </div>
  `;

  try {
    const res = await fetch(`/api/search?keywords=${encodeURIComponent(keywords)}&limit=25&type=${currentType}`);
    const data = await res.json();

    if (!data.success) throw new Error(data.message || '音乐服务请求失败');

    if (currentType === 'album') {
      if (!data.albums || data.albums.length === 0) {
        container.innerHTML = `
          <div class="empty-state">
            <span class="empty-icon">🧐</span>
            <p>未找到与「${escapeHtml(keywords)}」相关的专辑，换个词试试吧</p>
          </div>
        `;
        return;
      }
      renderAlbumResults(data.albums);
    } else if (currentType === 'artist') {
      if (!data.artists || data.artists.length === 0) {
        container.innerHTML = `
          <div class="empty-state">
            <span class="empty-icon">🧐</span>
            <p>未找到与「${escapeHtml(keywords)}」相关的歌手，换个词试试吧</p>
          </div>
        `;
        return;
      }
      lastArtistResults = data.artists;
      renderArtistResults(data.artists);
    } else {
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
    }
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
  renderSongsInto(songs, container);
}

export function renderAlbumResults(albums) {
  const container = elements.searchResultsContainer;
  container.innerHTML = '';

  albums.forEach(album => {
    const item = document.createElement('div');
    item.className = 'search-result-item';

    item.innerHTML = `
      <img class="playlist-item-cover" src="${escapeHtml(album.cover) || 'https://images.unsplash.com/photo-1511671782779-c97d3d27a1d4?w=100&auto=format&fit=crop'}" alt="cover" onerror="this.onerror=null;this.src='https://images.unsplash.com/photo-1511671782779-c97d3d27a1d4?w=100&auto=format&fit=crop';">
      <div class="playlist-item-info">
        <div class="playlist-item-name">${escapeHtml(album.name)}</div>
        <div class="playlist-item-artist">${escapeHtml(album.artist)} · 共 ${album.size || 0} 首${album.publishTime ? ` · ${album.publishTime}` : ''}</div>
      </div>
      <button class="btn btn-secondary btn-sm import-album-btn">📀 导入专辑</button>
    `;

    item.querySelector('.import-album-btn').addEventListener('click', () => {
      importByKindAndId('album', album.id);
    });

    container.appendChild(item);
  });
}

export function renderArtistResults(artists) {
  const container = elements.searchResultsContainer;
  container.innerHTML = '';

  artists.forEach(artist => {
    const item = document.createElement('div');
    item.className = 'search-result-item';

    const aliasStr = artist.alias ? `<span class="artist-alias">(${escapeHtml(artist.alias)})</span>` : '';
    item.innerHTML = `
      <img class="playlist-item-cover artist-avatar" src="${escapeHtml(artist.avatar) || 'https://images.unsplash.com/photo-1511671782779-c97d3d27a1d4?w=100&auto=format&fit=crop'}" alt="avatar" onerror="this.onerror=null;this.src='https://images.unsplash.com/photo-1511671782779-c97d3d27a1d4?w=100&auto=format&fit=crop';">
      <div class="playlist-item-info">
        <div class="playlist-item-name">${escapeHtml(artist.name)}${aliasStr}</div>
        <div class="playlist-item-artist">单曲: ${artist.musicSize || 0} 首 · 专辑: ${artist.albumSize || 0} 张</div>
      </div>
      <button class="btn btn-secondary btn-sm artist-top-btn">🎵 热门单曲</button>
    `;

    item.querySelector('.artist-top-btn').addEventListener('click', () => {
      loadArtistTopSongs(artist);
    });

    container.appendChild(item);
  });
}

async function loadArtistTopSongs(artist) {
  const container = elements.searchResultsContainer;
  container.innerHTML = `
    <div class="empty-state">
      <span class="empty-icon">⏳</span>
      <p>正在获取「${escapeHtml(artist.name)}」的热门歌曲...</p>
    </div>
  `;

  try {
    const res = await fetch(`/api/artist/top-songs?id=${artist.id}`);
    const data = await res.json();
    if (!data.success) throw new Error(data.message || '获取热门歌曲失败');
    if (!data.songs || data.songs.length === 0) {
      container.innerHTML = `
        <div class="search-nav-header">
          <button class="btn btn-secondary btn-sm" id="backToArtistsBtn">⬅ 返回歌手列表</button>
          <span><strong>${escapeHtml(artist.name)}</strong> 暂无热门歌曲</span>
        </div>
      `;
      document.getElementById('backToArtistsBtn')?.addEventListener('click', () => {
        if (lastArtistResults) renderArtistResults(lastArtistResults);
      });
      return;
    }

    container.innerHTML = `
      <div class="search-nav-header">
        <button class="btn btn-secondary btn-sm" id="backToArtistsBtn">⬅ 返回歌手列表</button>
        <span><strong>${escapeHtml(artist.name)}</strong> 的热门单曲 (共 ${data.songs.length} 首)</span>
      </div>
      <div class="artist-songs-container"></div>
    `;

    document.getElementById('backToArtistsBtn')?.addEventListener('click', () => {
      if (lastArtistResults) renderArtistResults(lastArtistResults);
    });

    const listContainer = container.querySelector('.artist-songs-container');
    renderSongsInto(data.songs, listContainer);
  } catch (err) {
    container.innerHTML = `
      <div class="empty-state">
        <span class="empty-icon">❌</span>
        <p>获取热门歌曲失败: ${escapeHtml(err.message)}</p>
        <button class="btn btn-secondary btn-sm" id="backToArtistsBtn" style="margin-top:10px;">⬅ 返回歌手列表</button>
      </div>
    `;
    document.getElementById('backToArtistsBtn')?.addEventListener('click', () => {
      if (lastArtistResults) renderArtistResults(lastArtistResults);
    });
  }
}

function renderSongsInto(songs, targetContainer) {
  songs.forEach(song => {
    const item = document.createElement('div');
    item.className = 'search-result-item';

    item.innerHTML = `
      <img class="playlist-item-cover" src="${escapeHtml(song.cover) || 'https://images.unsplash.com/photo-1511671782779-c97d3d27a1d4?w=100&auto=format&fit=crop'}" alt="cover" onerror="this.onerror=null;this.src='https://images.unsplash.com/photo-1511671782779-c97d3d27a1d4?w=100&auto=format&fit=crop';">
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

    targetContainer.appendChild(item);
  });
}

export async function updateSearchCapabilities() {
  try {
    const res = await fetch('/api/search/capabilities');
    const data = await res.json();
    if (data.success) {
      const isChksz = data.searchProvider === 'chksz';
      const albumBtn = document.querySelector('.search-type-btn[data-type="album"]');
      const artistBtn = document.querySelector('.search-type-btn[data-type="artist"]');
      const selector = document.querySelector('.search-type-selector');
      if (albumBtn) albumBtn.style.display = isChksz ? 'none' : '';
      if (artistBtn) artistBtn.style.display = isChksz ? 'none' : '';
      if (selector) selector.style.display = isChksz ? 'none' : 'flex';
      if (isChksz && (currentType === 'album' || currentType === 'artist')) {
        currentType = 'song';
        document.querySelectorAll('.search-type-btn').forEach(b => b.classList.toggle('active', b.dataset.type === 'song'));
        elements.searchInput.placeholder = placeholders.song;
      }
    }
  } catch (e) {
    // ignore
  }
}

export function setupSearchListeners() {
  updateSearchCapabilities();
  elements.searchBtn.addEventListener('click', performSearch);
  elements.searchInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') performSearch();
  });

  document.querySelectorAll('.search-type-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const type = btn.dataset.type;
      if (type === currentType) return;
      currentType = type;
      document.querySelectorAll('.search-type-btn').forEach(b => b.classList.toggle('active', b === btn));
      elements.searchInput.placeholder = placeholders[currentType] || placeholders.song;
      if (elements.searchInput.value.trim()) {
        performSearch();
      }
    });
  });
}
