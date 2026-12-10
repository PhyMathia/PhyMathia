// 讲解方式两轴（T613，2026-12-08）：知识门槛管「能用什么工具」，回应风格管「怎么讲」
// T66 拆分约定：本文件只追加本域用例，改共享 localStorage 键且会 await 的用例须放 serial-*.mjs。
// 本文件全部同步、只读源码，不 await、不写共享键。
import { check, fs } from './_runner.mjs';

export function run() {
// 三份手工同步的手工面靠这两条盯：前端常量必须与后端同措辞（全等，不是"包含"），
// 发送链必须走同一个拼装函数（各处自己拼字符串就会悄悄分叉）。

check('讲解方式：前端常量与 server/config.py 逐字同步（LEVEL_PROMPTS + STYLE_PROMPTS）', () => {
  const py = fs.readFileSync('src/server/config.py', 'utf8');
  const js = fs.readFileSync('src/static/js/config.js', 'utf8');
  // 抠出 Python 的 dict 段，把相邻字符串字面量拼起来（源码里是多行拼接）
  const pyLevels = {};
  const pyStyles = {};
  for (const [name, bucket] of [['LEVEL_PROMPTS', pyLevels], ['STYLE_PROMPTS', pyStyles]]) {
    const start = py.indexOf(name + ' = {');
    if (start < 0) throw new Error('server/config.py 缺少 ' + name);
    // 末档的 `),` 后面直接是 `}`（没有尾随换行）——补一个换行让正则对三档一视同仁
    const seg = py.slice(start, py.indexOf('\n}', start)) + '\n';
    for (const m of seg.matchAll(/"([a-z]+)": \(([\s\S]*?)\),\n/g)) {
      bucket[m[1]] = [...m[2].matchAll(/"((?:[^"\\]|\\.)*)"/g)].map(x => x[1]).join('');
    }
  }
  // 逐常量各自切片：STYLE_LABELS（'default': '默认'）排在 STYLE_PROMPTS 前面，
  // 用同一个大切片会先命中标签行、把「默认」当成风格正文
  const jsBlocks = {
    LEVEL_PROMPTS: js.slice(js.indexOf('const LEVEL_PROMPTS = {'), js.indexOf('const STYLE_LABELS')),
    STYLE_PROMPTS: js.slice(js.indexOf('const STYLE_PROMPTS = {'), js.indexOf('const DEFAULT_LEVEL')),
  };
  for (const [pyName, bucket] of [['LEVEL_PROMPTS', pyLevels], ['STYLE_PROMPTS', pyStyles]]) {
    const jsBlock = jsBlocks[pyName];
    const keys = Object.keys(bucket);
    if (keys.length < 3) throw new Error(pyName + ' 解析失败（只抠到 ' + keys.length + ' 档）');
    for (const key of keys) {
      const lit = JSON.stringify(bucket[key]).replace(/^"|"$/g, '');
      const re = new RegExp("'" + key + "':\\s*'((?:[^'\\\\]|\\\\.)*)'");
      const hit = jsBlock.match(re);
      if (!hit) throw new Error('前端 config.js 缺 ' + pyName + '.' + key);
      // JS 单引号串里的中文与标点逐字一致；两边的全/半角括号必须完全对齐
      if (hit[1] !== lit) {
        throw new Error(pyName + '.' + key + ' 前后端文案已分叉：\n  后端 ' + lit.slice(0, 60) + '\n  前端 ' + hit[1].slice(0, 60));
      }
    }
  }
  return true;
});

check('讲解方式：所有发送点都走 getPedagogySuffix，没有各自拼档位字符串', () => {
  const files = [
    'src/static/js/graph-interact.js',
    'src/static/js/chat-features.js',
  ];
  for (const f of files) {
    const src = fs.readFileSync(f, 'utf8');
    if (!src.includes('getPedagogySuffix(')) throw new Error(f + ' 未接入 getPedagogySuffix');
    // 旧口径：把档位文本塞进 system 或写死「难度要求：」
    for (const banned of ["role: 'system', content: getLevelPrompt()", "role: 'system', content: getLevelOnlyPrompt()"]) {
      if (src.includes(banned)) throw new Error(f + ' 仍把档位文本放进 system：' + banned);
    }
  }
  // 只有门槛这一轴该进产题/摘要链路（风格会变成少出题、摘要变短）
  const quiz = fs.readFileSync('src/static/js/quiz-ai.js', 'utf8');
  if (!quiz.includes('getLevelOnlyPrompt()')) throw new Error('quiz-ai 应只用门槛一轴');
  if (quiz.includes('.replace(/\\{\\{LEVEL_PROMPT\\}\\}/g, getLevelPrompt())')) {
    throw new Error('quiz-ai 的出题/审题误接了风格（会按「简洁」少出题）');
  }
  return true;
});

