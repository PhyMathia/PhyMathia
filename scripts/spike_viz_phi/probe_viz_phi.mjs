// Φ 可视化助手 · 第 0 期可行性探针（2026-12-12）
//
// 只证风险，不改产品代码、不进主包：
//   A. sandbox="allow-scripts"（opaque origin）的 iframe 里动态加载 classic
//      /vendor/snapdom/snapdom.js，能否把 body（含 2D / WebGL canvas）栅格化成
//      dataURL 并 postMessage 回父页面；顺带验 JPEG q0.82 缩到 ≤1600px。
//   B. 同款 iframe 里加载 /vendor/finder/finder.js（@medv/finder 打成 IIFE），
//      选择器是否唯一、安全 HTML 摘要是否剥掉 script/on* /javascript:/输入值、
//      重渲染后选择器还能不能命中。
//   C. 父页面挂 Painterro（本地 classic 单文件），hiddenTools 能否只留
//      框/箭头/文字/画笔/撤销，saveHandler 能否拿到 JPEG base64。
//
// 跑法：node scripts/spike_viz_phi/probe_viz_phi.mjs
// 隔离：自带临时数据目录第二实例（T415），绝不连 5050。
import { chromium } from 'playwright';
import { resolveChromiumExecutable } from '../lib/chromium.mjs';
import { startIsolatedServer } from '../lib/test_server.mjs';

const PORT = 5087;
const results = [];
let failures = 0;

function check(name, ok, detail = '') {
  results.push({ name, ok, detail });
  if (!ok) failures++;
  const mark = ok ? '✓' : '✗';
  console.log(`${mark} ${name}${detail ? ' — ' + detail : ''}`);
}

