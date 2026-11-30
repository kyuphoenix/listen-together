/**
 * 实时同步歌词模块
 * 功能支持：
 * 1. LRC 歌词与双语翻译解析
 * 2. 零闪烁卡拉OK双层高亮覆盖（默认平均分配一句内各字时长）
 * 3. 歌词未展开时双行显示（非中文显示原歌词 + 翻译；中文显示当前句 + 下一句预告，无“译”字前缀）
 * 4. 长歌词随唱词进度平滑前移滚动（告别省略号截断）
 * 5. 歌词栏悬停微放大与点击全屏展开
 * 6. 歌词文件 (.lrc) 格式化下载
 */

import { state, elements } from './state.js';
import { escapeHtml, showToast } from './utils.js';

let currentLyrics = []; // [{ time, duration, endTime, text, trans? }]
let activeLyricIndex = -1;
let currentSongId = null;
let rafId = null;

const lyricsCache = new Map();      // songId -> currentLyrics array
const lyricsRawCache = new Map();   // songId -> raw lrc text
const lyricsTransCache = new Map(); // songId -> raw translation text

export const DEFAULT_LYRICS_OFFSET_SEC = 0; // 0s: 歌词与音频播放器原生解码时钟 1:1 绝对实时同步（移除过量的人为延迟补偿）
const LYRICS_OFFSET_KEY = 'listen_together_lyrics_offset';

/**
 * 获取歌词播放延迟校准偏移（秒）
 * 原因：浏览器的 HTML5 audio.currentTime 为内部解码游标，由于声卡/操作系统/蓝牙驱动的物理硬件混音缓冲，
 * 声音到达人耳通常有 250ms ~ 400ms 的输出延迟，导致未校准时所有歌曲歌词高亮都比声音快半拍。
 */
export function getLyricsLatencyOffset() {
  try {
    const val = localStorage.getItem(LYRICS_OFFSET_KEY);
    if (val !== null) {
      const parsed = parseFloat(val);
      if (!isNaN(parsed) && parsed >= -2 && parsed <= 2) {
        return parsed;
      }
    }
  } catch {}
  return DEFAULT_LYRICS_OFFSET_SEC;
}

export function setLyricsLatencyOffset(offsetSec) {
  try {
    localStorage.setItem(LYRICS_OFFSET_KEY, String(offsetSec));
  } catch {}
}

/**
 * 判断歌词是否主要为中文
 */
export function isChineseLyrics(text) {
  if (!text) return true;
  const chineseChars = (text.match(/[\u4e00-\u9fa5]/g) || []).length;
  const foreignChars = (text.match(/[a-zA-Z\u3040-\u30ff\uac00-\ud7af\u0400-\u04ff]/g) || []).length;
  return chineseChars >= foreignChars;
}

/**
 * 解析 LRC 格式歌词，并计算每句时长
 */
export function parseLrc(lrcText, transText) {
  if (!lrcText || typeof lrcText !== 'string') return [];
  const lines = lrcText.split('\n');
  const timeRegex = /\[(\d{2}):(\d{2})(?:\.(\d{2,3}))?\]/g;
  const items = [];

  // 解析标准 LRC 中的全局偏移标签 [offset: +/- ms]
  const offsetMatch = lrcText.match(/\[offset:\s*([+-]?\d+)\]/i);
  const lrcOffsetSec = offsetMatch ? (parseInt(offsetMatch[1], 10) / 1000) : 0;

  for (const line of lines) {
    const text = line.replace(timeRegex, '').trim();
    if (!text) continue;
    timeRegex.lastIndex = 0;
    let match;
    while ((match = timeRegex.exec(line)) !== null) {
      const min = parseInt(match[1], 10);
      const sec = parseInt(match[2], 10);
      const ms = match[3] ? parseInt(match[3].padEnd(3, '0').slice(0, 3), 10) : 0;
      items.push({
        time: Math.max(0, min * 60 + sec + ms / 1000 + lrcOffsetSec),
        text
      });
    }
  }

  // 解析对应翻译歌词（若存在）
  if (transText && typeof transText === 'string') {
    const tLines = transText.split('\n');
    const transMap = new Map();
    for (const tLine of tLines) {
      const text = tLine.replace(timeRegex, '').trim();
      if (!text) continue;
      timeRegex.lastIndex = 0;
      let match;
      while ((match = timeRegex.exec(tLine)) !== null) {
        const min = parseInt(match[1], 10);
        const sec = parseInt(match[2], 10);
        const ms = match[3] ? parseInt(match[3].padEnd(3, '0').slice(0, 3), 10) : 0;
        const t = Math.round((min * 60 + sec + ms / 1000) * 10) / 10;
        transMap.set(t, text);
      }
    }
    for (const item of items) {
      const key = Math.round(item.time * 10) / 10;
      if (transMap.has(key)) {
        item.trans = transMap.get(key);
      }
    }
  }

  items.sort((a, b) => a.time - b.time);

  // 为每行计算演唱持续时间，平均分配一句歌词内各字的时长
  for (let i = 0; i < items.length; i++) {
    const cur = items[i];
    const next = items[i + 1];
    const interval = next ? (next.time - cur.time) : 6;
    const chars = Array.from(cur.text);
    const charCount = Math.max(1, chars.length);

    // 句间若间隔长（如间奏），有效唱词时长按字数合理分配
    const lineDuration = interval <= 8
      ? Math.max(0.5, interval)
      : Math.min(interval, Math.max(3.5, charCount * 0.42 + 1.2));

    cur.duration = lineDuration;
    cur.endTime = cur.time + lineDuration;
    cur.chars = chars;
  }

  return items;
}

