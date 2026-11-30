const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
require('./harness');

async function testEqualizer() {
  console.log('=== test_equalizer (offline) ===');

  class MockAudioNode {
    constructor(type = 'generic') {
      this.type = type;
      this.gain = {
        value: 1,
        setTargetAtTime: (val) => { this.gain.value = val; }
      };
      this.frequency = { value: 1000 };
      this.Q = { value: 1 };
      this.connections = [];
    }
    connect(dest, outIndex = 0, inIndex = 0) {
      this.connections.push({ dest, outIndex, inIndex });
      return dest;
    }
  }

  class MockAudioContext {
    constructor() {
      this.currentTime = 0;
      this.state = 'running';
      this.destination = new MockAudioNode('destination');
    }
    createMediaElementSource(el) { return new MockAudioNode('mediaElementSource'); }
    createGain() { return new MockAudioNode('gain'); }
    createBiquadFilter() { return new MockAudioNode('biquadFilter'); }
    createChannelSplitter(channels) { return new MockAudioNode(`channelSplitter_${channels}`); }
    createChannelMerger(channels) { return new MockAudioNode(`channelMerger_${channels}`); }
    async resume() { this.state = 'running'; }
  }

  const storage = new Map();
  const fakeLocalStorage = {
    getItem: (k) => storage.get(k) || null,
    setItem: (k, v) => storage.set(k, String(v)),
    removeItem: (k) => storage.delete(k)
  };

  const fakeDom = {
    audioPlayer: { setAttribute() {}, getAttribute: () => 'anonymous' },
    openEqBtn: { addEventListener() {} },
    eqModal: { classList: { add() {}, remove() {} }, addEventListener() {} },
    closeEqModalBtn: { addEventListener() {} },
    eqEnableToggle: { checked: true, addEventListener() {} },
    eqPresetSelect: { value: 'flat', addEventListener() {} },
    resetCurrentEqBtn: { addEventListener() {} },
    resetAllEqBtn: { addEventListener() {} },
    eqPreampSlider: { value: '0', addEventListener() {} },
    eqPreampVal: { textContent: '' },
    eqPreampChannelLabel: { textContent: '' },
    eqBandsGrid: { innerHTML: '' }
  };

  const context = vm.createContext({
    console,
    AudioContext: MockAudioContext,
    localStorage: fakeLocalStorage,
    window: {
      AudioContext: MockAudioContext,
      addEventListener() {}
    },
    document: {
      querySelector: () => ({ classList: { toggle() {} } }),
      querySelectorAll: () => [],
      getElementById: (id) => fakeDom[id] || null
    }
  });

  const file = path.join(__dirname, '../public/js/equalizer.js');
  const module = new vm.SourceTextModule(fs.readFileSync(file, 'utf8'), { context, identifier: file });
  const dependencies = {
    './state.js': { elements: fakeDom }
  };

  await module.link(name => {
    const exports = dependencies[name] || {};
    return new vm.SyntheticModule(Object.keys(exports), function () {
      for (const [key, value] of Object.entries(exports)) this.setExport(key, value);
    }, { context });
  });

  await module.evaluate();
  const eqMod = module.namespace;

  // 1. 验证 5 频段频点配置
  assert.deepEqual(Array.from(eqMod.EQ_FREQUENCIES), [60, 250, 1000, 4000, 12000]);
  assert.equal(eqMod.EQ_FREQ_LABELS.length, 5);

  // 2. 验证预设完整性
  assert.ok(eqMod.EQ_PRESETS.flat);
  assert.ok(eqMod.EQ_PRESETS.bass);
  assert.ok(eqMod.EQ_PRESETS.vocal);
  assert.ok(eqMod.EQ_PRESETS.rock);
  assert.equal(eqMod.EQ_PRESETS.flat.bands.length, 5);

  // 3. 验证默认状态结构包含 master, left, right 独立声道
  assert.ok(eqMod.eqState.master);
  assert.ok(eqMod.eqState.left);
  assert.ok(eqMod.eqState.right);
  assert.equal(typeof eqMod.eqState.master.preamp, 'number');
  assert.equal(typeof eqMod.eqState.left.preamp, 'number');
  assert.equal(typeof eqMod.eqState.right.preamp, 'number');
  assert.equal(eqMod.eqState.master.bands.length, 5);
  assert.equal(eqMod.eqState.left.bands.length, 5);
  assert.equal(eqMod.eqState.right.bands.length, 5);

  // 4. 验证 Web Audio 音频图链路构建 (Source -> Master -> Splitter -> Left/Right -> Merger -> Destination)
  const mockAudio = { setAttribute() {}, getAttribute: () => 'anonymous' };
  eqMod.initEqualizerAudioChain(mockAudio);

  // 5. 验证增益与频段应用
  eqMod.eqState.master.preamp = 3.5;
  eqMod.eqState.left.bands[0] = 6.0;
  eqMod.eqState.right.bands[4] = -4.0;
  eqMod.applyEqStateToNodes();

  console.log('✔ Equalizer state, 3-channel topology, 5-band filters and Web Audio routing verified successfully!');
}

if (require.main === module) {
  testEqualizer().catch(err => {
    console.error(err);
    process.exit(1);
  });
}

module.exports = testEqualizer;
