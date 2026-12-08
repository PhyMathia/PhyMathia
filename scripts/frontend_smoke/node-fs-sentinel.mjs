// 渲染态编辑 v2 · 私有块哨兵层（node-fs-sentinel.js，P2 2026-12-08）行为契约。
// 上游计划 §4-P2 的验收清单：相邻块、公式内裸 <、公式内哨兵样字符串、列表内、引用内、
// 哨兵丢失/重复/顺序变化、纯文本无块；另加围栏优先（代码块里的 <formula> 不许被哨兵化）
// 与表格整体哨兵（P0 实测表格必被 Muya 重排）。纯函数，全部同步。
import { check, sandbox, fs } from './_runner.mjs';

export function run() {
  const sent = sandbox.nodeFsSentinelize;
  const restore = sandbox.nodeFsRestore;
  const must = () => {
    if (typeof sent !== 'function' || typeof restore !== 'function') {
      throw new Error('哨兵 API 未挂出（node-fs-sentinel.js 未进 app.js？）');
    }
  };
  const round = (src) => {
    const s = sent(src);
    const r = restore(s.text, s.map);
    return { s, r };
  };
  const assertExact = (src, label) => {
    const { s, r } = round(src);
    if (!r.ok) throw new Error((label || '往返') + ' 还原失败：' + r.reason);
    if (r.src !== src) throw new Error((label || '往返') + ' 不逐字节一致');
    return s;
  };

  check('node-fs-sentinel: 符号挂出且构建顺序在编辑件之前（entries 与 app.js 双在场）', () => {
    must();
    const bf = fs.readFileSync('scripts/build_frontend.mjs', 'utf8');
    const sentAt = bf.indexOf("'node-fs-sentinel.js'");
    const editAt = bf.indexOf("'node-fs-edit.js'");
    if (sentAt < 0 || editAt < 0 || sentAt > editAt) return false;
    const code = fs.readFileSync('src/static/dist/app.js', 'utf8');
    if (!code.includes('nodeFsSentinelize') || !code.includes('nodeFsRestore')) return false;
    return true;
  });

  check('node-fs-sentinel: 纯文本无块——text 原样、map 为空、往返逐字节一致', () => {
    must();
    const src = '这是一段普通文字，没有任何私有块。\n\n第二段也没有公式和表格。';
    const { s, r } = round(src);
    if (!s.ok || s.map.length !== 0) throw new Error('无块内容被扫出了块：' + JSON.stringify(s.map));
    if (s.text !== src) throw new Error('无块内容的文本被改了');
    if (!r.ok || r.src !== src) throw new Error('无块内容往返不一致');
    return true;
  });

  check('node-fs-sentinel: 相邻两块（中间只有一个换行）——各一枚哨兵，还原不吞并', () => {
    must();
    const src = '<formula>a</formula>\n<formula>b</formula>';
    const { s } = round(src);
    if (s.map.length !== 2 || s.map[0].kind !== 'formula' || s.map[1].kind !== 'formula') {
      throw new Error('相邻两块的块表不对：' + JSON.stringify(s.map));
    }
    if ((s.text.match(/\u0000PHY\d+\u0000/g) || []).length !== 2) throw new Error('哨兵数量不对');
    assertExact(src, '相邻两块');
    return true;
  });

  check('node-fs-sentinel: 公式内含裸 <（T421 回归）——整条公式一个块，还原逐字节一致', () => {
    must();
    const src = '增量得到：\n<formula>\\mathbb P(a<X\\le b,\\;c<Y\\le d)=F_{X,Y}(b,d)</formula>\n当 \\(f_Y(y)>0\\) 时';
    const s = assertExact(src, '裸 < 公式');
    if (s.map.length !== 1) throw new Error('裸 < 公式被拆成了 ' + s.map.length + ' 块');
    return true;
  });

  check('node-fs-sentinel: 公式内含哨兵样字符串——内层字面串不参与还原扫描', () => {
    must();
    const src = '<formula>x + \u0000PHY9\u0000</formula>';
    const s = assertExact(src, '哨兵样字符串');
    if (s.map.length !== 1 || s.map[0].src !== src) throw new Error('公式块原文不完整');
    return true;
  });

  check('node-fs-sentinel: 散文里的哨兵样字符串也包成块——不许被 restore 误当自己的哨兵', () => {
    must();
    const src = '前文 \u0000PHY7\u0000 后文';
    const s = assertExact(src, '散文哨兵样字符串');
    if (s.map.length !== 1 || s.map[0].kind !== 'literal') throw new Error('字面串没被单独保护');
    return true;
  });

  check('node-fs-sentinel: 块在列表项内——行内公式整块换哨兵，列表壳不动', () => {
    must();
    const src = '- 第一项\n  含公式 <formula>a=b</formula> 的说明\n- 第二项';
    const s = assertExact(src, '列表内公式');
    if (s.map.length !== 1) throw new Error('列表内公式块数不对：' + s.map.length);
    return true;
  });

  check('node-fs-sentinel: 块在引用内——引用前缀与公式一起保持原样', () => {
    must();
    const src = '> 引用开头\n>\n> <formula>c=d</formula>';
    const s = assertExact(src, '引用内公式');
    if (s.map.length !== 1) throw new Error('引用内公式块数不对：' + s.map.length);
    return true;
  });

  check('node-fs-sentinel: 围栏优先——普通代码块里的 <formula> 字样不许被哨兵化', () => {
    must();
    const src = '```js\nconst s = "<formula>x</formula>";\n```';
    const { s, r } = round(src);
    if (s.map.length !== 0) throw new Error('代码围栏里的字样被哨兵化了');
    if (s.text !== src) throw new Error('代码围栏内容被改了');
    if (!r.ok || r.src !== src) throw new Error('代码围栏往返不一致');
    return true;
  });

  check('node-fs-sentinel: mermaid 围栏整体一枚哨兵——围栏内外正文都不进 Muya', () => {
    must();
    const src = '前文\n\n```mermaid\ngraph TD\n  A-->B\n```\n\n后文';
    const s = assertExact(src, 'mermaid 围栏');
    if (s.map.length !== 1 || s.map[0].kind !== 'mermaid' || s.map[0].src.indexOf('graph TD') < 0) {
      throw new Error('mermaid 围栏块表不对：' + JSON.stringify(s.map));
    }
    return true;
  });

  check('node-fs-sentinel: viz 正文自带 ```html 代码块也整块保护——不被「围栏优先」漏掉', () => {
    must();
    const src = '前文\n\n<viz>\n## 交互探索\n\n```html\n<!DOCTYPE html>\n<html><body>演示</body></html>\n```\n</viz>\n\n后文';
    const s = assertExact(src, 'viz 内嵌代码块');
    if (s.map.length !== 1 || s.map[0].kind !== 'viz') {
      throw new Error('viz 被内层代码围栏误伤：' + JSON.stringify(s.map.map((b) => b.kind)));
    }
    return true;
  });

  check('node-fs-sentinel: 未闭合 <formula>（生成中断的存量内容）——从开标签保护到文末，不许留给 Muya', () => {
    must();
    const src = '正常正文。\n\n<formula>\\nabla\\times\\mathbf{E}=-\\frac{\\partial\\mathbf{B}}{\\partial t}';
    const s = assertExact(src, '未闭合公式');
    if (s.map.length !== 1 || s.map[0].kind !== 'formula-unclosed') {
      throw new Error('未闭合公式没被保护：' + JSON.stringify(s.map));
    }
    if (!s.text.endsWith('\u0000PHY0\u0000')) throw new Error('未闭合块应从开标签保护到文末');
    return true;
  });

  check('node-fs-sentinel: GFM 管道表整体哨兵化（P0：Muya 必重排整表），无边框写法也认', () => {
    must();
    const pipe = '前文\n\n| 甲 | 乙 |\n|---|---|\n| 1 | 2 |\n\n后文';
    const s1 = assertExact(pipe, '带边框表格');
    if (s1.map.length !== 1 || s1.map[0].kind !== 'table') throw new Error('带边框表格没被整体保护');
    const bare = '甲 | 乙\n--- | ---\n1 | 2';
    const s2 = assertExact(bare, '无边框表格');
    if (s2.map.length !== 1 || s2.map[0].kind !== 'table') throw new Error('无边框表格没被整体保护');
    return true;
  });

  check('node-fs-sentinel: 表格里的公式不拆块；代码围栏里的表格字样不进哨兵表', () => {
    must();
    const inCell = '| 公式 | 值 |\n|---|---|\n| <formula>a<b</formula> | 1 |';
    const s1 = assertExact(inCell, '表格内公式');
    if (s1.map.length !== 1 || s1.map[0].kind !== 'table') throw new Error('表格内公式被拆成了 ' + s1.map.length + ' 块');
    const inCode = '```md\n| a | b |\n|---|---|\n```\n\n```mermaid\nflowchart LR\n```';
    const s2 = assertExact(inCode, '代码围栏里的表格');
    if (s2.map.length !== 1 || s2.map[0].kind !== 'mermaid') {
      throw new Error('代码围栏里的表格被误伤：' + JSON.stringify(s2.map));
    }
    return true;
  });

  check('node-fs-sentinel: 还原负向——丢失/重复/顺序颠倒/未知序号四路都必须 ok:false', () => {
    must();
    const src = '甲<formula>x</formula>乙<formula>y</formula>丙';
    const s = sent(src);
    if (s.map.length !== 2) throw new Error('夹具应有 2 块');
    const tok0 = '\u0000PHY0\u0000';
    const tok1 = '\u0000PHY1\u0000';
    const missing = restore(s.text.replace(tok1, ''), s.map);
    if (missing.ok || String(missing.reason).indexOf('丢失') < 0) throw new Error('哨兵丢失没被拒：' + JSON.stringify(missing));
    // 两块都在、但 PHY0 出现两次：重复与丢失同时命中时，丢失优先报——这里用
    // 「重复且不丢」的构造：0、0、1（原文本再插一枚 PHY0）
    const dupText = s.text.replace(tok0, tok0 + tok0);
    const dup = restore(dupText, s.map);
    if (dup.ok || String(dup.reason).indexOf('重复') < 0) throw new Error('哨兵重复没被拒：' + JSON.stringify(dup));
    const order = restore(s.text.replace(tok0, '@@').replace(tok1, tok0).replace('@@', tok1), s.map);
    if (order.ok || String(order.reason).indexOf('顺序') < 0) throw new Error('顺序颠倒没被拒：' + JSON.stringify(order));
    const unknown = restore(s.text + '\u0000PHY9\u0000', s.map);
    if (unknown.ok || String(unknown.reason).indexOf('未知') < 0) throw new Error('未知哨兵没被拒：' + JSON.stringify(unknown));
    return true;
  });

  check('node-fs-sentinel: 空输入/空映射不炸——空文返回空块表，空映射对空文本放行', () => {
    must();
    for (const v of [null, undefined, '']) {
      const s = sent(v);
      if (!s.ok || s.map.length !== 0 || s.text !== '') throw new Error('空输入口径变了：' + JSON.stringify(v));
    }
    const r = restore('', []);
    if (!r.ok || r.src !== '') throw new Error('空映射还原空文本失败');
    return true;
  });
}