async function main() {
  const srv = await startIsolatedServer({ port: PORT, label: 'phymathia-viz-phi-probe' });
  process.on('exit', () => srv.stop());

  const browser = await chromium.launch({
    executablePath: resolveChromiumExecutable(),
    headless: true,
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(String(e && e.message || e)));
  page.on('console', (m) => {
    if (m.type() === 'error') pageErrors.push(m.text());
  });

  try {
    // 同源页面即可：/health 只提供 origin，随后 setContent 换成探针宿主页。
    await page.goto(srv.base + '/health');
    await page.setContent('<!DOCTYPE html><html><head><meta charset="utf-8"><title>viz-phi-probe</title></head><body style="margin:0"></body></html>');
    const base = srv.base;

    // ================= 探针 A =================
    console.log('\n=== 探针 A：sandbox iframe 内 SnapDOM 截图 ===');
    const a = await page.evaluate(async () => {
      const iframeHtml = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
        html,body{margin:0;padding:0;background:#fff}
        #stage{position:relative;width:600px;height:300px;background:#fff;overflow:hidden}
        #c2d,#cgl{position:absolute;top:0;width:200px;height:100px}
        #c2d{left:0}#cgl{left:250px}
        #pw{position:absolute;left:0;top:120px;width:180px}
        #tx{position:absolute;left:0;top:150px;width:180px}
      </style></head><body><div id="stage">
        <canvas id="c2d" width="200" height="100"></canvas>
        <canvas id="cgl" width="200" height="100"></canvas>
        <input id="pw" type="password" value="hunter2">
        <input id="tx" type="text" value="hello-visible">
      </div>
      <script>(function(){
        var post=function(p){try{window.parent.postMessage(Object.assign({type:'pm-viz-phi-probe',probe:'A'},p),'*');}catch(e){}};
        try{
          var g=document.getElementById('c2d').getContext('2d');
          g.fillStyle='#ff0000';g.fillRect(0,0,200,100);
          var gl=document.getElementById('cgl').getContext('webgl',{antialias:false});
          var glOk=!!gl;
          function draw(){if(gl){gl.viewport(0,0,200,100);gl.clearColor(0,1,0,1);gl.clear(gl.COLOR_BUFFER_BIT);}requestAnimationFrame(draw);}
          draw();
          function decodeRaw(raw){
            try{
              raw=String(raw||'');var i=raw.indexOf(',');if(i<0)return raw;
              var head=raw.slice(0,i),body=raw.slice(i+1);
              return /;base64/i.test(head)?atob(body):decodeURIComponent(body);
            }catch(e){return String(raw||'');}
          }
          var s=document.createElement('script');s.src='/vendor/snapdom/snapdom.js';
          s.onload=async function(){
            try{
              var has=!!(window.snapdom&&typeof window.snapdom.toPng==='function');
              // 第一次：不 exclude，观察 core 是否自己遮密码框
              var cap=await window.snapdom(document.getElementById("stage"),{scale:1,dpr:1});
              var raw=decodeRaw(await cap.toRaw());
              var img=await cap.toPng();
              // 第二次：按真实用法 exclude 密码框，画像必须干净
              var cap2=await window.snapdom(document.getElementById("stage"),{scale:1,dpr:1,exclude:['input[type="password"]']});
              var raw2=decodeRaw(await cap2.toRaw());
              var img2=await cap2.toPng();
              // 第三次：按计划原文直接截 body（真实桥最可能的抓取根）
              var capBody=await window.snapdom(document.body,{scale:1,dpr:1,exclude:['input[type="password"]']});
              var bodyImg=await capBody.toPng();
              var cv=document.createElement('canvas');
              var sc=Math.min(1,1600/img2.width);
              cv.width=Math.max(1,Math.round(img2.width*sc));
              cv.height=Math.max(1,Math.round(img2.height*sc));
              cv.getContext('2d').drawImage(img2,0,0,cv.width,cv.height);
              var jpeg=cv.toDataURL('image/jpeg',0.82);
              post({ok:true,has:has,glOk:glOk,
                w:img.width,h:img.height,png:img.src,pngHead:String(img.src).slice(0,30),
                bodyPng:bodyImg.src,bodyW:bodyImg.width,bodyH:bodyImg.height,
                rawHasPw:raw.indexOf('hunter2')>=0,rawLen:raw.length,
                raw2HasPw:raw2.indexOf('hunter2')>=0,
                jpegHead:jpeg.slice(0,30),jpegLen:jpeg.length,jpegW:cv.width,jpegH:cv.height});
            }catch(e){post({ok:false,error:String(e&&(e.stack||e.message)||e)});}
          };
          s.onerror=function(){post({ok:false,error:'snapdom script load error'});};
          document.head.appendChild(s);
        }catch(e){post({ok:false,error:String(e&&(e.stack||e.message)||e)});}
      })();<\/script></body></html>`;

      return await new Promise((resolve) => {
        const timer = setTimeout(() => resolve({ ok: false, error: 'probe A timeout (20s)' }), 20000);
        function onMsg(ev) {
          const d = ev.data;
          if (!d || d.type !== 'pm-viz-phi-probe' || d.probe !== 'A') return;
          window.removeEventListener('message', onMsg);
          clearTimeout(timer);
          (async () => {
            if (!d.ok || !d.png) return resolve(d);
            try {
              const img = new Image();
              img.src = d.png;
              await img.decode();
              const cv = document.createElement('canvas');
              cv.width = img.width; cv.height = img.height;
              const g = cv.getContext('2d');
              g.drawImage(img, 0, 0);
              const at = (x, y) => Array.from(g.getImageData(x, y, 1, 1).data);
              let bp2d = null, bpgl = null;
              if (d.bodyPng) {
                const bi = new Image(); bi.src = d.bodyPng; await bi.decode();
                const bc = document.createElement('canvas'); bc.width = bi.width; bc.height = bi.height;
                const bg = bc.getContext('2d'); bg.drawImage(bi, 0, 0);
                const bat = (x, y) => Array.from(bg.getImageData(x, y, 1, 1).data);
                bp2d = bat(50, 50); bpgl = bat(300, 50);
              }
              resolve(Object.assign({}, d, { p2d: at(50, 50), pgl: at(300, 50), bp2d, bpgl }));
            } catch (e) {
              resolve(Object.assign({}, d, { error: 'decode png: ' + String(e && e.message || e) }));
            }
          })();
        }
        window.addEventListener('message', onMsg);
        const f = document.createElement('iframe');
        f.setAttribute('sandbox', 'allow-scripts');
        f.style.cssText = 'width:700px;height:400px;border:0';
        f.srcdoc = iframeHtml;
        document.body.appendChild(f);
      });
    });

    check('A1 沙箱 iframe 内加载 classic snapdom.js', !!(a.ok && a.has), a.error || '');
    check('A2 snapdom 截图回传 dataURL', !!(a.ok && /^data:image\/png;base64,/.test(String(a.pngHead || ''))), a.pngHead || '');
    check('A3 截图尺寸＝600×300', a.w === 600 && a.h === 300, `${a.w}×${a.h}`);
    check('A4 2D canvas 像素保留（红）', !!(a.p2d && a.p2d[0] > 200 && a.p2d[1] < 60), JSON.stringify(a.p2d || null));
    check('A5 WebGL canvas 像素保留（绿）', !!(a.pgl && a.pgl[1] > 200 && a.pgl[0] < 60), JSON.stringify({ glOk: a.glOk, pgl: a.pgl || null }));
    check('A6 输出 JPEG q0.82 且 ≤1600px', /^data:image\/jpeg;base64,/.test(String(a.jpegHead || '')) && a.jpegW <= 1600 && a.jpegLen > 1000,
      `${a.jpegW}×${a.jpegH}, ${a.jpegLen} chars`);
    check('A7 不 exclude 时 core 已遮密码框', a.ok && a.rawHasPw === false, `rawHasPw=${a.rawHasPw}`);
    check('A8 按真实用法 exclude 后画像无密码值', a.ok && a.raw2HasPw === false, `raw2HasPw=${a.raw2HasPw}`);
    check('A9 直接截 body 也成功（含 2D/WebGL 像素）', !!(a.bp2d && a.bp2d[0] > 200 && a.bpgl && a.bpgl[1] > 200),
      `${a.bodyW}×${a.bodyH}, 2D=${JSON.stringify(a.bp2d || null)}, GL=${JSON.stringify(a.bpgl || null)}`);
    check('A10 body 截图尺寸覆盖 600×300 内容', a.bodyW >= 600 && a.bodyH >= 300, `${a.bodyW}×${a.bodyH}`);
    if (!a.ok || !a.has || !a.p2d) console.log('   诊断：' + JSON.stringify(Object.assign({}, a, { png: a.png ? String(a.png).slice(0, 40) : null })).slice(0, 1500));

    // ================= 探针 B =================
    console.log('\n=== 探针 B：sandbox iframe 内元素选择 / 安全摘要 ===');
    const b = await page.evaluate(async () => {
      const iframeHtml = `<!DOCTYPE html><html><head><meta charset="utf-8"></head><body>
        <div id="app">
          <div class="panel">
            <button class="btn">开始</button>
            <button class="btn primary" onclick="window.__clicked=1">暂停</button>
          </div>
          <div class="card" id="danger">
            <script>window.__evil=1<\/script>
            <a href="javascript:alert(2)" onclick="alert(3)">坏链接</a>
            <iframe src="about:blank"></iframe>
            <input type="password" value="hunter2">
            <textarea>secret-text</textarea>
            <b>可见文字</b>
          </div>
          <div data-pm-phi-ignore="1" id="overlay">高亮框</div>
        </div>
      <script>(function(){
        var post=function(p){try{window.parent.postMessage(Object.assign({type:'pm-viz-phi-probe',probe:'B'},p),'*');}catch(e){}};
        function cssPath(el){
          if(el.id)return '#'+CSS.escape(el.id);
          var parts=[];
          while(el&&el.nodeType===1&&el!==document.documentElement){
            var tag=el.tagName.toLowerCase();
            if(el.id){parts.unshift('#'+CSS.escape(el.id));break;}
            var p=el.parentElement;if(!p){parts.unshift(tag);break;}
            var same=[];for(var i=0;i<p.children.length;i++)if(p.children[i].tagName===el.tagName)same.push(p.children[i]);
            parts.unshift(tag+':nth-of-type('+(same.indexOf(el)+1)+')');
            el=p;
          }
          return parts.join(' > ');
        }
        function safeSummary(el){
          var clone=el.cloneNode(true);
          var drop=clone.querySelectorAll('script,style,link,meta,iframe,object,embed,noscript');
          for(var i=0;i<drop.length;i++)if(drop[i].parentNode)drop[i].parentNode.removeChild(drop[i]);
          var all=[clone];var kids=clone.querySelectorAll('*');
          for(var j=0;j<kids.length;j++)all.push(kids[j]);
          for(var k=0;k<all.length;k++){
            var n=all[k];if(!n.attributes)continue;
            var rm=[];
            for(var x=0;x<n.attributes.length;x++){
              var at=n.attributes[x],name=at.name,val=at.value;
              if(/^on/i.test(name))rm.push(name);
              else if(/^(href|src|action|xlink:href)$/i.test(name)&&/^\\s*javascript:/i.test(val))rm.push(name);
              else if(name.toLowerCase()==='value')rm.push(name);
            }
            for(var y=0;y<rm.length;y++)n.removeAttribute(rm[y]);
            if(n.tagName==='TEXTAREA')n.textContent='';
          }
          var html=clone.outerHTML;
          return html.length>600?html.slice(0,600)+'…':html;
        }
        function collect(el){
          if(!el||el.nodeType!==1)return null;
          if(el.closest('[data-pm-phi-ignore]'))return null;
          var sel='';try{sel=window.PMFinder.finder(el,{root:document.body,timeoutMs:1000});}catch(e){}
          if(!sel)sel=cssPath(el);
          var unique=false;try{var hits=document.querySelectorAll(sel);unique=hits.length===1&&hits[0]===el;}catch(e){}
          var r=el.getBoundingClientRect();
          var text=(el.innerText||el.textContent||'').trim().replace(/\\s+/g,' ').slice(0,200);
          var cls=(el.getAttribute('class')||'').trim();
          return {
            selector:sel,unique:unique,
            htmlSummary:safeSummary(el),text:text,
            tagName:el.tagName,attrs:{id:el.id||'',class:cls},
            rect:{x:Math.round(r.left),y:Math.round(r.top),w:Math.round(r.width),h:Math.round(r.height)},
            path:cssPath(el)
          };
        }
        try{
          var s=document.createElement('script');s.src='/vendor/finder/finder.js';
          s.onload=function(){
            try{
              var has=!!(window.PMFinder&&typeof window.PMFinder.finder==='function');
              var btn=document.querySelectorAll('.panel .btn')[1];
              var c1=collect(btn);
              var danger=collect(document.getElementById('danger'));
              var overlay=collect(document.getElementById('overlay'));
              // 模拟重渲染：结构重建后按 selector 还能找到同一个按钮
              var saved=c1&&c1.selector;
              var app=document.getElementById('app');
              app.innerHTML=app.innerHTML;
              var again=saved?document.querySelector(saved):null;
              var alive=!!(again&&again.textContent.trim()==='暂停');
              post({ok:true,has:has,c1:c1,danger:danger,overlayIgnored:overlay===null,alive:alive});
            }catch(e){post({ok:false,error:String(e&&(e.stack||e.message)||e)});}
          };
          s.onerror=function(){post({ok:false,error:'finder script load error'});};
          document.head.appendChild(s);
        }catch(e){post({ok:false,error:String(e&&(e.stack||e.message)||e)});}
      })();<\/script></body></html>`;

      return await new Promise((resolve) => {
        const timer = setTimeout(() => resolve({ ok: false, error: 'probe B timeout (15s)' }), 15000);
        function onMsg(ev) {
          const d = ev.data;
          if (!d || d.type !== 'pm-viz-phi-probe' || d.probe !== 'B') return;
          window.removeEventListener('message', onMsg);
          clearTimeout(timer);
          resolve(d);
        }
        window.addEventListener('message', onMsg);
        const f = document.createElement('iframe');
        f.setAttribute('sandbox', 'allow-scripts');
        f.style.cssText = 'width:700px;height:500px;border:0';
        f.srcdoc = iframeHtml;
        document.body.appendChild(f);
      });
    });

    const c1 = b.c1 || {};
    const danger = b.danger || {};
    check('B1 沙箱 iframe 内加载 finder IIFE', !!(b.ok && b.has), b.error || '');
    check('B2 选择器唯一命中目标按钮', !!(c1.unique && c1.selector), c1.selector || '');
    check('B3 可见文本正确（暂停）', c1.text === '暂停', String(c1.text));
    check('B4 重渲染后选择器仍命中（alive）', b.alive === true, `selector=${c1.selector || ''}`);
    check('B5 htmlSummary 剥 script/iframe/on*/javascript:', !!danger.htmlSummary
      && !/<script/i.test(danger.htmlSummary)
      && !/<iframe/i.test(danger.htmlSummary)
      && !/onclick/i.test(danger.htmlSummary)
      && !/javascript:/i.test(danger.htmlSummary), `${(danger.htmlSummary || '').length} chars`);
    check('B6 htmlSummary 不含密码/文本域值', !!danger.htmlSummary
      && !/hunter2/.test(danger.htmlSummary)
      && !/secret-text/.test(danger.htmlSummary));
    check('B7 htmlSummary 截断 ≤600 字符', !!danger.htmlSummary && danger.htmlSummary.length <= 601, `${(danger.htmlSummary || '').length}`);
    check('B8 data-pm-phi-ignore 元素不参与采集', b.overlayIgnored === true);
    if (!b.ok) console.log('   诊断：' + JSON.stringify(b));

    // ================= 探针 C =================
    console.log('\n=== 探针 C：父页面 Painterro 标注器 ===');
    const assets = await page.evaluate(async (b) => {
      const urls = [
        '/vendor/painterro/css/styles.css',
        '/vendor/painterro/css/checkers.svg',
        '/vendor/painterro/css/icons/ptroiconfont.css',
        '/vendor/painterro/css/icons/ptroiconfont.woff',
        '/vendor/painterro/css/icons/ptroiconfont.ttf',
      ];
      const out = {};
      for (const u of urls) {
        try { const r = await fetch(b + u); out[u] = { status: r.status, type: r.headers.get('content-type') || '' }; }
        catch (e) { out[u] = { status: String(e), type: '' }; }
      }
      return out;
    }, base);
    const badAssets = Object.entries(assets).filter(([, v]) => v.status !== 200);
    check('C0 Painterro 静态资产全部 200', badAssets.length === 0,
      badAssets.length ? JSON.stringify(badAssets) : `${Object.keys(assets).length} 个`);
    await page.addStyleTag({ url: base + '/vendor/painterro/css/styles.css' });
    await page.addStyleTag({ url: base + '/vendor/painterro/css/icons/ptroiconfont.css' });
    await page.addScriptTag({ url: base + '/vendor/painterro/painterro.min.js' });

    const c = await page.evaluate(async () => {
      const hidden = ['select', 'crop', 'line', 'ellipse', 'rotate', 'resize', 'open', 'close',
        'zoomin', 'zoomout', 'bucket', 'pixelize', 'eraser', 'clear', 'settings', 'redo'];
      const dataUrl = (() => {
        const cv = document.createElement('canvas');
        cv.width = 300; cv.height = 200;
        const g = cv.getContext('2d');
        g.fillStyle = '#f4f6fa'; g.fillRect(0, 0, 300, 200);
        g.fillStyle = '#3b82f6'; g.fillRect(40, 40, 120, 80);
        g.fillStyle = '#111'; g.font = '16px sans-serif'; g.fillText('probe', 180, 70);
        return cv.toDataURL('image/png');
      })();
      const host = document.createElement('div');
      host.id = 'pm-probe-ptro';
      host.style.cssText = 'position:relative;width:900px;height:600px';
      document.body.appendChild(host);
      window.__ptroSave = null;
      let apiError = '';
      try {
        window.__ptro = window.Painterro({
          id: 'pm-probe-ptro',
          hiddenTools: hidden,
          saveHandler: function (image, done) {
            try { window.__ptroSave = image.asDataURL('image/jpeg', 0.82); } catch (e) { window.__ptroSave = 'ERR:' + e; }
            done(true);
          },
        });
        window.__ptro.show(dataUrl);
      } catch (e) { apiError = String(e && (e.stack || e.message) || e); }
      await new Promise((r) => setTimeout(r, 700));
      const wrap = document.querySelector('#pm-probe-ptro .ptro-wrapper');
      const barBtns = Array.from(document.querySelectorAll('#pm-probe-ptro .ptro-bar .ptro-icon-btn'));
      const tools = barBtns.map((b) => b.getAttribute('aria-label') || b.getAttribute('title') || '');
      const allBtns = Array.from(document.querySelectorAll('#pm-probe-ptro .ptro-icon-btn'))
        .map((b) => ({ name: b.getAttribute('aria-label') || b.getAttribute('title') || '', parent: (b.parentElement && b.parentElement.className) || '', visible: !!(b.offsetWidth || b.offsetHeight) }));
      const canvases = Array.from(document.querySelectorAll('#pm-probe-ptro canvas'))
        .map((cv) => [cv.width, cv.height]);
      return { api: typeof window.Painterro, apiError, wrapper: !!wrap, tools, allBtns, canvases, hidden };
    });

    check('C1 父页面加载 Painterro classic 单文件', c.api === 'function', c.apiError || '');
    check('C2 挂载到指定容器（.ptro-wrapper 存在）', c.wrapper === true);
    const required = ['arrow', 'rect', 'brush', 'text', 'undo', 'save'];
    const missing = required.filter((t) => !c.tools.includes(t));
    const stillShown = (c.hidden || []).filter((t) => c.tools.includes(t));
    check('C3 必需工具在工具栏（框/箭头/文字/画笔/撤销/保存）', missing.length === 0, `缺=${missing.join(',') || '无'}`);
    check('C4 hiddenTools 精简生效', stillShown.length === 0, `仍显示=${stillShown.join(',') || '无'}`);
    check('C5 画布已按图片尺寸初始化', Array.isArray(c.canvases) && c.canvases.length > 0, JSON.stringify(c.canvases));

    let save = null;
    try {
      save = await page.evaluate(() => new Promise((resolve, reject) => {
        if (!window.__ptro) return reject(new Error('no Painterro instance'));
        window.__ptro.save();
        const t0 = Date.now();
        const iv = setInterval(() => {
          if (window.__ptroSave) {
            clearInterval(iv);
            resolve({ len: window.__ptroSave.length, head: window.__ptroSave.slice(0, 30) });
          } else if (Date.now() - t0 > 5000) {
            clearInterval(iv);
            reject(new Error('saveHandler 5s 未回调'));
          }
        }, 50);
      }));
    } catch (e) {
      save = { error: String(e && e.message || e) };
    }
    check('C6 saveHandler 拿到 JPEG base64', !!(save && /^data:image\/jpeg;base64,/.test(save.head || '') && save.len > 1000),
      save && save.error ? save.error : `${save && save.len} chars`);

    console.log('\n=== 探针结果汇总 ===');
    for (const r of results) console.log(`${r.ok ? '✓' : '✗'} ${r.name}`);
    console.log(`\n${failures === 0 ? '全部通过' : failures + ' 项未通过'}（共 ${results.length} 项）`);
    if (pageErrors.length) console.log('页面 console/pageerror：\n  ' + pageErrors.slice(0, 8).join('\n  '));

    await browser.close();
    srv.stop();
    process.exit(failures === 0 ? 0 : 1);
  } catch (e) {
    console.error('探针运行失败：', e);
    try { await browser.close(); } catch (_) {}
    srv.stop();
    process.exit(2);
  }
}

main();