/**
 * 加载并渲染指定歌曲的歌词
 */
export async function loadSongLyrics(songId) {
  if (!songId) {
    resetLyrics('请在歌单中添加音乐');
    return;
  }

  if (currentSongId === String(songId) && currentLyrics.length > 0) {
    return;
  }

  currentSongId = String(songId);
  activeLyricIndex = -1;

  if (lyricsCache.has(currentSongId)) {
    currentLyrics = lyricsCache.get(currentSongId);
    renderLyricsList(currentLyrics);
    updateCollapsedLyrics(0);
    return;
  }

  if (elements.currentLyricBox) {
    elements.currentLyricBox.innerHTML = '<span class="lyric-empty-tip">歌词加载中...</span>';
    elements.currentLyricBox.style.transform = 'translateX(0px)';
  } else if (elements.currentLyricLine) {
    elements.currentLyricLine.textContent = '歌词加载中...';
  }
  if (elements.subLyricBox) {
    elements.subLyricBox.innerHTML = '';
    elements.subLyricBox.style.transform = 'translateX(0px)';
  }
  if (elements.lyricsList) {
    elements.lyricsList.innerHTML = '<p class="lyric-empty-text">歌词加载中...</p>';
  }

  try {
    const res = await fetch(`/api/lyric?id=${encodeURIComponent(songId)}`);
    const data = await res.json();

    if (currentSongId !== String(songId)) return; // 歌曲已切走，丢弃陈旧请求

    if (data.success && data.lyrics?.lrc) {
      lyricsRawCache.set(currentSongId, data.lyrics.lrc);
      if (data.lyrics.tlyric) lyricsTransCache.set(currentSongId, data.lyrics.tlyric);

      currentLyrics = parseLrc(data.lyrics.lrc, data.lyrics.tlyric);
      lyricsCache.set(currentSongId, currentLyrics);

      if (currentLyrics.length === 0) {
        resetLyrics('纯音乐，请欣赏');
      } else {
        renderLyricsList(currentLyrics);
        updateCollapsedLyrics(0);
      }
    } else {
      resetLyrics('纯音乐或暂无歌词');
    }
  } catch (e) {
    if (currentSongId === String(songId)) {
      resetLyrics('歌词获取失败');
    }
  }
}

/**
 * 渲染完整滚动歌词视窗列表（采用双层覆层，无闪烁）
 */
function renderLyricsList(lyrics) {
  if (!elements.lyricsList) return;
  if (!lyrics || lyrics.length === 0) {
    elements.lyricsList.innerHTML = '<p class="lyric-empty-text">纯音乐，请欣赏</p>';
    if (elements.currentLyricBox) elements.currentLyricBox.innerHTML = '<span class="lyric-empty-tip">纯音乐，请欣赏</span>';
    return;
  }

  elements.lyricsList.innerHTML = lyrics.map((item, index) => `
    <div class="lyric-item" data-index="${index}" data-time="${item.time.toFixed(2)}" title="点击跳转至此句">
      <div class="k-track">
        <div class="k-base">${escapeHtml(item.text)}</div>
        <div class="k-overlay" style="width: 0%;">
          <div class="k-overlay-text">${escapeHtml(item.text)}</div>
        </div>
      </div>
      ${item.trans ? `<div class="lyric-trans">${escapeHtml(item.trans)}</div>` : ''}
    </div>
  `).join('');
}

