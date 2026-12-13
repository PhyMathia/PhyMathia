// ===== PhyMathia 对话扩展：知识提取、可视化与书签 =====
// 2026-09-25 线性主聊天退役：regenerateResponse（线性气泡重生成）与
// renderAssistantContent（线性气泡渲染）随管线删除，恢复见 docs/dev/linear-chat-retired.md

    // ===== Auto Extract after AI response =====

    // 回退 $..$ 扫描前剥掉 <viz> 块与代码围栏：里面的 $ 属于演示物料/代码（JS 模板串
    // $${x}、shell $HOME），不是公式标注——实测曾把「${r.p}</b> 和$」当公式提走。
    // 标记优先哲学：<formula> 才是权威标注，回退只为没按约定标注的旧模型兜底，宁缺勿滥。
    // 与后端 knowledge._strip_formula_scan_noise 同口径。
    function _stripFormulaScanNoise(content) {
      let s = String(content || '').replace(/<viz-spec(?:\s[^>]*)?>[\s\S]*?<\/viz-spec>/gi, ' ');
      s = s.replace(/<viz>[\s\S]*?<\/viz>/gi, ' ');
      s = s.replace(/```[\s\S]*?```/g, ' ');
      // 未闭合围栏/<viz>/<viz-spec>（流截断）：其后是代码尾，同样不参与扫描
      const openIdx = s.search(/```|<viz[>\s]|<viz-spec/i);
      if (openIdx >= 0) s = s.slice(0, openIdx);
      return s;
    }

    // 未闭合 <formula>（流式截断/模型漏闭合）补捞：渲染层从标签处截断显示，提取层
    // 同位兜底——只收标签后到行尾的尾段，且必须过闸门＋花括号配平＋不以悬空命令/
    // 上下标符结尾（截断常发生在公式中间，残缺 LaTeX 宁可不收）。与后端
    // knowledge._salvage_unclosed_formula 同口径。
    function _salvageUnclosedFormula(content) {
      const text = String(content || '');
      const m = /<formula>(?![\s\S]*<\/formula>)/i.exec(text);
      if (!m) return '';
      // 与渲染层同款围栏保护：未闭合标签在代码围栏内＝字面文本，不是标注
      if ((text.slice(0, m.index).match(/```/g) || []).length % 2 === 1) return '';
      let tail = text.slice(m.index + m[0].length);
      const nl = tail.indexOf('\n');
      if (nl >= 0) tail = tail.slice(0, nl);
      tail = tail.trim();
      if (!tail) return '';
      if (/[\\^_{,]$/.test(tail)) return '';
      // 尾 token 是裸的吃参数命令（\frac、\sqrt 等）：参数还没写出来＝截断在公式中段
      if (/\\(frac|dfrac|tfrac|sqrt|text|textrm|textbf|mathrm|mathbf|mathit|vec|hat|bar|tilde|overline|underline|dot|ddot|left|right|begin|end)$/.test(tail)) return '';
      let depth = 0;
      for (const ch of tail) {
        if (ch === '{') depth += 1;
        else if (ch === '}') depth -= 1;
        if (depth < 0) return '';
      }
      return depth === 0 ? tail : '';
    }

    function extractLocalFormulas(content) {
      const formulas = [];
      const addFormula = (expr) => {
        const normalized = _normalizeFormulaLatex(expr);
        const latex = _stripFormulaDelimiters(normalized);
        if (latex && _looksLikeFormula(latex) && !formulas.includes(normalized)) {
          formulas.push(normalized);
        }
      };

      // 标记优先：AI 按约定标注的 <formula>…</formula> 是唯一权威来源
      const tagged = content.match(/<formula>[\s\S]*?<\/formula>/gi) || [];
      for (const match of tagged) addFormula(match.replace(/<\/?formula>/gi, ''));
      // 一条闭合标注都没有、但存在未闭合开标签时，按渲染层截断位补捞
      if (formulas.length === 0) {
        const salvaged = _salvageUnclosedFormula(content);
        if (salvaged) addFormula(salvaged);
      }
      if (formulas.length === 0) {
        // 回退扫描只看正文（剥 viz/代码围栏）；$$…$$ 与 \[…\] 允许多行（2026-10-12 前
        // 正则不跨行，多行块公式整块漏提），行内 $…$ 仍限单行
        const scanText = _stripFormulaScanNoise(content);
        const fallback = /\$\$([\s\S]+?)\$\$|\\\((.+?)\\\)|\\\[([\s\S]+?)\\\]|\$([^$\n]+)\$/g;
        let match;
        while ((match = fallback.exec(scanText)) && formulas.length < 8) {
          addFormula(match.slice(1).find(Boolean) || '');
        }
      }
      return formulas.slice(0, 8);
    }

    function buildFormulaTags(content, formulas) {
      const sections = parseXmlSections(content);
      const result = {};
      for (const formula of formulas) {
        const stripped = _stripFormulaDelimiters(formula);
        const tags = [];
        if ((sections.physics || '').includes(stripped)) tags.push('物理');
        if ((sections.math || '').includes(stripped)) tags.push('数学');
        if (tags.length) result[formula] = tags;
      }
      return result;
    }

    function describeFormula(latex, summary, concept) {
      const clean = _stripFormulaDelimiters(_normalizeFormulaLatex(latex))
        .replace(/\s+/g, ' ')
        .trim();
      const rules = [
        [/(\\sum|\\int).*e\^/i, '傅里叶级数/变换：用指数基元把信号分解为频率成分'],
        [/\\sum/, '傅里叶级数：用离散频率谐波叠加表示周期信号'],
        [/\\int/, '傅里叶变换：把信号分解为连续频率分量的积分表示'],
        [/^F\s*=\s*-?\s*k\s*x/, '胡克定律：回复力与位移大小成正比、方向相反'],
        [/^T\s*=\s*2\\pi\\sqrt\{\\frac\{m\}\{k\}\}/, '简谐运动周期由质量与劲度系数决定'],
        [/^f\s*=\s*1\s*\/\s*T/, '频率是周期的倒数'],
        [/\\omega\s*=\s*\\sqrt\{\\frac\{k\}\{m\}\}/, '角频率由劲度系数与质量共同决定'],
        [/E\s*=\s*\\frac\{1\}\{2\}kA\^2/, '简谐运动总机械能与振幅平方成正比'],
        [/v\(t\).*\\sin/, '速度随时间呈正弦变化，相位落后于位移'],
        [/a\(t\).*\\omega\^2.*x/, '加速度与位移反向且成正比'],
        [/x\(t\).*\\cos/, '位移随时间余弦变化，A 为振幅'],
        [/\\frac\{d\^2x\}\{dt\^2\}.*\\omega\^2.*x/, '二阶线性微分方程：加速度与位移成正比且反向'],
      ];
      for (const [regex, description] of rules) {
        if (regex.test(clean)) return description;
      }
      if (concept && concept !== '相关公式') {
        const cleanConcept = String(concept)
          .replace(/的?(本质|原理|物理意义|数学意义|数学本质|含义|解释|相关公式)$/, '')
          .trim();
        return `${cleanConcept}相关公式：用于描述${cleanConcept}的定量关系`;
      }
      return '该公式用于描述物理量之间的定量关系';
    }

    // 本地兜底的展示用摘要模板（P4 方案 C，离线确定性）：
    // 「{title}」：{首个公式含义（describeFormula 本地规则路径）}（{分类}）；
    // 无公式退化为「{title}」：{分类}知识点。标题与公式含义随条目变化，
    // 保证不同公式/概念的本地摘要至少文案不同（不再共用同一句整卡摘要）。
    // 与后端 _local_knowledge_summary（knowledge.py）逐字同口径，
    // 合并保优按 summarySource 等级天然兼容。
    // 超长（>120）时按预算压缩标题保结构（「」/含义/分类括注保持完整），
    // 概念回退含义以标题为原料（≈2×标题长），收紧时先用 24 字标题上限压含义；
    // 末位 120 硬截断仅作兜底——不改变原本就适配的短标题输出（审查修复）。
    function _buildLocalKnowledgeSummary(title, formulas, category) {
      const t = String(title || '').trim();
      const label = category === 'physics' ? '物理' : category === 'math' ? '数学' : '其他';
      const firstFormula = (formulas || []).find(f => String(f || '').trim());
      const meaning = firstFormula ? String(describeFormula(firstFormula, '', t) || '').trim() : '';
      if (meaning) {
        let summary = `「${t}」：${meaning}（${label}）`;
        if (summary.length > 120) {
          const m2 = String(describeFormula(firstFormula, '', t.slice(0, 24)) || '').trim() || meaning;
          const budget = Math.max(120 - m2.length - label.length - 5, 1); // 固定开销：「」：（）共 5 字
          summary = `「${t.slice(0, budget)}」：${m2}（${label}）`;
        }
        return summary.slice(0, 120);
      }
      let summary = `「${t}」：${label}知识点`;
      if (summary.length > 120) {
        const budget = Math.max(120 - label.length - 6, 1); // 固定开销：「」：知识点共 6 字
        summary = `「${t.slice(0, budget)}」：${label}知识点`;
      }
      return summary.slice(0, 120);
    }

    function _isSocraticFollowup(content) {
      const text = String(content || '');
      if (!/<socratic_meta\b/i.test(text)) return false;
      return !/(<physics>|<math>|<graph>|<extend>|PhyMathia\s*学习卡片)/i.test(text);
    }

    // 推理泄漏判定（与后端 knowledge._looks_like_reasoning_leak 同口径）：正文其实是
    // 模型思维链时不做本地提取——否则「用户要求：…」这类假标题会进 localStorage，
    // 再被 15 秒并集同步推给服务端（图上会长出虚假共享概念）。
    const LEAK_MARKERS = ['用户要求', '当前分支类型', '注意上下文', '必须只输出', '分支标签是', '我认为这里应该', '规则说', '这属于'];
    const ECHO_MARKERS = ['标签包裹', '尽量少公式', '探索回答簇', '苏格拉底追问', '分支类型', '局部节点'];
    function _looksLikeReasoningLeak(content) {
      const head = String(content || '').slice(0, 300);
      if (!head.trim()) return false;
      let hits = 0;
      for (const m of LEAK_MARKERS) if (head.indexOf(m) >= 0) hits++;
      for (const m of ECHO_MARKERS) if (head.indexOf(m) >= 0) hits++;
      return hits >= 2;
    }

    function extractLocalKnowledge(messages) {
      const assistant = [...messages].reverse().find(message =>
        message.role === 'assistant' && (message.content || '').trim()
      );
      if (!assistant) return [];

      const content = String(assistant.content || '');
      if (_isSocraticFollowup(content)) return [];
      if (assistant.branchType && ['followup', 'confused', 'socratic'].includes(assistant.branchType)) return [];
      if (_looksLikeReasoningLeak(content)) {
        // 整轮不提取（与后端同判），但**不能静默**：用户看到的是「我明明学过这个概念，
        // 大陆/知识库却没有」。记下原因，由 autoExtractKnowledge 明确告知并给出办法。
        _knowledgeSkipReason = 'reasoning_leak';
        console.log('Skip local knowledge extraction: reasoning leak');
        return [];
      }
      _knowledgeSkipReason = '';
      const formulas = extractLocalFormulas(content);
      const formulaTags = buildFormulaTags(content, formulas);
      const allTitles = [...content.matchAll(/^#{1,3}\s+(.+?)\s*$/gm)]
        .map(match => match[1].trim())
        .filter(Boolean);
      const moduleHeading = /(物理直觉|数学本质|物理视角|数学视角|知识图谱|延伸思考|进阶学习(?:方向)?|苏格拉底追问|学习方向)/;
      const usefulTitles = allTitles.filter(title => !moduleHeading.test(title));
      const cardTitle = usefulTitles.find(title => /PhyMathia\s*学习卡片/.test(title));
      let title = (cardTitle || usefulTitles[0] || '')
        .replace(/^.*?PhyMathia\s*学习卡片\s*[:：]\s*/i, '')
        .replace(/的?(物理直觉|数学本质|物理视角|数学视角|知识图谱|延伸思考|进阶学习(?:方向)?|苏格拉底追问|学习方向|相关公式)$/g, '')
        .replace(/的?(物理直觉|数学本质|物理视角|数学视角|知识图谱|延伸思考|进阶学习(?:方向)?|苏格拉底追问|学习方向|相关公式)$/g, '')
        .replace(/的?(本质|原理|物理意义|数学意义|数学本质|含义|解释|相关公式)$/, '')
        .replace(/^[🔬📐🧠💡🗺️]+\s*/, '')
        .trim();
      if (!title) {
        const fallbackText = content
          .replace(/<[^>]+>/g, ' ')
          .replace(/^\s*#{1,3}\s*(?:[🔬📐🧠💡🗺️]+\s*)?(?:物理视角|数学视角|物理直觉|数学本质|知识图谱|延伸思考)\s*/, '')
          .replace(/\s+/g, ' ')
          .trim();
        const conceptMatch = fallbackText.match(/^([^，。；、]{2,24})是/);
        title = conceptMatch ? conceptMatch[1] : fallbackText.slice(0, 40);
      }
      // 章节号是回答的结构，不是概念名（与后端同口径剥掉）；剥完仍像指令句回显/整句
      // 的，整条不建——本地兜底宁缺勿滥，脏标题会一路流到知识面板与大陆投影
      if (typeof _stripKnowledgeSection === 'function') title = _stripKnowledgeSection(title);
      if (!title) return [];
      if (typeof _isJunkKnowledgeTitle === 'function' && _isJunkKnowledgeTitle(title)) return [];

      const sample = content.slice(0, 2000);
      const hasMath = /(方程|函数|导数|积分|矩阵|几何|代数|微分|定理|证明|数学)/.test(sample);
      const hasPhysics = /(物理|力学|电磁|光学|热|振动|波|场|力|能量|实验)/.test(sample);
      const category = hasPhysics && !hasMath ? 'physics' : hasMath && !hasPhysics ? 'math' : hasMath ? 'math' : 'other';
      const summaryMatch = content.match(/<summary>([\s\S]*?)<\/summary>/i);
      // 整卡摘要原文（<summary> 优先，回退正文头 120 字）：仅作画布定位锚点（P2 契约）
      const anchorSummary = (summaryMatch ? summaryMatch[1] : content)
        .replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);
      // 展示用摘要（P4 模板化）：「{title}」+ 首个公式含义（本地规则路径）+ 分类，
      // 不同公式/概念文案不同；无模型/弱网时不再千篇一律
      const summary = _buildLocalKnowledgeSummary(title, formulas, category);
      let mathTagCount = 0;
      let physicsTagCount = 0;
      for (const tags of Object.values(formulaTags || {})) {
        if (tags.includes('数学')) mathTagCount += 1;
        if (tags.includes('物理')) physicsTagCount += 1;
      }
      const moduleKey = mathTagCount > physicsTagCount
        ? 'math'
        : physicsTagCount > mathTagCount
          ? 'physics'
          : mathTagCount
            ? 'math'
            : physicsTagCount
              ? 'physics'
              : category === 'math'
                ? 'math'
                : category === 'physics'
                  ? 'physics'
                  : 'answer';

      return [{
        title: title.slice(0, 80),
        category,
        tags: [category === 'physics' ? '物理' : category === 'math' ? '数学' : '其他'],
        summary,
        // 整卡摘要原文仅作画布定位锚点（P4 起展示摘要为模板文案，两者分离）
        anchorSummary,
        summarySource: 'local',
        formulas,
        formulaTags,
        moduleKey,
      }];
    }

    function _formulaModuleKeyFromItem(item, latex) {
      const formulaTags = item.formulaTags && item.formulaTags[latex];
      if (formulaTags) {
        if (formulaTags.includes('数学')) return 'math';
        if (formulaTags.includes('物理')) return 'physics';
      }
      if (item.moduleKey && item.moduleKey !== 'answer') return item.moduleKey;
      const tags = item.tags || [];
      if (tags.includes('数学')) return 'math';
      if (tags.includes('物理')) return 'physics';
      if (item.category === 'math') return 'math';
      if (item.category === 'physics') return 'physics';
      return '';
    }

    function saveExtractedFormulas(sessionId, items, messages, descriptions = {}, opts = {}) {
      const formulas = [];
      const lastAssistant = [...(messages || [])].reverse().find(m => m.role === 'assistant');
      const messageId = lastAssistant ? String(lastAssistant.timestamp || '') : '';
      const nodeIdByModuleKey = (opts && opts.nodeIdByModuleKey) || {};
      for (const item of items || []) {
        for (const latex of item.formulas || []) {
          const normalizedLatex = _normalizeFormulaLatex(latex);
          const modelMeaning = String(
            descriptions[normalizedLatex] ||
            descriptions[_stripFormulaDelimiters(normalizedLatex)] ||
            ''
          ).trim();
          const formulaModuleKey = _formulaModuleKeyFromItem(item, latex);
          formulas.push({
            latex,
            concept: item.title,
            meaning: modelMeaning || describeFormula(latex, item.summary, item.title),
            meaningSource: modelMeaning ? 'model' : 'local',
            topic: '',
            related: (item.formulaTags && item.formulaTags[latex]) || item.tags || [],
            sessionId,
            messageId,
            moduleKey: formulaModuleKey,
            nodeId: (nodeIdByModuleKey[formulaModuleKey] || ''),
            createdAt: Date.now(),
          });
        }
      }
      if (formulas.length > 0) saveFormulasToServer(formulas);
    }

    async function requestKnowledgeExtraction(payload) {
      const resp = await fetch('/api/extract_knowledge', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(memoryWithDevice(payload))
      });
      if (!resp.ok) return { items: [], descriptions: {}, summaries: {} };
      const data = await resp.json();
      // 画像固化反馈：候选转正时提示一句 + 刷新侧边栏红点（记忆「看得见」）
      if (data && data.profile && Array.isArray(data.profile.promoted) && data.profile.promoted.length) {
        if (typeof memoryNotifyPromoted === 'function') memoryNotifyPromoted(data.profile.promoted);
        if (typeof memoryRefreshCache === 'function') memoryRefreshCache();
      }
      return { items: data.items || [], descriptions: data.descriptions || {}, summaries: data.summaries || {} };
    }

    function _knowledgeDedupKey(title) {
      return String(title || '')
        .replace(/^#+\s*/, '')
        .replace(/^.*?PhyMathia\s*学习卡片\s*[:：]\s*/i, '')
        .replace(/的?(物理直觉|数学本质|物理视角|数学视角|知识图谱|延伸思考|进阶学习(?:方向)?|苏格拉底追问|学习方向)$/g, '')
        .replace(/的?(本质|原理|物理意义|数学意义|数学本质|含义|解释|相关公式)$/g, '')
        .replace(/^[🔬📐🧠💡🗺️]+\s*/, '')
        .replace(/[，。；、：:()（）\[\]【】\s]+/g, '')
        .toLowerCase()
        .trim();
    }

    function _mergeUniqueValues(base, extra) {
      return Array.from(new Set([...(base || []), ...(extra || [])].filter(Boolean)));
    }

    function _knowledgeModuleKeyFallback(item) {
      if (item.moduleKey && item.moduleKey !== 'answer') return item.moduleKey;
      const tags = item.tags || [];
      if (tags.includes('数学')) return 'math';
      if (tags.includes('物理')) return 'physics';
      if (item.category === 'math') return 'math';
      if (item.category === 'physics') return 'physics';
      return 'answer';
    }

    // 摘要来源保优等级：manual > model > local（旧数据无 summarySource 视为 local）
    function _summarySourceRank(source) {
      return source === 'manual' ? 0 : source === 'model' ? 1 : 2;
    }

    function saveExtractedKnowledgeItems(sessionId, messages, items, updateExisting = false, opts = {}) {
      if (!items || items.length === 0) return;

      const lastAssistant = [...messages].reverse().find(m => m.role === 'assistant');
      const messageId = lastAssistant ? (lastAssistant.timestamp || '') : '';
      const nodeIdByModuleKey = (opts && opts.nodeIdByModuleKey) || {};
      const existingItems = getKnowledgeItems();
      let changed = false;
      const messageItems = Object.values(existingItems).filter(e =>
        e.sessionId === sessionId && String(e.messageId || '') === String(messageId)
      );

      for (const item of items) {
        const titleKey = _knowledgeDedupKey(item.title);
        const existing = Object.values(existingItems).find(e =>
          e.sessionId === sessionId && _knowledgeDedupKey(e.title) === titleKey
        ) || (updateExisting && items.length === 1 && messageItems.length === 1 ? messageItems[0] : null);
        if (existing) {
          const keepManualSource = existing.source === 'manual';
          // 摘要保优（P2）：manual > model > local，同源才比长度；
          // 空摘要永不覆盖非空摘要——修复「手动摘要被更长的 AI 摘要覆盖」
          const incomingSummary = String(item.summary || '').trim();
          const existingSummary = String(existing.summary || '').trim();
          const incomingSrc = item.summarySource || 'local';
          const existingSrc = existing.summarySource || 'local';
          let nextSummary = existing.summary;
          let nextSummarySource = existingSrc;
          if (incomingSummary) {
            if (!existingSummary
              || _summarySourceRank(incomingSrc) < _summarySourceRank(existingSrc)
              || (incomingSrc === existingSrc && incomingSummary.length > existingSummary.length)) {
              // 旧数据无 anchorSummary 时，被替换的旧摘要先落为定位锚点
              if (!existing.anchorSummary && existingSummary) existing.anchorSummary = existing.summary;
              nextSummary = item.summary;
              nextSummarySource = incomingSrc;
            }
          }
          Object.assign(existing, {
            category: item.category || existing.category,
            tags: _mergeUniqueValues(existing.tags, item.tags),
            summary: nextSummary,
            summarySource: nextSummarySource,
            anchorSummary: existing.anchorSummary || item.anchorSummary || '',
            formulas: _mergeUniqueValues(existing.formulas, item.formulas),
            messageId: String(messageId || existing.messageId),
            moduleKey: (item.moduleKey && item.moduleKey !== 'answer')
              ? item.moduleKey
              : existing.moduleKey || _knowledgeModuleKeyFallback(item),
            nodeId: (nodeIdByModuleKey[item.moduleKey] || existing.nodeId || ''),
          });
          if (keepManualSource) existing.source = 'manual';
          changed = true;
          continue;
        }

        const id = 'ki_' + crypto.randomUUID().replace(/-/g, '');
        existingItems[id] = {
          id: id,
          title: item.title,
          category: item.category || 'other',
          tags: item.tags || [],
          summary: item.summary || '',
          summarySource: item.summarySource || 'local',
          anchorSummary: item.anchorSummary || '',
          formulas: item.formulas || [],
          source: 'ai_extract',
          sessionId: sessionId,
          messageId: String(messageId),
          moduleKey: _knowledgeModuleKeyFallback(item),
          nodeId: (nodeIdByModuleKey[item.moduleKey] || nodeIdByModuleKey[_knowledgeModuleKeyFallback(item)] || ''),
          createdAt: Date.now()
        };
        changed = true;
      }

      if (changed) saveKnowledgeItems(existingItems);
    }

    // 知识点摘要（DESCRIBE_PROMPT summaries 块，随公式描述同一次调用返回）：
    // 只把 local 来源（或摘要为空）的既有条目升级为模型摘要；manual 永不触碰，
    // 已是 model 的条目保留提取模型基于对话原文的逐条摘要，避免两路模型摘要来回翻转。
    function applyModelKnowledgeSummaries(sessionId, summaries) {
      const entries = summaries && typeof summaries === 'object' && !Array.isArray(summaries)
        ? Object.entries(summaries) : [];
      if (!entries.length) return;
      const items = getKnowledgeItems();
      let changed = false;
      for (const [title, text] of entries) {
        const summary = String(text || '').trim();
        if (!summary) continue;
        const key = _knowledgeDedupKey(title);
        if (!key) continue;
        const existing = Object.values(items).find(e =>
          e.sessionId === sessionId && _knowledgeDedupKey(e.title) === key);
        if (!existing) continue;
        const src = existing.summarySource || 'local';
        if (src === 'manual') continue;
        if (src === 'model' && String(existing.summary || '').trim()) continue;
        if (!existing.anchorSummary && existing.summary) existing.anchorSummary = existing.summary;
        existing.summary = summary;
        existing.summarySource = 'model';
        changed = true;
      }
      if (changed) saveKnowledgeItems(items);
    }

    function refreshKnowledgePanelIfOpen() {
      try {
        const panel = document.getElementById('knowledgePanel');
        if (!panel || !panel.classList.contains('active')) return;
        if (typeof invalidateKnowledgeCache === 'function') invalidateKnowledgeCache();
        if (typeof renderKnowledgePanel === 'function') renderKnowledgePanel();
        const activeTab = document.querySelector('.kp-tab.active');
        if (activeTab && activeTab.dataset.tab === 'formulas' && typeof loadFormulas === 'function') {
          loadFormulas();
        }
      } catch (e) {
        console.warn('Refresh knowledge panel failed:', e);
      }
    }

    let _extractFailToastShown = false;
    // 「本轮为什么没进知识库」的原因（目前只有一种：正文里混进了模型思维链）。
    // 提取是静默的，用户只会看到结果缺失——所以原因必须能传到 UI 上去说清楚。
    let _knowledgeSkipReason = '';
    let _knowledgeLeakToastShown = false;

    async function autoExtractKnowledge(sessionId, messages, opts = {}) {
      if (!messages || messages.length === 0) return;
      if (messages.length < 2) return; // Need at least 1 exchange

      const lastAssistant = [...messages].reverse().find(m => m.role === 'assistant');
      if (lastAssistant && _isSocraticFollowup(lastAssistant.content)) {
        console.log('Skip knowledge extraction for Socratic follow-up');
        return;
      }

      const extractingEl = document.getElementById('kpExtracting');
      // 后台增强可能跨越下一轮对话，固定本轮消息避免结果串入新回答。
      const extractionMessages = messages.map(message => ({ ...message }));
      try {
        extractingEl?.classList.add('active');
        const agentModel = getActiveModelForRole('agent');
        const descriptorModel = getActiveModelForRole('descriptor');
        const basePayload = { messages: extractionMessages, sessionId: sessionId, level: getCurrentLevelValue() };

        // 浏览器本地先提取，不等待消息保存或任何模型响应。
        const localItems = extractLocalKnowledge(extractionMessages);
        saveExtractedKnowledgeItems(sessionId, extractionMessages, localItems, false, opts);
        saveExtractedFormulas(sessionId, localItems, extractionMessages, {}, opts);
        refreshKnowledgePanelIfOpen();
        // T317：检测面板（多选画布出题）素材量吃 openQuiz 快照，提取落库后刷一遍，
        // 面板开着就不用关掉重开才见数
        if (typeof refreshQuizMaterialCounts === 'function') refreshQuizMaterialCounts();
        // 本轮一条都没提取到、而且原因是被判成思维链泄漏 → 明说（一次性提示，不刷屏）。
        // 静默是这里最大的坑：用户以为「问过了就该进库」，实际上永远进不来。
        if (!localItems.length && _knowledgeSkipReason === 'reasoning_leak'
            && !_knowledgeLeakToastShown && typeof showToast === 'function') {
          _knowledgeLeakToastShown = true;
          showToast('知识点提取失败：回答混入思考过程，可重试或换模型');
        }

        const payload = { ...basePayload };
        if (agentModel) {
          payload.provider = agentModel.provider;
          payload.api_key = agentModel.apiKey;
          payload.model = agentModel.model;
          payload.base_url = agentModel.baseUrl;
        }
        // 公式描述模型（可选）：为公式速查库中的公式生成简要描述
        if (descriptorModel) {
          payload.descriptor_provider = descriptorModel.provider;
          payload.descriptor_api_key = descriptorModel.apiKey;
          payload.descriptor_model = descriptorModel.model;
          payload.descriptor_base_url = descriptorModel.baseUrl;
        }

        // AI 提取作为后台增强，不再阻塞本地知识条目的首次显示。
        if (agentModel || descriptorModel) {
          let aiResult = { items: [], descriptions: {}, summaries: {} };
          try {
            aiResult = await requestKnowledgeExtraction(payload);
          } catch (err) {
            console.warn('AI knowledge extraction failed:', err);
            // 完全静默会让用户误以为知识增强成功：提示一次（不弹每轮）
            if (!_extractFailToastShown && typeof showToast === 'function') {
              _extractFailToastShown = true;
              showToast('AI 知识增强提取失败，本轮仅保留本地提取结果');
            }
          }
          const aiItems = aiResult.items || [];
          // 后端 AI 提取条目缺 summarySource 时按模型增强来源补标
          // （后端本地兜底条目已自带 'local'，不会被误标）
          for (const it of aiItems) {
            if (it && !it.summarySource) it.summarySource = 'model';
          }
          saveExtractedKnowledgeItems(sessionId, extractionMessages, aiItems, true, opts);
          applyModelKnowledgeSummaries(sessionId, aiResult.summaries);
          saveExtractedFormulas(sessionId, aiItems, extractionMessages, aiResult.descriptions || {}, opts);
          refreshKnowledgePanelIfOpen();
          if (typeof refreshQuizMaterialCounts === 'function') refreshQuizMaterialCounts();
        }
      } catch (err) {
        console.warn('Auto extract knowledge failed:', err);
      } finally {
        extractingEl?.classList.remove('active');
      }
    }

    // ===== HTML 生成模型：主回答缺少可视化时自动补齐（补进 <viz> 而不是追加到文末） =====

    function _looksLikeCompleteHtml(html) {
      const text = String(html || '').trim();
      if (text.length < 100) return false;
      if (!/<html[\s>]|<!doctype|<body[\s>]/i.test(text)) return false;
      return /<\/html>|<\/body>/i.test(text);
    }

    function _findCompleteHtmlBlock(text) {
      const source = String(text || '');
      const re = /```html\s*([\s\S]*?)```/gi;
      let match;
      while ((match = re.exec(source)) !== null) {
        if (_looksLikeCompleteHtml(match[1])) {
          return '```html\n' + match[1].trim() + '\n```';
        }
      }
      return '';
    }

    // parseXmlSections 给的是 <viz-spec> 的 inner（无标签），校验器只认带标签的整段：
    // 这里补回标签，避免「合法内容单被当成没有可视化」而多跑一轮 HTML 补生成。
    function _vizSpecSectionHtml(sections) {
      const inner = String((sections && sections['viz-spec']) || '').trim();
      return inner ? '<viz-spec>\n' + inner + '\n</viz-spec>' : '';
    }

    function _hasVisualizationHtml(text) {
      if (_findCompleteHtmlBlock(text)) return true;
      // 合法内容单同样算「已有可视化」：不再触发后台 HTML 补生成。
      return typeof vizSpecHas === 'function' && vizSpecHas(text);
    }

    function extractHtmlFromModelReply(text) {
      const source = String(text || '');
      const block = _findCompleteHtmlBlock(source);
      if (block) {
        const inner = block.replace(/^```html\s*/i, '').replace(/\s*```$/i, '');
        return inner.trim();
      }
      if (/<html[\s>]|<!doctype|<body[\s>]/i.test(source)) {
        const start = source.search(/<!doctype|<html[\s>]/i);
        const endMatch = source.match(/<\/html>/i);
        const end = endMatch ? endMatch.index + endMatch[0].length : source.length;
        const html = source.slice(start, end).trim();
        if (_looksLikeCompleteHtml(html)) return html;
      }
      return '';
    }

    function _insertVisualizationHtml(content, html) {
      const text = String(content || '');
      const htmlBlock = '\n\n```html\n' + String(html || '').trim() + '\n```\n';
      const vizTag = /<viz>[\s\S]*?<\/viz>/i;
      const existing = text.match(vizTag);
      if (existing) {
        return text.replace(vizTag, () => {
          const oldText = String(existing[1] || '')
            .trim()
            .replace(/```html\s*[\s\S]*?```/gi, '')
            .replace(/^#{1,6}\s*(交互探索|交互式可视化)[^\n]*\n?/i, '')
            .trim();
          const section = (oldText ? oldText + '\n\n' : '## 交互探索\n') + htmlBlock;
          return '<viz>\n' + section.trim() + '\n</viz>';
        });
      }
      const section = '<viz>\n## 交互探索\n' + htmlBlock.trim() + '\n</viz>\n\n';
      if (/<extend>/i.test(text)) return text.replace(/<extend>/i, () => section + '<extend>');
      if (/<summary>/i.test(text)) return text.replace(/<summary>/i, () => section + '<summary>');
      return text + '\n\n' + section.trim();
    }

    function _buildVisualizationPrompt(sourceContent, extraInstruction) {
      let prompt = '你是 PhyMathia 的交互可视化生成器。请根据下面的物理数学学习内容，生成一个完整、独立、可交互的 HTML 可视化页面。\n'
        + '只输出完整 HTML，不要输出任何解释、Markdown 代码块以外的文字；必须包含至少一个滑块或按钮等交互控件，并适配深色/浅色主题。\n'
        + '页面内顶部必须用可见中文写出四段图说：\n'
        + '**这张图在讲什么**：2~4 句大白话说明图的核心结论；\n'
        + '**怎么看这张图**：用 1. 2. 3. 编号说明观察步骤，每步写“操作 → 会看到什么”；\n'
        + '**和公式的联系**：图中现象与公式如何互相印证；\n'
        + '**自测**：1 个不实际操作就答不出的问题（只提问不给答案）。\n'
        + '每个滑块/按钮旁标注对应物理量/数学量及在公式中的位置，关键结论数值旁给出对应公式。\n\n'
        + '风格约束（末段）：回应风格只改图说口吻与控件多寡，不得删掉图说四段，也不得牺牲可运行性与缩放/平移：'
        + '直观用大白话与生活类比、控件不超过 2 个；简洁只保留一个主图和必要控件；严谨必须标坐标、单位、假设与边界条件。\n\n'
        + getPedagogySuffix();
      if (extraInstruction) prompt += '\n\n' + extraInstruction;
      return prompt;
    }

    function _isRateLimitError(err) {
      const msg = String((err && err.message) || err || '').toLowerCase();
      return msg.includes('429') || msg.includes('rate limit') || msg.includes('freeusagelimiterror') || msg.includes('free usage limit');
    }

    function _sameModelService(a, b) {
      if (!a || !b) return false;
      const norm = (s) => String(s || '').replace(/\/+$/, '').toLowerCase();
      return norm(a.provider) === norm(b.provider) && norm(a.baseUrl) === norm(b.baseUrl);
    }

    async function _requestVisualizationHtml(sourceContent, signal, extraInstruction, options) {
      const opts = options || {};
      const pick = (key, fallback) => (Object.prototype.hasOwnProperty.call(opts, key) ? opts[key] : fallback);
      const htmlModel = pick('htmlModel', typeof getActiveModelForRole === 'function' ? getActiveModelForRole('html') : null);
      const agentModel = pick('agentModel', typeof getActiveModelForRole === 'function' ? getActiveModelForRole('agent') : null);
      // 后台 viz 传 quiet：进度胶囊属于前台，不许被这条后台任务改写
      // （E2E 2026-11-22 case 1）。
      const quiet = !!opts.quiet;
      const models = [];
      if (htmlModel) models.push(htmlModel);
      if (agentModel && (!htmlModel || agentModel.id !== htmlModel.id)) models.push(agentModel);
      if (!models.length) throw new Error('未配置 AI 模型，请在模型设置中配置');

      let lastError = null;
      for (let index = 0; index < models.length; index++) {
        const model = models[index];
        try {
          const retryInstruction = index > 0
            ? '上一次尝试没有返回完整 HTML。请务必从 <!DOCTYPE html> 开始输出，直到 </html> 结束。'
            : '';
          const combinedInstruction = [extraInstruction, retryInstruction].filter(Boolean).join('\n');
          const prompt = _buildVisualizationPrompt(sourceContent, combinedInstruction);
          // 槽位思考（2026-10-11）：本轮尝试用哪个槽的模型，就带哪个槽的思考档位。
          // 后台 viz 由快照冻结（options.htmlThinking/agentThinking），开跑后换档
          // 不影响在跑的这条。
          const isHtmlSlot = !!(htmlModel && model.id === htmlModel.id);
          const thinkingKey = isHtmlSlot ? 'htmlThinking' : 'agentThinking';
          const thinking = opts[thinkingKey] !== undefined
            ? opts[thinkingKey]
            : getSlotThinkingForRole(isHtmlSlot ? 'html' : 'agent');
          const resp = await proxyChatWithModel(model, {
            messages: [{ role: 'user', content: prompt + '\n\n' + String(sourceContent || '').slice(0, 12000) }],
            stream: true,
            session_bucket: 'phymathia-viz',
            thinking,
          }, signal);
          const reply = await collectStreamText(resp, quiet ? null : (progress, length) => {
            const pct = progress !== null && progress !== undefined
              ? Math.max(88, Math.min(93, progress))
              : Math.min(93, 88 + Math.min(length / 20000, 1) * 5);
            _setProgress(pct, '正在生成交互可视化');
          });
          const html = extractHtmlFromModelReply(reply);
          if (_looksLikeCompleteHtml(html)) return html;
          lastError = new Error('模型未返回完整 HTML 页面');
        } catch (err) {
          lastError = err;
          const next = models[index + 1];
          // 同一个上游服务已经明确限流时，继续用同服务另一个模型只会再撞一次 429。
          if (_isRateLimitError(err) && next && _sameModelService(model, next)) {
            break;
          }
        }
      }
      throw lastError || new Error('交互可视化生成失败');
    }

    async function collectStreamText(resp, onProgress) {
      const reader = resp.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let content = '';
      while (true) {
        // 读帧静默看门狗（T359）：这条读流喂的是画布侧的 viz 生成/带字修订，上游字出完
        // 却不断连时 for-await 永不结束、节点一直转圈。走 graph-workflow 的同一支看门狗
        // （超时取消读流抛 TimeoutError，落各调用方既有 catch）；函数缺席时退回裸读。
        const { done, value } = typeof _readStreamChunk === 'function'
          ? await _readStreamChunk(reader)
          : await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const parts = buffer.split('\n\n');
        buffer = parts.pop();
        for (const part of parts) {
          for (const line of part.split('\n')) {
            if (!line.startsWith('data: ')) continue;
            const dataStr = line.slice(6).trim();
            if (dataStr === '[DONE]') continue;
            try {
              const data = JSON.parse(dataStr);
              if (data.error) {
                const errMsg = data.detail || data.error?.detail || data.error?.message || JSON.stringify(data.error);
                throw new Error('AI 流式返回错误：' + errMsg);
              }
              if (typeof onProgress === 'function' && typeof data.progress === 'number') {
                onProgress(data.progress, content.length);
              }
              const delta = data.choices?.[0]?.delta;
              if (delta?.content) {
                content += delta.content;
                if (typeof onProgress === 'function') onProgress(null, content.length);
              }
            } catch (e) {
              if (e && e.message && e.message.indexOf('AI 流式返回错误') === 0) throw e;
            }
          }
        }
      }
      return content;
    }

    async function scheduleVisualizationInBackground(content, onReady) {
      if (!content || typeof onReady !== 'function') return;
      try {
        const sections = parseXmlSections(content);
        if (Object.keys(sections).length === 0) return;
        if (_hasVisualizationHtml((sections.viz || '') + '\n' + _vizSpecSectionHtml(sections))) return;
        // 内容单格式坏了：先删掉坏块再走旧 HTML 补生成，避免用户同时看到错误卡和补好的图。
        if (sections['viz-spec'] && typeof vizSpecStripInvalid === 'function') {
          if (typeof vizSpecRecordFailure === 'function') {
            vizSpecRecordFailure('<viz-spec>' + String(sections['viz-spec'] || '') + '</viz-spec>', {
              path: 'chat-background',
              sessionId: (typeof window.getCurrentSessionId === 'function' ? window.getCurrentSessionId() : ''),
              switchOn: (typeof vizSpecEnabled === 'function' && vizSpecEnabled()),
            }, { report: true });
          }
          content = vizSpecStripInvalid(content);
          if (Object.keys(parseXmlSections(content)).length === 0) return;
        }

        // 旧版回答：HTML 补在 <viz> 之外，直接迁回，不发起模型请求。
        const strayRe = /```html\s*([\s\S]*?)```/gi;
        let strayMatch = null;
        while ((strayMatch = strayRe.exec(String(content))) !== null) {
          if (_looksLikeCompleteHtml(strayMatch[1])) break;
        }
        if (strayMatch) {
          const strayHtml = strayMatch[1].trim();
          if (strayHtml) {
            const withoutStray = String(content).replace(strayMatch[0], '');
            onReady(_insertVisualizationHtml(withoutStray, strayHtml));
          }
          return;
        }

        const htmlModel = typeof getActiveModelForRole === 'function' ? getActiveModelForRole('html') : null;
        const agentModel = typeof getActiveModelForRole === 'function' ? getActiveModelForRole('agent') : null;
        if (!htmlModel && !agentModel) return;

        // 后台补齐，不阻塞主回答保存和下一次提问。
        // 这条是真正的后台补生成：不写前台进度胶囊（模型槽也用刚才取到的这份，
        // 别在补生成途中被换槽影响）。
        const html = await _requestVisualizationHtml(content, new AbortController().signal, undefined, {
          quiet: true, htmlModel, agentModel,
          htmlThinking: typeof getSlotThinkingForRole === 'function' ? getSlotThinkingForRole('html') : undefined,
          agentThinking: typeof getSlotThinkingForRole === 'function' ? getSlotThinkingForRole('agent') : undefined,
        });
        onReady(_insertVisualizationHtml(content, html));
      } catch (err) {
        console.warn('Background HTML model generation failed:', err);
      }
    }

    async function ensureVisualization(content, signal, options) {
      const opts = options || {};
      const quiet = !!opts.quiet;
      const pick = (key, fallback) => (Object.prototype.hasOwnProperty.call(opts, key) ? opts[key] : fallback);
      const sections = parseXmlSections(content);
      if (Object.keys(sections).length === 0) return content;
      if (_hasVisualizationHtml((sections.viz || '') + '\n' + _vizSpecSectionHtml(sections))) return content;
      // 内容单格式坏了：先删掉坏块再走旧 HTML 补生成（同后台补生成口径）。
      if (sections['viz-spec'] && typeof vizSpecStripInvalid === 'function') {
        if (typeof vizSpecRecordFailure === 'function') {
          vizSpecRecordFailure('<viz-spec>' + String(sections['viz-spec'] || '') + '</viz-spec>', {
            path: 'chat',
            sessionId: (typeof window.getCurrentSessionId === 'function' ? window.getCurrentSessionId() : ''),
            switchOn: (typeof vizSpecEnabled === 'function' && vizSpecEnabled()),
          }, { report: true });
        }
        content = vizSpecStripInvalid(content);
        if (Object.keys(parseXmlSections(content)).length === 0) return content;
      }

      // 兼容旧版回答：HTML 曾补在 <viz> 之外。把它迁回 <viz>，让画布节点不再为空。
      const strayRe = /```html\s*([\s\S]*?)```/gi;
      let strayMatch = null;
      while ((strayMatch = strayRe.exec(String(content))) !== null) {
        if (_looksLikeCompleteHtml(strayMatch[1])) break;
      }
      if (strayMatch) {
        const strayHtml = strayMatch[1].trim();
        if (strayHtml) {
          const withoutStray = String(content).replace(strayMatch[0], '');
          return _insertVisualizationHtml(withoutStray, strayHtml);
        }
      }

      const htmlModel = pick('htmlModel', typeof getActiveModelForRole === 'function' ? getActiveModelForRole('html') : null);
      const agentModel = pick('agentModel', typeof getActiveModelForRole === 'function' ? getActiveModelForRole('agent') : null);
      if (!htmlModel && !agentModel) return content;

      // 后台 viz 不碰前台胶囊（E2E 2026-11-22 case 1）：进度与终态都归前台任务。
      if (!quiet) showProgress('tool', 88, '正在生成交互可视化');
      try {
        const html = await _requestVisualizationHtml(content, signal, undefined, {
          quiet, htmlModel, agentModel,
          htmlThinking: opts.htmlThinking,
          agentThinking: opts.agentThinking,
        });
        return _insertVisualizationHtml(content, html);
      } catch (err) {
        console.warn('HTML model generation failed:', err);
        throw err;
      }
    }

    // ===== Bookmark (manual collection) =====
    // 2026-09-26：openBookmarkModal 已删——它靠聊天气泡的 .message-body 定位内容，
    // 而气泡 DOM 随线性主聊天退役（105c1c6）一并消失，函数全项目零调用。收藏入口现在
    // 唯一走画布：graph-contextmenu 的 _graphCtxBookmarkNode 直接调 saveBookmark。

    function closeBookmarkModal() {
      document.getElementById('bookmarkModal').classList.remove('active');
    }

    function saveBookmark(andReplace) {
      const title = document.getElementById('bmTitle').value.trim();
      if (!title) { document.getElementById('bmTitle').focus(); return; }

      const item = {
        id: 'ki_' + crypto.randomUUID().replace(/-/g, ''),
        title: title,
        category: document.getElementById('bmCategory').value,
        summary: document.getElementById('bmSummary').value.trim(),
        summarySource: 'manual',
        tags: document.getElementById('bmTags').value.split(/[,，]/).map(s => s.trim()).filter(Boolean),
        formulas: document.getElementById('bmFormulas').value.split('\n').map(s => s.trim()).filter(Boolean),
        source: 'manual',
        sessionId: document.getElementById('bmSessionId').value,
        messageId: document.getElementById('bmMessageId').value,
        moduleKey: _knowledgeModuleKeyFallback({
          category: document.getElementById('bmCategory').value,
          tags: document.getElementById('bmTags').value.split(/[,，]/).map(s => s.trim()).filter(Boolean),
        }),
        createdAt: Date.now()
      };
      addKnowledgeItem(item);

      // 同步公式到公式库
      if (item.formulas && item.formulas.length > 0) {
        saveFormulasToServer(item.formulas.map(f => ({
          latex: f,
          concept: item.title,
          meaning: describeFormula(f, item.summary, item.title),
          meaningSource: 'local',
          topic: '',
          related: item.tags,
          sessionId: item.sessionId,
          messageId: item.messageId,
          moduleKey: item.moduleKey,
          createdAt: Date.now()
        })));
      }

      // 如果选择了"保存并替换"，删除该会话中 AI 自动提取的条目
      if (andReplace) {
        const replaceIds = document.getElementById('bmReplaceIds').value;
        if (replaceIds) {
          replaceIds.split(',').filter(Boolean).forEach(id => deleteKnowledgeItem(id));
        }
      }

      closeBookmarkModal();
    }

    let pendingSocraticQuestion = '';
    let pendingSocraticLevel = 'basic';
    let pendingSocraticBranchId = '';
    let pendingSocraticParentMsg = '';
    let pendingSocraticSourceModule = 'extend';
    let socraticSubmitting = false;
    let currentBranch = null;
    let currentBranchId = null;
    let activeBranchAnchor = null;

    function setActiveBranchAnchor(anchor) {
      // 只维护内存态锚点（消费方是 _consumePendingBranch）：原 branchAnchorBar
      // 提示条与输入框 placeholder 更新随聊天 UI 退役（2026-09-25 化石清扫），
      // 页面上从无 id=branchAnchorBar 的元素
      activeBranchAnchor = anchor ? { ...anchor } : null;
    }
