/**
 * 音频均衡器模块 (Audio Equalizer)
 * 支持：
 * 1. 主均衡器 (Master EQ)
 * 2. 左声道均衡器 (Left Channel EQ)
 * 3. 右声道均衡器 (Right Channel EQ)
 * 三组均可独立调整总增益 (Preamp) 与 10 频段增益 (31Hz ~ 16kHz)，调节精度 0.1 dB
 */

import { elements } from './state.js';

export const EQ_FREQUENCIES = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
export const EQ_FREQ_LABELS = ['31Hz', '62Hz', '125Hz', '250Hz', '500Hz', '1kHz', '2kHz', '4kHz', '8kHz', '16kHz'];
export const EQ_FREQ_DESCS = ['极低', '超低', '低音', '中低', '中低+', '中频', '中高', '高音', '极高', '空气'];

const EQ_STORAGE_KEY = 'listen_together_equalizer_v2';

export const EQ_PRESETS = {
  flat:       { name: '原声 (Flat)',       bands: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],                   preamp: 0 },
  bass:       { name: '低音增强 (Bass Boost)', bands: [5.0, 4.5, 3.5, 2.0, 0.5, 0, -0.5, -1.0, -1.0, -1.5], preamp: -1.0 },
  vocal:      { name: '清澈人声 (Vocal)',   bands: [-2.5, -2.0, -1.0, 0.5, 2.0, 3.5, 3.0, 2.0, 1.0, 0.5], preamp: 0 },
  pop:        { name: '流行 (Pop)',        bands: [2.0, 2.5, 1.5, 0.5, 1.0, 2.0, 1.5, 1.0, 1.5, 2.0], preamp: 0 },
  rock:       { name: '摇滚 (Rock)',       bands: [4.5, 3.5, 2.5, 1.0, -0.5, -1.0, 0.5, 2.5, 3.5, 4.0], preamp: -0.5 },
  classical:  { name: '古典 (Classical)',  bands: [3.5, 3.0, 2.0, 1.0, 0, 0, 1.0, 2.0, 3.0, 3.5],    preamp: 0 },
  treble:     { name: '高音增强 (Treble)',  bands: [-1.5, -1.5, -1.0, -0.5, 0.5, 1.0, 2.5, 3.5, 4.5, 5.0], preamp: -1.0 },
  electronic: { name: '电子 (Electronic)', bands: [5.0, 4.0, 2.5, 0.5, -0.5, 0.5, 1.5, 2.5, 3.5, 4.5], preamp: -1.0 }
};

let currentTab = 'master'; // 'master' | 'left' | 'right'

function createEmptyBands() {
  return new Array(EQ_FREQUENCIES.length).fill(0);
}

export function clampGain(val) {
  const n = parseFloat(val);
  if (!Number.isFinite(n)) return 0;
  const clamped = Math.max(-12, Math.min(12, n));
  return Math.round(clamped * 10) / 10;
}

export const eqState = loadEqState();

function loadEqState() {
  const defaultState = {
    enabled: true,
    master: { preamp: 0, bands: createEmptyBands() },
    left:   { preamp: 0, bands: createEmptyBands() },
    right:  { preamp: 0, bands: createEmptyBands() }
  };
  try {
    const raw = localStorage.getItem(EQ_STORAGE_KEY);
    if (!raw) return defaultState;
    const parsed = JSON.parse(raw);
    return {
      enabled: typeof parsed.enabled === 'boolean' ? parsed.enabled : true,
      master: normalizeChannel(parsed.master),
      left:   normalizeChannel(parsed.left),
      right:  normalizeChannel(parsed.right)
    };
  } catch {
    return defaultState;
  }
}

function normalizeChannel(ch) {
  if (!ch) return { preamp: 0, bands: createEmptyBands() };
  const preamp = Number.isFinite(ch.preamp) ? clampGain(ch.preamp) : 0;
  const bands = Array.isArray(ch.bands) && ch.bands.length === EQ_FREQUENCIES.length
    ? ch.bands.map(b => Number.isFinite(b) ? clampGain(b) : 0)
    : createEmptyBands();
  return { preamp, bands };
}

