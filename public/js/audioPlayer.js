/**
 * 音频播放与同步控制模块
 */

import { state, elements } from './state.js';
import { formatTime, showToast } from './utils.js';

export function setupAudioPlayer() {
  const audio = elements.audioPlayer;
  audio.volume = parseFloat(elements.volumeSlider.value);

  // 播放进度更新
  audio.addEventListener('timeupdate', () => {
    if (!state.isSeekingLocally && state.roomState && state.roomState.currentSong) {
      updateProgressBar(audio.currentTime, state.roomState.currentSong.duration);
    }
  });

  // 音频元数据加载完成后应用预设同步时间
  const onMetadataLoaded = () => {
    if (state.pendingSeekTime > 0) {
      console.log(`[Audio] Loaded metadata, applying pending seek to ${state.pendingSeekTime}s`);
      try {
        audio.currentTime = state.pendingSeekTime;
      } catch (e) {
        console.warn('Set currentTime on loadedmetadata error:', e);
      }
      state.pendingSeekTime = 0;
    }
  };
  audio.addEventListener('loadedmetadata', onMetadataLoaded);
  audio.addEventListener('canplay', onMetadataLoaded);

  // 直链防盗链/跨域降级容灾：自动回退至后端 Partial Content 代理流
  audio.addEventListener('error', (e) => {
    console.warn('[Audio] Playback error encountered on src:', audio.src, audio.error);
    const currentSong = state.roomState?.currentSong;
    if (currentSong && !state.usingStreamProxy) {
      console.log('[Audio] Switching to backend proxy stream for song:', currentSong.name);
      state.usingStreamProxy = true;
      const proxyUrl = currentSong.streamUrl || `/api/stream?id=${currentSong.id}`;
      audio.src = proxyUrl;
      audio.load();
      if (state.roomState.isPlaying) {
        audio.play().catch(() => elements.autoplayBanner.classList.remove('hidden'));
      }
      showToast('直链访问受阻，已无缝切换至高可用代理通道', 'info');
    } else if (currentSong && state.usingStreamProxy) {
      showToast(`《${currentSong.name}》因版权或资源原因无法播放，建议切歌`, 'error');
    }
  });

  // 进度条拖动与点击（鉴权：仅房主与管理员可拖拽进度条）
  elements.progressBarBg.addEventListener('click', (e) => {
    if (!state.roomState || !state.roomState.currentSong) return;

    if (state.myRole !== 'owner' && state.myRole !== 'admin') {
      return showToast('权限不足：仅房主和管理员可以调整播放进度', 'info');
    }

    const rect = elements.progressBarBg.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const targetSeconds = Math.round(ratio * (state.roomState.currentSong.duration || 0));

    state.isSeekingLocally = true;
    state.lastSeekTimestamp = Date.now();
    elements.audioPlayer.currentTime = targetSeconds;

    state.socket.emit('seek_playback', {
      roomId: state.currentRoomId,
      seconds: targetSeconds,
      username: state.username
    });

    setTimeout(() => {
      state.isSeekingLocally = false;
    }, 600);
  });

  // 音量滑动调节
  elements.volumeSlider.addEventListener('input', (e) => {
    const val = parseFloat(e.target.value);
    elements.audioPlayer.volume = val;
  });

  // 自动播放横幅开启声音按钮
  elements.enableAudioBtn.addEventListener('click', () => {
    unlockAudio();
    if (state.roomState && state.roomState.isPlaying) {
      elements.audioPlayer.play().then(() => {
        elements.autoplayBanner.classList.add('hidden');
      }).catch(err => console.warn('User gesture play failed:', err));
    }
  });
}

export function unlockAudio() {
  if (!state.audioUnlocked) {
    state.audioUnlocked = true;
    const audio = elements.audioPlayer;
    if (audio.src && state.roomState && state.roomState.isPlaying && audio.paused) {
      audio.play().then(() => {
        elements.autoplayBanner.classList.add('hidden');
      }).catch(() => {});
    }
  }
}

export function updateProgressBar(currentSec, totalSec) {
  const cur = Math.max(0, Math.floor(currentSec || 0));
  const tot = Math.max(0, Math.floor(totalSec || 0));
  elements.currentTimeLabel.textContent = formatTime(cur);
  elements.totalTimeLabel.textContent = formatTime(tot);

  const percent = tot > 0 ? Math.min(100, (cur / tot) * 100) : 0;
  elements.progressBarFill.style.width = `${percent}%`;
  elements.progressBarThumb.style.left = `${percent}%`;
}

export function updateVinylAnimation(isPlaying) {
  if (isPlaying) {
    elements.vinylDisc.classList.add('playing');
  } else {
    elements.vinylDisc.classList.remove('playing');
  }
}

export function handlePlaybackSync({ songUid, songId, currentSeconds, duration, isPlaying }) {
  if (!state.roomState) return;

  state.roomState.currentSeconds = currentSeconds;
  state.roomState.isPlaying = isPlaying;

  const audio = elements.audioPlayer;
  const currentSong = state.roomState.currentSong;

  if (currentSong && currentSong.uid === songUid) {
    const isReady = audio.readyState >= 2;
    const isNotSeeking = !audio.seeking && !state.isSeekingLocally;
    const seekCooldown = Date.now() - state.lastSeekTimestamp > 3000;

    if (isReady && isNotSeeking && seekCooldown) {
      const localTime = audio.currentTime;
      const drift = Math.abs(localTime - currentSeconds);

      // 允许 2.5 秒内的网络抖动与自然播放时钟误差，超出则平滑校准
      if (drift > 2.5) {
        console.log(`[Audio] Correcting drift: local=${localTime.toFixed(2)}s, server=${currentSeconds}s, drift=${drift.toFixed(2)}s`);
        audio.currentTime = currentSeconds;
      }
    }

    // 播放/暂停状态同步
    if (isPlaying && audio.paused && state.audioUnlocked) {
      audio.play().catch(err => {
        console.warn('[Audio] Autoplay blocked:', err);
        elements.autoplayBanner.classList.remove('hidden');
      });
    } else if (!isPlaying && !audio.paused) {
      audio.pause();
    }

    elements.playPauseBtn.textContent = isPlaying ? '⏸' : '▶';
    updateVinylAnimation(isPlaying);

    if (!state.isSeekingLocally) {
      const displayTime = audio.currentTime > 0 ? audio.currentTime : currentSeconds;
      updateProgressBar(displayTime, duration || currentSong.duration);
    }
  }
}
