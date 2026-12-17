    // ====== 多会话管理 ======
    let sessions = {};
    let currentSessionId = null;
    let isStreaming = false;
    let chatHistory = [];
    let abortController = null;

    // ====== 服务端持久化存储层 ======
    let _serverAvailable = null;
    let _serverAvailableCheckedAt = 0;
    const SERVER_CHECK_TTL_MS = 30000; // 失败结果 30 秒后允许重试，避免首轮探测失败被永久缓存

    async function _checkServer() {
      if (_serverAvailable === true) return true;
      if (_serverAvailable === false && (Date.now() - _serverAvailableCheckedAt) < SERVER_CHECK_TTL_MS) return false;
      try {
        const resp = await fetch('/api/sessions', { cache: 'no-cache', signal: AbortSignal.timeout(3000) });
        _serverAvailable = resp.ok;
      } catch {
        _serverAvailable = false;
      }
      _serverAvailableCheckedAt = Date.now();
      console.log('[Storage] Server available:', _serverAvailable);
      return _serverAvailable;
    }

    async function _fetchServerMessagesBatch(sessionIds) {
      if (!sessionIds || sessionIds.length === 0) return {};
      try {
        const resp = await fetch('/api/sessions/messages-batch', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ session_ids: sessionIds }),
          cache: 'no-cache',
          // 超时兜底（T237）：批量拉取是页面加载链路的第一站，一处挂死会让整轮
          // 同步（含后续切画布）静默停在半路
          signal: AbortSignal.timeout(10000)
        });
        if (resp.ok) {
          const data = await resp.json();
          const map = data && data.messages && typeof data.messages === 'object' && !Array.isArray(data.messages)
            ? data.messages
            : {};
          return map;
        }
      } catch (e) {
        console.warn('[Storage] Batch message fetch failed, falling back to parallel fetches:', e);
      }
      // 旧服务端/异常时退回并行单会话请求，仍比串行快一个数量级
      const entries = await Promise.all(sessionIds.map(async (sid) => {
        try {
          const msgsResp = await fetch(`/api/sessions/${sid}/messages`, { cache: 'no-cache', signal: AbortSignal.timeout(10000) });
          const msgs = msgsResp.ok ? await msgsResp.json() : [];
          return [sid, Array.isArray(msgs) ? msgs : []];
        } catch (e) {
          console.warn('[Storage] Failed to fetch messages for', sid, e);
          return [sid, []];
        }
      }));
      return Object.fromEntries(entries);
    }

    // 页面加载时从服务端同步数据到 localStorage（合并策略：取消息更多的一方）
    // ===== 消息逐条合并（与服务端 msgs_updater 同口径；唯一定义在 server/context.py） =====
    function _messageKey(msg) {
      const ts = msg && msg.timestamp;
      if (typeof ts === 'number' && ts) return 'ts:' + ts;
      // 整条 JSON 不能当身份：服务端保存时会回填 summary，JSON 一变身份就变
      return 'raw:' + ((msg && msg.role) || '') + '|' + ((msg && msg.content) || '');
    }
    function _mergeMessageFields(base, extra) {
      const merged = { ...base };
      for (const [key, value] of Object.entries(extra || {})) {
        const cur = merged[key];
        const empty = cur === undefined || cur === null || cur === '' ||
          (Array.isArray(cur) && cur.length === 0);
        if (empty && value !== null && value !== '') merged[key] = value;
      }
      return merged;
    }
    function _mergeMessageLists(primary, secondary) {
      const byKey = new Map();
      const order = [];
      for (const msg of [...(primary || []), ...(secondary || [])]) {
        if (!msg || typeof msg !== 'object') continue;
        const key = _messageKey(msg);
        if (!byKey.has(key)) { byKey.set(key, { ...msg }); order.push(key); }
        else byKey.set(key, _mergeMessageFields(byKey.get(key), msg));
      }
      const merged = order.map(k => byKey.get(k));
      if (merged.length && merged.every(m => typeof m.timestamp === 'number' && m.timestamp)) {
        merged.sort((a, b) => a.timestamp - b.timestamp);
      }
      return merged;
    }

    // 从服务端拉取并合并（会话元数据/消息/知识/活动指针）。
    // 返回值＝本轮「数据是否确有变化」（T204）：两边已收敛的稳态返回 false，
    // 15 秒轮询据此跳过侧栏/知识面板的全量重建。判据：
    //   - 会话元数据：合并结果与本地原串逐字节不同
    //   - 消息：只拉「服务端 updatedAt 更新或本地消息键缺失」的会话（消息链路
    //     的所有写入点都伴随会话 updatedAt bump 并 upsert 服务端，见
    //     saveCurrentSession——时间戳持平即视为已收敛），合并结果与本地不同才写
    //   - 知识：合并结果与本地不同才写
    // 调用方不得把它当「服务端可用性」用（服务端可达但无变化也是 false）。
    async function _syncFromServer() {
      // T271：删除进行中让位——本轮同步的旧名单快照会把刚删的画布并集回本地
      if (_sessionDeletionBusy) return false;
      // T70：不再先 _checkServer() 单独探活（它自己也 GET /api/sessions）再全量拉
      // 一遍——首个请求本身就是探活。启动与 15 秒轮询各少一次重复请求（此前
      // /api/sessions 每轮 ×2）。服务端可用性沿用 _checkServer 的结果缓存字段，
      // 其余调用方（_postToServer 等）行为不变。
      if (typeof window.waitForKnowledgeSave === 'function') {
        await window.waitForKnowledgeSave();
      }
      if (typeof window.waitForFormulaSave === 'function') {
        await window.waitForFormulaSave();
      }
      let mergedSessions = null;  // T78：本轮回合后的会话全集，供 current 指针判悬空用
      let changed = false;        // T204：本轮是否确有数据落盘变化（决定返回值）
      try {
        const [sessResp, knowResp, currResp, delResp, kdelResp, fdelResp] = await Promise.all([
          fetch('/api/sessions', { cache: 'no-cache', signal: AbortSignal.timeout(3000) }),
          fetch('/api/knowledge', { cache: 'no-cache', signal: AbortSignal.timeout(10000) }),
          fetch('/api/kv/phymathia_current_session', { cache: 'no-cache', signal: AbortSignal.timeout(10000) }),
          // T271：已删会话登记表——本地残留按它清。自带 catch 落 null：这条新
          // 端点网络挂了不该拖垮整轮同步（404/非 ok 走 delResp.ok 判断跳过）
          fetch('/api/sessions/deleted-ids', { cache: 'no-cache', signal: AbortSignal.timeout(3000) }).catch(() => null),
          // 526：已删知识条目登记表——知识残留副本按它清（服务端侧同款纪律）
          fetch('/api/knowledge/deleted-ids', { cache: 'no-cache', signal: AbortSignal.timeout(3000) }).catch(() => null),
          // 537：已删公式条目登记表——公式残留副本按它清（服务端侧同款纪律）
          fetch('/api/formulas/deleted-ids', { cache: 'no-cache', signal: AbortSignal.timeout(3000) }).catch(() => null),
        ]);
        _serverAvailable = sessResp.ok;
        _serverAvailableCheckedAt = Date.now();
        if (!_serverAvailable) {
          console.log('[Storage] Server available:', false);
          return false;
        }
        if (sessResp.ok) {
          const serverSessions = await sessResp.json();
          const localSessionsRaw = localStorage.getItem(STORAGE_KEY_SESSIONS);
          const localSessions = localSessionsRaw ? JSON.parse(localSessionsRaw) : {};
          // T271：按服务端墓碑清本地残留（删除竞态写回的名单条目、兄弟标签页删掉
          // 的画布）。必须在并集合并前剔除——并集策略会把这类 id 永远留在本地名单
          // 里（残留清理循环只删消息键、从不删名单条目）。内存副本一并清：另一标
          // 签页清理过 localStorage 而本页内存未刷新时，下面对不上就不写盘、changed
          // 也不会亮，旧副本会一直留在侧栏并被保存链写回。当前画布是墓碑时按既有
          // 落点切走（同本页删除的收尾）。
          if (delResp && delResp.ok) {
            try {
              const delData = await delResp.json();
              const delMap = (delData && delData.deleted && typeof delData.deleted === 'object') ? delData.deleted : null;
              if (delMap) {
                _tombstonedSids.clear();
                for (const dsid of Object.keys(delMap)) _tombstonedSids.add(dsid);
                let currentTombstoned = false;
                for (const dsid of Object.keys(delMap)) {
                  if (localSessions[dsid]) {
                    delete localSessions[dsid];
                    localStorage.removeItem('phymathia_msgs_' + dsid);
                    localStorage.removeItem('phymathia_graph_' + dsid);
                    // T342：history 键同批回收（与「清空所有画布」startsWith('phymathia_graph_') 口径对齐）
                    localStorage.removeItem('phymathia_graph_history_' + dsid);
                    changed = true;
                  }
                  if (sessions[dsid]) {
                    delete sessions[dsid];
                    changed = true;
                  }
                  if (currentSessionId === dsid) currentTombstoned = true;
                }
                if (currentTombstoned && !isStreaming) _switchAfterCurrentDeleted();
              }
            } catch (e) { console.warn('[Storage] Tombstone cleanup failed:', e); }
          }
          const localSessionIds = Object.keys(localSessions);
          const serverSessionIds = Object.keys(serverSessions);
          // T348：LRU 只能删「服务端已确认存在」的会话缓存——本地独有且还没上传成功的
          // 画布是唯一副本，删了就真丢。每轮同步刷新一次确认集。
          _serverKnownLocalCacheSids = new Set(serverSessionIds);

          // 合并策略：session 取并集，同 ID 以 updatedAt 更新的为准
          const merged = { ...localSessions };
          for (const sid of serverSessionIds) {
            if (!merged[sid]) {
              merged[sid] = serverSessions[sid];
            } else {
              const localTime = merged[sid].updatedAt || 0;
              const serverTime = serverSessions[sid].updatedAt || 0;
              if (serverTime > localTime) merged[sid] = serverSessions[sid];
            }
          }
          // T204：与本地原串一致就不写盘、不计变化（{...local} 保序，稳态下逐字节相同）
          const mergedSessionsJson = JSON.stringify(merged);
          if (mergedSessionsJson !== localSessionsRaw) {
            safeLocalStorageSet(STORAGE_KEY_SESSIONS, mergedSessionsJson);
            changed = true;
          }
          mergedSessions = merged;

          // 合并消息（T204：只拉「服务端可能有新消息」的会话）。此前每轮批量拉
          // 全部会话消息＋每会话 3 次全量 stringify，稳态下全是空转。判据：会话
          // updatedAt 服务端更新（消息链路的写入点都会 bump 它），或本地消息键
          // 缺失（首次落库/被清，须从服务端补全——时间戳帮不上忙）。
          // T348：本地消息缓存缺失只在「保留窗口内」补拉——LRU 清掉的旧会话若每轮
          // 同步都回拉，空间立刻涨回去。切回旧画布时 switchToSession 按需单独拉。
          const lruKeepSids = _localCacheKeepSids(merged,
            currentSessionId || localStorage.getItem(STORAGE_KEY_CURRENT),
            (typeof _streamingSessionId === 'function' ? _streamingSessionId() : ''),
            SESSION_LOCAL_CACHE_KEEP);
          const pullIds = [];
          const pushGapIds = new Set();
          // 每轮重建：补传成功后服务端 msgSaved 翻真，下一轮不再入名单，LRU 护栏
          // 同步解除（否则缺口会话的本机副本永远不回收，T348 空间封顶失效）
          _serverMsgGapSids.clear();
          // T356：服务端确认缺消息文件（msgSaved=false，服务端在会话列表里标注）而
          // 本地有消息的会话＝历史缺口（写穿欠账/跨机迁移），进补传名单。旧口径下
          // 同步只拉不补，「服务端不比本地新＋本地键还在」的缺口画布永无补传窗口。
          // 本地有货的判据用原串长度（'[]'＝空），不为筛名单解析 JSON。
          for (const sid of serverSessionIds) {
            const localTime = (localSessions[sid] && localSessions[sid].updatedAt) || 0;
            if ((serverSessions[sid].updatedAt || 0) > localTime
              || (localStorage.getItem('phymathia_msgs_' + sid) === null && lruKeepSids.has(sid))) {
              pullIds.push(sid);
            } else if (serverSessions[sid].msgSaved === false
              && !_tombstonedSids.has(sid)
              && !(localSessions[sid] && localSessions[sid].provisional)
              && (localStorage.getItem('phymathia_msgs_' + sid) || '').length > 2) {
              pushGapIds.add(sid);
              _serverMsgGapSids.add(sid);
            }
          }
          // T305：图内容量批拉与消息批量拉取并行（图状态按需加载，空徽标需要
          // 服务端口径才不会误伤「有内容未加载」的画布）
          const [serverMessages, serverGraphStats] = await Promise.all([
            _fetchServerMessagesBatch(pullIds),
            _fetchServerGraphStats(serverSessionIds),
          ]);
          for (const [sid, st] of Object.entries(serverGraphStats)) {
            const prev = _serverGraphStats.get(sid);
            if (JSON.stringify(prev || null) !== JSON.stringify(st)) {
              _serverGraphStats.set(sid, st);
              _emptyBadgeCache.delete(sid);
              _badgeDirty = true;
            }
          }
          // 服务端已不存在的会话：口径表同步清掉，别拿旧结论给已删画布留徽标
          for (const sid of Array.from(_serverGraphStats.keys())) {
            if (!(sid in serverSessions)) { _serverGraphStats.delete(sid); _badgeDirty = true; }
          }
          const allSessionIds = new Set([...localSessionIds, ...serverSessionIds]);
          for (const sid of allSessionIds) {
            try {
              const isServerSession = serverSessionIds.includes(sid);
              // 时间戳与本地持平且本地已有消息：两边已收敛，parse/stringify 全跳
              // T356：补传名单里的会话也放行——serverMessages 没拉它时按空数组处理，
              // merge 结果＝本地全量，下方「与 serverMsgs 不一致就推回」自然完成补传
              if (isServerSession && !pullIds.includes(sid) && !pushGapIds.has(sid)) continue;
              const localMsgsRaw = localStorage.getItem('phymathia_msgs_' + sid);
              const localMsgs = localMsgsRaw ? JSON.parse(localMsgsRaw) : [];

              if (isServerSession) {
                const serverMsgs = Array.isArray(serverMessages[sid]) ? serverMessages[sid] : [];
                // 逐条合并（按 timestamp 身份）：两边各自独有的消息都保留、
                // 字段互补——不再「条数多者胜」整份丢掉少的一边独有的消息
                const mergedMsgs = _mergeMessageLists(localMsgs, serverMsgs);
                const mergedJson = JSON.stringify(mergedMsgs);
                if (mergedJson !== JSON.stringify(localMsgs)) {
                  safeLocalStorageSet('phymathia_msgs_' + sid, mergedJson);
                  _emptyBadgeCache.delete(sid);
                  changed = true;
                }
                // 并集推回服务端，两边收敛一致
                if (mergedJson !== JSON.stringify(serverMsgs)) {
                  try { await _saveMessagesToServer(sid, mergedMsgs); } catch(e) { console.warn('[Storage] Upload failed:', e); }
                }
              }
              // 服务端不存在的 session（本地独有），保留本地数据，同时上传到服务端
              // （T271：墓碑在册的不传——那是删除竞态的残留，传了就是复活）
              if (!isServerSession && localMsgs.length > 0 && !_tombstonedSids.has(sid)
                && !(localSessions[sid] && localSessions[sid].provisional)) {
                console.log(`[Storage] Uploading local-only session ${sid} to server`);
                try {
                  await _postToServer('/api/sessions', localSessions[sid] || { id: sid, title: '未命名画布', sessionId: sid });
                  await _saveMessagesToServer(sid, localMsgs);
                } catch(e) { console.warn('[Storage] Upload local session failed:', e); }
              }
            } catch (e) { console.warn('[Storage] Failed to sync messages for', sid, e); }
          }

          // 清理：本地没有但服务端也没有的（两边都删了的）残留
          for (const sid of localSessionIds) {
            if (!allSessionIds.has(sid) || (!serverSessionIds.includes(sid) && !merged[sid])) {
              localStorage.removeItem('phymathia_msgs_' + sid);
            }
          }

          console.log('[Storage] Merged sessions:', Object.keys(merged).length, '(local:', localSessionIds.length, 'server:', serverSessionIds.length, ')');
        }
        if (knowResp.ok) {
          const kItems = await knowResp.json();
          const localKnowRaw = localStorage.getItem(STORAGE_KEY_KNOWLEDGE);
          let localKnow = localKnowRaw ? JSON.parse(localKnowRaw) : {};
          // 服务端返回 id->item 映射（后端已归一化）；防御性兜底：非对象时视为空
          const serverMap = (kItems && typeof kItems === 'object' && !Array.isArray(kItems)) ? kItems : {};
          // 526：墓碑登记表并入本地已删清单（服务端为真源、同 id 取较大时刻），
          // 已删 id 从本地残留与服务端响应两侧都剔除再并集合并——兄弟标签页删掉的
          // 条目不被本地残留副本并回来，服务端收敛前的残留也不倒灌。kdelResp 非 ok
          // 时退回本地清单兜底：本轮本页删过的条目照样不复活（登记表网络挂了不该
          // 拖垮整轮同步，同 delResp 口径）。
          const kdelData = (kdelResp && kdelResp.ok) ? await kdelResp.json().catch(() => null) : null;
          const deletedMap = (typeof _knowledgeMergeDeleted === 'function')
            ? _knowledgeMergeDeleted(kdelData && kdelData.deleted) : {};
          for (const id in deletedMap) {
            delete localKnow[id];
            delete serverMap[id];
          }
          // 并集合并：服务端优先、本地独有不丢（避免"取更多一方"覆盖本地独有数据）
          const merged = (typeof dedupeKnowledgeItems === 'function')
            ? dedupeKnowledgeItems({ ...(localKnow || {}), ...serverMap })
            : { ...(localKnow || {}), ...serverMap };
          const serverCount = Object.keys(serverMap).length;
          const localCount = Object.keys(localKnow || {}).length;
          if (serverCount > 0) {
            // T204：与本地一致就不写盘、不计变化（此前每轮无条件全量写知识表）
            const mergedJson = JSON.stringify(merged);
            if (mergedJson !== JSON.stringify(localKnow || {})) {
              safeLocalStorageSet(STORAGE_KEY_KNOWLEDGE, mergedJson);
              changed = true;
              // 526：本地清过已删 id 时内存缓存必须同拍失效——kpKnowledgeCache 里
              // 的残留副本会在下一次 saveKnowledgeItems 整表推回（同 T271 会话侧的
              // 内存副本清理解）
              if (typeof invalidateKnowledgeCache === 'function') invalidateKnowledgeCache();
            }
          } else if (localCount > 0) {
            // 本地有数据但服务端为空：上传补全服务端（走 _saveKnowledgeToServer，
            // payload 随带本地已删清单，526）
            try { await _saveKnowledgeToServer(localKnow); } catch(e) { console.warn('[Storage] Upload knowledge failed:', e); }
          }
        }
        // 537：公式墓碑登记表并入本地已删清单，已删 id 从本地公式表剔除——
        // 兄弟标签页删掉的公式不再借 loadFormulas「保留本地有而服务端没有的」
        // 离线收藏兜底复活。只清本地（服务端残留由 POST 闸门/自愈收口）；
        // fdelResp 非 ok 时并入本地清单仍执行（同 kdelResp 口径）。
        const fdelData = (fdelResp && fdelResp.ok) ? await fdelResp.json().catch(() => null) : null;
        const fDeletedMap = (typeof _formulaMergeDeleted === 'function')
          ? _formulaMergeDeleted(fdelData && fdelData.deleted) : {};
        if (Object.keys(fDeletedMap).length) {
          const fRaw = localStorage.getItem('phymathia_formulas');
          if (fRaw) {
            try {
              const fMap = JSON.parse(fRaw);
              if (fMap && typeof fMap === 'object' && !Array.isArray(fMap)) {
                let fChanged = false;
                for (const fid in fDeletedMap) {
                  if (fid in fMap) { delete fMap[fid]; fChanged = true; }
                }
                if (fChanged) {
                  safeLocalStorageSet('phymathia_formulas', JSON.stringify(fMap));
                  changed = true;
                  // 内存缓存同拍失效：kpFormulaCache 的残留副本会被收集链按
                  // latex 命中推回（同知识侧 T271 口径）
                  if (typeof invalidateFormulaCache === 'function') invalidateFormulaCache();
                }
              }
            } catch (e) { /* 公式表损坏不拖垮整轮同步 */ }
          }
        }
        if (currResp.ok) {
          const cv = await currResp.json();
          // T78：服务端指针只在本地指针缺席/悬空（指向的画布已不存在）时才收编。
          // 服务端 kv 是全局单值，新建画布后创建链上的异步写入若在途/丢失，这里的
          // 旧值会把下一次刷新拉回旧画布（数据没丢但用户以为刚建的画布没了）；
          // 本地指针有效时代表本标签页的真实活动，不能被旧值倒灌。
          const localCurrent = localStorage.getItem(STORAGE_KEY_CURRENT);
          const localDangling = !localCurrent || (!!mergedSessions && !mergedSessions[localCurrent]);
          if (cv.value && localDangling) {
            safeLocalStorageSet(STORAGE_KEY_CURRENT, cv.value);
          }
        }
        // T348：同步尾部对本机会话缓存做一次 LRU——启动后台同步与 15 秒轮询都覆盖，
        // 清理点刻意只在启动/切会话（退出时机不可靠，见 T348 补充约束②）。
        pruneLocalSessionCaches('sync', mergedSessions);
        return changed;
      } catch (e) {
        console.warn('[Storage] Sync failed:', e);
        return false;
      }
    }

    // 可靠地保存到服务端（返回 Promise，可 await）
    async function _postToServer(url, body, opts) {
      if (!(await _checkServer())) return false;
      try {
        const resp = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          // 超时兜底（T237）：会话/消息保存是全部本地改动的落盘点，一处挂死
          // 会让后续 save 链静默停在半路（本地改了、服务端没有）
          signal: AbortSignal.timeout(10000)
        });
        if (!resp.ok) {
          console.error('[Storage] Server save failed:', url, resp.status);
          return false;
        }
        // T-new（2026-11-19）：消息保存要看服务端「是否真握着这份内容」。
        // stored 走 X-Phy-Stored 响应头（body 形状是冻结契约，不能加字段）。
        // 返回 { ok, data, stored }，调用方按 stored 决定记不记「已推送」签名。
        if (opts && opts.wantJson) {
          let data = null;
          try { data = await resp.json(); } catch (e) { data = null; }
          // 冒烟桩是 {ok,json} 形状、没有 headers：取不到头时按「旧服务端」处理
          const stored = (resp.headers && typeof resp.headers.get === 'function')
            ? resp.headers.get('X-Phy-Stored') : null;
          return { ok: true, data: data, stored: stored };
        }
        return true;
      } catch (e) {
        console.error('[Storage] Server save error:', url, e);
        return false;
      }
    }

    async function _deleteOnServer(url) {
      if (!(await _checkServer())) return false;
      try {
        // 超时兜底（2026-09-30）：删除链无 signal 时一次挂住的 fetch 会让整条链静默停在半路
        // （服务端已删、本地名单还在）；多选批量删除会把这个问题放大成「整批卡死」。
        const resp = await fetch(url, { method: 'DELETE', signal: AbortSignal.timeout(10000) });
        return resp.ok;
      } catch (e) {
        console.error('[Storage] Server delete error:', url, e);
        return false;
      }
    }

    // 保存会话到服务端（upsert 单个会话，不再用 bulk DELETE+INSERT）。
    // 暂定画布闸门：saveSessions 全表循环、_saveSessionMeta、改名后的同步都汇到
    // 这里，一道闸拦住全部元数据上送口（信标与同步上传两处单独拦，不走本函数）
    async function _saveSessionToServer(sid, sessData) {
      if (sessData && sessData.provisional) return;
      return _postToServer('/api/sessions', { ...sessData, id: sid });
    }

    // 保存消息到服务端。T203：成功推送后记录该会话的内容签名——15 秒轮询据此
    // 跳过「与上次成功推送逐字节一致」的重复推送（服务端合并短路是第二道兜底，
    // 整份 chatHistory 的网络传输＋服务端读并才是大头）。签名只在 resp.ok 时
    // 更新：失败的下一拍照常重试。beacon（beforeunload 兜底）不走这里、不拦。
    const _lastPushedMsgsSig = new Map(); // sessionId -> 最近一次成功推送的消息 JSON 串

    // ====== T271 复活防线（客户端半边，服务端墓碑闸门在 session_routes/trash.py） ======
    // _tombstonedSids：服务端「已删会话」登记表的本地镜像（每轮同步刷新；本页
    // 删除成功后即刻补登）。卸载信标与「本地独有上传」对在册 id 静默跳过——
    // 兄弟标签页内存里的旧副本不再把已删画布写回服务端。
    const _tombstonedSids = new Set();
    // 删除进行中标志：15 秒同步让位——同步入口的旧名单快照会把刚删的画布
    // 并集回本地，下一轮再当「本地独有」整条上传（实测复活通道之二）
    let _sessionDeletionBusy = false;
    async function _saveMessagesToServer(sessionId, msgs) {
      const msgsJson = JSON.stringify(msgs || []);
      const res = await _postToServer(`/api/sessions/${sessionId}/messages`,
        { messages: msgs || [] }, { wantJson: true });
      // 2026-11-19：200 不等于已存。服务端 stored=false（空推送/墓碑/服务端还没有
      // 这份内容）时不当成功、也不记「已推送」签名——否则缺口会话的本地副本会被
      // 签名挡住，15 秒同步不再重推，服务端永远缺文件（本机 48/53 就是这么来的）。
      // stored 走 X-Phy-Stored 响应头；没有该头（旧服务端/冒烟桩）时退回「200 即成功」。
      let stored = false;
      if (res === true) stored = true;
      else if (res && typeof res === 'object') {
        if (res.stored === '0') stored = false;
        else stored = true; // '1' 或缺失（旧服务端/桩）：按成功处理
      }
      if (stored) _lastPushedMsgsSig.set(sessionId, msgsJson);
      else _lastPushedMsgsSig.delete(sessionId);
      return stored;
    }

    // 保存知识条目到服务端
    async function _saveKnowledgeToServer(items) {
      // 526：全量推送随带本地已删清单——服务端据此补登记墓碑并清残留条目
      // （删除链路的 DELETE 可能失败，靠这条兜底最终收敛）
      const deleted = (typeof _readKnowledgeDeleted === 'function') ? _readKnowledgeDeleted() : {};
      return _postToServer('/api/knowledge', { items: items || {}, deleted: deleted });
    }

    // 保存当前会话 ID 到服务端
    async function _saveCurrentSessionToServer(id) {
      return _postToServer('/api/kv/phymathia_current_session', { value: id });
    }

    // 定期自动同步（每 15 秒）：推送当前消息 + 全量拉取 + 刷新界面
    // （根治跨标签页/服务端变化时"要刷新才出现"的问题）。
    // 抽成具名函数：冒烟直接调 _periodicSyncTick() 驱动轮询拍（T203）。
    let _periodicSyncInFlight = false;
    async function _periodicSyncTick() {
      if (_periodicSyncInFlight) return;
      _periodicSyncInFlight = true;
      try {
        // T271：删除进行中整拍让位——推送会把当前画布的旧内容写回（若删的就是
        // 它，服务端闸门虽能拦，本地却会白写一轮），拉取的旧快照同理
        if (_sessionDeletionBusy) return;
        // 流式生成期间不推不拉：此时 assistant 消息尚未完整入 history，
        // 推送会把"只有 user 消息"的半截状态写上服务端；拉取刷新则会打断渲染。
        // 2026-10-11：生成中允许切画布之后，这条只该管「这条流正写在眼前这张画布上」——
        // 流还在别的画布上写、人已经在这张上干活时，照推照拉（否则用户在这张画布上
        // 一干几分钟都不同步，跨标签页的改动也看不见）。
        if (isStreaming && _streamingSessionId() === currentSessionId) return;
        // 只读查阅（P3）：拉取照旧（保持对方数据的实时视图），推送跳过
        if (!phyIsReadonly() && currentSessionId && chatHistory.length > 0) {
          // T203：与最近一次成功推送逐字节一致就跳过——显式保存链
          // （saveCurrentSession）与同步合并推送都经 _saveMessagesToServer 记
          // 签名，稳态轮询零推送，活跃轮次不再把整份历史每 15 秒重发一遍
          if (JSON.stringify(chatHistory) !== _lastPushedMsgsSig.get(currentSessionId)) {
            await _saveMessagesToServer(currentSessionId, chatHistory);
          }
        }
        const synced = await _syncFromServer();
        // T204 稳态空转除外：空徽标的服务端口径变化（别的设备只写图、sessions.json
        // 不 bump，changed 仍为 false）也要重画侧栏
        if (synced || _badgeDirty) {
          _badgeDirty = false;
          // T204：_syncFromServer 现按「确有数据变化」返回——稳态每轮到此为止，
          // 不再每 15 秒全量重建侧栏与知识面板
          loadSessions();
          renderSessionList();
          const panel = document.getElementById('knowledgePanel');
          if (panel && panel.classList.contains('active')) {
            if (typeof invalidateKnowledgeCache === 'function') invalidateKnowledgeCache();
            if (typeof renderKnowledgePanel === 'function') renderKnowledgePanel();
            const activeTab = document.querySelector('.kp-tab.active');
            if (activeTab && activeTab.dataset.tab === 'formulas' && typeof loadFormulas === 'function') {
              loadFormulas();
            }
          }
        }
      } catch (e) {
        console.warn('[Storage] Periodic sync failed:', e);
      } finally {
        _periodicSyncInFlight = false;
      }
    }
    (function _schedulePeriodicSync() {
      setTimeout(async () => {
        if (!document.hidden) await _periodicSyncTick();
        _schedulePeriodicSync();
      }, 15000);
    })();

    // 页面关闭前保护
    // 注意：同步 XHR 在 Chrome 88+ 的卸载阶段会被丢弃，改用 sendBeacon
    // （fire-and-forget、不受卸载打断影响）；不可用时退回 fetch keepalive
    window.addEventListener('beforeunload', () => {
      // 画布状态本地写是防抖的（150ms），卸载前同步冲刷——localStorage 同步写在卸载阶段仍有效
      _flushGraphStateLocalSave();
      // 2（2026-10-24 退出结算）：正常关闭只写「干净退出」标记，下次打开时才结算
      // （清理点刻意不放在卸载阶段——崩溃/强杀不触发，退出清＝白清，见 session.js
      // 既有拍板）。标记只读本地存档，不发网络；只读查阅态内部自行跳过。
      if (typeof window.markGraphHistoryCleanExit === 'function') window.markGraphHistoryCleanExit();
      // 只读查阅（P3）：查阅态绝不向服务端回写——此时冲刷的全是对方的会话数据，
      // 且 sendBeacon 不经 fetch 包装、服务端兜底闸门也拦不住，必须在此掐断
      if (phyIsReadonly()) return;
      // 自删账号（2026-10-07 删账号回收站化）：reload 前已置标志——此刻冲刷信封
      // 还带着已删账号的 account_id，服务端墓碑闸门兜底，这里主动掐断不白发 500
      if (typeof window !== 'undefined' && window.__phyAccountJustDeleted) return;
      // 备份导入/恢复（2026-11-24）：服务端与 localStorage 已写成新版本，内存里
      // 还是导入前的旧副本——卸载冲刷会把逐项选择/以备份为准刚写下的版本盖回去
      if (typeof window !== 'undefined' && window.__phySkipUnloadFlush) return;
      // ★ 信封必须自带 account_id：sendBeacon 不走 config.js 的 fetch 包装（P2 盲区），
      // 曾把所有账号的卸载冲刷都按缺省落进 default 账号域——妹妹退出时她的会话
      // 元数据会写进「我的」。fetch keepalive 兜底路径手动补同样的参数（包装见已带不重补）。
      const acctQ = '?account_id=' + encodeURIComponent((typeof ACCOUNT_ID !== 'undefined' && ACCOUNT_ID) || 'default');
      const beacon = (url, payload) => {
        try {
          const body = JSON.stringify(payload);
          if (navigator.sendBeacon) {
            navigator.sendBeacon(url + acctQ, new Blob([body], { type: 'application/json' }));
          } else {
            // 超时兜底（T237）：卸载冲刷是最后一道写入，若浏览器无 sendBeacon
            // 退到 fetch keepalive，同样不能无限挂等（keepalive 语义不受 signal 影响）
            fetch(url + acctQ, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, keepalive: true, signal: AbortSignal.timeout(10000) }).catch(() => {});
          }
        } catch (e) { /* best effort */ }
      };
      try {
        // T271：墓碑在册的 id 信标一律跳过——兄弟标签页内存旧副本的卸载回写是
        // 复活通道之一；服务端闸门兜底，这里不发省一次必被拒的请求。
        // 暂定画布同跳：没内容不上名单（信标不走 _saveSessionToServer，须单独拦）
        if (currentSessionId && !_tombstonedSids.has(currentSessionId) && chatHistory.length > 0) {
          beacon(`/api/sessions/${currentSessionId}/messages`, { messages: chatHistory });
        }
        // 保存所有会话元数据
        for (const [sid, sdata] of Object.entries(sessions)) {
          if (_tombstonedSids.has(sid) || sdata.provisional) continue;
          beacon('/api/sessions', { ...sdata, id: sid });
        }
        // 保存当前会话 ID
        if (currentSessionId && !_tombstonedSids.has(currentSessionId)) {
          beacon('/api/kv/phymathia_current_session', { value: currentSessionId });
        }
      } catch (e) { /* best effort */ }
    });

    // 加载所有会话元数据
    function loadSessions() {
      try {
        const raw = localStorage.getItem(STORAGE_KEY_SESSIONS);
        if (raw) sessions = JSON.parse(raw);
      } catch(e) { sessions = {}; }
    }
    function saveSessions() {
      safeLocalStorageSet(STORAGE_KEY_SESSIONS, JSON.stringify(sessions));
      // 逐个 upsert 到服务端（不阻塞）
      for (const [sid, sdata] of Object.entries(sessions)) {
        _saveSessionToServer(sid, sdata); // fire-and-forget 但用了单个 upsert
      }
    }

    function _saveSessionMeta(sid) {
      const s = sessions[sid];
      if (!s) return;
      // T78：严格新于全表其余画布——同一毫秒内「切走 A＋切到 B」会让 Date.now() 打平，
      // 恢复逻辑按 updatedAt 取「最近」分不出胜负，活动指针一旦丢失就会落回刚离开的旧画布
      const newestOther = Object.keys(sessions).reduce(
        (m, k) => (k === sid ? m : Math.max(m, sessions[k].updatedAt || 0)), 0);
      s.updatedAt = Math.max(Date.now(), newestOther + 1);
      safeLocalStorageSet(STORAGE_KEY_SESSIONS, JSON.stringify(sessions));
      _saveSessionToServer(sid, s);
    }

    function _maybeAutoTitleSession(sid) {
      const s = sessions[sid];
      if (!s) return;
      if (s.title && !['新对话', '新画布', '未命名对话', '未命名画布'].includes(s.title)) return;
      const firstUser = chatHistory.find(m => m.role === 'user');
      if (firstUser) {
        s.title = firstUser.content.substring(0, 30) + (firstUser.content.length > 30 ? '...' : '');
      }
    }

    // 加载当前会话的消息
    function loadSessionMessages(sessionId) {
      try {
        const raw = localStorage.getItem('phymathia_msgs_' + sessionId);
        if (raw) return JSON.parse(raw);
      } catch(e) {}
      return [];
    }
    async function saveSessionMessages(sessionId, msgs) {
      // 本地快速缓存写失败（配额满）不阻断：下一行的服务端同步照常执行，数据不丢
      safeLocalStorageSet('phymathia_msgs_' + sessionId, JSON.stringify(msgs));
      if (Array.isArray(msgs) && msgs.length > 0) _markSessionContented(sessionId);
      _emptyBadgeCache.delete(sessionId);
      return _saveMessagesToServer(sessionId, msgs); // 传入消息数据而非从 localStorage 重读
    }

    // ====== 探索网 UI 状态 ======
    // 内存缓存层：拖拽/缩放每帧都会 getGraphState（旧实现每次全量 JSON.parse），
    // saveGraphState 每次交互都 stringify + 同步写 localStorage（滚轮一格一次）。
    // 现在读走缓存（浅拷贝返回，语义与旧实现一致），写只更新缓存并防抖落盘。
    // 直接绕过缓存写这个键的地方（服务端合并、备份导入）必须同步/失效缓存。
    const _graphStateMemCache = new Map(); // sid -> 标准化 state 对象
    let _graphLocalSaveTimer = null;
    let _graphLocalSavePending = null;     // { sid, snap }

    function _normalizeGraphState(parsed) {
      const p = parsed || {};
      return {
        collapsed: p.collapsed || {},
        hidden: p.hidden || {},
        positions: p.positions || {},
        // 列归属与自由标记是持久事实（2026-11-20 用户拍板）：刷新/切设备/.pmu 往返
        // 都必须带回来，否则列系统只活在当前页面的内存里。
        layerOf: p.layerOf || {},
        freeNodes: p.freeNodes || {},
        pinned: p.pinned || {},
        sizes: p.sizes || {},
        pan: p.pan || { x: 80, y: 80 },
        zoom: typeof p.zoom === 'number' ? p.zoom : 0.9,
        focus: p.focus || null,
        layoutVersion: p.layoutVersion || 1,
        connections: Object.prototype.hasOwnProperty.call(p, 'connections') ? p.connections : null,
        removedEdges: p.removedEdges || [],
        portCounts: p.portCounts || {},
        inputPortCounts: p.inputPortCounts || {},
        groups: Array.isArray(p.groups) ? p.groups : [],
        customNodes: Array.isArray(p.customNodes) ? p.customNodes : [],
        harnessDeleted: p.harnessDeleted || {},
        harnessNodeOverrides: p.harnessNodeOverrides || {},
        harnessCheckpoint: p.harnessCheckpoint || null,
        expandedAnswers: p.expandedAnswers || {},
        // T360：节点内容签名表（含 {d:时间戳} 删除墓碑）——跨设备合并的判据，随状态落盘
        nodeSigs: (p.nodeSigs && typeof p.nodeSigs === 'object') ? p.nodeSigs : {},
        updatedAt: p.updatedAt || 0,
      };
    }

    function _invalidateGraphStateCache(sid) {
      if (sid) _graphStateMemCache.delete(sid);
      else _graphStateMemCache.clear();
    }

    // T52：清扫历史坏键——曾有用调用点把对象当 sessionId 拼进键名，留下
    // '…[object Object]' 垃圾键（本地 graph_ 前缀与 kv_store 服务端各有同源一条，
    // 服务端那份已随手清）。启动时全库扫一次，见即删。
    (function _sweepCorruptedKeys() {
      try {
        const bad = [];
        for (let i = 0; i < localStorage.length; i++) {
          const k = localStorage.key(i);
          if (k && k.indexOf('[object Object]') !== -1) bad.push(k);
        }
        for (const k of bad) {
          console.warn('[Storage] 移除坏键（对象误拼进键名）:', k);
          localStorage.removeItem(k);
        }
      } catch (e) { /* 存储不可用：清扫只是兜底，不阻断 */ }
    })();

    // T52：sessionId 被传成对象的调用点守卫——对象拼进键名会产生
    // 'phymathia_graph_[object Object]' 与服务端 'graph:[object Object]' 坏键。
    // 守卫拦下并 warn（开发期控制台可查调用栈），不再写坏键。
    function _isBadGraphSid(sid) {
      if (sid && typeof sid === 'object') {
        console.warn('[GraphState] sessionId 传成了对象（调用点参数错位？）：', sid);
        return true;
      }
      return false;
    }

    function getGraphState(sessionId) {
      const sid = sessionId || currentSessionId || '';
      if (_isBadGraphSid(sid)) return { ..._normalizeGraphState(null) };
      let state = _graphStateMemCache.get(sid);
      if (!state) {
        let parsed = null;
        try {
          const raw = localStorage.getItem('phymathia_graph_' + sid);
          if (raw) parsed = JSON.parse(raw);
        } catch (e) {}
        state = _normalizeGraphState(parsed);
        _graphStateMemCache.set(sid, state);
      }
      return { ...state };
    }

    let _graphStateSyncTimer = null;
    let _graphStatePendingSave = null;

    // ===== T360：画布图状态跨设备合并（2026-10-17）=====
    // 旧口径：整图 updatedAt 定胜负，此后任意一次保存（连纯平移/缩放）都把整份 state
    // 全量 POST 覆写服务端——旧设备或长开的旧标签页一次触碰，就把另一台设备刚生成的
    // 节点内容整图抹掉。新口径：保存随包带 base_node_sigs＝「我上次同步时服务端那一版
    // 各节点的内容签名」。服务端拿它与自己的现值比对：一致＝快路径整份照存；不一致＝
    // 按节点三方合并，只有本设备这一侧真改过的节点才服从本次保存，对端改过的留下来。
    // 签名只覆盖内容字段：坐标/尺寸/折叠是纯视图字段（同 harness.js 的画布指纹口径），
    // 拖一下节点、挪一下画布都不该让这个节点看起来「被改过」。
    const GRAPH_NODE_SIG_VIEW_KEYS = ['x', 'y', 'w', 'h', 'minimized', 'hidden', 'pinned', 'z'];
    // 删除墓碑（签名表里的 { d: 时间戳 }）：本设备删掉的节点 id 留在表里，挡对端把它
    // 复活。30 天够跨设备迁移用，过期即回收——不然签名表只涨不消。
    const GRAPH_NODE_TOMBSTONE_TTL_MS = 30 * 24 * 3600 * 1000;
    function _graphSigHash(text) {
      let hash = 2166136261;
      const source = String(text || '');
      for (let i = 0; i < source.length; i++) {
        hash ^= source.charCodeAt(i);
        hash = Math.imul(hash, 16777619);
      }
      return (hash >>> 0).toString(16);
    }

    function _graphNodeSig(node) {
      if (!node || typeof node !== 'object') return '';
      const parts = [];
      // 键排序保证同一颗节点在任何设备/任何写入顺序下算出同一个签名
      const keys = Object.keys(node).sort();
      for (const key of keys) {
        if (GRAPH_NODE_SIG_VIEW_KEYS.indexOf(key) !== -1) continue;
        let value;
        try { value = JSON.stringify(node[key]); } catch (e) { value = ''; }
        parts.push(key + ':' + (value === undefined ? '' : value));
      }
      return _graphSigHash(parts.join('|'));
    }

    function _isGraphNodeTombstone(entry) {
      return !!entry && typeof entry === 'object' && Number.isFinite(Number(entry.d));
    }

    // 就地写 state.nodeSigs（当前各节点签名＋未过期墓碑），返回随包发给服务端的合并信息。
    // base 就是改之前的那张签名表＝「我上次同步时服务端是什么」；服务端拿它与自己的现值
    // 比对：一致＝快路径整份照存，不一致＝按节点三方合并（ts 版本号判不出「内容是留了
    // 对方那版」，2026-10-17 真机两设备实测踩过，判据只能是签名表）。
    function _graphSyncMergePayload(sid, state) {
      const prev = (state && state.nodeSigs && typeof state.nodeSigs === 'object') ? state.nodeSigs : {};
      const nodes = Array.isArray(state.customNodes) ? state.customNodes : [];
      const sigs = {};
      for (const node of nodes) {
        if (!node || node.id == null) continue;
        sigs[String(node.id)] = _graphNodeSig(node);
      }
      const now = Date.now();
      for (const id of Object.keys(prev)) {
        if (Object.prototype.hasOwnProperty.call(sigs, id)) continue;
        const entry = prev[id];
        if (_isGraphNodeTombstone(entry)) {
          const at = Number(entry.d);
          if (now - at <= GRAPH_NODE_TOMBSTONE_TTL_MS) sigs[id] = { d: at };  // 未过期：继续挡复活
          continue;
        }
        // 上次同步时还在、现在没了＝本设备删了它（记住，别让对端把它加回来）
        sigs[id] = { d: now };
      }
      state.nodeSigs = sigs;
      return { base_node_sigs: prev };
    }

    async function _postGraphState(sid, state) {
      if (_isBadGraphSid(sid)) return;
      let merge = null;
      try { merge = _graphSyncMergePayload(sid, state); } catch (e) { merge = null; }
      if (typeof __pm570Log === 'function') __pm570Log('post', { sid: String(sid).slice(0, 12), merged: !!merge, baseN: merge && merge.base_node_sigs ? Object.keys(merge.base_node_sigs).length : -1, n: __pm570Fp(state.customNodes) });
      try {
        const resp = await fetch('/api/kv/' + encodeURIComponent('graph:' + sid), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(merge ? { value: state, graph_merge: merge } : { value: state }),
          // 超时兜底（T83）：挂死的保存会卡住切会话时的 _flushGraphStateServerSave
          signal: AbortSignal.timeout(10000),
        });
      } catch (err) {
        console.warn('[GraphState] Failed to save server state:', err);
      }
    }

    // T359：水合结算中断生成（草稿入账/旧版兜回）。清洗助手在 graph.js（typeof 守卫：
    // 它是启动清扫的同一份口径），本地赢、服务端赢两条路都要过——两边都可能是上次
    // 关页时留下的「生成中」残留。484：带 genTaskId 的残留暂缓结算（第三参），
    // 等收编器探活服务端任务后再定去向。
    function _healHydratedGraphState(state, sid) {
      if (!state || typeof _sanitizeStaleBusyCustomNodes !== 'function') return state;
      const fixed = _sanitizeStaleBusyCustomNodes(state.customNodes, sid || '', true);
      if (fixed === state.customNodes) return state;
      return _normalizeGraphState({ ...state, customNodes: fixed });
    }

    async function _loadGraphStateFromServer(sessionId) {
      const sid = sessionId || currentSessionId || '';
      if (_isBadGraphSid(sid)) return;
      if (!sid) return;
      try {
        // 超时兜底（T237）：切画布时的服务端图状态拉取，与 _postGraphState 同款
        const resp = await fetch('/api/kv/' + encodeURIComponent('graph:' + sid), {
          signal: AbortSignal.timeout(10000),
        });
        if (!resp.ok) return;
        const data = await resp.json();
        const serverState = data.value;
        if (!serverState || typeof serverState !== 'object') return;
        const local = getGraphState(sid);
        const useServer = !local.updatedAt || !serverState.updatedAt || serverState.updatedAt >= local.updatedAt;
        if (typeof __pm570Log === 'function') __pm570Log('pull', { sid: String(sid).slice(0, 12), useServer: useServer, locUpd: local.updatedAt || 0, srvUpd: serverState.updatedAt || 0, n: __pm570Fp(serverState.customNodes) });
        const effective = useServer ? _normalizeGraphState({ ...local, ...serverState }) : local;
        const healed = _healHydratedGraphState(effective, sid);
        if (useServer) {
          _graphStateMemCache.set(sid, healed);
          safeLocalStorageSet('phymathia_graph_' + sid, JSON.stringify(healed));
          _emptyBadgeCache.delete(sid);
        } else if (healed !== effective) {
          // 本地赢但盘上有中断残留：就地结清并回写（不回写服务端的话，下次「服务端较新」
          // 分支又把脏数据盖回来——与 T275 启动清扫同款口径）
          _graphStateMemCache.set(sid, healed);
          safeLocalStorageSet('phymathia_graph_' + sid, JSON.stringify(healed));
          _emptyBadgeCache.delete(sid);
          _scheduleGraphStateServerSave(sid, healed);
        }
      } catch (err) {
        console.warn('[GraphState] Failed to load server state:', err);
      } finally {
        // 484（2026-11-19）：水合收口后收编本会话的暂缓中断生成——探活服务端任务，
        // 活着就重接流，不在了才按旧口径结算。无登记时零开销直通。
        if (typeof _maybeReattachPendingGenerations === 'function') {
          try { _maybeReattachPendingGenerations(sid); } catch (e) { /* 兜底不阻断 */ }
        }
      }
    }

    function _scheduleGraphStateServerSave(sid, state) {
      // 570（2026-11-23 插桩定罪后修复）：单槽待存被**跨会话**顶替时，被顶掉的那发
      // 不许凭空消失——结算链同 tick 连发两枪（任务副本合回世界画布＋当前画布保存），
      // 第二枪把第一枪顶掉，世界画布的结算推送就永远发不出去（复现 S4：math 收尾被
      // 当前画布保存顶掉，世界 KV 冻结在 busy=true、「无新推送」）。跨会话顶替先把旧
      // pending 立刻发出（fire-and-forget，_postGraphState 自带 10s 超时与吞错）；
      // 同会话顶替照旧合并防抖，节奏不变。
      const prev = _graphStatePendingSave;
      if (prev && prev.sid !== sid) {
        _graphStatePendingSave = null;
        clearTimeout(_graphStateSyncTimer);
        _postGraphState(prev.sid, prev.state);
      }
      if (typeof __pm570Log === 'function') __pm570Log('sched', { sid: String(sid).slice(0, 12), clobbers: prev && prev.sid !== sid ? String(prev.sid).slice(0, 12) : '' });
      _graphStatePendingSave = { sid, state };
      clearTimeout(_graphStateSyncTimer);
      _graphStateSyncTimer = setTimeout(async () => {
        const pending = _graphStatePendingSave;
        _graphStatePendingSave = null;
        if (typeof __pm570Log === 'function') __pm570Log('sched-fire', { sid: pending ? String(pending.sid).slice(0, 12) : '', has: !!pending });
        if (pending) await _postGraphState(pending.sid, pending.state);
      }, 400);
    }

    async function _flushGraphStateServerSave() {
      clearTimeout(_graphStateSyncTimer);
      _graphStateSyncTimer = null;
      const pending = _graphStatePendingSave;
      _graphStatePendingSave = null;
      if (pending) await _postGraphState(pending.sid, pending.state);
    }

    // 本地落盘：默认同步写——回归脚本与备份导出会在 save 后立即直接读 localStorage，
    // 这是既有可观察契约。只有高频调用方（滚轮缩放）显式传 deferLocalWrite 走防抖，
    // 防抖中的写可用 flushGraphStateLocalSave 冲刷。
    function _flushGraphStateLocalSave() {
      clearTimeout(_graphLocalSaveTimer);
      _graphLocalSaveTimer = null;
      const pending = _graphLocalSavePending;
      _graphLocalSavePending = null;
      if (!pending) return;
      // 配额满/隐私模式由 safeLocalStorageSet 兜底（24h 提示一次），缓存仍在，下次 save 重试
      safeLocalStorageSet('phymathia_graph_' + pending.sid, JSON.stringify(pending.snap));
    }

    function saveGraphState(sessionId, state, opts) {
      const sid = sessionId || currentSessionId || '';
      if (_isBadGraphSid(sid)) return;
      if (!sid) return;
      const snap = { ...state, updatedAt: Date.now() };
      if (typeof __pm570Log === 'function') {
        const st = (new Error().stack || '').split('\n');
        __pm570Log('save', { sid: String(sid).slice(0, 12), at: String(st[2] || '').trim().slice(0, 80), n: __pm570Fp(snap.customNodes) });
      }
      _graphStateMemCache.set(sid, snap);
      _scheduleGraphStateServerSave(sid, snap);
      // 工作流/自绘节点落地＝有内容：暂定画布摘帽。消息派生内容不走这里（它有
      // 消息，saveSessionMessages 已摘）；只有自绘结构能先于消息出现
      if ((Array.isArray(snap.customNodes) && snap.customNodes.length)
        || (Array.isArray(snap.connections) && snap.connections.length)) _markSessionContented(sid);
      _emptyBadgeCache.delete(sid);
      if (opts && opts.deferLocalWrite) {
        _graphLocalSavePending = { sid, snap };
        if (!_graphLocalSaveTimer) {
          _graphLocalSaveTimer = setTimeout(_flushGraphStateLocalSave, 150);
        }
        return;
      }
      if (_graphLocalSavePending && _graphLocalSavePending.sid === sid) {
        clearTimeout(_graphLocalSaveTimer);
        _graphLocalSaveTimer = null;
        _graphLocalSavePending = null;
      }
      // 本地写失败不阻断：safeLocalStorageSet 已吞异常并择机提示，服务端同步照常
      safeLocalStorageSet('phymathia_graph_' + sid, JSON.stringify(snap));
    }

    async function _deleteGraphStateOnServer(sid) {
      if (_isBadGraphSid(sid)) return;
      if (!sid) return;
      if (sid === currentSessionId) clearTimeout(_graphStateSyncTimer);
      _graphStatePendingSave = null;
      // 会话删除/清空：撤销待落盘的本地写，防止防抖定时器把已删除的键写回去
      if (_graphLocalSavePending && _graphLocalSavePending.sid === sid) _graphLocalSavePending = null;
      clearTimeout(_graphLocalSaveTimer);
      _graphLocalSaveTimer = null;
      _graphStateMemCache.delete(sid);
      try {
        // 超时兜底（T83）：与 _deleteOnServer 同款——挂死的删除让单条删除链
        // 静默停在半路（服务端图状态已删、后续知识/公式清理还没跑）
        const resp = await fetch('/api/kv/' + encodeURIComponent('graph:' + sid), {
          method: 'DELETE',
          signal: AbortSignal.timeout(10000),
        });
        if (!resp.ok) console.warn('[GraphState] Server delete failed:', resp.status);
      } catch (err) {
        console.warn('[GraphState] Failed to delete server state:', err);
      }
    }

    function setModuleVisibility(messageId, moduleKey, type, visible) {
      if (!messageId || !moduleKey) return;
      const state = getGraphState();
      const bucket = type === 'hidden' ? state.hidden : state.collapsed;
      const key = String(messageId) + ':' + String(moduleKey);
      if (visible) delete bucket[key];
      else bucket[key] = true;
      saveGraphState(currentSessionId, state);
    }

    window.getGraphState = getGraphState;
    window.saveGraphState = saveGraphState;
    window.flushGraphStateServerSave = _flushGraphStateServerSave;
    window.flushGraphStateLocalSave = _flushGraphStateLocalSave;
    // T360：把一份（不经 saveGraphState 队列的）图状态立刻按合并口径推给服务端。
    // 现存唯一调用方是 graph.js 的启动清扫（它要逐会话回写、不能共用单条待存队列），
    // 直连 fetch 会拿整份本地状态盖掉另一台设备的内容——正是 T360 要堵的那条路。
    window.postGraphStateMerged = (sid, state) => _postGraphState(sid || '', state);
    window.setModuleVisibility = setModuleVisibility;
    window.getCurrentSessionId = () => currentSessionId;

    // 获取当前会话ID
    function getCurrentSessionId() {
      return localStorage.getItem(STORAGE_KEY_CURRENT);
    }
    function setCurrentSessionId(id) {
      safeLocalStorageSet(STORAGE_KEY_CURRENT, id);
      currentSessionId = id;
      // Φ 会话与画布解耦（2026-09-30）：切画布不再重置 Φ 对话，只轻量刷新 Φ 侧显示
      // （清旧画布预览/差异高亮、刷新绑定信息与菜单）
      if (typeof window.notifyHarnessCanvasChanged === 'function') window.notifyHarnessCanvasChanged();
      _saveCurrentSessionToServer(id);
    }

    // 创建新会话
    function createNewSession() {
      if (phyIsReadonly()) { phyReadonlyBlock('新建会话'); return; }
      const id = 'sess_' + crypto.randomUUID().replace(/-/g, '');
      const sessionId = 'phymathia_' + crypto.randomUUID().replace(/-/g, '');
      sessions[id] = {
        id: id,
        title: '新画布',
        sessionId: sessionId,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        // 暂定画布：还没有任何内容前不上服务端（元数据上送/卸载信标/同步上传全过
        // _saveSessionToServer 与信标处的同一道闸）——否则新账号首进、清缓存、
        // 新浏览器这些「本地名单为空」的场景都会生出一张空「新画布」，再经 15 秒
        // 并集同步传染到所有设备（2026-10-13 空会话事故主出生点）。首条消息或首个
        // 图节点落地时 _markSessionContented 摘帽，恢复正常双写。
        provisional: true
      };
      saveSessions();
      switchToSession(id);
      closeSidebar();
    }

    // 切换到指定会话
    //
    // 2026-10-11（用户：「一个画布正在生成的时候不能切换画布」）：这里过去是
    // `if (isStreaming) return;` 两道**静默**闸门——生成中点侧栏等于按钮失灵，
    // 不提示、不置灰、不留痕（与 T42 报告的症状同一类）。现在生成中照切：
    //   · 在途回答**自带来处**（chat.js 捕获 sourceSessionId + streamingAssistant.sessionId），
    //     写完照样落回它自己那张画布，切走只是「你现在看哪张」变了（同工作流 T59 的口径）；
    //   · 队列里的待发送**不跟着切会话丢弃**（每条队列项自带会话，轮到它时把视图带回去）。
    // 唯一的例外仍是：切走时要把当前画布的消息存好——这是保存，不是拦截。
    async function switchToSession(id) {
      if (!sessions[id]) return;
      if (id === currentSessionId) return;
      // 生成中切走时说明一句：那条还在写、写回的是原来那张画布（不说的话用户会
      // 以为它断了，或者以为产出会落在眼前这张上）
      const leavingWithStream = (typeof isStreaming !== 'undefined' && isStreaming)
        && (typeof _streamingSessionId === 'function' && _streamingSessionId() === currentSessionId);

      // 保存当前会话的消息
      if (currentSessionId && sessions[currentSessionId]) {
        await saveSessionMessages(currentSessionId, chatHistory);
        sessions[currentSessionId].updatedAt = Date.now();
        _maybeAutoTitleSession(currentSessionId);
        saveSessions();
      }

      // 保存期间用户又点了另一张画布：以最后一次点击为准的前提是这次已经切过去了——
      // 若期间已经被切到别处（id 不再是目标），这次就作废，别再抢回视图
      if (currentSessionId === id) return;
      // 切换
      setCurrentSessionId(id);
      // T78：被切到的画布 updatedAt 必须压过刚切走那颗（切走路径已把旧画布 bump）——
      // 否则活动指针一旦丢失，恢复逻辑按 updatedAt 取「最近」会落回刚离开的旧画布
      _saveSessionMeta(id);
      if (typeof window.resetSocraticBranch === 'function') window.resetSocraticBranch();
      if (typeof window.clearBranchAnchor === 'function') window.clearBranchAnchor();
      chatHistory = loadSessionMessages(id);
      // 2026-11-20：本次切换的内容快照。下面的图状态加载是真实网络请求（最长 10s），
      // 期间用户可切到另一张画布，那次 switchToSession 会把模块级 chatHistory 改成
      // 后一张画布的消息。补传（T356）只能写「点击这一瞬间属于 id 的本地历史」——
      // 读回全局就会把后一张画布的对话写进这张的服务端存档，再随 15 秒并集同步扩散。
      const msgsSnapshot = chatHistory.slice();
      SESSION_ID = sessions[id].sessionId;
      // T348：本地消息缓存可能已被 LRU 清掉——切回旧画布时按需从服务端补一次
      // （与画布状态拉取并行，不额外拖慢切换），否则侧栏点进去先看到空画布。
      const needMsgFetch = !chatHistory.length && !(sessions[id] && sessions[id].provisional);
      const msgFetch = needMsgFetch ? _fetchServerMessagesBatch([id]) : null;
      await _loadGraphStateFromServer(id);
      if (needMsgFetch) {
        try {
          const fetched = await msgFetch;
          if (currentSessionId === id) {
            const serverMsgs = (fetched && Array.isArray(fetched[id])) ? fetched[id] : [];
            if (serverMsgs.length) {
              chatHistory = serverMsgs;
              safeLocalStorageSet('phymathia_msgs_' + id, JSON.stringify(serverMsgs));
            }
          }
        } catch (e) { /* 离线/失败：下一轮同步补，不阻断切换 */ }
      }
      // T356：本地有历史而服务端确认缺消息文件（缺口名单由 15 秒同步按 msgSaved
      // 维护）——打开即补传，「换机前把要带的画布逐个打开一遍」从此自动化。
      // 火后不管：失败由同步循环的缺口补传兜底；缺口名单本轮不清，多推一次只是
      // 服务端合并空转。
      // 2026-11-20：与上方 needMsgFetch 分支同口径——await 期间已切走
      // （currentSessionId !== id）就放弃本次补传，交给 15 秒同步按会话逐个兜底；
      // 写入内容只认切换瞬间的快照，绝不读回可能已被后一次切换改写的全局 chatHistory
      // （否则后一张画布的对话会落进这张画布的服务端存档并跨设备扩散）。
      if (msgsSnapshot.length && _serverMsgGapSids.has(id)
        && !(sessions[id] && sessions[id].provisional) && !_tombstonedSids.has(id)
        && currentSessionId === id) {
        _saveMessagesToServer(id, msgsSnapshot).catch(function (e) {
          console.warn('[Storage] 打开画布补传消息失败:', e);
        });
      }

      // 重新渲染。renderCurrentChat 内部已触发一次 renderGraphCanvas（聊天容器退役后
      // 它的唯一职责就是这一次画布渲染），这里不再重复调——曾经每次切会话全图
      // insertAdjacentHTML + 整图 KaTeX 跑两遍，实测 18 节点画布白烧 ~30-60ms
      renderCurrentChat();
      // T313：切回工作流所属画布时把任务上下文的节点重新绑到新视图。ctx.nodes 只在
      // 建立/接手时同步过；切走又切回后视图对象已从 state 整体重建，不重绑的话工作流
      // 还在写旧副本、画面看不到进度。流式写入是整串覆盖（live.content = 全量累计），
      // 重绑不会截断在写的字。
      if (typeof _taskSyncCtxNodes === 'function') _taskSyncCtxNodes();
      renderSessionList();
      if (leavingWithStream && typeof showToast === 'function') {
        showToast('这轮回答还在写，会落回刚才那张画布', TOAST_MS_LONG);
      }
      // T348：切会话是本机缓存 LRU 的第二个清理点（第一个在启动同步尾部）
      pruneLocalSessionCaches('switch');
    }

    // ====== T389 / 4.1 另开探索线 ======
    // 从修改历史的任意一步复制出另一张画布：消息与图状态都是那一刻的快照，原画布一字
    // 不动，靠侧栏切换。只用现成通道（POST /api/sessions、/messages、graph kv），不新
    // 增后端接口。标题＝「原画布 · 分支 N」；新画布的历史种子由 graph-history 族写（历史信封
    // 归它管，这边不复制序列化细节）。
    async function forkSessionFromSnapshot(opts) {
      if (phyIsReadonly()) { phyReadonlyBlock('另开探索线'); return null; }
      const o = opts || {};
      const sourceId = o.sourceId || currentSessionId;
      const src = sessions[sourceId];
      if (!src) return null;
      // 源画布标题若还是占位名，先按首条提问自动命名，分支标题才带得上真实来源
      if (sourceId === currentSessionId) _maybeAutoTitleSession(sourceId);
      const baseTitle = String((sessions[sourceId] && sessions[sourceId].title) || '新画布');
      const forkPrefix = baseTitle + ' · 分支 ';
      let n = 2; // 原画布算第 1 张，第一个分叉就是「分支 2」
      Object.keys(sessions).forEach(function (sid) {
        const s = sessions[sid];
        if (!s || sid === sourceId) return;
        if (!String(s.title || '').startsWith(forkPrefix)) return;
        const k = parseInt(String(s.title).slice(forkPrefix.length), 10);
        if (Number.isFinite(k) && k >= n) n = k + 1;
      });
      const id = 'sess_' + crypto.randomUUID().replace(/-/g, '');
      const sessionId = 'phymathia_' + crypto.randomUUID().replace(/-/g, '');
      // 没有对话快照的那一步只复制图状态（计划 4.1）：标题里注明，免得用户以为对话丢了
      const title = forkPrefix + n + ((Array.isArray(o.messages) && o.messages.length) ? "" : "（仅图）");
      sessions[id] = {
        id: id,
        title: title,
        sessionId: sessionId,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        // 暂定画布口径照旧：真落了消息/图节点才摘帽（空分叉不污染服务端名单）
        provisional: true,
        forkOf: sourceId,
      };
      saveSessions();
      const msgs = Array.isArray(o.messages) ? JSON.parse(JSON.stringify(o.messages)) : [];
      if (msgs.length) await saveSessionMessages(id, msgs);
      else safeLocalStorageSet('phymathia_msgs_' + id, '[]');
      const state = (o.state && typeof o.state === 'object') ? JSON.parse(JSON.stringify(o.state)) : null;
      if (state) {
        saveGraphState(id, state);
        // 切过去时 _loadGraphStateFromServer 按 updatedAt 比较；先把这一份送到服务端
        // （失败不阻断：本地缓存仍是最新，后续同步会补）
        await _flushGraphStateServerSave();
      }
      if (typeof window.seedForkedGraphHistory === 'function') {
        window.seedForkedGraphHistory(id, {
          sourceTitle: baseTitle,
          step: Number(o.step) || 0,
          state: state,
          messages: msgs,
        });
      }
      await switchToSession(id);
      return { id: id, title: title, sessionId: sessionId };
    }
    window.forkSessionFromSnapshot = forkSessionFromSnapshot;

    // 这一轮流式回答写在哪张画布上（没在生成时为空串）。chat.js 在开跑前记下它，
    // 收尾时按它把回答写回去；session 这边只读来判定「切走要不要提示」。
    function _streamingSessionId() {
      if (typeof window.getStreamingAssistant !== 'function') return '';
      const live = window.getStreamingAssistant();
      return (live && live.sessionId) || '';
    }

    // 把一条消息写进**指定会话**（用户可能已经切到别的画布上去了）。
    // 为什么不能直接 chatHistory.push + saveCurrentSession：chatHistory 是「当前画布」
    // 的数组，切会话时被整体换掉（switchToSession 里那句赋值），所以流式回答写到一半
    // 用户切走之后，再 push 就落到别人家的画布上了——这正是过去拿 isStreaming 拦住
    // 切画布的原因。现在按会话寻址：当前就在这张画布上就走内存数组，切走了就
    // 读—追—存（switchToSession 切走前已经把这边的消息存过一轮，不会丢东西）。
    async function appendMessageToSession(sessionId, message) {
      if (!sessionId || !message) return false;
      if (sessionId === currentSessionId) {
        chatHistory.push(message);
        await saveCurrentSession();
        return true;
      }
      if (!sessions[sessionId]) return false;   // 画布被删了：就地丢弃，绝不写进别的画布
      const hist = loadSessionMessages(sessionId);
      hist.push(message);
      await saveSessionMessages(sessionId, hist);
      sessions[sessionId].updatedAt = Date.now();
      // 自动标题照旧（_maybeAutoTitleSession 读的是当前会话的 chatHistory，这里要按
      // 目标会话自己的那份判，不能借它）
      const s = sessions[sessionId];
      if (s && (!s.title || ['新对话', '新画布', '未命名对话', '未命名画布'].includes(s.title))) {
        const firstUser = hist.find(m => m.role === 'user');
        if (firstUser) s.title = String(firstUser.content || '').substring(0, 30) + (String(firstUser.content || '').length > 30 ? '...' : '');
      }
      saveSessions();
      return true;
    }

    // 把指定会话里一条既有消息的内容原地改写（T281：流式回答的可视化后台回填）。
    // 与 appendMessageToSession 同一条存取路子：人还在这张画布上就改内存数组里那条
    // （saveSessionMessages 落盘＋推服务端——旧实现在场时只写 localStorage，服务端
    // 副本会一直缺可视化，这里顺手对齐）；人切走了也不丢弃，读目标画布自己的消息、
    // 按「时间戳＋原文」找刚存的那条回答再写——时间戳相同不代表同一条，原文比对
    // 挡住「已删除/已重新生成」。找不到或画布已删返回 false，绝不碰现在看的那张画布。
    async function updateMessageInSession(sessionId, timestamp, originalContent, newContent) {
      // 画布不在名单里＝已删/不存在：就地丢弃，绝不写回——含「人恰好还停在刚被删的
      // 画布上」的删除竞态窗口（写了会给已删画布再造幽灵消息键，T271 同类复活通道）
      if (!sessionId || !sessions[sessionId]) return false;
      const away = sessionId !== currentSessionId;
      const hist = away ? loadSessionMessages(sessionId) : chatHistory;
      const target = hist.find(m => m.role === 'assistant' && m.timestamp === timestamp && m.content === originalContent);
      if (!target) return false;
      target.content = newContent;
      await saveSessionMessages(sessionId, hist);
      return true;
    }

    // ====== 本机会话缓存 LRU（T348，2026-10-16）======
    // 本机 msgs_/graph_/graph_history_ 只是「下次打开更快」的缓存，权威数据在服务端
    // （会话/消息/画布 KV/图历史镜像）。启动与切会话时只保留当前会话＋最近
    // SESSION_LOCAL_CACHE_KEEP 个会话的本机缓存，更老的删掉，空间封顶。切回旧画布
    // 时消息由 switchToSession 按需补拉、画布状态由 _loadGraphStateFromServer 拉回、
    // 撤销历史由 _upgradeGraphHistoryFromServer 从服务端镜像补回（T348 补充约束①：
    // 只清本机会被「存档更长才采纳」灌回＝LRU 工作集语义，空间仍由「只留最近 N 个」封顶）。
    // 清理点刻意只在启动与切会话：beforeunload/pagehide 崩溃/强杀不触发，退出清＝白清
    // （T348 补充约束②）。服务端镜像一字不动（T212「只减重、绝不删条目」）。
    const SESSION_LOCAL_CACHE_KEEP = 5;
    // 服务端确认存在的会话 id 集（_syncFromServer 每轮刷新）；LRU 只删集合内会话的本地缓存
    let _serverKnownLocalCacheSids = null;
    // T356：服务端确认「还没有消息文件」的会话 id 集（每轮同步重建）。这些会话的
    // phymathia_msgs_ 本地键可能是全宇宙最后一份副本（历史缺口/换机欠账），LRU 清掉
    // ＝数据毁灭；补传完成后下一轮自动出名单，照常回收。
    const _serverMsgGapSids = new Set();
    function _localCacheSidOf(key) {
      // graph_history_ 必须先于 graph_ 判：否则历史键会被当普通图键解析出 'history_*'
      if (key.startsWith('phymathia_graph_history_')) return key.slice('phymathia_graph_history_'.length);
      if (key.startsWith('phymathia_graph_')) return key.slice('phymathia_graph_'.length);
      if (key.startsWith('phymathia_msgs_')) return key.slice('phymathia_msgs_'.length);
      return null;
    }
    function _localCacheKeepSids(sessionMap, currentId, streamingId, keepN) {
      const keep = new Set();
      if (currentId) keep.add(currentId);
      if (streamingId) keep.add(streamingId);
      // 引导示例画布用 window.getCurrentSessionId 覆盖活动指针（不在 sessions 名单），
      // 不额外保它会被同步尾部的 LRU 误删、打断新手引导的撤销演示
      const active = (typeof window.getCurrentSessionId === 'function') ? window.getCurrentSessionId() : '';
      if (active) keep.add(active);
      const ids = Object.keys(sessionMap || {}).sort(function (a, b) {
        const ta = (sessionMap[a] && sessionMap[a].updatedAt) || 0;
        const tb = (sessionMap[b] && sessionMap[b].updatedAt) || 0;
        return tb - ta;
      });
      const n = Math.max(0, Number(keepN) || 0);
      for (let i = 0; i < n && i < ids.length; i++) keep.add(ids[i]);
      return keep;
    }
    function _localCacheEvictKeys(sessionMap, currentId, streamingId, keepN, serverKnownSids, msgGapSids) {
      const keep = _localCacheKeepSids(sessionMap, currentId, streamingId, keepN);
      const evict = [];
      for (const key of lsKeys()) {
        const sid = _localCacheSidOf(key);
        if (!sid || keep.has(sid)) continue;
        // 传入确认集时，只删服务端确认存在的会话（本地独有＝唯一副本，不动）
        if (serverKnownSids && !serverKnownSids.has(sid)) continue;
        // T356：服务端确认还没有该会话的消息文件时，msgs 本地键可能是最后一份副本，
        // 不清（补传成功后的下一轮同步会话自动出缺口名单，届时照常回收）
        if (key.startsWith('phymathia_msgs_') && msgGapSids && msgGapSids.has(sid)) continue;
        evict.push(key);
      }
      return evict;
    }
    function _pruneLocalSessionCachesCore(sessionMap, currentId, streamingId, keepN, serverKnownSids, msgGapSids) {
      const evict = _localCacheEvictKeys(sessionMap, currentId, streamingId, keepN, serverKnownSids, msgGapSids);
      for (const key of evict) {
        const sid = _localCacheSidOf(key);
        localStorage.removeItem(key);
        // graph_ 普通键删了要连内存缓存一起失效，防止下次 getGraphState 读到已删键的旧副本
        if (sid && key.startsWith('phymathia_graph_') && !key.startsWith('phymathia_graph_history_')) {
          _invalidateGraphStateCache(sid);
        }
      }
      return evict;
    }
    function pruneLocalSessionCaches(reason, sessionMap) {
      // 服务端不可达时不清：本地可能是「还没上传成功」的唯一副本
      if (_serverAvailable !== true) return 0;
      // _syncFromServer 传本轮的 merged（模块 sessions 那时还没刷新）
      const evict = _pruneLocalSessionCachesCore(sessionMap || sessions, currentSessionId,
        (typeof _streamingSessionId === 'function' ? _streamingSessionId() : ''), SESSION_LOCAL_CACHE_KEEP,
        _serverKnownLocalCacheSids, _serverMsgGapSids);
      if (evict.length) console.log('[Storage] LRU 清理本机会话缓存(' + reason + '):', evict.length, '个键');
      return evict.length;
    }
    window.pruneLocalSessionCaches = pruneLocalSessionCaches;
    window._localCacheEvictKeys = _localCacheEvictKeys;
    window._pruneLocalSessionCachesCore = _pruneLocalSessionCachesCore;

    // 单个画布的删除内核（单删与多选批量共用同一条路径，清理口径不分叉）：
    // 只清资料不动名单，返回 { ok, offline } —— 名单移除与 UI 刷新交给调用方，
    // 批量删除才能把 saveSessions() 收成一次（逐条调用是 O(n²) 次 upsert 请求）。
    async function _purgeSessionData(id) {
      // 先删服务端、成功后再动本地（09-23 教训：旧顺序先删本地名单再调服务端，
      // 服务端失败时画布已从列表消失、无法重试，15 秒同步还会把会话并集推回服务端）
      const serverOk = await _deleteOnServer('/api/sessions/' + id);
      if (!serverOk && (await _checkServer())) return { ok: false, offline: false };

      // 删除消息与图状态。T342：撤销历史本地键一并回收——它只 startsWith('phymathia_graph_')
      // 才被「清空所有画布」命中，此前两条删除路径口径不一致，history 键（配额最大头）残留。
      // 服务端镜像一字不动（T212「只减重、绝不删条目」；整会话删除由 DELETE /api/sessions
      // 连 kv/<sid>.json 一起清，见 server/session_routes.py _purge_session_files）。
      localStorage.removeItem('phymathia_msgs_' + id);
      localStorage.removeItem('phymathia_graph_' + id);
      localStorage.removeItem('phymathia_graph_history_' + id);
      await _deleteGraphStateOnServer(id);
      await deleteKnowledgeBySession(id);
      await deleteFormulasBySession(id);
      if (typeof window.deleteQuizStatsBySession === 'function') window.deleteQuizStatsBySession(id);
      if (typeof window.deleteQuizBankBySession === 'function') window.deleteQuizBankBySession(id);
      return { ok: true, offline: !serverOk };
    }

    // 名单已移除之后的收尾：Φ 解绑 + 知识/公式面板刷新
    function _afterSessionRemoval(ids) {
      // Φ 会话解耦（2026-09-30）：删画布不动 Φ 对话，只解绑（对话保留、可换绑）
      for (const id of ids) {
        if (typeof window.phiCanvasDeleted === 'function') window.phiCanvasDeleted(id);
      }
      if (typeof invalidateKnowledgeCache === 'function') invalidateKnowledgeCache();
      if (typeof renderKnowledgePanel === 'function') renderKnowledgePanel();
      if (typeof loadFormulas === 'function') loadFormulas();
    }

    // 当前画布被删掉后的落点：最近的画布，没有就新建一个
    function _switchAfterCurrentDeleted() {
      const keys = Object.keys(sessions);
      if (keys.length > 0) {
        // 按更新时间排序，切换到最近的
        keys.sort((a, b) => (sessions[b].updatedAt || 0) - (sessions[a].updatedAt || 0));
        switchToSession(keys[0]);
      } else {
        createNewSession();
      }
    }

    // 删除会话
    async function deleteSession(id, e) {
      if (phyIsReadonly()) { phyReadonlyBlock('删除会话'); return; }
      if (e) e.stopPropagation();
      // T58：生成中静默 return 观感等同按钮失灵——补提示。T279 收窄口径：流式写回
      // 早已按会话寻址（appendMessageToSession / updateMessageInSession 对已删画布
      // 就地丢弃），只有**正在被流写的那张**不能删，删别的画布照常。
      if (isStreaming && _streamingSessionId() === id) {
        if (typeof showToast === 'function') showToast('正在生成回答，稍候再删除画布');
        return;
      }
      // 回收站（2026-10-07）：删除先进站暂存；保留天数为 0（回收站关闭）时文案如实警告
      const trashHint = (typeof _trashRetentionLocal === 'function' && _trashRetentionLocal() === 0)
        ? '回收站已关闭（保留天数为 0），删除后无法恢复！'
        : '删除后进入回收站暂存，保留期内可在侧栏「回收站」一键恢复。';
      if (!confirm('确定删除此画布？\n\n' + trashHint)) return;

      _sessionDeletionBusy = true;
      try {
        const r = await _purgeSessionData(id);
        if (!r.ok) {
          if (typeof showToast === 'function') showToast('服务器删除失败，画布未删除，请稍后重试', TOAST_MS_LONG);
          return;
        }
        if (r.offline && typeof showToast === 'function') {
          showToast('离线中：仅从本机删除，服务器资料可能残留', TOAST_MS_LONG);
        } else {
          // T271：删除已生效，登记表本地即刻补登——卸载信标等不到下一轮同步刷新
          _tombstonedSids.add(id);
        }

        delete sessions[id];
        _emptyBadgeCache.delete(id);
        saveSessions();
        _afterSessionRemoval([id]);
        if (currentSessionId === id) _switchAfterCurrentDeleted();
        renderSessionList();
      } finally {
        _sessionDeletionBusy = false;
      }
    }

    // ====== 画布多选（批量删除）======
    // 状态存在模块级：15 秒定时同步会整份重画列表，选中态必须跨重绘存活（按 sid 存，不存 DOM）
    let _sessionMultiSelect = false;
    const _sessionSelected = new Set();
    let _sessionBulkBusy = false;

    function isSessionMultiSelect() { return _sessionMultiSelect; }
    function getSelectedSessionIds() {
      return Array.from(_sessionSelected).filter(id => !!sessions[id]);
    }

    function toggleSessionMultiSelect() {
      _sessionMultiSelect = !_sessionMultiSelect;
      _sessionSelected.clear();
      if (typeof closeIconPicker === 'function') closeIconPicker();
      renderSessionList();
    }

    function exitSessionMultiSelect() {
      if (!_sessionMultiSelect) return;
      _sessionMultiSelect = false;
      _sessionSelected.clear();
      renderSessionList();
    }

    function toggleSessionSelect(id) {
      if (!_sessionMultiSelect) return;
      if (_sessionSelected.has(id)) _sessionSelected.delete(id);
      else _sessionSelected.add(id);
      renderSessionList();
    }

    function selectAllSessions() {
      if (!_sessionMultiSelect) return;
      _sessionSelected.clear();
      for (const id of Object.keys(sessions)) _sessionSelected.add(id);
      renderSessionList();
    }

    function clearSessionSelection() {
      _sessionSelected.clear();
      renderSessionList();
    }

    // 批量删除选中的画布。逐条走 _purgeSessionData 主路径：
    // 名单与面板刷新各只做一次；失败的画布留在选中态里，可直接重试。
    async function deleteSelectedSessions() {
      // T58：生成中要拦且要说（批量删除期间按钮本就隐藏，_sessionBulkBusy 保持静默）。
      // T279：只拦选中列表里含流目标画布的情况，删别的画布照常。
      if (isStreaming && _sessionSelected.has(_streamingSessionId())) {
        if (typeof showToast === 'function') showToast('选中列表里有正在生成回答的画布，稍候再批量删除画布');
        return;
      }
      if (_sessionBulkBusy) return;
      const ids = getSelectedSessionIds();
      if (ids.length === 0) {
        if (typeof showToast === 'function') showToast('请先勾选要删除的画布', TOAST_MS_LONG);
        return;
      }
      const bulkHint = (typeof _trashRetentionLocal === 'function' && _trashRetentionLocal() === 0)
        ? '回收站已关闭（保留天数为 0），删除后无法恢复！'
        : '它们会先进入回收站暂存，保留期内可在侧栏「回收站」恢复。';
      if (!confirm(`确定删除选中的 ${ids.length} 个画布？\n它们的知识、公式与检测记录会一并移除；${bulkHint}`)) return;

      _sessionBulkBusy = true;
      _sessionDeletionBusy = true; // T271：批量删除期间让位 15 秒同步（同单删口径）
      // 当前画布排最后：删它会触发切换，先把其余删完，落点才不像是被删的那一个
      const ordered = ids.filter(id => id !== currentSessionId).concat(ids.filter(id => id === currentSessionId));
      const removed = [];
      const failed = [];
      let offlineAny = false;
      try {
        for (const id of ordered) {
          const r = await _purgeSessionData(id);
          if (!r.ok) { failed.push(id); continue; }
          if (r.offline) offlineAny = true;
          else _tombstonedSids.add(id); // T271：删除已生效即刻补登，不等下轮同步
          removed.push(id);
          delete sessions[id];
          _sessionSelected.delete(id);
          renderSessionList(); // 逐条出列，大批量时能看到进度而不是干等
        }
      } finally {
        _sessionBulkBusy = false;
        _sessionDeletionBusy = false;
      }

      if (removed.length > 0) {
        saveSessions();
        _afterSessionRemoval(removed);
        if (removed.includes(currentSessionId)) _switchAfterCurrentDeleted();
      }

      if (typeof showToast === 'function') {
        if (failed.length === 0) {
          showToast(offlineAny
            ? `已删除 ${removed.length} 个画布（离线：服务器可能残留）`
            : `已删除 ${removed.length} 个画布`, TOAST_MS_LONG);
        } else {
          showToast(`已删除 ${removed.length} 个，${failed.length} 个失败，可重试`, TOAST_MS_LONG);
        }
      }
      if (failed.length === 0) _sessionMultiSelect = false;
      renderSessionList();
    }

    // 多选态下 Esc 退出（而不是关侧栏）：多选里点错了先按 Esc 补救最自然。
    // 侧栏没开时不劫持这个键——Esc 在别处还有别的含义。
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || !_sessionMultiSelect) return;
      const sidebar = document.getElementById('sidebar');
      if (!sidebar || !sidebar.classList.contains('open')) return;
      exitSessionMultiSelect();
    });

    // 渲染当前画布（2026-09-25 线性主聊天退役：chatMessages 气泡容器已随聊天 UI
    // 移除，线性消息恢复分支 restoreMessage 及其渲染缓存一并删除，本函数只剩画布刷新）
    async function renderCurrentChat() {
      if (typeof window.renderGraphCanvas === 'function') window.renderGraphCanvas();
    }

    // 渲染会话图标
    function getSessionIconHtml(icon) {
      const option = (ICON_OPTIONS || []).find(o => o.id === icon);
      return option ? option.svg : escapeHtml(icon);
    }

    // ====== 侧栏列表：日期分组 + 标题搜索（2026-09-30 改版）======
    // 分档顺序＝渲染顺序，列表里从「今天」往「更早」排。
    const SESSION_BUCKETS = ['今天', '昨天', '近 7 天', '本月', '更早'];

    // 归档口径：按本地日历日切，不按滚动 24 小时（今天 0 点到此刻都算今天）。
    // 无效时间戳（旧数据/服务端导入缺字段）一律落「更早」——绝不能因此抛错打断整份列表。
    function sessionDateBucket(ts) {
      const t = Number(ts);
      if (!Number.isFinite(t) || t <= 0) return '更早';
      const now = new Date();
      const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
      if (t >= todayStart) return '今天';
      if (t >= new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).getTime()) return '昨天';
      if (t >= new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6).getTime()) return '近 7 天';
      if (t >= new Date(now.getFullYear(), now.getMonth(), 1).getTime()) return '本月';
      return '更早';
    }

    let _sessionQuery = '';

    // 搜索命中高亮：先按原文定位命中区间，再**分段**转义——整体 escapeHtml 之后
    // 再切片会因 &amp; 之类多出字符而下标错位。命中片段本身也要转义，防注入。
    function _highlightSessionTitle(raw, q) {
      if (!q) return escapeHtml(raw);
      const i = String(raw).toLowerCase().indexOf(q);
      if (i < 0) return escapeHtml(raw);
      return escapeHtml(raw.slice(0, i))
        + '<mark class="session-hit">' + escapeHtml(raw.slice(i, i + q.length)) + '</mark>'
        + escapeHtml(raw.slice(i + q.length));
    }

    function onSessionSearchInput(value) {
      _sessionQuery = String(value || '').trim().toLowerCase();
      const clearBtn = document.getElementById('sessionSearchClear');
      if (clearBtn) clearBtn.hidden = !_sessionQuery;
      _clearSessionKbCursor();
      renderSessionList();
    }

    function clearSessionSearch() {
      const input = document.getElementById('sessionSearch');
      if (input) input.value = '';
      onSessionSearchInput('');
      if (input) input.focus();
    }

    // 键盘补全：输入框 ↑↓ 走结果行，Enter 切换，Esc 先清搜索（Esc 退多选的老监听不动，
    // 这里 stopPropagation 避免两件事一起触发）。
    function onSessionSearchKey(e) {
      if (e.key === 'Escape') {
        if (!_sessionQuery) return;
        e.stopPropagation();
        clearSessionSearch();
        return;
      }
      if (e.key === 'ArrowDown') { e.preventDefault(); _moveSessionKbCursor(1); return; }
      if (e.key === 'ArrowUp') { e.preventDefault(); _moveSessionKbCursor(-1); return; }
      if (e.key === 'Enter') {
        const cur = document.querySelector('#sessionList .session-item.kb-cursor');
        if (cur) { e.preventDefault(); cur.click(); }
      }
    }

    function _sessionKbItems() {
      return Array.prototype.slice.call(document.querySelectorAll('#sessionList .session-item'));
    }
    function _clearSessionKbCursor() {
      for (const el of _sessionKbItems()) el.classList.remove('kb-cursor');
    }
    function _moveSessionKbCursor(delta) {
      const items = _sessionKbItems();
      if (items.length === 0) return;
      let idx = -1;
      for (let i = 0; i < items.length; i++) {
        if (items[i].classList.contains('kb-cursor')) { idx = i; break; }
      }
      const next = Math.max(0, Math.min(items.length - 1, idx < 0 ? (delta > 0 ? 0 : items.length - 1) : idx + delta));
      for (let i = 0; i < items.length; i++) items[i].classList.toggle('kb-cursor', i === next);
      if (items[next].scrollIntoView) items[next].scrollIntoView({ block: 'nearest' });
    }

    // 多选钮的两态图标（线性描边，与全站图标同一套画法，不写字）
    const MS_ICON_OFF = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 8V6a2 2 0 0 1 2-2h2"></path><path d="M16 4h2a2 2 0 0 1 2 2v2"></path><path d="M20 16v2a2 2 0 0 1-2 2h-2"></path><path d="M8 20H6a2 2 0 0 1-2-2v-2"></path><path d="M9 12h6"></path></svg>';
    const MS_ICON_ON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"></path></svg>';

    // 重命名进行中标志：置位期间推迟 renderSessionList，
    // 防止 15s 定时同步重建侧栏 DOM 把正在输入的重命名框销毁（输入被打断）
    let _sessionRenameActive = false;

    // 渲染会话列表
    // ====== 暂定画布摘帽与空画布判定（2026-10-13 空会话治理）======
    // 暂定（provisional）画布：新建时打标、没内容不上服务端；首个真实内容落地即
    // 摘帽，恢复正常双写同步。
    function _markSessionContented(sid) {
      const s = sessions[sid];
      if (!s || !s.provisional) return;
      delete s.provisional;
      safeLocalStorageSet(STORAGE_KEY_SESSIONS, JSON.stringify(sessions));
      _saveSessionToServer(sid, s);
    }

    // 服务端图状态内容量（15 秒同步批拉，T305 补「未加载」口径）：图状态按需
    // 加载（只切进画布拉一次 graph:<sid>），没在本机加载过的画布本地没有图状态
    // 键——单看本地会把「有内容但未加载」的画布误判为空（实踩：别的设备/账号画
    // 的画布被打空徽标）。表值＝{custom,connections,nodes} 计数；缺条目＝未知。
    const _serverGraphStats = new Map();
    function _serverHasGraphContent(sid) {
      const st = _serverGraphStats.get(sid);
      if (!st) return null;
      return (st.custom || 0) > 0 || (st.connections || 0) > 0 || (st.nodes || 0) > 0;
    }

    // 空判定三层口径（服务端口径优先，本地其次，两边都不知道就不判空）：
    // ①有消息→不空（消息链路每轮同步，本地键可信）；
    // ②服务端图内容量说有内容→不空（不管本机有没有加载过）；
    // ③本机说了算的两类：当前画布（内存态）与本地有 graph_ 键的画布（曾加载过/写过）——
    //    这两类真的没内容才判空。本地图键不在、服务端也没同步过＝未知，不打徽标。
    // 按会话缓存，写入点＋同步口径变化逐 key 失效，别在渲染热路径反复 parse 大对象。
    const _emptyBadgeCache = new Map();
    function _sessionIsEmpty(sid) {
      if (_emptyBadgeCache.has(sid)) return _emptyBadgeCache.get(sid);
      let empty = false;
      try {
        let msgCount = 0;
        if (sid === currentSessionId) {
          msgCount = (chatHistory || []).length;
        } else {
          const raw = localStorage.getItem('phymathia_msgs_' + sid);
          if (raw) { try { msgCount = (JSON.parse(raw) || []).length; } catch (e) {} }
        }
        if (msgCount > 0) { _emptyBadgeCache.set(sid, false); return false; }
        if (_serverHasGraphContent(sid) === true) { _emptyBadgeCache.set(sid, false); return false; }
        let g = null;
        if (sid === currentSessionId) {
          g = getGraphState(sid);
        } else {
          const raw = localStorage.getItem('phymathia_graph_' + sid);
          if (raw) { try { g = JSON.parse(raw); } catch (e) { g = {}; } }
        }
        const hasLocalGraphKey = sid === currentSessionId || !!localStorage.getItem('phymathia_graph_' + sid);
        const hasGraph = !!(g && ((Array.isArray(g.customNodes) && g.customNodes.length)
          || (Array.isArray(g.connections) && g.connections.length)
          || (Array.isArray(g.nodes) && g.nodes.length)));
        if (!hasGraph && (hasLocalGraphKey || _serverHasGraphContent(sid) === false)) {
          empty = true;
        }
      } catch (e) { empty = false; }
      _emptyBadgeCache.set(sid, empty);
      return empty;
    }

    // 同步口径是否变了某张画布的空/非空结论（服务端图内容量每轮批拉；别的设备
    // 只写图不写消息时 sessions.json 不 bump，靠这个脏标记驱动列表重画）
    let _badgeDirty = false;
    async function _fetchServerGraphStats(sessionIds) {
      if (!sessionIds || sessionIds.length === 0) return {};
      try {
        const resp = await fetch('/api/sessions/graph-stats', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ session_ids: sessionIds }),
          cache: 'no-cache',
          // 超时兜底（T237 同款口径）：批量拉取挂死不该拖垮整轮同步
          signal: AbortSignal.timeout(10000)
        });
        if (resp.ok) {
          const data = await resp.json();
          return (data && data.stats) || {};
        }
      } catch (e) { /* 静默：拿不到服务端口径时退回纯本地判定 */ }
      return {};
    }

    // 空画布标记：虚线空方框（图形语义＝空画布，不用文字），整行淡化交给 CSS
    const SESSION_EMPTY_MARK = '<span class="session-empty-mark" title="空画布：暂无消息与节点">'
      + '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-dasharray="3.5 3.5" stroke-linecap="round"><rect x="4.5" y="4.5" width="15" height="15" rx="3.5"/></svg></span>';

    // ====== 侧栏动作总线（backlog 516，2026-11-21）======
    // 备份导入的 session id 此前直插 onclick JS 串上下文（恶意 sid 点一下就执行任意 JS，
    // escapeHtml 救不了 JS 串上下文）——画布列表与图标选择面板统一改 data-act + data-sid
    // （id 经 escapeHtml 进属性）+ 容器级委托；导入侧另有字符白名单（ui-backup.js）作纵深。
    // startRenameSession/deleteSession/toggleIconPicker/selectSessionIcon/pageIconPicker
    // 内部本来就 stopPropagation，委托后语义不变；未登记的动作放行给既有逻辑。
    const _SESSION_ACT_TABLE = {
      'sess-switch': function (el) { switchToSession(el.dataset.sid); closeSidebar(); },
      'sess-toggle': function (el) { toggleSessionSelect(el.dataset.sid); },
      'sess-icon': function (el, e) { toggleIconPicker(e, el.dataset.sid); },
      'sess-rename': function (el, e) { startRenameSession(e, el.dataset.sid); },
      'sess-del': function (el, e) { deleteSession(el.dataset.sid, e); },
      'icon-pick': function (el, e) { selectSessionIcon(e, el.dataset.sid, el.dataset.icon || ''); },
      'icon-page': function (el, e) { pageIconPicker(Number(el.dataset.pageDelta), e); },
    };

    function _sessionActHandler(e) {
      const t = e.target;
      if (!t || typeof t.closest !== 'function') return;
      const el = t.closest('[data-act]');
      if (!el) return;
      const fn = _SESSION_ACT_TABLE[el.dataset.act];
      if (!fn) return;
      fn(el, e);
    }

    function _bindSessionActBus(container) {
      if (!container || container.__sessionActBusBound) return;
      // 沙箱 loose 代理没有 addEventListener（README createElement 例外同款）：只挡测试沙箱
      if (typeof container.addEventListener !== 'function') return;
      container.__sessionActBusBound = true;
      container.addEventListener('click', _sessionActHandler);
    }

    function renderSessionList() {
      const list = document.getElementById('sessionList');
      if (list) _bindSessionActBus(list); // 516：画布列表动作委托（list 元素持久，幂等）
      if (!list) return;
      if (_sessionRenameActive) {
        // 自愈兜底：输入框已不在 DOM 却仍处于改名态（异常路径未触发 blur），解除冻结
        if (!document.querySelector('.session-rename-input')) _sessionRenameActive = false;
        else return; // 改名进行中：推迟重绘，结束后由 doSave/取消 统一刷新
      }
      // 已被别处删掉的画布（清空全部/服务端同步并集变化）不留悬空勾选
      for (const id of Array.from(_sessionSelected)) {
        if (!sessions[id]) _sessionSelected.delete(id);
      }
      const keys = Object.keys(sessions);
      keys.sort((a, b) => (sessions[b].updatedAt || 0) - (sessions[a].updatedAt || 0));

      // 搜索：只按标题过滤（内容在浏览器本地存储里，几十个画布全文扫会卡）
      const q = _sessionQuery;
      const shown = q ? keys.filter(id => String(sessions[id].title || '').toLowerCase().includes(q)) : keys;

      const bulkBar = document.getElementById('sessionBulkBar');
      if (bulkBar) {
        bulkBar.hidden = !_sessionMultiSelect;
        const countEl = document.getElementById('sessionBulkCount');
        if (countEl) countEl.textContent = `已选 ${_sessionSelected.size} / ${shown.length}`;
        const delBtn = document.getElementById('sessionBulkDeleteBtn');
        if (delBtn) {
          delBtn.disabled = _sessionSelected.size === 0 || _sessionBulkBusy;
          delBtn.textContent = _sessionBulkBusy ? '正在删除…' : '删除选中';
        }
      }
      const msBtn = document.getElementById('sessionMultiSelectBtn');
      if (msBtn) {
        msBtn.classList.toggle('on', _sessionMultiSelect);
        msBtn.title = _sessionMultiSelect ? '完成选择' : '多选画布';
        msBtn.innerHTML = _sessionMultiSelect ? MS_ICON_ON : MS_ICON_OFF;
      }

      if (keys.length === 0) {
        list.innerHTML = '<div class="session-empty">暂无画布</div>';
        return;
      }
      if (shown.length === 0) {
        list.innerHTML = `<div class="session-empty">没有匹配「${escapeHtml(q)}」的画布`
          + '<button class="session-empty-clear" onclick="clearSessionSearch()">清空搜索</button></div>';
        return;
      }

      const multi = _sessionMultiSelect;
      const renderItem = (id) => {
        const s = sessions[id];
        const isActive = id === currentSessionId;
        const time = formatRelativeTime(s.updatedAt || s.createdAt);
        const icon = getSessionIconHtml(s.icon || 'wave');
        const title = q ? _highlightSessionTitle(s.title, q) : escapeHtml(s.title);
        const empty = _sessionIsEmpty(id);
        if (multi) {
          // 多选态：整行点击＝切换勾选，行内单画布按钮（改名/删除/换图标）全部收掉，
          // 免得批量操作时误触单条路径
          const picked = _sessionSelected.has(id);
          return `
          <div class="session-item multi-select-item ${picked ? 'picked' : ''} ${isActive ? 'current' : ''}${empty ? ' is-empty' : ''}" data-act="sess-toggle" data-sid="${escapeHtml(id)}" title="${picked ? '取消选择' : '选择此画布'}">
            <span class="session-check">${picked ? UI_ICON_SVG.check : ''}</span>
            <span class="session-icon session-icon-static">${icon}</span>
            <div class="session-info">
              <div class="session-title">${title}${empty ? SESSION_EMPTY_MARK : ''}</div>
              <div class="session-time">${time}</div>
            </div>
          </div>`;
        }
        return `
          <div class="session-item ${isActive ? 'active' : ''}${empty ? ' is-empty' : ''}" data-act="sess-switch" data-sid="${escapeHtml(id)}">
            <span class="session-icon" data-act="sess-icon" data-sid="${escapeHtml(id)}" title="切换图标">${icon}</span>
            <div class="session-info">
              <div class="session-title">${title}${empty ? SESSION_EMPTY_MARK : ''}</div>
              <div class="session-time">${time}</div>
            </div>
            <button class="session-rename-btn" data-act="sess-rename" data-sid="${escapeHtml(id)}" title="重命名">${UI_ICON_SVG.pencil}</button>
            <button class="session-delete" data-act="sess-del" data-sid="${escapeHtml(id)}" title="删除">${UI_ICON_SVG.trash}</button>
          </div>`;
      };

      // 按日期分档渲染：档内保持 updatedAt 降序（上面已排好），档间按 SESSION_BUCKETS 顺序
      const groups = new Map();
      for (const id of shown) {
        const bucket = sessionDateBucket(sessions[id].updatedAt || sessions[id].createdAt);
        if (!groups.has(bucket)) groups.set(bucket, []);
        groups.get(bucket).push(id);
      }
      list.innerHTML = SESSION_BUCKETS.filter(b => groups.has(b)).map(bucket => `
        <div class="session-group">
          <div class="session-group-head"><span class="session-group-title">${bucket}</span><span class="session-group-count">${groups.get(bucket).length}</span></div>
          ${groups.get(bucket).map(renderItem).join('')}
        </div>`).join('');
    }

    // ====== 对话重命名 ======
    function startRenameSession(event, sessionId) {
      event.stopPropagation();
      // 从按钮向上找到 session-item，再找到 session-title。
      // 516 动作总线改成容器委托后，event.currentTarget 指向 #sessionList 容器而非按钮，
      // 从容器往上 closest('.session-item') 必空——必须用 event.target（真正点中的
      // svg/path/button）向上找。冻结标志放到定位成功之后，免得定位失败还把列表刷新冻住。
      const itemEl = event.target.closest('.session-item');
      const titleEl = itemEl?.querySelector('.session-title');
      if (!titleEl) return;
      _sessionRenameActive = true;
      const currentTitle = sessions[sessionId]?.title || '';
      const input = document.createElement('input');
      input.type = 'text';
      input.value = currentTitle;
      input.className = 'session-rename-input';
      input.onclick = (e) => e.stopPropagation();
      titleEl.innerHTML = '';
      titleEl.appendChild(input);
      input.focus();
      input.select();

      let saved = false;
      let cancelled = false;
      const finishRename = () => { _sessionRenameActive = false; };
      const doSave = () => {
        if (saved || cancelled) return;
        saved = true;
        finishRename();
        const newTitle = input.value.trim() || currentTitle;
        if (sessions[sessionId]) {
          sessions[sessionId].title = newTitle;
          _saveSessionMeta(sessionId);
          // 同步到服务端（超时兜底 T237：重命名是一次性 fire-and-forget，挂死的
          // PUT 不会有第二次机会补发）。暂定画布跳过——PUT 对陌生 id 会建条目，
          // 等于绕开暂定闸门把空画布推上服务端名单
          if (!sessions[sessionId].provisional) fetch(`/api/sessions/${sessionId}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ title: newTitle }),
            signal: AbortSignal.timeout(10000),
          }).catch(() => {});
        }
        renderSessionList();
      };

      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); doSave(); }
        if (e.key === 'Escape') {
          e.preventDefault();
          cancelled = true;
          finishRename();
          renderSessionList();
        }
      });
      input.addEventListener('blur', doSave);
    }

    // ====== 对话图标切换 ======

    let activeIconPicker = null;

    function toggleIconPicker(event, sessionId) {
      event.stopPropagation();
      // 关闭已有面板
      closeIconPicker();
      // 516 动作总线委托后 currentTarget 是 #sessionList 容器，面板定位要用真正
      // 点中的图标元素（svg/path 向上 closest 到 sess-icon 那个 span）。
      const iconEl = event.target.closest('[data-act="sess-icon"]') || event.target;
      const panel = document.createElement('div');
      panel.className = 'icon-picker-panel aurora-glass aurora-glass--dialog';
      // 挂载到 body，避免被 sidebar overflow 裁剪
      document.body.appendChild(panel);
      activeIconPicker = { panel, sessionId, iconEl, page: 0, icons: ICON_OPTIONS };
      panel.addEventListener('click', _sessionActHandler); // 516：面板动作委托（panel 每次新建，无需幂等 guard）
      renderIconPickerPage();

      // 点击外部关闭
      setTimeout(() => document.addEventListener('click', closeIconPicker), 0);
    }

    function positionIconPicker(panel, iconEl) {
      const rect = iconEl.getBoundingClientRect();
      panel.style.position = 'fixed';
      panel.style.zIndex = 'var(--z-toast-top)';
      // 先设 top 再算 left，确保 offsetWidth 正确
      panel.style.top = rect.bottom + 4 + 'px';
      let left = rect.left + rect.width / 2 - panel.offsetWidth / 2;
      // 边界检查：确保面板不超出屏幕左侧和右侧
      if (left < 8) left = 8;
      if (left + panel.offsetWidth > window.innerWidth - 8) left = window.innerWidth - panel.offsetWidth - 8;
      // 下溢检查：如果面板超出屏幕底部，改为在图标上方显示
      if (rect.bottom + 4 + panel.offsetHeight > window.innerHeight - 8) {
        panel.style.top = rect.top - panel.offsetHeight - 4 + 'px';
      }
      panel.style.left = left + 'px';
    }

    function renderIconPickerPage(reposition = true) {
      if (!activeIconPicker) return;
      const { panel, sessionId, icons, page } = activeIconPicker;
      const totalPages = Math.max(1, Math.ceil(icons.length / ICON_PAGE_SIZE));
      const start = page * ICON_PAGE_SIZE;
      const pageIcons = icons.slice(start, start + ICON_PAGE_SIZE);
      const grid = pageIcons.map(ic => {
        const escapedId = escapeHtml(ic.id);
        const escapedLabel = escapeHtml(ic.label);
        const content = ic.svg || escapeHtml(ic.id);
        return `<span class="icon-picker-item" data-act="icon-pick" data-sid="${escapeHtml(sessionId)}" data-icon="${escapedId}" title="${escapedLabel}">${content}</span>`;
      }).join('');
      const nav = `
        <button class="icon-picker-nav" data-act="icon-page" data-page-delta="-1" ${page === 0 ? 'disabled' : ''}>‹</button>
        <span class="icon-picker-page">${page + 1}/${totalPages}</span>
        <button class="icon-picker-nav" data-act="icon-page" data-page-delta="1" ${page >= totalPages - 1 ? 'disabled' : ''}>›</button>
      `;
      panel.innerHTML = `
        <div class="icon-picker-grid">${grid}</div>
        <div class="icon-picker-footer">${nav}<span class="icon-picker-item icon-picker-reset" data-act="icon-pick" data-sid="${escapeHtml(sessionId)}" data-icon="" title="恢复默认">${UI_ICON_SVG.reset}</span></div>
      `;
      if (reposition) positionIconPicker(panel, activeIconPicker.iconEl);
    }

    function pageIconPicker(delta, event) {
      event.stopPropagation();
      if (!activeIconPicker) return;
      const totalPages = Math.max(1, Math.ceil(activeIconPicker.icons.length / ICON_PAGE_SIZE));
      activeIconPicker.page = Math.min(totalPages - 1, Math.max(0, activeIconPicker.page + delta));
      renderIconPickerPage(false);
    }

    function closeIconPicker() {
      if (activeIconPicker) {
        activeIconPicker.panel.remove();
        document.removeEventListener('click', closeIconPicker);
        activeIconPicker = null;
      }
    }

    function selectSessionIcon(event, sessionId, icon) {
      event.stopPropagation();
      if (sessions[sessionId]) {
        sessions[sessionId].icon = icon || undefined;
        _saveSessionMeta(sessionId);
        // 同步到服务端（超时兜底 T237：图标切换同上，fire-and-forget 无重试）
        fetch(`/api/sessions/${sessionId}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ icon: icon || '' }),
          signal: AbortSignal.timeout(10000),
        }).catch(() => {});
      }
      closeIconPicker();
      renderSessionList();
    }

    // ====== 侧边栏开关 ======
    function toggleSidebar() {
      const sidebar = document.getElementById('sidebar');
      const overlay = document.getElementById('sidebarOverlay');
      const isOpen = sidebar.classList.contains('open');
      if (isOpen) {
        closeSidebar();
      } else {
        renderSessionList();
        sidebar.classList.add('open');
        overlay.classList.add('show');
      }
    }
    function closeSidebar() {
      document.getElementById('sidebar').classList.remove('open');
      document.getElementById('sidebarOverlay').classList.remove('show');
      // 收起时清掉搜索词：下次开侧栏要看到全部画布，否则只剩上次的命中结果，
      // 用户会以为别的画布丢了
      if (_sessionQuery) {
        const input = document.getElementById('sessionSearch');
        if (input) input.value = '';
        onSessionSearchInput('');
      }
    }

    // ====== 初始化会话 ======
    let SESSION_ID = '';

    // 初始化入口 —— 由 ui.js 的 load 事件调用（确保所有模块已加载）
    async function initApp() {
      setInterval(() => {
        if (document.querySelector('.session-item')) renderSessionList();
      }, 60000);

      // T271：跨标签页名单同步——别的标签页删/建/改画布写 localStorage 时，本页
      // 内存副本立刻跟着刷。此前只靠 15 秒同步且仅在「有数据变化」时重载：旧副本
      // 会一直留在侧栏，关页时还会被卸载信标回写（复活通道之一）。storage 事件
      // 只在其他标签页触发、本页自身写入不响，不会成环。
      window.addEventListener('storage', (e) => {
        if (e.key !== null && e.key !== STORAGE_KEY_SESSIONS) return;
        loadSessions();
        renderSessionList();
        if (currentSessionId && !sessions[currentSessionId] && !isStreaming) {
          _switchAfterCurrentDeleted();
        }
      });

      loadSessions();
      const hasLocalData = Object.keys(sessions).length > 0 || !!getCurrentSessionId();

      if (!hasLocalData) {
        // 首次访问：本地没有任何画布，先等一次服务端同步，避免创建重复会话
        await _syncFromServer();
        loadSessions();
        await initSessionState();
      } else {
        // 本地已有数据：先立即渲染本地会话（首屏不阻塞），再后台同步服务端
        await initSessionState();
        _syncFromServer().then((synced) => {
          if (!synced && !_badgeDirty) return;
          _badgeDirty = false;
          loadSessions();
          renderSessionList();
        }).catch(() => {});
      }
    }

    // 暴露给其他模块（如知识面板打开时即时拉取最新数据）
    window.syncFromServer = async () => {
      const ok = await _syncFromServer();
      loadSessions();
      return ok;
    };
    window.updateChatHistoryMessage = (timestamp, updater) => {
      const idx = chatHistory.findIndex(item => String(item.timestamp) === String(timestamp));
      if (idx < 0) return false;
      const next = updater(chatHistory[idx]);
      if (next !== undefined) chatHistory[idx] = next;
      return true;
    };
    // 暴露给知识面板（公式定位会话）：切换会话 + 查询会话信息
    window.switchToSession = switchToSession;
    window.getSessionById = (id) => sessions[id] || null;
    window.getAllSessions = () => Object.keys(sessions).map(id => ({ ...sessions[id], id }));
    // Φ 面板删除画布也走这里（主路径自带 confirm 与「先服务端后本地」顺序）
    window.deleteSession = deleteSession;
    // Φ 面板一键清空也走这里（主路径自带「不可撤销」confirm 与全量清理）
    window.clearAllSessions = clearAllSessions;
    window.getSessionMessages = (sessionId) => loadSessionMessages(sessionId);
    window.getSessionIdVariants = (sessionId) => {
      const ids = new Set([sessionId]);
      for (const [localId, item] of Object.entries(sessions)) {
        if (!item) continue;
        if (localId === sessionId || item.sessionId === sessionId) {
          ids.add(localId);
          if (item.sessionId) ids.add(item.sessionId);
        }
      }
      const direct = sessions[sessionId];
      if (direct && direct.sessionId) ids.add(direct.sessionId);
      return Array.from(ids);
    };

    async function initSessionState() {
      const savedCurrent = getCurrentSessionId();
      const sessionKeys = Object.keys(sessions);
      console.log('[Init] savedCurrent:', savedCurrent, 'sessions count:', sessionKeys.length);

      if (savedCurrent && sessions[savedCurrent]) {
        currentSessionId = savedCurrent;
        SESSION_ID = sessions[savedCurrent].sessionId;
        chatHistory = loadSessionMessages(savedCurrent);
        // T78：启动即以本地指针回写服务端（fire-and-forget，不阻塞首屏）——新建画布后
        // 立刻刷新时创建链上的指针写入可能未落地，这一笔把服务端拉回本标签页的真实活动。
        _saveCurrentSessionToServer(savedCurrent);
        console.log('[Init] Restored session', savedCurrent, 'messages:', chatHistory.length);
      } else if (sessionKeys.length > 0) {
        // savedCurrent 丢失但 sessions 存在，切换到最新的
        sessionKeys.sort((a, b) => (sessions[b].updatedAt || 0) - (sessions[a].updatedAt || 0));
        const latestId = sessionKeys[0];
        currentSessionId = latestId;
        SESSION_ID = sessions[latestId].sessionId;
        chatHistory = loadSessionMessages(latestId);
        setCurrentSessionId(latestId);
        console.log('[Init] Recovered to latest session', latestId, 'messages:', chatHistory.length);
      } else {
        // 首次使用或数据丢失，创建新会话
        console.log('[Init] No sessions found, creating new');
        const id = 'sess_' + crypto.randomUUID().replace(/-/g, '');
        SESSION_ID = 'phymathia_' + crypto.randomUUID().replace(/-/g, '');
        sessions[id] = {
          id: id,
          title: '新画布',
          sessionId: SESSION_ID,
          createdAt: Date.now(),
          updatedAt: Date.now(),
          // 同 createNewSession：兜底建的画布没内容不上服务端（此分支下次启动走
          // 「恢复最新」复用它，不会反复新建）
          provisional: true
        };
        saveSessions();
        setCurrentSessionId(id);
        chatHistory = [];
      }

      await _loadGraphStateFromServer(currentSessionId);

      // 渲染
      renderCurrentChat();
      renderSessionList();
      updateDataStats();
      // T348：启动清理点（服务端可达时才生效；首次启动的清理在 _syncFromServer 尾部）
      pruneLocalSessionCaches('startup');
      // 2026-10-24 退出结算：上次正常退出＋指纹对得上才清（F5/强杀/多标签不动）。
      // 放在图渲染之后：结算可能要先把「停在历史版本」的视图拉回最新再清。
      if (typeof window.settleGraphHistoryOnOpen === 'function') {
        Promise.resolve(window.settleGraphHistoryOnOpen()).catch(() => {});
      }
      // 2026-11-18 退出后批量结算：清掉其余画布从没被单画布结算到的历史存量（
      // 本地键＋服务端镜像一起删，防复活）。与单画布结算并行、fire-and-forget。
      if (typeof window.settleGraphHistoryBatchOnOpen === 'function') {
        Promise.resolve(window.settleGraphHistoryBatchOnOpen()).catch(() => {});
      }
    }


    async function saveCurrentSession() {
      if (currentSessionId && sessions[currentSessionId]) {
        await saveSessionMessages(currentSessionId, chatHistory);
        sessions[currentSessionId].updatedAt = Date.now();
        _maybeAutoTitleSession(currentSessionId);
        saveSessions();
      }
    }

    // ====== 会话切换渲染缓存与线性消息恢复 restoreMessage 已随线性主聊天退役
    // （2026-09-25）：chatMessages 容器不存在后 restoreMessage 真机不可达，
    // 其 LRU 缓存（_msgHtmlCache*）仅服务该死分支，一并删除。恢复方式见
    // docs/dev/linear-chat-retired.md。

    async function clearChat() {
      // T58：生成中清空会静默丢掉在途结果，拦下并告知。T279：只拦清**流正在写的
      // 这张**（用户切到别的画布时，清那边与在途回答互不相干）。
      if (isStreaming && _streamingSessionId() === currentSessionId) {
        if (typeof showToast === 'function') showToast('正在生成回答，稍候再清空当前画布');
        return;
      }
      // 确认文案与清空全部同口径：回收站开着说可恢复，关着（保留 0 天）如实警告
      const clearHint = (typeof _trashRetentionLocal === 'function' && _trashRetentionLocal() === 0)
        ? '回收站已关闭（保留天数为 0），清空后不可恢复！'
        : '本画布的消息会先进入回收站暂存（超过保留天数自动清除），可在侧栏「回收站」恢复。';
      if (!confirm('确定清空当前画布吗？\n\n' + clearHint)) return;
      chatHistory = [];
      if (typeof window.resetSocraticBranch === 'function') window.resetSocraticBranch();
      // 清除 localStorage
      localStorage.removeItem('phymathia_msgs_' + currentSessionId);
      localStorage.removeItem('phymathia_graph_' + currentSessionId);
      _emptyBadgeCache.delete(currentSessionId);
      // T203：服务端副本已 DELETE，旧推送签名作废——此后重建的内容必须照常推送
      _lastPushedMsgsSig.delete(currentSessionId);
      // 服务端清空先行（T182）：回收站捕获点在 DELETE /messages 内，必须早于
      // 探索网快照/quiz 的前端清理，否则捕到的已是残骸（同删除画布的顺序纪律）
      try {
        // 超时兜底（T194）：清空链首环挂死，后面快照/知识/公式/quiz 清理全部静默不执行
        await fetch(`/api/sessions/${currentSessionId}/messages`, { method: 'DELETE', signal: AbortSignal.timeout(10000) });
      } catch(e) { console.warn('[Clear] Failed to delete messages from server:', e); }
      await _deleteGraphStateOnServer(currentSessionId);
      // T349：撤销历史同口径回收（内存栈＋本地键＋服务端镜像）——清空后 Ctrl+Z／
      // 修改历史面板不得再达清空前快照；镜像不删的话刷新后会被「存档更长才采纳」接回来
      if (typeof window.discardGraphHistoryForSession === 'function') {
        await window.discardGraphHistoryForSession(currentSessionId);
      }
      await deleteKnowledgeBySession(currentSessionId);
      await deleteFormulasBySession(currentSessionId);
      if (typeof window.deleteQuizStatsBySession === 'function') window.deleteQuizStatsBySession(currentSessionId);
      if (typeof window.deleteQuizBankBySession === 'function') window.deleteQuizBankBySession(currentSessionId);
      if (typeof invalidateKnowledgeCache === 'function') invalidateKnowledgeCache();
      if (typeof renderKnowledgePanel === 'function') renderKnowledgePanel();
      if (typeof loadFormulas === 'function') loadFormulas();
      if (sessions[currentSessionId]) {
        sessions[currentSessionId].title = '新对话';
        sessions[currentSessionId].updatedAt = Date.now();
        saveSessions();
      }
      renderCurrentChat();
    }

    async function clearAllSessions() {
      if (phyIsReadonly()) { phyReadonlyBlock('清空会话'); return; }
      // T58：同 clearChat——生成中清空全部必须可见地拦住
      if (isStreaming) {
        if (typeof showToast === 'function') showToast('正在生成回答，稍候再清空所有画布');
        return;
      }
      const clearAllHint = (typeof _trashRetentionLocal === 'function' && _trashRetentionLocal() === 0)
        ? '回收站已关闭（保留天数为 0），此操作不可撤销！'
        : '所有画布会先进入回收站暂存（超过保留天数自动清除），可在侧栏「回收站」恢复。';
      if (!confirm('确定清空所有画布吗？\n\n' + clearAllHint)) return;

      // 1. 批量删除服务端所有会话、消息和知识条目（T271：删除期间让位 15 秒同步）
      _sessionDeletionBusy = true;
      try {
        if (await _deleteOnServer('/api/sessions')) {
          // T271：清空已生效，全部在册——卸载信标/上传分支即刻全跳
          for (const sid of Object.keys(sessions)) _tombstonedSids.add(sid);
        }
      } finally {
        _sessionDeletionBusy = false;
      }

      // 2. 清空内存
      sessions = {};
      if (typeof window.resetSocraticBranch === 'function') window.resetSocraticBranch();
      chatHistory = [];

      // 3. 清空 localStorage 中所有 phymathia 相关数据
      // 键清单与 memory.js memoryConfirmClear 对齐：题库 phymathia_quiz_bank 与
      // 检测素材源偏好 phymathia_quiz_source 此前漏清，清空后仍残留在全局题库
      // 注意：Φ 会话键（phi_sessions / current_phi_session / harness_history_phi_*）
      // 刻意不在清单里——清画布不动 Φ 对话（2026-09-30 解耦），只解绑
      const keys = lsKeys().filter(k =>
        k.startsWith('phymathia_session_') ||
        k.startsWith('phymathia_msgs_') ||
        k.startsWith('phymathia_graph_') ||
        k === STORAGE_KEY_SESSIONS ||
        k === STORAGE_KEY_CURRENT ||
        k === STORAGE_KEY_KNOWLEDGE ||
        k === 'phymathia_formulas' ||
        k === 'phymathia_quiz_stats' ||
        k === 'phymathia_quiz_bank' ||
        k === 'phymathia_quiz_source'
      );
      keys.forEach(k => localStorage.removeItem(k));
      // 图状态缓存与待落盘写一并清掉，防止防抖定时器把已删除的键写回去
      _graphLocalSavePending = null;
      clearTimeout(_graphLocalSaveTimer);
      _graphLocalSaveTimer = null;
      _invalidateGraphStateCache();
      if (typeof setFormulaCache === 'function') setFormulaCache({});
      if (typeof invalidateKnowledgeCache === 'function') invalidateKnowledgeCache();
      if (typeof window.clearAllQuizStats === 'function') window.clearAllQuizStats();
      // 超时兜底（T195）：fire-and-forget 保持非阻塞，但失败记 warn 不静默
      try { fetch('/api/kv/phymathia_quiz_bank', { method: 'DELETE', signal: AbortSignal.timeout(10000) }).catch(err => console.warn('[ClearAll] quiz bank delete failed:', err)); } catch (e) {}

      // 4. 创建新会话并刷新 UI
      if (typeof window.phiCanvasesCleared === 'function') window.phiCanvasesCleared();
      createNewSession();
      renderSessionList();
    }