/**
 * 重置歌词显示为默认空状态
 */
export function resetLyrics(tip = '暂无歌词') {
  currentLyrics = [];
  activeLyricIndex = -1;
  currentSongId = null;
  stopLyricsRaf();

  if (elements.currentLyricBox) {
    elements.currentLyricBox.innerHTML = `<span class="lyric-empty-tip">${escapeHtml(tip)}</span>`;
    elements.currentLyricBox.style.transform = 'translateX(0px)';
  } else if (elements.currentLyricLine) {
    elements.currentLyricLine.textContent = tip;
  }
  if (elements.subLyricBox) {
    elements.subLyricBox.innerHTML = '';
    elements.subLyricBox.style.transform = 'translateX(0px)';
  }
  if (elements.lyricsList) {
    elements.lyricsList.innerHTML = `<p class="lyric-empty-text">${escapeHtml(tip)}</p>`;
  }
}

/**
 * 刷新未展开时的双行歌词展示：
 * - 第一行：当前句双层覆层（高亮平滑覆盖）
 * - 第二行：若非中文且有翻译，展示翻译（已移除“译”字）；若为中文，展示下一句预告
 */
function updateCollapsedLyrics(index) {
  if (!currentLyrics || currentLyrics.length === 0) return;
  const cur = currentLyrics[index] || currentLyrics[0];
  const next = currentLyrics[index + 1];

  // 1. 渲染第一行双层结构
  if (elements.currentLyricBox) {
    elements.currentLyricBox.style.transform = 'translateX(0px)';
    elements.currentLyricBox.innerHTML = `
      <div class="k-track">
        <div class="k-base">${escapeHtml(cur.text)}</div>
        <div class="k-overlay" style="width: 0%;">
          <div class="k-overlay-text">${escapeHtml(cur.text)}</div>
        </div>
      </div>
    `;
  }

  // 2. 渲染第二行：非中文显示原句+翻译（删掉前面的“译”字）；中文显示下一句预告
  if (elements.subLyricBox) {
    elements.subLyricBox.style.transform = 'translateX(0px)';
    const isForeign = !isChineseLyrics(cur.text);
    if (isForeign && cur.trans) {
      elements.subLyricBox.innerHTML = `<span>${escapeHtml(cur.trans)}</span>`;
      elements.subLyricBox.title = cur.trans;
    } else if (next) {
      elements.subLyricBox.innerHTML = `<span>${escapeHtml(next.text)}</span>`;
      elements.subLyricBox.title = next.text;
    } else {
      elements.subLyricBox.innerHTML = '';
      elements.subLyricBox.title = '';
    }
  }
}

/**
 * 根据播放器实际当前时间，更新行位置、双层卡拉OK覆盖进度，以及长歌词平滑前向滚动
 */
