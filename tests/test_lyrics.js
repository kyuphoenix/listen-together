const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
require('./harness');

async function loadLyricsModule() {
  const fakeDom = {
    currentLyricBox: { innerHTML: '', title: '', style: { transform: '' }, scrollWidth: 350, querySelector: () => ({ style: {} }) },
    subLyricBox: { innerHTML: '', title: '', style: { transform: '' }, scrollWidth: 350, querySelector: () => ({ style: {} }) },
    primaryScrollWrapper: { clientWidth: 200 },
    secondaryScrollWrapper: { clientWidth: 200 },
    currentLyricLine: { textContent: '' },
    lyricsList: { innerHTML: '', querySelector: () => null, querySelectorAll: () => [] },
    playerLyricsBar: { addEventListener() {} },
    vinylWrapper: { classList: { add() {}, remove() {} } },
    fullLyricsView: { classList: { add() {}, remove() {} } },
    toggleLyricsBtn: { classList: { add() {}, remove() {} }, textContent: '' },
    audioPlayer: { currentTime: 0, paused: true }
  };

  const sampleLrc = `[00:01.00]夜空中最亮的星\n[00:05.00]能否听清\n[00:10.00]Hello world`;
  const sampleTrans = `[00:10.00]你好，世界`;

  const context = vm.createContext({
    console,
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
    document: {
      createElement: () => ({ setAttribute() {}, click() {}, remove() {}, style: {} }),
      body: { appendChild() {}, removeChild() {} }
    },
    Blob: class Blob { constructor(content) { this.content = content; } },
    URL: { createObjectURL: () => 'blob:mock', revokeObjectURL: () => {} },
    fetch: async () => ({ ok: true, json: async () => ({ success: true, lyrics: { lrc: sampleLrc, tlyric: sampleTrans } }) })
  });

  const file = path.join(__dirname, '../public/js/lyrics.js');
  const module = new vm.SourceTextModule(fs.readFileSync(file, 'utf8'), { context, identifier: file });
  const noop = () => {};
  const dependencies = {
    './state.js': { state: { roomState: null }, elements: fakeDom },
    './utils.js': { escapeHtml: s => String(s), showToast: noop }
  };

  await module.link(name => {
    const exports = dependencies[name] || {};
    return new vm.SyntheticModule(Object.keys(exports), function () {
      for (const [key, value] of Object.entries(exports)) this.setExport(key, value);
    }, { context });
  });

  await module.evaluate();
  return { ...module.namespace, fakeDom };
}

async function test() {
  console.log('--- 1. 验证 LRC 解析与平均分配每个字的时长 ---');
  const lyricsMod = await loadLyricsModule();
  const sampleLrc = `[00:01.00]夜空中最亮的星\n[00:05.00]能否听清\n[00:10.00]Hello world`;
  const sampleTrans = `[00:10.00]你好，世界`;

  const parsed = lyricsMod.parseLrc(sampleLrc, sampleTrans);
  assert.equal(parsed.length, 3, '解析出 3 句歌词');
  assert.equal(parsed[0].text, '夜空中最亮的星');
  assert.equal(parsed[0].chars.length, 7, '字符长度应为 7');
  assert.equal(parsed[0].duration, 4, '第一句与第二句间隔 4 秒，唱词持续时长为 4s');
  assert.ok(Math.abs(parsed[0].duration / parsed[0].chars.length - 4 / 7) < 0.001);

  assert.equal(parsed[2].text, 'Hello world');
  assert.equal(parsed[2].trans, '你好，世界', '应正确关联第三句翻译');

  console.log('--- 2. 验证中英文及外语歌词检测 (isChineseLyrics) ---');
  assert.equal(lyricsMod.isChineseLyrics('夜空中最亮的星'), true);
  assert.equal(lyricsMod.isChineseLyrics('周杰伦 - 晴天'), true);
  assert.equal(lyricsMod.isChineseLyrics('Hello world, I love music'), false);
  assert.equal(lyricsMod.isChineseLyrics('アイドル (YOASOBI)'), false);
  assert.equal(lyricsMod.isChineseLyrics('눈송い'), false);

  console.log('--- 3. 验证未展开时双行渲染规则（已删掉“译”前缀，非中文展示原句+翻译，中文展示当前句+下一句） ---');
  // 模拟加载歌词
  await lyricsMod.loadSongLyrics(123456);
  // 此时 subLyricBox 的内容中不应包含“译”标签
  assert.ok(!lyricsMod.fakeDom.subLyricBox.innerHTML.includes('badge-trans'), '翻译前不应有“译”标签');
  assert.ok(!lyricsMod.fakeDom.subLyricBox.innerHTML.includes('译'), '不应出现“译”字前缀');

  console.log('--- 4. 验证超长歌词随演唱进度向前滚动（无省略号截断） ---');
  // 模拟当前时间进入歌曲第一句中间（如 00:03.00，第一句时长 4s，比率 50%）
  // 容器宽度 200px，内容宽度 350px，maxScroll = 350 - 200 + 8 = 158px
  lyricsMod.updateLyricsProgress(3.0);
  assert.ok(lyricsMod.fakeDom.currentLyricBox.style.transform.includes('translateX(-'), '超长歌词应触发向左平移滚动');
  assert.ok(!lyricsMod.fakeDom.currentLyricBox.style.transform.includes('translateX(0px)'), '演唱到中间时不应停留在 0px');

  console.log('--- 5. 验证双语 LRC 导出格式化 ---');
  const song = { name: 'Shape of You', artists: 'Ed Sheeran' };
  const rawLrc = `[00:02.50]The club isn't the best place to find a lover\n[00:06.10]So the bar is where I go`;
  const rawTrans = `[00:02.50]俱乐部不是寻找爱人的好去处\n[00:06.10]所以我就去酒吧`;

  const formatted = lyricsMod.formatLrcForDownload(rawLrc, rawTrans, song);
  assert.match(formatted, /\[ti:Shape of You\]/, '应包含歌曲标题标签');
  assert.match(formatted, /\[ar:Ed Sheeran\]/, '应包含歌手标签');
  assert.match(formatted, /\[00:02\.50\]The club isn't the best place to find a lover\n\[00:02\.50\]俱乐部不是寻找爱人的好去处/, '应合并对应时间戳的双语歌词');

  console.log('--- 6. 验证 LRC [offset] 标签解析与硬件延迟校准 ---');
  const lrcWithOffset = `[offset: 500]\n[00:01.00]带偏移的歌词`;
  const parsedWithOffset = lyricsMod.parseLrc(lrcWithOffset);
  assert.equal(parsedWithOffset[0].time, 1.5, '00:01.00 加上 offset:500ms 应为 1.50s');
  assert.equal(lyricsMod.getLyricsLatencyOffset(), 0, '默认硬件缓冲延迟校准应为 0s');

  console.log('✔ 所有歌词双行平滑滚动、零闪烁覆层计算与下载测试全部通过！');
}

test().catch(err => {
  console.error('测试失败:', err);
  process.exit(1);
});