function saveEqState() {
  try {
    localStorage.setItem(EQ_STORAGE_KEY, JSON.stringify(eqState));
  } catch {}
}

// Web Audio API 节点网络
let audioCtx = null;
let sourceNode = null;
let masterPreampNode = null;
let masterFilterNodes = [];
let splitterNode = null;
let leftPreampNode = null;
let leftFilterNodes = [];
let rightPreampNode = null;
let rightFilterNodes = [];
let mergerNode = null;
let isAudioChainInitialized = false;

function getFilterType(index, total) {
  if (index === 0) return 'lowshelf';
  if (index === total - 1) return 'highshelf';
  return 'peaking';
}

/**
 * 初始化 Web Audio API 链路 (保证只被初始化一次)
 */
export function initEqualizerAudioChain(audioElement) {
  if (isAudioChainInitialized) return;
  if (!audioElement) return;

  try {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) {
      console.warn('[Equalizer] 浏览器不支持 Web Audio API');
      return;
    }

    audioCtx = new AudioContextClass();
    sourceNode = audioCtx.createMediaElementSource(audioElement);

    // 1. 主均衡器 (Master Preamp & 5-Band Filters)
    masterPreampNode = audioCtx.createGain();
    masterFilterNodes = EQ_FREQUENCIES.map((freq, i) => {
      const filter = audioCtx.createBiquadFilter();
      filter.type = getFilterType(i, EQ_FREQUENCIES.length);
      filter.frequency.value = freq;
      filter.gain.value = 0;
      if (filter.type === 'peaking') filter.Q.value = 1.4;
      return filter;
    });

    // 连接主均衡器链路：source -> masterPreamp -> masterFilter[0] -> ... -> masterFilter[4]
    sourceNode.connect(masterPreampNode);
    let lastMasterNode = masterPreampNode;
    for (const filter of masterFilterNodes) {
      lastMasterNode.connect(filter);
      lastMasterNode = filter;
    }

    // 2. 声道分离器 (ChannelSplitter: 2 channels)
    splitterNode = audioCtx.createChannelSplitter(2);
    lastMasterNode.connect(splitterNode);

    // 3. 左声道链路 (channel 0)
    leftPreampNode = audioCtx.createGain();
    splitterNode.connect(leftPreampNode, 0);
    leftFilterNodes = EQ_FREQUENCIES.map((freq, i) => {
      const filter = audioCtx.createBiquadFilter();
      filter.type = getFilterType(i, EQ_FREQUENCIES.length);
      filter.frequency.value = freq;
      filter.gain.value = 0;
      if (filter.type === 'peaking') filter.Q.value = 1.4;
      return filter;
    });
    let lastLeftNode = leftPreampNode;
    for (const filter of leftFilterNodes) {
      lastLeftNode.connect(filter);
      lastLeftNode = filter;
    }

    // 4. 右声道链路 (channel 1)
    rightPreampNode = audioCtx.createGain();
    splitterNode.connect(rightPreampNode, 1);
    rightFilterNodes = EQ_FREQUENCIES.map((freq, i) => {
      const filter = audioCtx.createBiquadFilter();
      filter.type = getFilterType(i, EQ_FREQUENCIES.length);
      filter.frequency.value = freq;
      filter.gain.value = 0;
      if (filter.type === 'peaking') filter.Q.value = 1.4;
      return filter;
    });
    let lastRightNode = rightPreampNode;
    for (const filter of rightFilterNodes) {
      lastRightNode.connect(filter);
      lastRightNode = filter;
    }

    // 5. 声道合并器 (ChannelMerger: 2 channels) -> Destination
    mergerNode = audioCtx.createChannelMerger(2);
    lastLeftNode.connect(mergerNode, 0, 0);
    lastRightNode.connect(mergerNode, 0, 1);
    mergerNode.connect(audioCtx.destination);

    isAudioChainInitialized = true;
    applyEqStateToNodes();
  } catch (err) {
    console.warn('[Equalizer] 初始化 Web Audio 失败:', err);
  }
}