check('讲解方式：面板四档风格 + 自定义输入框 + 三档门槛都在页面上', () => {
  const html = fs.readFileSync('src/static/index.html', 'utf8');
  const panel = html.slice(html.indexOf('id="levelPanel"'), html.indexOf('id="themePanel"'));
  for (const token of [
    'data-level="middle"', 'data-level="university"', 'data-level="research"',
    'data-style="default"', 'data-style="intuitive"', 'data-style="concise"', 'data-style="rigorous"',
    'id="customStyleInput"', 'maxlength="500"',
  ]) {
    if (!panel.includes(token)) throw new Error('讲解方式面板缺 ' + token);
  }
  // 风格钮必须是 button：input 旁边误用 div 会被外点关闭监听当面板内点击漏判
  if (!/class="style-chip[^"]*" data-style="concise"/.test(panel)) {
    throw new Error('风格钮缺 style-chip 载体（样式与选中态都挂它）');
  }
  if (!panel.includes('onclick="event.stopPropagation(); setStyle(')) {
    throw new Error('点风格必须 stopPropagation——否则外点关闭监听会把面板关掉');
  }
  return true;
});

check('讲解方式：查看器固定默认档（只读产物不读 localStorage）', () => {
  const shims = fs.readFileSync('src/static/js/viewer-shims.js', 'utf8');
  for (const token of ["window.currentStyle = 'default';", "window.currentCustomStyle = '';"]) {
    if (!shims.includes(token)) throw new Error('viewer-shims 缺 ' + token);
  }
  // viewer 子集不载 harness/settings，但 config.js 在——常量必须齐（否则退出预设时键未定义）
  const cfg = fs.readFileSync('src/static/js/config.js', 'utf8');
  for (const token of ['const STYLE_PROMPTS =', 'const CUSTOM_STYLE_MAX_LEN = 500', 'function getPedagogySuffix(']) {
    if (!cfg.includes(token)) throw new Error('config.js 缺 ' + token);
  }
  return true;
});

check('讲解方式：顶栏风格芯片的选中态走 .style-chip 选择器', () => {
  const ui = fs.readFileSync('src/static/js/ui.js', 'utf8');
  const start = ui.indexOf('function updateStyleUI()');
  const end = ui.indexOf('function setLevel(', start);
  if (start < 0 || end < 0) throw new Error('ui.js 找不到 updateStyleUI/setLevel');
  const fn = ui.slice(start, end);
  // 风格钮是 .style-chip（门槛三档才是 .level-option）：选择器写错时芯片
  // 永远停在 index.html 硬编码的「默认」高亮，设置页却按 localStorage 显示已切换。
  if (!fn.includes('.style-chip[data-style]')) {
    throw new Error('updateStyleUI 未选 .style-chip[data-style]：顶栏风格高亮不跟随选择');
  }
  return true;
});

check('讲解方式：prompt 格式发送点都带 style + custom_style', () => {
  // 服务端 build_pedagogy_suffix 只认 payload 的 level/style/custom_style，
  // 少传任何一段都会静默回落默认档（2026-12-09 实测：风格切了但回答不变）。
  const models = fs.readFileSync('src/static/js/models.js', 'utf8');
  const start = models.indexOf('async function proxyChat(');
  const end = models.indexOf('\nloadUserModels();', start);
  if (start < 0 || end < 0) throw new Error('models.js 找不到 proxyChat');
  const proxy = models.slice(start, end);
  for (const field of ['style:', 'custom_style:']) {
    if (!proxy.includes(field)) throw new Error('proxyChat 未带 ' + field + '——风格/自定义偏好到不了服务端');
  }
  // 模块生成（graph-workflow-generate）与配方工坊试跑（graph-workshop）
  // 是 proxyChatWithModel 的 prompt 直发点，不经过 proxyChat，各查一次。
  for (const f of ['src/static/js/graph-workflow-generate.js', 'src/static/js/graph-workshop.js']) {
    const src = fs.readFileSync(f, 'utf8');
    for (const field of ['style:', 'custom_style:']) {
      if (!src.includes(field)) throw new Error(f + ' 的 prompt 直发缺 ' + field);
    }
  }
  return true;
});
}