export function updateLyricsProgress(currentTime) {
  if (!currentLyrics || currentLyrics.length === 0) return;
  const rawTime = typeof currentTime === 'number' ? currentTime : 0;
  // 抵消浏览器音频输出管道/声卡硬件缓冲区延迟（约 350ms），确保高亮与人耳听到的实际歌声同步
  const latencyOffset = getLyricsLatencyOffset();
  const time = Math.max(0, rawTime - latencyOffset);

  // 1. 定位当前歌词行索引
  let index = -1;
  for (let i = 0; i < currentLyrics.length; i++) {
    if (time >= currentLyrics[i].time) {
      index = i;
    } else {
      break;
    }
  }

  // 2. 当所在行发生变更时，滚动居中并更新未展开栏
  if (index !== activeLyricIndex) {
    activeLyricIndex = index;
    updateCollapsedLyrics(Math.max(0, index));

    if (elements.lyricsList) {
      const items = elements.lyricsList.querySelectorAll('.lyric-item');
      items.forEach((el, idx) => {
        const overlay = el.querySelector?.('.k-overlay');
        if (idx < index) {
          el.classList.remove('active');
          el.classList.add('sung-line');
          if (overlay) overlay.style.width = '100%';
        } else if (idx === index) {
          el.classList.add('active');
          el.classList.remove('sung-line');
          el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        } else {
          el.classList.remove('active', 'sung-line');
          if (overlay) overlay.style.width = '0%';
        }
      });
    }
  }

  // 3. 计算本句演唱百分比（平均分配一句内各字时长）
  if (activeLyricIndex >= 0 && activeLyricIndex < currentLyrics.length) {
    const cur = currentLyrics[activeLyricIndex];
    const elapsed = time - cur.time;
    const duration = cur.duration || 3;
    const ratio = Math.max(0, Math.min(1, elapsed / duration));
    const percentStr = `${(ratio * 100).toFixed(1)}%`;

    // (a) 同步更新未展开条第一行的高亮覆盖宽度
    if (elements.currentLyricBox) {
      const overlay = elements.currentLyricBox.querySelector?.('.k-overlay');
      if (overlay) overlay.style.width = percentStr;

      // 4. 长歌词前向平滑滚动（前面唱完，后面向前滚，不再显示省略号）
      const wrap = elements.primaryScrollWrapper;
      if (wrap) {
        const wrapWidth = wrap.clientWidth;
        const contentWidth = elements.currentLyricBox.scrollWidth;
        if (contentWidth > wrapWidth + 4) {
          const maxScroll = contentWidth - wrapWidth + 8;
          // 当前唱到的物理像素位置
          const sungPoint = ratio * contentWidth;
          // 将当前演唱位置保持在可视窗口的 35% 处，随着演唱平滑向前推移
          const targetOffset = sungPoint - (wrapWidth * 0.35);
          const scrollX = Math.max(0, Math.min(maxScroll, targetOffset));
          elements.currentLyricBox.style.transform = `translateX(-${scrollX.toFixed(1)}px)`;
        } else {
          elements.currentLyricBox.style.transform = 'translateX(0px)';
        }
      }
    }

    // (b) 第二行如果是超长翻译，同步缓慢推进滚动，避免截断
    if (elements.subLyricBox && elements.secondaryScrollWrapper) {
      const secWrap = elements.secondaryScrollWrapper;
      const secWrapWidth = secWrap.clientWidth;
      const secContentWidth = elements.subLyricBox.scrollWidth;
      if (secContentWidth > secWrapWidth + 4) {
        const maxSecScroll = secContentWidth - secWrapWidth + 8;
        const secScrollX = Math.max(0, Math.min(maxSecScroll, ratio * maxSecScroll));
        elements.subLyricBox.style.transform = `translateX(-${secScrollX.toFixed(1)}px)`;
      } else {
        elements.subLyricBox.style.transform = 'translateX(0px)';
      }
    }

    // (c) 同步更新完整滚动视窗中 active 行的高亮覆层
    if (elements.lyricsList) {
      const activeItem = elements.lyricsList.querySelector?.('.lyric-item.active');
      if (activeItem) {
        const overlay = activeItem.querySelector?.('.k-overlay');
        if (overlay) overlay.style.width = percentStr;
      }
    }
  }
}

/**
 * 供外部调用的实时同步入口
 */
export function syncLyricsTime(currentTime) {
  updateLyricsProgress(currentTime);
}

/**
 * 启动 60fps 平滑歌词高亮动画循环
 */
export function startLyricsRaf() {
  if (rafId) return;
  function step() {
    if (elements.audioPlayer && !elements.audioPlayer.paused) {
      if (!state.isSeekingLocally && !state.isDraggingProgress) {
        updateLyricsProgress(elements.audioPlayer.currentTime);
      }
      rafId = requestAnimationFrame(step);
    } else {
      rafId = null;
    }
  }
  rafId = requestAnimationFrame(step);
}

/**
 * 停止歌词高亮动画循环
 */
export function stopLyricsRaf() {
  if (rafId) {
    cancelAnimationFrame(rafId);
    rafId = null;
  }
}

/**
 * 切换唱片封面与完整滚动歌词视图
 */