/**
 * 确保 AudioContext 处于 running 状态（浏览器自动播放策略恢复）
 */
export function resumeEqualizerContext() {
  if (audioCtx && audioCtx.state === 'suspended') {
    audioCtx.resume().catch(() => {});
  }
}

/**
 * 将均衡器状态实时应用到 Web Audio 节点
 */
export function applyEqStateToNodes() {
  if (!isAudioChainInitialized || !audioCtx) return;
  const now = audioCtx.currentTime;
  const enabled = eqState.enabled;

  // 1. Master
  const masterPreampDb = enabled ? eqState.master.preamp : 0;
  masterPreampNode.gain.setTargetAtTime(Math.pow(10, masterPreampDb / 20), now, 0.015);
  masterFilterNodes.forEach((filter, i) => {
    const gainDb = enabled ? eqState.master.bands[i] : 0;
    filter.gain.setTargetAtTime(gainDb, now, 0.015);
  });

  // 2. Left
  const leftPreampDb = enabled ? eqState.left.preamp : 0;
  leftPreampNode.gain.setTargetAtTime(Math.pow(10, leftPreampDb / 20), now, 0.015);
  leftFilterNodes.forEach((filter, i) => {
    const gainDb = enabled ? eqState.left.bands[i] : 0;
    filter.gain.setTargetAtTime(gainDb, now, 0.015);
  });

  // 3. Right
  const rightPreampDb = enabled ? eqState.right.preamp : 0;
  rightPreampNode.gain.setTargetAtTime(Math.pow(10, rightPreampDb / 20), now, 0.015);
  rightFilterNodes.forEach((filter, i) => {
    const gainDb = enabled ? eqState.right.bands[i] : 0;
    filter.gain.setTargetAtTime(gainDb, now, 0.015);
  });
}

function formatDb(val) {
  const n = Number(val) || 0;
  const sign = n > 0 ? '+' : '';
  return `${sign}${n.toFixed(1)} dB`;
}

/**
 * 刷新均衡器 UI 显示（根据当前激活标签页）
 */
function refreshEqUI() {
  // 1. 启用开关状态
  if (elements.eqEnableToggle) {
    elements.eqEnableToggle.checked = eqState.enabled;
  }
  const modalBody = document.querySelector('.eq-modal-body');
  if (modalBody) {
    modalBody.classList.toggle('eq-disabled', !eqState.enabled);
  }

  // 2. 标签高亮
  document.querySelectorAll('.eq-tab-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.tab === currentTab);
  });

  // 3. 声道名称提示
  const channelNames = {
    master: '主声道 (Master)',
    left: '左声道 (Left Channel)',
    right: '右声道 (Right Channel)'
  };
  if (elements.eqPreampChannelLabel) {
    elements.eqPreampChannelLabel.textContent = channelNames[currentTab] || '主声道';
  }

  // 4. 总增益滑块与数值输入框
  const currentPreamp = eqState[currentTab]?.preamp ?? 0;
  if (elements.eqPreampSlider) {
    elements.eqPreampSlider.value = String(currentPreamp);
  }
  if (elements.eqPreampInput) {
    elements.eqPreampInput.value = currentPreamp.toFixed(1);
  }

  // 5. 10 频段纵向滑块渲染与更新
  renderBandSliders();
}

function renderBandSliders() {
  if (!elements.eqBandsGrid) return;
  const currentBands = eqState[currentTab]?.bands || createEmptyBands();

  elements.eqBandsGrid.innerHTML = EQ_FREQUENCIES.map((freq, i) => {
    const val = currentBands[i] || 0;
    const label = EQ_FREQ_LABELS[i];
    const desc = EQ_FREQ_DESCS[i];
    return `
      <div class="eq-band-col" data-band-index="${i}">
        <div class="eq-slider-vertical-wrap">
          <input type="range" orient="vertical" class="eq-slider-vertical" 
            id="eqBandSlider_${i}" min="-12" max="12" step="0.1" value="${val}"
            title="${label} (${desc}) 频段增益调整（双击重置 0 dB）">
        </div>
        <div class="eq-band-input-wrap">
          <input type="number" class="eq-val-input" id="eqBandInput_${i}"
            min="-12" max="12" step="0.1" value="${val.toFixed(1)}"
            title="手动输入 ${label} 增益值 (-12.0 ~ +12.0 dB)"
            aria-label="${label} 增益 (dB)">
        </div>
        <div class="eq-band-footer">
          <span class="eq-band-label">${label}</span>
          <span class="eq-band-desc">${desc}</span>
        </div>
      </div>
    `;
  }).join('');

  // 绑定各频段滑块与输入框双向同步事件
  EQ_FREQUENCIES.forEach((_, i) => {
    const slider = document.getElementById(`eqBandSlider_${i}`);
    const input = document.getElementById(`eqBandInput_${i}`);
    if (!slider) return;

    slider.addEventListener('input', (e) => {
      const v = clampGain(e.target.value);
      eqState[currentTab].bands[i] = v;
      if (input) input.value = v.toFixed(1);
      if (elements.eqPresetSelect) elements.eqPresetSelect.value = 'custom';
      saveEqState();
      applyEqStateToNodes();
    });

    // 双击滑块重置为 0.0 dB
    slider.addEventListener('dblclick', () => {
      slider.value = '0';
      eqState[currentTab].bands[i] = 0;
      if (input) input.value = '0.0';
      saveEqState();
      applyEqStateToNodes();
    });

    if (input) {
      input.addEventListener('input', (e) => {
        const raw = e.target.value;
        if (raw === '' || raw === '-' || raw === '.' || raw === '-.') return;
        const parsed = parseFloat(raw);
        if (!Number.isFinite(parsed)) return;
        const v = clampGain(parsed);
        eqState[currentTab].bands[i] = v;
        slider.value = String(v);
        if (elements.eqPresetSelect) elements.eqPresetSelect.value = 'custom';
        saveEqState();
        applyEqStateToNodes();
      });

      const commitInput = () => {
        const v = clampGain(input.value);
        eqState[currentTab].bands[i] = v;
        slider.value = String(v);
        input.value = v.toFixed(1);
        saveEqState();
        applyEqStateToNodes();
      };

      input.addEventListener('change', commitInput);
      input.addEventListener('blur', commitInput);
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          commitInput();
          input.blur();
        }
      });
    }
  });
}

/**
 * 注册均衡器 UI 事件与初始化
 */