let showingFullLyrics = false;
export function toggleLyricsView() {
  showingFullLyrics = !showingFullLyrics;
  if (showingFullLyrics) {
    if (elements.lyricsHeaderTitle) {
      elements.lyricsHeaderTitle.textContent = state.roomState?.currentSong?.name || '暂无播放歌曲';
    }
    if (elements.lyricsHeaderArtist) {
      elements.lyricsHeaderArtist.textContent = state.roomState?.currentSong?.artists || '';
    }
    elements.fullLyricsView?.classList.remove('hidden');
    elements.toggleLyricsBtn?.classList.add('active');
    if (activeLyricIndex >= 0 && elements.lyricsList) {
      const cur = elements.lyricsList.querySelector?.(`.lyric-item[data-index="${activeLyricIndex}"]`);
      cur?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  } else {
    elements.fullLyricsView?.classList.add('hidden');
    elements.toggleLyricsBtn?.classList.remove('active');
  }
}

/**
 * 格式化并合并双语歌词为标准 .lrc 文本
 */
export function formatLrcForDownload(rawLrc, rawTrans, song) {
  if (!rawTrans || !rawTrans.trim()) {
    let lrc = (rawLrc || '').trim();
    const hasTi = /\[ti:/i.test(lrc);
    const hasAr = /\[ar:/i.test(lrc);
    if (!hasTi && song?.name) {
      const header = `[ti:${song.name}]\n` + (song.artists && !hasAr ? `[ar:${song.artists}]\n` : '');
      lrc = header + lrc;
    }
    return lrc;
  }

  // 双语时间轴映射合并
  const timeRegex = /\[(\d{2}:\d{2}(?:\.\d{2,3})?)\]/g;
  const transMap = new Map();
  for (const line of rawTrans.split('\n')) {
    const text = line.replace(timeRegex, '').trim();
    if (!text) continue;
    timeRegex.lastIndex = 0;
    let match;
    while ((match = timeRegex.exec(line)) !== null) {
      transMap.set(match[1], text);
    }
  }

  const result = [];
  const hasTi = /\[ti:/i.test(rawLrc);
  if (!hasTi && song?.name) {
    result.push(`[ti:${song.name}]`);
    if (song.artists) result.push(`[ar:${song.artists}]`);
  }

  for (const line of rawLrc.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    result.push(trimmed);
    timeRegex.lastIndex = 0;
    let match;
    while ((match = timeRegex.exec(trimmed)) !== null) {
      const tText = transMap.get(match[1]);
      if (tText) {
        result.push(`[${match[1]}]${tText}`);
      }
    }
  }

  return result.join('\n');
}

/**
 * 下载当前播放歌曲的歌词 (.lrc)
 */
export async function downloadCurrentLyrics() {
  const song = state.roomState?.currentSong;
  if (!song || (!song.id && !song.name)) {
    showToast('当前没有正在播放的歌曲', 'info');
    return;
  }

  showToast('正在准备歌词文件...', 'info');

  let rawLrc = lyricsRawCache.get(String(song.id));
  let rawTrans = lyricsTransCache.get(String(song.id));

  if (!rawLrc) {
    try {
      const res = await fetch(`/api/lyric?id=${encodeURIComponent(song.id)}`);
      const data = await res.json();
      if (data.success && data.lyrics?.lrc) {
        rawLrc = data.lyrics.lrc;
        rawTrans = data.lyrics.tlyric || '';
        lyricsRawCache.set(String(song.id), rawLrc);
        if (rawTrans) lyricsTransCache.set(String(song.id), rawTrans);
      }
    } catch (e) {
      console.warn('[Lyrics] Fetch lyric failed:', e);
    }
  }

  if (!rawLrc || !rawLrc.trim()) {
    showToast(`《${song.name}》暂无可用歌词`, 'info');
    return;
  }

  try {
    const finalLrcContent = formatLrcForDownload(rawLrc, rawTrans, song);
    const blob = new Blob([finalLrcContent], { type: 'text/plain;charset=utf-8' });
    const blobUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = blobUrl;
    const filename = `${song.artists ? `${song.artists} - ` : ''}${song.name}.lrc`.replace(/[\\/:*?"<>|]/g, '_');
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(blobUrl), 10000);
    showToast(`已成功下载《${song.name}》歌词`, 'success');
  } catch (err) {
    showToast('下载歌词失败，请稍后重试', 'error');
  }
}