export function setupEqualizerUI(audioElement) {
  // 确保音频元素带有 crossorigin 属性以支持 Web Audio API 解码
  if (audioElement && !audioElement.getAttribute('crossorigin')) {
    audioElement.setAttribute('crossorigin', 'anonymous');
  }

  // 1. 打开与关闭模态框
  elements.openEqBtn?.addEventListener('click', () => {
    initEqualizerAudioChain(audioElement);
    resumeEqualizerContext();
    refreshEqUI();
    elements.eqModal?.classList.remove('hidden');
  });

  const closeEqModal = () => {
    elements.eqModal?.classList.add('hidden');
  };
  elements.closeEqModalBtn?.addEventListener('click', closeEqModal);
  elements.eqModal?.addEventListener('click', (e) => {
    if (e.target === elements.eqModal) closeEqModal();
  });

  // 2. 启用/关闭切换
  elements.eqEnableToggle?.addEventListener('change', (e) => {
    eqState.enabled = Boolean(e.target.checked);
    saveEqState();
    applyEqStateToNodes();
    refreshEqUI();
  });

  // 3. 声道切换标签页
  document.querySelectorAll('.eq-tab-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      const tab = e.currentTarget.dataset.tab;
      if (['master', 'left', 'right'].includes(tab)) {
        currentTab = tab;
        refreshEqUI();
      }
    });
  });

  // 4. 总增益滑块与手动输入同步
  elements.eqPreampSlider?.addEventListener('input', (e) => {
    const val = clampGain(e.target.value);
    eqState[currentTab].preamp = val;
    if (elements.eqPreampInput) elements.eqPreampInput.value = val.toFixed(1);
    if (elements.eqPresetSelect) elements.eqPresetSelect.value = 'custom';
    saveEqState();
    applyEqStateToNodes();
  });

  // 双击总增益滑块重置为 0.0 dB
  elements.eqPreampSlider?.addEventListener('dblclick', () => {
    elements.eqPreampSlider.value = '0';
    eqState[currentTab].preamp = 0;
    if (elements.eqPreampInput) elements.eqPreampInput.value = '0.0';
    saveEqState();
    applyEqStateToNodes();
  });

  if (elements.eqPreampInput) {
    elements.eqPreampInput.addEventListener('input', (e) => {
      const raw = e.target.value;
      if (raw === '' || raw === '-' || raw === '.' || raw === '-.') return;
      const parsed = parseFloat(raw);
      if (!Number.isFinite(parsed)) return;
      const v = clampGain(parsed);
      eqState[currentTab].preamp = v;
      if (elements.eqPreampSlider) elements.eqPreampSlider.value = String(v);
      if (elements.eqPresetSelect) elements.eqPresetSelect.value = 'custom';
      saveEqState();
      applyEqStateToNodes();
    });

    const commitPreamp = () => {
      const v = clampGain(elements.eqPreampInput.value);
      eqState[currentTab].preamp = v;
      if (elements.eqPreampSlider) elements.eqPreampSlider.value = String(v);
      elements.eqPreampInput.value = v.toFixed(1);
      saveEqState();
      applyEqStateToNodes();
    };

    elements.eqPreampInput.addEventListener('change', commitPreamp);
    elements.eqPreampInput.addEventListener('blur', commitPreamp);
    elements.eqPreampInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        commitPreamp();
        elements.eqPreampInput.blur();
      }
    });
  }

  // 5. 预设选择器
  elements.eqPresetSelect?.addEventListener('change', (e) => {
    const presetKey = e.target.value;
    const preset = EQ_PRESETS[presetKey];
    if (preset) {
      eqState[currentTab].bands = [...preset.bands];
      eqState[currentTab].preamp = preset.preamp;
      saveEqState();
      applyEqStateToNodes();
      refreshEqUI();
    }
  });

  // 6. 重置当前声道
  elements.resetCurrentEqBtn?.addEventListener('click', () => {
    eqState[currentTab].preamp = 0;
    eqState[currentTab].bands = createEmptyBands();
    if (elements.eqPresetSelect) elements.eqPresetSelect.value = 'flat';
    saveEqState();
    applyEqStateToNodes();
    refreshEqUI();
  });

  // 7. 重置全部三组均衡器
  elements.resetAllEqBtn?.addEventListener('click', () => {
    eqState.master = { preamp: 0, bands: createEmptyBands() };
    eqState.left   = { preamp: 0, bands: createEmptyBands() };
    eqState.right  = { preamp: 0, bands: createEmptyBands() };
    if (elements.eqPresetSelect) elements.eqPresetSelect.value = 'flat';
    saveEqState();
    applyEqStateToNodes();
    refreshEqUI();
  });

  // 页面全局手势初次触发时，预热 AudioContext
  const unlockAudioCtx = () => {
    initEqualizerAudioChain(audioElement);
    resumeEqualizerContext();
  };
  window.addEventListener('pointerdown', unlockAudioCtx, { once: true, passive: true });
  window.addEventListener('keydown', unlockAudioCtx, { once: true, passive: true });
}
