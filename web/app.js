/* ==========================================================================
   AI 跑团 · 前端交互层（v2）
   所有权：C · 交互。只依赖 CONTRACT.md 第 3 节 API 与第 4 节 DOM，不碰 HTML/CSS。
   结构：
     0  常量 / 图标
     1  工具（选择器、转义、toast、fetch 包装、防重复提交）
     2  全局状态 S
     3  抽屉（唯一样式入口 openDrawer / closeDrawer）
     4  角色卡摘要
     5  团本与选择
     6  存档（列表 / 继续 / 改名 / 导出 / 删除）
     7  开局与恢复
     8  房间：状态落地与各区块渲染（场景 / 线索 / 人物 / 幕 / 队伍 / 消息）
     9  SSE：消息、心跳、流式、重连
    10  发送与推进
    11  场景 / 线索 / 人物 交互
    12  检定
    13  手记 / 团记 / 掷骰 / 悄悄话 / 重开 / 设置 / 在场
    14  事件委托与静态绑定
    15  启动
   ========================================================================== */

(function () {
  'use strict';

  /* ===== 0. 常量与图标 ===== */

  var QS = new URLSearchParams(location.search);
  var NOSSE = QS.get('nosse') === '1'; // 联调开关：不连 SSE
  var SHEET_KEY = 'aitrpg.sheet';
  var RAW_KEY = 'aitrpg.sheetRaw';
  var LAST_ROOM_KEY = 'aitrpg.lastRoom';

  var SVG = function (d, w) {
    return '<svg width="' + (w || 15) + '" height="' + (w || 15) + '" viewBox="0 0 24 24" fill="none" ' +
      'stroke="currentColor" stroke-width="1.7" aria-hidden="true">' + d + '</svg>';
  };
  var ICON = {
    x: SVG('<path d="M6 6l12 12M18 6L6 18" stroke-linecap="round"/>', 16),
    plus: SVG('<path d="M12 5.5v13M5.5 12h13" stroke-linecap="round"/>', 14),
    dots: SVG('<circle cx="6" cy="12" r="1.5" fill="currentColor" stroke="none"/>' +
      '<circle cx="12" cy="12" r="1.5" fill="currentColor" stroke="none"/>' +
      '<circle cx="18" cy="12" r="1.5" fill="currentColor" stroke="none"/>', 14),
    trash: SVG('<path d="M5 7h14M9.5 7V5h5v2M7 7l1 12h8l1-12" stroke-linejoin="round" stroke-linecap="round"/>', 14),
    pencil: SVG('<path d="M4 20h4L19 9l-4-4L4 16z" stroke-linejoin="round"/>', 13)
  };

  /* ===== 1. 工具 ===== */

  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
  function on(sel, ev, fn) {
    var el = typeof sel === 'string' ? $(sel) : sel;
    if (el) el.addEventListener(ev, fn);
    return el;
  }
  function show(el, yes) { if (el) el.classList.toggle('hide', !yes); }

  var ESC_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return ESC_MAP[c]; }); }
  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function numOr(v, dft) { var n = Number(v); return isFinite(n) ? n : dft; }

  function toast(msg, kind) {
    var wrap = $('#toastWrap');
    if (!wrap) return;
    var el = document.createElement('div');
    el.className = 'toast' + (kind === 'err' ? ' err' : '');
    el.textContent = String(msg == null ? '' : msg);
    wrap.appendChild(el);
    setTimeout(function () { if (el.parentNode) el.parentNode.removeChild(el); }, 2600);
  }
  function fail(prefix, e) { toast(prefix + '：' + ((e && e.message) || '未知错误'), 'err'); }

  /* 统一 fetch 入口：JSON 进出、超时、错误消息归一 */
  function api(path, opt) {
    var o = opt || {};
    var init = { method: o.method || 'GET', cache: 'no-store', headers: {} };
    if (o.body !== undefined && o.body !== null) {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(o.body);
    }
    var ctl = (typeof AbortController === 'function') ? new AbortController() : null;
    var timer = 0;
    if (ctl) {
      init.signal = ctl.signal;
      timer = setTimeout(function () { try { ctl.abort(); } catch (e) {} }, o.timeout || 45000);
    }
    return fetch(path, init).then(function (r) {
      if (timer) { clearTimeout(timer); timer = 0; }
      return r.text().then(function (raw) {
        var j = {};
        if (raw) { try { j = JSON.parse(raw); } catch (e) { j = { error: '响应无法解析' }; } }
        if (!r.ok) throw new Error((j && j.error) || ('HTTP ' + r.status));
        return j;
      });
    }, function (e) {
      if (timer) { clearTimeout(timer); timer = 0; }
      if (e && e.name === 'AbortError') throw new Error('请求超时');
      throw new Error('连不上本地服务');
    });
  }

  function apiText(path) {
    return fetch(path, { cache: 'no-store' }).then(function (r) {
      return r.text().then(function (t) {
        if (!r.ok) throw new Error(t || ('HTTP ' + r.status));
        return t;
      });
    }, function () { throw new Error('连不上本地服务'); });
  }

  /* 按钮 loading + 防重复提交 */
  function withBusy(btn, fn) {
    if (!btn) return Promise.resolve().then(fn);
    if (btn.classList.contains('loading')) return Promise.resolve();
    btn.classList.add('loading');
    btn.disabled = true;
    var done = function () { btn.classList.remove('loading'); btn.disabled = false; };
    return Promise.resolve().then(fn).then(function (v) { done(); return v; }, function (e) { done(); throw e; });
  }

  /* 二次确认：第一次点把按钮改成「再点一次…」，4 秒内再点才执行 */
  function armed(btn, label, fn) {
    if (!btn) return;
    if (btn.dataset.armed === '1') {
      delete btn.dataset.armed;
      btn.classList.remove('danger');
      btn.textContent = btn.dataset.oldLabel || '确认';
      fn();
      return;
    }
    btn.dataset.armed = '1';
    btn.dataset.oldLabel = btn.textContent;
    btn.textContent = label;
    btn.classList.add('danger');
    setTimeout(function () {
      if (btn.dataset.armed === '1') {
        delete btn.dataset.armed;
        btn.classList.remove('danger');
        btn.textContent = btn.dataset.oldLabel || '确认';
      }
    }, 4000);
  }

  function download(name, text, mime) {
    var blob = new Blob([text], { type: (mime || 'text/plain') + ';charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    setTimeout(function () {
      if (a.parentNode) a.parentNode.removeChild(a);
      URL.revokeObjectURL(url);
    }, 3000);
  }

  function readSheet() {
    try {
      var raw = localStorage.getItem(SHEET_KEY);
      var o = raw ? JSON.parse(raw) : null;
      return (o && typeof o === 'object') ? o : null;
    } catch (e) { return null; }
  }

  /* 技能表：从角色卡 skills（{名字: 值}）取，按值降序 */
  function skillRows() {
    var sh = S.sheet || readSheet();
    var out = [];
    var sk = (sh && sh.skills) || {};
    Object.keys(sk).forEach(function (name) {
      var v = numOr(sk[name], 0);
      if (v > 0) out.push({ name: name, value: v });
    });
    out.sort(function (a, b) { return b.value - a.value; });
    return out;
  }

  /* ===== 2. 全局状态 ===== */

  var S = {
    code: null,
    pid: null,
    state: null,
    sheet: null,

    es: null,
    lastId: 0,
    seen: new Set(),

    modules: [],
    selected: null,
    companions: 1,

    whisper: false,
    busy: false,
    sending: false,
    composing: false,

    stream: false,
    streamId: null,
    streamText: '',

    reconnectTimer: 0,
    reconnectDelay: 800,

    optChecks: {},       /* 本地先渲染的检定胶囊：checkId -> true */
    checkResults: {},    /* 来自 state.checks 的结果回填：checkId -> item */
    rollLock: {},        /* 正在掷的检定，防连点 */

    drawerOpen: false,
    drawerReturn: null,
    drawerKind: '',
    drawerPick: '',

    logText: '',
    noteEcho: null,
    clueLock: false,
    arcMenuCode: '',
    tmpId: 0
  };

  function roomUrl(sub) { return '/api/rooms/' + encodeURIComponent(S.code) + sub; }
  function myName() {
    var st = S.state;
    var ps = (st && st.players) || [];
    for (var i = 0; i < ps.length; i++) if (ps[i].pid === S.pid) return ps[i].name || '你';
    return '你';
  }

  /* ===== 3. 抽屉 ===== */

  var FALLBACK_DONE = false;

  /* B 的样式还没到位时给一份兜底布局，保证抽屉能用（不覆盖已有样式） */
  function patchDrawerStyle(drawer) {
    if (FALLBACK_DONE) return;
    FALLBACK_DONE = true;
    var cs = window.getComputedStyle(drawer);
    if (cs.position === 'fixed') return;
    var st = document.createElement('style');
    st.id = 'appDrawerFallback';
    st.textContent = [
      '#drawer:not(.hide){position:fixed;inset:0;z-index:70;display:flex;align-items:flex-end;justify-content:center;background:rgba(8,11,9,.74);}',
      '#drawer .drawer-card{width:min(560px,100%);max-height:88vh;overflow-y:auto;box-sizing:border-box;',
      'background:var(--c2,#1B231E);color:var(--ink,#E6EDE8);border-top:1px solid var(--c4,#2D3831);padding:16px;}',
      '#drawer .drawer-hd{display:flex;align-items:baseline;gap:8px;margin-bottom:12px;padding-bottom:8px;border-bottom:1px solid var(--c4,#2D3831);}',
      '#drawer .drawer-hd .h2{flex:1;font-family:var(--serif,serif);font-size:15px;margin:0;}',
      '#drawer .x{position:absolute;right:10px;top:10px;}',
      '#drawer .drawer-card{position:relative;}',
      '#drawer .drawer-ft{display:flex;gap:8px;margin-top:16px;padding-top:12px;border-top:1px solid var(--c4,#2D3831);}',
      '#drawer .field{margin-bottom:12px;}',
      '#drawer .field label{display:block;font-size:11.5px;color:var(--ink3,#6B776F);margin-bottom:4px;}',
      '#drawer input,#drawer textarea,#drawer select{width:100%;box-sizing:border-box;background:var(--c2,#1B231E);',
      'color:inherit;border:1px solid var(--c4,#2D3831);border-radius:6px;padding:9px 11px;}',
      '#drawer .row{display:flex;gap:8px;align-items:center;}',
      '#drawer .row input{flex:1 1 auto;width:auto;}',
      '#drawer .state{padding:12px 0;font-size:13px;color:var(--ink3,#6B776F);}',
      '#drawer .journal{max-height:62vh;overflow:auto;}'
    ].join('\n');
    document.head.appendChild(st);
  }

  /* opt: {kind, keepReturn} */
  function openDrawer(title, body, foot, opt) {
    var d = $('#drawer');
    if (!d) return;
    var o = opt || {};
    if (!S.drawerOpen && !o.keepReturn) S.drawerReturn = document.activeElement;
    S.drawerKind = o.kind || '';
    d.innerHTML = '' +
      '<div class="drawer-card">' +
      '<button class="x iconbtn" id="drawerX" type="button" aria-label="关闭">' + ICON.x + '</button>' +
      '<div class="drawer-hd"><h2 class="h2">' + esc(title) + '</h2></div>' +
      '<div class="drawer-bd">' + body + '</div>' +
      (foot ? '<div class="drawer-ft">' + foot + '</div>' : '') +
      '</div>';
    d.classList.remove('hide');
    d.setAttribute('aria-hidden', 'false');
    S.drawerOpen = true;
    patchDrawerStyle(d);

    var x = $('#drawerX');
    if (x) x.addEventListener('click', closeDrawer);

    /* 焦点：优先第一个输入控件，其次第一个按钮 */
    var picks = $$('.drawer-bd input, .drawer-bd textarea, .drawer-bd select, .drawer-bd [tabindex], .drawer-bd button, .drawer-ft button', d);
    var first = null;
    for (var i = 0; i < picks.length; i++) {
      if (picks[i].disabled) continue;
      first = picks[i];
      break;
    }
    if (!first) first = x;
    if (first && first.focus) {
      try { first.focus(); } catch (e) {}
      if (first.select && first.tagName === 'INPUT' && first.type === 'text') { try { first.select(); } catch (e) {} }
    }
  }

  function closeDrawer() {
    var d = $('#drawer');
    if (!d || d.classList.contains('hide')) return;
    d.classList.add('hide');
    d.innerHTML = '';
    d.setAttribute('aria-hidden', 'true');
    S.drawerOpen = false;
    S.drawerKind = '';
    S.drawerPick = '';
    var back = S.drawerReturn;
    S.drawerReturn = null;
    if (back && back.focus && document.contains(back)) {
      try { back.focus(); } catch (e) {}
    } else if (S.code) {
      var inp = $('#inp');
      if (inp) { try { inp.focus(); } catch (e) {} }
    }
  }

  /* ===== 4. 角色卡摘要 ===== */

  function renderCharBox() {
    var box = $('#charBox');
    if (!box) return;
    var sh = readSheet();
    S.sheet = sh;
    if (!sh) {
      box.innerHTML = '<div class="state" id="charEmpty">未建卡。判定时 AI 只能用默认值，建一张卡后技能值可直接用于检定。</div>';
      return;
    }
    var d = sh.derived || {};
    var a = sh.attrs || {};
    var sk = sh.skills || {};
    var top = Object.keys(sk).map(function (k) { return [k, numOr(sk[k], 0)]; })
      .filter(function (x) { return x[1] > 0; })
      .sort(function (x, y) { return y[1] - x[1]; })
      .slice(0, 6)
      .map(function (x) { return '<span>' + esc(x[0]) + ' ' + x[1] + '</span>'; })
      .join('');
    box.innerHTML = '' +
      '<div class="roster">' +
      '<div class="nm">' + esc(sh.name || '无名调查员') + '</div>' +
      '<div class="role">' + esc(sh.occupation || '无职业') +
      (sh.age ? ' · ' + esc(sh.age) + ' 岁' : '') +
      (sh.sex ? ' · ' + esc(sh.sex) : '') + '</div>' +
      '<div class="statgrid">' +
      '<div><div class="k">HP</div><div class="v">' + esc(d.hp == null ? '—' : d.hp) + '</div></div>' +
      '<div><div class="k">SAN</div><div class="v">' + esc(d.san == null ? '—' : d.san) + '</div></div>' +
      '<div><div class="k">MP</div><div class="v">' + esc(d.mp == null ? '—' : d.mp) + '</div></div>' +
      '</div>' +
      attrLineHTML(a) +
      (top ? '<div class="skt">' + top + '</div>' : '') +
      '</div>';
    var nm = $('#meName'), ch = $('#meChar');
    if (nm && !nm.value) nm.value = sh.name || '';
    if (ch && !ch.value) ch.value = sh.occupation || '';
  }

  function attrLineHTML(a) {
    var keys = ['STR', 'CON', 'SIZ', 'DEX', 'APP', 'INT', 'POW', 'EDU'];
    var out = keys.map(function (k) {
      return '<span>' + k + ' <b>' + esc(a[k] == null ? '—' : a[k]) + '</b></span>';
    }).join('');
    if (a.LUCK != null) out += '<span>LUCK <b>' + esc(a.LUCK) + '</b></span>';
    return '<div class="attrline">' + out + '</div>';
  }

  /* ===== 5. 团本 ===== */

  function loadModules() {
    var box = $('#mods');
    return api('/api/modules').then(function (j) {
      S.modules = j.modules || [];
      var c = $('#modCount');
      if (c) c.textContent = S.modules.length + ' 本';
      if (!S.modules.length) {
        if (box) box.innerHTML = '<div class="state">modules/ 目录里没有团本文件。</div>';
        return;
      }
      if (!S.selected) S.selected = S.modules[0].id;
      renderModules();
    }, function (e) {
      if (box) box.innerHTML = '<div class="state err">团本读取失败：' + esc(e.message) + '</div>';
    });
  }

  function renderModules() {
    var box = $('#mods');
    if (!box) return;
    box.innerHTML = S.modules.map(function (m, i) {
      return '' +
        '<button class="mod' + (m.id === S.selected ? ' sel' : '') + '" type="button" ' +
        'data-act="pick-mod" data-id="' + esc(m.id) + '">' +
        '<span class="no">' + pad2(i + 1) + '</span>' +
        '<span class="body">' +
        '<span class="name">' + esc(m.title) + '</span>' +
        '<span class="line">' + esc(m.subtitle || '') + ' · ' + esc(m.length || '') + ' · ' + esc(m.difficulty || '') + '</span>' +
        '<span class="hook">' + esc(m.hook || '') + '</span>' +
        '<span class="tags">' + (m.tags || []).map(function (t) { return '<span>' + esc(t) + '</span>'; }).join('') + '</span>' +
        '</span>' +
        '<span class="tick">' + SVG('<path d="M5 12.5l4.5 4.5L19 7" stroke-linecap="round" stroke-linejoin="round"/>', 14) + '</span>' +
        '</button>';
    }).join('');
    updatePickBar();
  }

  function pickModule(id) {
    S.selected = id;
    renderModules();
  }

  function updatePickBar() {
    var m = null;
    for (var i = 0; i < S.modules.length; i++) if (S.modules[i].id === S.selected) m = S.modules[i];
    var el = $('#mbarPick');
    if (el) el.innerHTML = m ? '已选 <b>' + esc(m.title) + '</b>' : '—';
    var meta = $('#compMeta');
    if (meta) meta.textContent = S.companions === 0 ? '独自' : (S.companions + ' 名');
  }

  /* ===== 6. 存档 ===== */

  function loadArchives() {
    var box = $('#archives');
    return api('/api/rooms').then(function (j) {
      var rows = (j.rooms || []).filter(function (r) { return (r.messages || 0) > 1; });
      var c = $('#arcCount');
      if (c) c.textContent = rows.length ? rows.length + ' 份' : '无';
      if (!box) return;
      if (!rows.length) {
        box.innerHTML = '<div class="state">还没有存档。</div>';
        return;
      }
      box.innerHTML = rows.map(function (r) {
        var actTxt = '第 ' + ((r.act || 0) + 1) + (r.total ? '/' + r.total : '') + ' 幕';
        return '' +
          '<div class="arc" role="button" tabindex="0" data-act="resume" data-code="' + esc(r.code) + '" ' +
          'data-hold="arc-menu" title="点击继续 · 长按管理">' +
          '<span class="t">' + esc(r.title || '未命名') + '</span>' +
          '<span class="m">' + esc(actTxt) + ' · ' + (r.messages || 0) + ' 条</span>' +
          '<button class="iconbtn sm arc-more" type="button" data-act="arc-menu" data-code="' + esc(r.code) + '" ' +
          'aria-label="存档操作">' + ICON.dots + '</button>' +
          '</div>';
      }).join('');
    }, function (e) {
      if (box) box.innerHTML = '<div class="state err">存档读取失败：' + esc(e.message) + '</div>';
    });
  }

  function openArcMenu(code) {
    S.arcMenuCode = code;
    var body = '' +
      '<div class="state">CASE ' + esc(code) + '：改名只动档名，导出会下载完整团记，删除不可恢复。</div>' +
      '<div style="display:flex;flex-direction:column;gap:var(--s2,8px);margin-top:var(--s3,12px)">' +
      '<button class="btn ghost wide" type="button" data-act="arc-rename" data-code="' + esc(code) + '">改名</button>' +
      '<button class="btn ghost wide" type="button" data-act="arc-export" data-code="' + esc(code) + '">导出团记（Markdown）</button>' +
      '<button class="btn ghost wide danger" type="button" data-act="arc-del" data-code="' + esc(code) + '">删除存档</button>' +
      '</div>' +
      '<p class="state">删除会连房间记录一起清掉，需要点两次确认。</p>';
    openDrawer('存档 · ' + code, body, '<button class="btn ghost wide" type="button" data-act="drawer-close">关闭</button>', { kind: 'arcmenu' });
  }

  function openArcRename(code) {
    var build = function (cur) {
      var body = '' +
        '<div class="field"><label>新建档名</label>' +
        '<input id="rnTitle" maxlength="40" placeholder="例如：雨夜的第二晚" value="' + esc(cur || '') + '"></div>' +
        '<p class="state">改名不影响进度与消息。</p>';
      openDrawer('改名', body,
        '<button class="btn ghost" type="button" data-act="drawer-close">取消</button>' +
        '<button class="btn" type="button" id="rnGo" style="flex:1">保存</button>', { kind: 'rename' });
      var go = $('#rnGo');
      var t = $('#rnTitle');
      if (t) { t.focus(); try { t.select(); } catch (e) {} }
      var submit = function () {
        var title = ($('#rnTitle') || {}).value ? $('#rnTitle').value.trim() : '';
        if (!title) { toast('档名不能为空', 'err'); return; }
        withBusy(go, function () {
          return api('/api/rooms/' + encodeURIComponent(code) + '/rename', { method: 'POST', body: { title: title } })
            .then(function () {
              toast('已改名');
              closeDrawer();
              loadArchives();
              if (S.code === code) {
                var h = $('#hdrTitle');
                if (h) h.textContent = title;
              }
            }, function (e) { fail('改名失败', e); });
        });
      };
      if (go) go.addEventListener('click', submit);
      if (t) t.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); submit(); }
      });
    };

    api('/api/rooms').then(function (j) {
      var cur = '';
      (j.rooms || []).forEach(function (r) { if (r.code === code) cur = r.title || ''; });
      build(cur);
    }, function () { build(''); });
  }

  function exportRoom(code) {
    toast('正在导出 CASE ' + code + '…');
    apiText('/api/rooms/' + encodeURIComponent(code) + '/log?format=md').then(function (md) {
      download('CASE-' + code + '.md', md, 'text/markdown');
      toast('团记已导出');
    }, function (e) { fail('导出失败', e); });
  }

  function deleteRoom(code, btn) {
    armed(btn, '再点一次确认删除', function () {
      withBusy(btn, function () {
        return api('/api/rooms/' + encodeURIComponent(code), { method: 'DELETE' }).then(function () {
          toast('已删除 CASE ' + code);
          if (S.code === code) { S.code = null; leaveRoom(); }
          closeDrawer();
          loadArchives();
        }, function (e) { fail('删除失败', e); });
      });
    });
  }

  function leaveRoom() {
    disconnect();
    if (S.stream) clearStream();
    setBusy(false);
    if (S.state) S.state = null;
    show($('#room'), false);
    show($('#home'), true);
    show($('#foot'), false);
    show($('#btnLog'), false);
    show($('#btnSheet'), false);
    show($('#btnRoster'), false);
    var hNo = $('#hdrNo'); if (hNo) hNo.textContent = 'CASE 0000';
    var hSub = $('#hdrSub'); if (hSub) hSub.textContent = '本地单机 · 选团本开局';
    var hT = $('#hdrTitle'); if (hT) hT.textContent = '';
    loadArchives();
  }

  /* ===== 7. 开局与恢复 ===== */

  function startSolo(e) {
    if (!S.selected) { toast('先选一个团本', 'err'); return; }
    var sheet = readSheet();
    var nmEl = $('#meName'), chEl = $('#meChar');
    var name = (nmEl && nmEl.value ? nmEl.value.trim() : '') || (sheet && sheet.name) || '调查员';
    var char = (chEl && chEl.value ? chEl.value.trim() : '') || (sheet && sheet.occupation) || '';
    localStorage.setItem('aitrpg.name', name);
    localStorage.setItem('aitrpg.char', char);
    var btn = (e && e.currentTarget) || $('#btnStart');
    withBusy(btn, function () {
      return api('/api/solo/start', {
        method: 'POST',
        body: { moduleId: S.selected, name: name, char: char, companions: S.companions, sheet: sheet || null },
        timeout: 90000
      }).then(function (j) {
        S.code = j.code;
        S.pid = j.pid;
        localStorage.setItem('aitrpg.pid.' + j.code, j.pid);
        openRoom(j.state);
      }, function (err) { fail('开局失败', err); });
    });
  }

  function resume(code) {
    code = String(code || '').toUpperCase();
    if (!/^[A-Z0-9]{4,8}$/.test(code)) return Promise.resolve();
    var pid = localStorage.getItem('aitrpg.pid.' + code);
    var name = localStorage.getItem('aitrpg.name') || '调查员';
    var sheet = readSheet();
    var btn = $('#btnStart');
    var p = api('/api/rooms/' + encodeURIComponent(code) + '/join', {
      method: 'POST',
      body: { pid: pid || null, name: name, sheet: sheet || null },
      timeout: 60000
    });
    if (btn) { btn.classList.add('loading'); btn.disabled = true; }
    return p.then(function (j) {
      if (btn) { btn.classList.remove('loading'); btn.disabled = false; }
      S.code = code;
      S.pid = j.pid;
      localStorage.setItem('aitrpg.pid.' + code, j.pid);
      openRoom(j.state);
    }, function (e) {
      if (btn) { btn.classList.remove('loading'); btn.disabled = false; }
      fail('进不去', e);
    });
  }

  function openRoom(st) {
    show($('#home'), false);
    show($('#room'), true);
    show($('#foot'), true);
    show($('#btnLog'), true);
    show($('#btnSheet'), true);
    show($('#btnRoster'), true);
    show($('#mbar'), false);

    S.lastId = 0;
    S.seen = new Set();
    S.stream = false;
    S.streamId = null;
    S.streamText = '';
    S.checkResults = {};
    S.optChecks = {};
    var box = $('#msgs');
    if (box) box.innerHTML = '';
    localStorage.setItem(LAST_ROOM_KEY, S.code || '');

    applyState(st);
    connect();
    scrollMsgs(true);
  }

  /* ===== 8. 房间渲染 ===== */

  function applyState(st) {
    if (!st) return;
    S.state = st;
    var m = st.module || null;
    var players = st.players || [];

    var hNo = $('#hdrNo');
    if (hNo) hNo.textContent = 'CASE ' + (st.code || S.code || '0000');
    var hT = $('#hdrTitle');
    if (hT) hT.textContent = (m && m.title) || st.title || '';
    var hSub = $('#hdrSub');
    if (hSub) {
      hSub.textContent = (m && m.total)
        ? ('第 ' + ((m.act || 0) + 1) + ' / ' + m.total + ' 幕' + (m.actName ? ' · ' + m.actName : ''))
        : (players.length + ' 人 · 本地单机');
    }

    show($('#tNext'), !!(m && m.total > 1));
    renderActs(m);
    renderScene();
    renderClues();
    renderNpcs();
    renderParty(st);
    renderMsgs(st.messages || []);
    mergeChecks(st.checks || []);
    setBusy(!!st.busy);

    var seq = numOr(st.seq, 0);
    if (seq > S.lastId) S.lastId = seq;
  }

  function renderActs(m) {
    var bar = $('#actBar');
    if (!bar) return;
    if (!m || !m.total) { bar.innerHTML = ''; return; }
    var act = numOr(m.act, 0);
    var total = numOr(m.total, 0);
    var cells = '';
    for (var i = 0; i < total; i++) {
      cells += '<div class="seg-i' + (i < act ? ' done' : (i === act ? ' now' : '')) + '"></div>';
    }
    bar.innerHTML = '<div class="track">' + cells + '</div>' +
      '<div class="n">' + (act + 1) + '/' + total + ' ' + esc(m.actName || '') + '</div>';
  }

  /* --- 场景 --- */
  function renderScene() {
    var sc = (S.state && S.state.scene) || null;
    var t = sc && sc.title ? sc.title : '';
    var n = sc && sc.note ? sc.note : '';
    var tt = $('#sceneTitle'), nn = $('#sceneNote'), card = $('#sceneCard');
    if (tt) tt.textContent = t || '尚未设定场景';
    if (nn) nn.textContent = n || '点右上角铅笔写一句「现在在哪、什么气氛」，AI 会跟着走。';
    if (card) card.classList.toggle('empty', !t && !n);
  }

  function openScene() {
    if (!S.code) return;
    var sc = (S.state && S.state.scene) || {};
    var body = '' +
      '<div class="field"><label>标题</label>' +
      '<input id="scTitle" maxlength="60" placeholder="雨夜 · 疗养院东翼走廊" value="' + esc(sc.title || '') + '"></div>' +
      '<div class="field"><label>描述</label>' +
      '<textarea id="scNote" rows="4" maxlength="400" placeholder="离雨声不远，灯管在闪。地板是湿的，但没人从外面进来。">' + esc(sc.note || '') + '</textarea></div>' +
      '<p class="state">这段会随每次推进一起交给 KP，越具体越容易被用上。</p>';
    openDrawer('场景卡', body,
      '<button class="btn ghost" type="button" id="scClear">清空</button>' +
      '<button class="btn" type="button" id="scSave" style="flex:1">保存</button>', { kind: 'scene' });

    var save = $('#scSave');
    var clr = $('#scClear');
    var submit = function () {
      var t = ($('#scTitle') || {}).value ? $('#scTitle').value.trim() : '';
      var n = ($('#scNote') || {}).value ? $('#scNote').value.trim() : '';
      if (!t && !n) { toast('标题和描述至少写一样', 'err'); return; }
      withBusy(save, function () {
        return api(roomUrl('/scene'), { method: 'POST', body: { pid: S.pid, title: t, note: n } })
          .then(function (j) {
            if (!S.state) S.state = {};
            S.state.scene = (j && j.scene) || { title: t, note: n, ts: Date.now() / 1000 };
            renderScene();
            closeDrawer();
            toast('场景已更新');
          }, function (e) { fail('场景保存失败', e); });
      });
    };
    if (save) save.addEventListener('click', submit);
    if (clr) clr.addEventListener('click', function () {
      withBusy(clr, function () {
        return api(roomUrl('/scene'), { method: 'POST', body: { pid: S.pid, clear: true } })
          .then(function (j) {
            if (!S.state) S.state = {};
            S.state.scene = (j && j.scene) || null;
            renderScene();
            closeDrawer();
            toast('场景已清空');
          }, function (e) { fail('清空失败', e); });
      });
    });
  }

  /* --- 线索 --- */
  function clueList() { return (S.state && S.state.clues) || []; }
  function clueStat() {
    var list = clueList();
    if (!list.length) return '';
    var done = 0;
    list.forEach(function (c) { if (c.done) done++; });
    return done + '/' + list.length + ' 已解';
  }
  function clueHTML(c, idx) {
    var id = (c.id == null ? 'i' + idx : String(c.id));
    var by = c.by ? String(c.by) : '';
    return '<div class="clue' + (c.done ? ' done' : '') + '" role="button" tabindex="0" ' +
      'data-act="clue-toggle" data-id="' + esc(id) + '" data-hold="clue-del" title="点击切换已解 · 长按删除">' +
      '<span class="t">' + esc(c.text || '') + '</span>' +
      (by ? '<span class="by">' + esc(by) + '</span>' : '') +
      '<button class="del" type="button" aria-label="删除线索" data-act="clue-del" data-id="' + esc(id) + '">×</button>' +
      '</div>';
  }
  function clueListHTML() {
    var list = clueList();
    if (!list.length) {
      return '<div class="state">还没有线索。听到关键的一句就记下来，AI 会把它当已知事实。</div>';
    }
    return list.map(clueHTML).join('');
  }
  function renderClues() {
    var c = $('#clueCount');
    if (c) c.textContent = clueStat();
    var box = $('#clueList');
    if (box) box.innerHTML = clueListHTML();
  }

  function addClue(inpSel, btnEl) {
    if (!S.code || S.clueLock) return;
    var inp = $(inpSel);
    if (!inp) return;
    var text = (inp.value || '').trim();
    if (!text) { inp.focus(); return; }
    S.clueLock = true;
    withBusy(btnEl, function () {
      return api(roomUrl('/clue'), { method: 'POST', body: { pid: S.pid, text: text } })
        .then(function (j) {
          if (!S.state) S.state = {};
          if (j && j.clues) S.state.clues = j.clues;
          else (S.state.clues = S.state.clues || []).push({ id: 'l' + Date.now(), text: text, done: false });
          inp.value = '';
          renderClues();
          if (S.drawerOpen && S.drawerKind === 'side') refreshSide();
          toast('已记下');
        }, function (e) { fail('记线索失败', e); });
    }).then(function () { S.clueLock = false; }, function () { S.clueLock = false; });
  }

  function toggleClue(id) {
    if (!S.code || S.clueLock) return;
    var list = clueList();
    var target = null;
    for (var i = 0; i < list.length; i++) if (String(list[i].id) === String(id)) target = list[i];
    if (!target) return;
    S.clueLock = true;
    api(roomUrl('/clue'), { method: 'POST', body: { pid: S.pid, id: target.id, done: !target.done } })
      .then(function (j) {
        if (!S.state) S.state = {};
        if (j && j.clues) S.state.clues = j.clues;
        else target.done = !target.done;
        renderClues();
        if (S.drawerOpen && S.drawerKind === 'side') refreshSide();
      }, function (e) { fail('更新线索失败', e); })
      .then(function () { S.clueLock = false; }, function () { S.clueLock = false; });
  }

  function deleteClue(id) {
    if (!S.code || S.clueLock) return;
    var list = clueList();
    var target = null;
    for (var i = 0; i < list.length; i++) if (String(list[i].id) === String(id)) target = list[i];
    if (!target) return;
    S.clueLock = true;
    api(roomUrl('/clue'), { method: 'POST', body: { pid: S.pid, id: target.id, del: true } })
      .then(function (j) {
        if (!S.state) S.state = {};
        if (j && j.clues) S.state.clues = j.clues;
        else S.state.clues = list.filter(function (c) { return c !== target; });
        renderClues();
        if (S.drawerOpen && S.drawerKind === 'side') refreshSide();
        toast('线索已删除');
      }, function (e) { fail('删除线索失败', e); })
      .then(function () { S.clueLock = false; }, function () { S.clueLock = false; });
  }

  /* --- 人物 --- */
  function npcList() { return (S.state && S.state.npcs) || []; }
  function npcHTML(n, idx) {
    var name = String(n.name == null ? '无名' : n.name);
    return '<div class="npc' + (n.shown === false ? ' hidden-npc' : '') + '" role="button" tabindex="0" ' +
      'data-act="npc-edit" data-name="' + esc(name) + '" title="点一下写备注">' +
      '<span class="name">' + esc(name) + '</span>' +
      '<span class="line">' + esc(n.note || '（还没写备注）') + '</span>' +
      '</div>';
  }
  function npcListHTML() {
    var list = npcList();
    if (!list.length) {
      return '<div class="state">还没有认识的人。遇到谁，就在这里记下来。</div>' +
        '<div class="row"><button class="btn ghost sm" type="button" data-act="npc-new">' + ICON.plus + '记一个人物</button></div>';
    }
    return list.map(npcHTML).join('') +
      '<div class="row" style="margin-top:var(--s2,8px)"><button class="btn ghost sm" type="button" data-act="npc-new">' + ICON.plus + '记一个人物</button></div>';
  }
  function renderNpcs() {
    var c = $('#npcCount');
    if (c) c.textContent = npcList().length ? npcList().length + ' 人' : '';
    var box = $('#npcList');
    if (box) box.innerHTML = npcListHTML();
  }

  function openNpc(name) {
    var list = npcList();
    var cur = null;
    for (var i = 0; i < list.length; i++) if (String(list[i].name) === String(name)) cur = list[i];
    var isNew = !cur;
    var body = '' +
      '<div class="field"><label>名字</label>' +
      '<input id="npcName" maxlength="20" placeholder="例：夜班护士 · 周雯" value="' + esc(isNew ? '' : cur.name) + '"' +
      (isNew ? '' : ' readonly') + '></div>' +
      '<div class="field"><label>备注</label>' +
      '<textarea id="npcNote" rows="4" maxlength="300" placeholder="她左手有烧伤，说自己在等一个人。">' + esc(isNew ? '' : (cur.note || '')) + '</textarea></div>' +
      '<label class="row" style="gap:var(--s2,8px)"><input type="checkbox" id="npcShown" style="width:auto"' +
      ((isNew || cur.shown !== false) ? ' checked' : '') + '> 已出场（KP 可以提到他）</label>';
    openDrawer(isNew ? '记一个人物' : '人物备注', body,
      '<button class="btn ghost" type="button" data-act="drawer-close">取消</button>' +
      '<button class="btn" type="button" id="npcSave" style="flex:1">保存</button>', { kind: 'npc' });

    var btn = $('#npcSave');
    var nm = $('#npcName');
    if (nm && isNew) nm.focus();
    if (btn) btn.addEventListener('click', function () {
      var n = ($('#npcName') || {}).value ? $('#npcName').value.trim() : '';
      var note = ($('#npcNote') || {}).value ? $('#npcNote').value.trim() : '';
      var shownEl = $('#npcShown');
      var shown = shownEl ? !!shownEl.checked : true;
      if (!n) { toast('先写名字', 'err'); return; }
      withBusy(btn, function () {
        return api(roomUrl('/npc'), { method: 'POST', body: { pid: S.pid, name: n, note: note, shown: shown } })
          .then(function (j) {
            if (!S.state) S.state = {};
            if (j && j.npcs) S.state.npcs = j.npcs;
            else {
              var l = S.state.npcs || [];
              var hit = null;
              for (var i = 0; i < l.length; i++) if (String(l[i].name) === n) hit = l[i];
              if (hit) { hit.note = note; hit.shown = shown; }
              else l.push({ name: n, note: note, shown: shown });
              S.state.npcs = l;
            }
            renderNpcs();
            closeDrawer();
            toast('已保存');
          }, function (e) { fail('保存人物失败', e); });
      });
    });
  }

  /* --- 幕 / 队伍 --- */
  function renderParty(st) {
    var box = $('#partyBar');
    if (!box) return;
    var ps = (st && st.players) || [];
    if (!ps.length) { box.innerHTML = ''; return; }
    box.innerHTML = ps.map(partyMember).join('');
  }

  function partyMember(p) {
    var role = p.pid === S.pid ? '你' : (p.bot ? '同伴' : '玩家');
    /* state 里的 players[].sheet 是可选的：自己这张用本地角色卡兜底 */
    var sh = p.sheet || (p.pid === S.pid ? (S.sheet || readSheet()) : null);
    var d = (sh && sh.derived) || null;
    var cur = (sh && sh.cur) || {};
    var rows = '';
    if (d) {
      rows = [['hp', 'HP', d.hp, cur.hp], ['san', 'SAN', d.san, cur.san], ['mp', 'MP', d.mp, cur.mp]]
        .map(function (r) {
          var mx = numOr(r[2], 0);
          var cv = (r[3] == null || r[3] === '') ? mx : numOr(r[3], mx);
          var pct = mx > 0 ? Math.max(0, Math.min(100, Math.round(cv / mx * 100))) : 0;
          return '<div class="pb-row ' + r[0] + (pct <= 30 ? ' low' : '') + '" data-k="' + r[0] + '">' +
            '<span class="k">' + r[1] + '</span>' +
            '<span class="track"><i class="fill" style="--pct:' + pct + '%;width:' + pct + '%"></i></span>' +
            '<span class="v">' + esc(cv) + '/' + esc(mx) + '</span>' +
            '</div>';
        }).join('');
    }
    return '<div class="pb' + (p.pid === S.pid ? ' me' : '') + (p.bot ? ' bot' : '') + '" data-pid="' + esc(p.pid) + '">' +
      '<div class="hd"><span class="nm">' + esc(p.name) + '</span>' +
      '<span class="tag">' + role + '</span>' +
      (d ? '' : '<span class="tag">无卡</span>') +
      '</div>' +
      (rows || '') +
      '</div>';
  }

  /* --- 消息流 --- */
  function msgKindClass(m) {
    var kind = m.kind || 'player';
    if (kind === 'kp') return 'kp';
    if (kind === 'dice') return 'dice';
    if (kind === 'sys') return 'sys';
    if (kind === 'note') return 'note';
    if (kind === 'check') return 'check';
    var c = (m.pid && m.pid === S.pid) ? 'me' : 'other';
    if (m.bot) c += ' bot';
    if (m.whisper) c += ' whisper';
    return c;
  }

  var LEVEL_LABEL = { extreme: '极难', hard: '困难', success: '成功', fail: '失败', fumble: '大失败' };

  function normLevel(v) {
    if (v == null) return null;
    var s = String(v).trim().toLowerCase();
    if (!s) return null;
    if (s.indexOf('极难') >= 0 || s.indexOf('extreme') >= 0) return 'extreme';
    if (s.indexOf('大失败') >= 0 || s.indexOf('fumble') >= 0 || s.indexOf('critical') >= 0) return 'fumble';
    if (s.indexOf('困难') >= 0 || s.indexOf('hard') >= 0) return 'hard';
    if (s.indexOf('成功') >= 0 || s.indexOf('success') >= 0 || s === 'ok' || s === 'regular') return 'success';
    if (s.indexOf('失败') >= 0 || s.indexOf('fail') >= 0) return 'fail';
    return null;
  }
  function levelOf(m) {
    return normLevel(m.level) || normLevel(m.result) || normLevel(m.text) || null;
  }

  function findCheckEl(id) {
    return document.querySelector('#msgs [data-check="' + String(id).replace(/"/g, '') + '"]');
  }

  /* 检定胶囊的键是 checkId（如 k1），不是消息 id：一次检定会落两条 check 消息 */
  function checkKeyOf(m) {
    if (!m) return '';
    if (m.checkId != null && m.checkId !== '') return String(m.checkId);
    if (m.id != null) return String(m.id);
    return '';
  }

  /* 这条检定是不是我的：消息自带 pid 优先；否则用 state.checks 里的 pid；再否则按名字；单机默认是我 */
  function isMyCheck(m) {
    var key = checkKeyOf(m);
    var owner = m.pid || (S.checkResults[key] && S.checkResults[key].pid) || '';
    if (owner) return owner === S.pid;
    var by = m.by || (m.name && m.name !== 'KP' ? m.name : '');
    if (by) return by === myName();
    var ps = (S.state && S.state.players) || [];
    var humans = 0;
    ps.forEach(function (p) { if (!p.bot) humans++; });
    return humans <= 1;
  }

  /* 检定胶囊的内部结构按 styles.css 的 .check .skill / .target / .r 走。
     checkId 存在时用它做键；一次检定会落两条 check 消息（要求 + 结果），后者就地更新前者。 */
  function checkInfo(m) {
    var lv = levelOf(m);
    var key = checkKeyOf(m) || ('t' + (++S.tmpId));
    var mine = isMyCheck(m);
    var done = !!lv || !!m.done;
    var roll = (m.roll != null && m.roll !== '') ? String(m.roll) : '';
    return {
      key: key,
      lv: lv,
      done: done,
      mine: mine,
      canRoll: !done && mine,
      skill: m.skill || '检定',
      target: (m.target != null && m.target !== '') ? String(m.target) : '',
      result: lv ? ((roll ? roll + ' · ' : '') + LEVEL_LABEL[lv]) : (done ? '已投' : (mine ? '掷' : '待投')),
      title: String(m.text || m.result || '')
    };
  }

  function checkInner(info) {
    return '<span class="skill">' + esc(info.skill) + '</span>' +
      (info.target ? '<span class="target">' + esc(info.target) + '</span>' : '') +
      '<span class="r">' + esc(info.result) + '</span>';
  }

  function paintCheck(el, info) {
    el.innerHTML = checkInner(info);
    el.classList.toggle('click', info.canRoll);
    el.classList.toggle('pending', !info.done && !info.canRoll);
    el.classList.toggle('done', info.done);
    if (info.lv) el.dataset.level = info.lv; else if (el.dataset.level) delete el.dataset.level;
    if (info.canRoll) el.setAttribute('data-act', 'check-roll');
    else if (el.dataset.act) delete el.dataset.act;
    if (info.title) el.title = info.title.slice(0, 200);
    return el;
  }

  function checkEl(m) {
    var info = checkInfo(m);
    var el = document.createElement(info.canRoll ? 'button' : 'div');
    el.className = 'msg check';
    if (info.canRoll) el.type = 'button';
    el.dataset.check = info.key;
    el.dataset.pid = m.pid || '';
    el.dataset.skill = m.skill || '';
    el.dataset.target = (m.target != null) ? String(m.target) : '';
    paintCheck(el, info);
    return el;
  }

  /* 就地更新；需要「按钮 → 普通块」换元素类型时保留位置 */
  function fillCheck(el, m) {
    if (!el) return null;
    var info = checkInfo(m);
    if (m.pid) el.dataset.pid = m.pid;
    if (m.skill) el.dataset.skill = m.skill;
    if (m.target != null) el.dataset.target = String(m.target);
    var isBtn = el.tagName === 'BUTTON';
    if (isBtn !== info.canRoll) {
      var fresh = checkEl(m);
      if (el.parentNode) el.parentNode.replaceChild(fresh, el);
      return fresh;
    }
    return paintCheck(el, info);
  }

  function mergeChecks(list) {
    if (!list || !list.length) return;
    S.checkResults = {};
    list.forEach(function (c) {
      if (!c || c.id == null) return;
      S.checkResults[String(c.id)] = c;
      var el = findCheckEl(c.id);
      if (el && (c.result || c.level)) fillCheck(el, c);
    });
  }

  function msgEl(m) {
    var kind = m.kind || 'player';
    var d = document.createElement('div');
    d.className = 'msg ' + msgKindClass(m);
    if (m.id != null) d.dataset.mid = m.id;

    if (kind === 'check') return checkEl(m);

    if (kind === 'sys' || kind === 'dice') {
      d.textContent = m.text || '';
      return d;
    }
    if (kind === 'note') {
      d.innerHTML = '<div class="who">手记 · ' + esc(m.name || myName()) + '</div>' +
        '<div class="txt">' + esc(m.text || '') + '</div>';
      return d;
    }
    var who = kind === 'kp' ? 'KP' : (m.name || '玩家');
    var tags = '';
    if (m.bot) tags += '<span class="tag">同伴</span>';
    if (m.whisper) tags += '<span class="tag">只你可见</span>';
    if (m.to === 'kp' && !m.whisper) tags += '<span class="tag">密</span>';
    d.innerHTML = '<div class="who">' + esc(who) + tags + '</div>' +
      '<div class="txt">' + esc(m.text || '') + '</div>';
    return d;
  }

  function clearEmptyState() {
    var box = $('#msgs');
    if (!box) return;
    /* 只清直接子级的空态，别动消息本身 */
    var kids = Array.prototype.slice.call(box.children);
    for (var i = 0; i < kids.length; i++) {
      if (kids[i].classList && kids[i].classList.contains('state')) box.removeChild(kids[i]);
    }
  }

  function appendMsg(m, silent) {
    var box = $('#msgs');
    if (!box || !m) return;
    if (m.kind === 'check') {
      var exist = findCheckEl(checkKeyOf(m));
      if (exist) { fillCheck(exist, m); return; }
    }
    /* 手记：本地乐观渲染过，服务端回声按文本吞掉（15 秒内） */
    if (m.kind === 'note' && !m.local && S.noteEcho && S.noteEcho.text === String(m.text || '')) {
      if (Date.now() - S.noteEcho.ts < 15000) { S.noteEcho = null; return; }
    }
    if (m.id != null && S.stream && (String(m.id) === String(S.streamId) || m.kind === 'kp')) clearStream();
    clearEmptyState();
    var el = msgEl(m);
    var tail = $('#pending') || $('#streambox');
    if (tail) box.insertBefore(el, tail); else box.appendChild(el);
    if (!silent) scrollMsgs();
  }

  function renderMsgs(list) {
    var box = $('#msgs');
    if (!box) return;
    var keepText = S.stream ? S.streamText : '';
    box.innerHTML = '';
    S.seen = new Set();
    S.optChecks = {};
    if (!list.length) {
      box.innerHTML = '<div class="state">还没有内容。写下第一个行动，点「推进」让 KP 接着讲。</div>';
      if (S.stream) { ensureStream(); setStreamText(keepText); }
      return;
    }
    list.forEach(function (m) { if (m && m.id != null) S.seen.add(m.id); });
    list.forEach(function (m) { appendMsg(m, true); });
    if (S.stream) { ensureStream(); setStreamText(keepText); }
    scrollMsgs(true);
  }

  /* --- 滚动：用户往上翻时不抢 --- */
  function scrollHost() {
    var box = $('#msgs');
    if (box) {
      var cs = window.getComputedStyle(box);
      if (box.scrollHeight > box.clientHeight + 8 && cs.overflowY !== 'visible') return box;
    }
    return document.scrollingElement || document.documentElement;
  }
  function nearBottom(host) {
    var doc = document.documentElement;
    if (host === document.scrollingElement || host === document.documentElement) {
      var vh = window.innerHeight || doc.clientHeight || 0;
      var y = window.pageYOffset || doc.scrollTop || 0;
      return y + vh >= doc.scrollHeight - 80;
    }
    return host.scrollTop + host.clientHeight >= host.scrollHeight - 80;
  }
  function scrollMsgs(force) {
    var host = scrollHost();
    if (!force && !nearBottom(host)) return; /* 手动上翻中：不动 */
    var go = function () {
      if (host === document.scrollingElement || host === document.documentElement) {
        window.scrollTo(0, (document.scrollingElement || document.documentElement).scrollHeight);
      } else {
        host.scrollTop = host.scrollHeight;
      }
    };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(go);
    else setTimeout(go, 16);
  }

  /* --- 忙碌与流式占位 --- */
  function setBusy(b) {
    b = !!b;
    S.busy = b;
    var box = $('#msgs');
    var el = document.getElementById('pending');
    if (b && !el && box && !S.stream) {
      var d = document.createElement('div');
      d.id = 'pending';
      d.className = 'pending';
      d.innerHTML = '<span>KP 组织叙事</span><span class="bar"></span>';
      box.appendChild(d);
      scrollMsgs();
    } else if (!b && el) {
      el.remove();
    }
  }

  function ensureStream() {
    var box = $('#msgs');
    if (!box) return null;
    var el = document.getElementById('streambox');
    if (el) return el;
    var pend = document.getElementById('pending');
    if (pend) pend.remove();
    el = document.createElement('div');
    el.id = 'streambox';
    el.className = 'streambox';
    el.innerHTML = '<span class="lbl">KP 正在写</span><span class="txt"></span>';
    box.appendChild(el);
    S.stream = true;
    scrollMsgs();
    return el;
  }

  function setStreamText(t) {
    var el = document.getElementById('streambox');
    if (!el) return;
    var bd = el.querySelector('.txt');
    if (bd) bd.textContent = t || '';
  }

  function streamHandle(d) {
    if (!d) return;
    if (d.done) { clearStream(); return; }
    var box = ensureStream();
    if (!box) return;
    if (d.id != null && d.id !== 0) S.streamId = d.id;
    var bd = box.querySelector('.txt');
    if (d.delta) {
      S.streamText += d.delta;
      if (bd) bd.appendChild(document.createTextNode(d.delta));
      scrollMsgs();
    } else if (d.placeholder) {
      box.classList.add('wait');
    }
  }

  function clearStream() {
    var el = document.getElementById('streambox');
    if (el) el.remove();
    S.stream = false;
    S.streamId = null;
    S.streamText = '';
  }

  /* ===== 9. SSE ===== */

  function connect() {
    disconnect();
    if (!S.code || NOSSE) return;
    var url = '/api/rooms/' + encodeURIComponent(S.code) + '/events?pid=' +
      encodeURIComponent(S.pid || '') + '&since=' + numOr(S.lastId, 0);
    var es;
    try { es = new EventSource(url); } catch (e) { scheduleReconnect(); return; }
    S.es = es;

    es.onopen = function () { S.reconnectDelay = 800; };
    es.addEventListener('msg', onSseMsg);
    es.addEventListener('ping', onSsePing);
    es.addEventListener('stream', onSseStream);
    es.onerror = function () {
      if (S.es !== es) return;
      clearStream();
      setBusy(false);
      scheduleReconnect();
    };
  }

  function disconnect() {
    if (S.es) {
      try { S.es.close(); } catch (e) {}
      S.es = null;
    }
  }

  function scheduleReconnect() {
    disconnect();
    if (!S.code) return;
    if (S.reconnectTimer) return;
    var wait = S.reconnectDelay;
    S.reconnectDelay = Math.min(10000, Math.round(S.reconnectDelay * 1.6));
    S.reconnectTimer = setTimeout(function () {
      S.reconnectTimer = 0;
      if (!S.code) return;
      if (document.hidden) return; /* 等页面回到前台再连 */
      connect();
    }, wait);
  }

  function onSseMsg(ev) {
    var m = null;
    try { m = JSON.parse(ev.data); } catch (e) { return; }
    if (!m || m.id == null) return;
    if (S.seen.has(m.id)) {
      if (m.kind === 'check') {
        var exist = findCheckEl(checkKeyOf(m));
        if (exist) fillCheck(exist, m);
      }
      return;
    }
    S.seen.add(m.id);
    if (m.id > S.lastId) S.lastId = m.id;
    appendMsg(m);
  }

  function onSsePing(ev) {
    var d = null;
    try { d = JSON.parse(ev.data); } catch (e) { return; }
    if (d && typeof d.busy !== 'undefined') setBusy(!!d.busy);
  }

  function onSseStream(ev) {
    var d = null;
    try { d = JSON.parse(ev.data); } catch (e) { return; }
    streamHandle(d);
  }

  /* ===== 10. 发送与推进 ===== */

  function growInp() {
    var inp = $('#inp');
    if (!inp) return;
    inp.style.height = 'auto';
    var h = Math.min(120, Math.max(42, inp.scrollHeight || 42));
    inp.style.height = h + 'px';
  }

  function caretEnd(inp) {
    try {
      var n = inp.value.length;
      inp.setSelectionRange(n, n);
    } catch (e) {}
  }

  function sendSay() {
    if (!S.code || S.sending) return;
    var inp = $('#inp');
    var btn = $('#btnSend');
    if (!inp) return;
    var text = String(inp.value || '').replace(/\s+$/, '');
    if (!text.trim()) { inp.focus(); return; }

    S.sending = true;
    if (btn) { btn.classList.add('loading'); btn.disabled = true; }
    var whisper = !!S.whisper;

    api(roomUrl('/say'), { method: 'POST', body: { pid: S.pid, text: text, whisper: whisper } })
      .then(function () {
        inp.value = '';
        growInp();
      }, function (e) {
        fail('发送失败', e);
        if (!inp.value) { inp.value = text; growInp(); caretEnd(inp); }
      })
      .then(function () {
        S.sending = false;
        if (btn) { btn.classList.remove('loading'); btn.disabled = false; }
        if (!S.drawerOpen) { try { inp.focus(); } catch (e) {} }
      });
  }

  function advance(btn) {
    if (!S.code) return;
    withBusy(btn || null, function () {
      return api(roomUrl('/advance'), { method: 'POST', body: {}, timeout: 90000 })
        .then(function () { setBusy(true); }, function (e) { fail('推进失败', e); });
    });
  }

  function nextAct(btn) {
    if (!S.code) return;
    withBusy(btn || null, function () {
      return api(roomUrl('/next'), { method: 'POST', body: {}, timeout: 90000 })
        .then(function (j) {
          setBusy(true);
          toast('进入第 ' + ((numOr(j && j.act, 0)) + 1) + ' 幕');
          setTimeout(loadState, 900);
        }, function (e) { fail('换幕失败', e); });
    });
  }

  function loadState() {
    if (!S.code) return Promise.resolve();
    return api(roomUrl('/state')).then(function (st) {
      applyState(st);
    }, function () { /* 静默：SSE 会补齐 */ });
  }

  /* ===== 11. 抽屉内容：场景 / 线索 / 人物（移动端侧栏） ===== */

  function sideBody() {
    var sc = (S.state && S.state.scene) || null;
    return '' +
      '<section class="block">' +
      '<div class="block-hd"><span class="idx">A</span><span class="ttl">场景</span><span class="sp"></span>' +
      '<button class="btn ghost sm" type="button" data-act="scene-edit">编辑</button></div>' +
      '<div class="scene' + ((!sc || (!sc.title && !sc.note)) ? ' empty' : '') + '">' +
      '<div class="scene-t">' + esc((sc && sc.title) || '尚未设定场景') + '</div>' +
      '<div class="scene-n">' + esc((sc && sc.note) || '还没有写过场景。') + '</div>' +
      '</div>' +
      '</section>' +
      '<section class="block">' +
      '<div class="block-hd"><span class="idx">B</span><span class="ttl">线索</span><span class="sp"></span>' +
      '<span class="meta">' + esc(clueStat()) + '</span></div>' +
      '<div class="clues">' + clueListHTML() + '</div>' +
      '<div class="row" id="sideClueAdd"><input id="sideClueIn" placeholder="记一条线索" enterkeyhint="done">' +
      '<button class="btn ghost sm" type="button" id="sideClueBtn">记</button></div>' +
      '</section>' +
      '<section class="block">' +
      '<div class="block-hd"><span class="idx">C</span><span class="ttl">人物</span><span class="sp"></span>' +
      '<span class="meta">' + esc(npcList().length ? npcList().length + ' 人' : '') + '</span></div>' +
      '<div class="npcs">' + npcListHTML() + '</div>' +
      '</section>';
  }

  function openSide(keepReturn) {
    openDrawer('现场', sideBody(),
      '<button class="btn ghost wide" type="button" data-act="drawer-close">关闭</button>',
      { kind: 'side', keepReturn: !!keepReturn });
    bindSideInputs();
  }

  function refreshSide() {
    if (!S.drawerOpen || S.drawerKind !== 'side') return;
    var d = $('#drawer .drawer-bd');
    if (!d) return;
    d.innerHTML = sideBody();
    bindSideInputs();
  }

  function bindSideInputs() {
    var inp = $('#sideClueIn');
    var btn = $('#sideClueBtn');
    if (btn) btn.addEventListener('click', function () { addClue('#sideClueIn', btn); });
    if (inp) {
      inp.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' && !e.isComposing && !S.composing) {
          e.preventDefault();
          addClue('#sideClueIn', btn);
        }
      });
    }
  }

  function focusClue() {
    var inp = $('#clueInput');
    if (inp && inp.offsetParent !== null) {
      try { inp.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch (e) {}
      inp.focus();
      return;
    }
    openSide();
    var s = $('#sideClueIn');
    if (s) s.focus();
  }

  /* ===== 12. 检定 ===== */

  /* 技能行：用 styles.css 的 .drawer .list > * 行排版（头像/标题/数值三段） */
  function checkListHTML(rows, q) {
    var ql = String(q || '').trim().toLowerCase();
    var hits = rows.filter(function (r) { return !ql || r.name.toLowerCase().indexOf(ql) >= 0; });
    if (!hits.length) return '<div class="state">没有匹配的技能。</div>';
    return hits.map(function (r) {
      var half = Math.floor(r.value / 2);
      var fifth = Math.floor(r.value / 5);
      var on = String(S.drawerPick) === r.name;
      return '<button class="pick" type="button" data-act="check-pick" ' +
        'data-skill="' + esc(r.name) + '" data-target="' + r.value + '"' +
        (on ? ' data-sel="1" style="background:var(--c3)"' : '') + '>' +
        '<span class="t">' + esc(r.name) + '</span>' +
        '<span class="m">困难 ' + half + ' · 极难 ' + fifth + '</span>' +
        '<span class="v num">' + r.value + '</span>' +
        '</button>';
    }).join('');
  }

  function paintPicks(picked) {
    var box = $('#chList');
    if (!box) return;
    var kids = Array.prototype.slice.call(box.children);
    kids.forEach(function (b) {
      if (!b || !b.dataset) return;
      var on = b.dataset.skill === picked;
      if (on) { b.dataset.sel = '1'; b.style.background = 'var(--c3)'; }
      else { delete b.dataset.sel; b.style.background = ''; }
    });
  }

  function openCheck() {
    if (!S.code) return;
    var rows = skillRows();
    S.drawerPick = '';
    var body = '' +
      '<div class="field"><label>搜索</label>' +
      '<input id="chQ" placeholder="输入技能名筛选，例如 侦查" autocomplete="off"></div>' +
      (rows.length
        ? '<div class="list" id="chList">' + checkListHTML(rows, '') + '</div>'
        : '<div class="state">还没有角色卡技能表。可以直接在下面手写一个技能名和目标值。</div>') +
      '<div class="row" style="margin-top:var(--s3,12px)">' +
      '<input id="chSkill" placeholder="技能" style="flex:1.3">' +
      '<input id="chTarget" type="number" min="1" max="100" placeholder="目标值" style="flex:1">' +
      '</div>' +
      '<p class="state">1d100 判定：≤目标 成功，≤半值 困难，≤五分之一 极难，96–100 大失败。</p>';
    openDrawer('发起检定', body,
      '<button class="btn ghost" type="button" data-act="drawer-close">取消</button>' +
      '<button class="btn" type="button" id="chGo" style="flex:1">发起检定</button>', { kind: 'check' });

    var q = $('#chQ');
    var list = $('#chList');
    if (q && list) {
      q.addEventListener('input', function () {
        list.innerHTML = checkListHTML(rows, q.value);
      });
    }
    var go = $('#chGo');
    if (go) go.addEventListener('click', function () { submitCheck(go); });
    var tg = $('#chTarget');
    if (tg) tg.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); submitCheck(go); }
    });
  }

  function pickCheckSkill(el) {
    var name = el.dataset.skill || '';
    var target = el.dataset.target || '';
    S.drawerPick = name;
    var sk = $('#chSkill'), tg = $('#chTarget');
    if (sk) sk.value = name;
    if (tg) {
      if (!tg.value || tg.dataset.auto !== '0') tg.value = target;
      tg.dataset.auto = '0';
      try { tg.focus(); tg.select(); } catch (e) {}
    }
    paintPicks(name);
  }

  function submitCheck(btn) {
    var skEl = $('#chSkill'), tgEl = $('#chTarget');
    var skill = (skEl && skEl.value ? skEl.value.trim() : '') || S.drawerPick || '';
    var target = tgEl && tgEl.value ? parseInt(tgEl.value, 10) : NaN;
    if (!skill) { toast('先选一个技能', 'err'); if (skEl) skEl.focus(); return; }
    if (!isFinite(target)) { toast('填一个目标值', 'err'); if (tgEl) tgEl.focus(); return; }
    target = Math.max(1, Math.min(100, target));

    withBusy(btn, function () {
      return api(roomUrl('/check'), { method: 'POST', body: { pid: S.pid, skill: skill, target: target } })
        .then(function (j) {
          var id = (j && j.id != null) ? j.id : ('t' + Date.now());
          S.optChecks[String(id)] = true;
          closeDrawer();
          appendMsg({ id: null, checkId: id, kind: 'check', skill: skill, target: target,
            by: myName(), pid: S.pid });
          scrollMsgs();
          toast('已发起检定：' + skill + ' ' + target);
        }, function (e) { fail('发起检定失败', e); });
    });
  }

  /* 掷检定：胶囊本身可能既是按钮（data-act）又是调用方，双重锁防连点 */
  function doCheckRoll(id, btn) {
    if (!S.code) return;
    var key = String(id);
    if (S.rollLock[key]) return;
    S.rollLock[key] = true;
    if (btn) { btn.classList.add('loading'); btn.disabled = true; }
    var idv = /^\d+$/.test(key) ? Number(key) : key;
    api(roomUrl('/check/roll'), { method: 'POST', body: { pid: S.pid, id: idv } })
      .then(function (j) {
        var el = findCheckEl(key);
        if (!el) { toast((j && j.text) || '已掷'); return; }
        fillCheck(el, {
          checkId: key,
          skill: el.dataset.skill || '',
          target: el.dataset.target || null,
          level: j && j.level,
          roll: j && j.roll,
          text: j && j.text,
          pid: S.pid
        });
        scrollMsgs();
      }, function (e) {
        fail('投骰失败', e);
        S.rollLock[key] = false;
        if (btn) { btn.classList.remove('loading'); btn.disabled = false; }
      });
  }

  /* ===== 13. 手记 / 团记 / 掷骰 / 悄悄话 / 重开 / 设置 / 在场 ===== */

  function openNote() {
    if (!S.code) return;
    var body = '' +
      '<div class="field"><label>手记（只写给你自己，也可以给 KP 看）</label>' +
      '<textarea id="ntText" rows="6" maxlength="2000" placeholder="10:40，走廊尽头第三扇门后面有拖东西的声音。别一个人进去。"></textarea></div>' +
      '<p class="state">手记会记在团记里，不会触发 KP 回复。</p>';
    openDrawer('写手记', body,
      '<button class="btn ghost" type="button" data-act="drawer-close">取消</button>' +
      '<button class="btn" type="button" id="ntGo" style="flex:1">记下</button>', { kind: 'note' });
    var go = $('#ntGo'), tx = $('#ntText');
    var submit = function () {
      var t = ($('#ntText') || {}).value ? $('#ntText').value.trim() : '';
      if (!t) { toast('手记是空的', 'err'); return; }
      withBusy(go, function () {
        return api(roomUrl('/note'), { method: 'POST', body: { pid: S.pid, text: t } })
          .then(function () {
            closeDrawer();
            /* 乐观落地；若服务端也把 note 推进消息流，appendMsg 会按文本吞掉回显 */
            S.noteEcho = { text: t, ts: Date.now() };
            appendMsg({ kind: 'note', name: myName(), text: t, ts: Date.now() / 1000, id: null, local: true });
            scrollMsgs();
            toast('手记已记下');
          }, function (e) { fail('手记保存失败', e); });
      });
    };
    if (go) go.addEventListener('click', submit);
    if (tx) tx.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.isComposing) { e.preventDefault(); submit(); }
    });
  }

  /* 把团记 md 排成 .journal 里的结构化块（styles.css 的 .journal h2 / > div / blockquote 都吃得下） */
  function stripInline(s) {
    return String(s || '').replace(/\*\*/g, '').replace(/`/g, '').replace(/__(.+?)__/g, '$1');
  }

  function renderJournal(md) {
    var box = document.createElement('div');
    box.className = 'journal';
    var lines = String(md || '').split(/\r?\n/);
    var para = [];
    var list = null;
    var flush = function () {
      if (!para.length) return;
      var d = document.createElement('div');
      d.textContent = para.join(' ');
      box.appendChild(d);
      para = [];
    };
    var closeList = function () { list = null; };
    var m;

    lines.forEach(function (raw) {
      var trimmed = String(raw || '').replace(/\s+$/, '').trim();
      if (!trimmed) { flush(); closeList(); return; }

      if ((m = trimmed.match(/^(#{1,3})\s+(.*)$/))) {
        flush(); closeList();
        var h = document.createElement('h' + m[1].length);
        h.textContent = stripInline(m[2]);
        box.appendChild(h);
        return;
      }
      if (/^(-{3,}|\*{3,}|_{3,}|={3,})$/.test(trimmed)) {
        flush(); closeList();
        box.appendChild(document.createElement('hr'));
        return;
      }
      if ((m = trimmed.match(/^>\s?(.*)$/))) {
        flush(); closeList();
        var bq = document.createElement('blockquote');
        bq.textContent = stripInline(m[1]);
        box.appendChild(bq);
        return;
      }
      if ((m = trimmed.match(/^[-*+]\s+(.*)$/))) {
        flush();
        if (!list || list.tagName !== 'UL') { list = document.createElement('ul'); box.appendChild(list); }
        var li = document.createElement('li');
        li.textContent = stripInline(m[1]);
        list.appendChild(li);
        return;
      }
      if ((m = trimmed.match(/^\d+[.)]\s+(.*)$/))) {
        flush();
        if (!list || list.tagName !== 'OL') { list = document.createElement('ol'); box.appendChild(list); }
        var li2 = document.createElement('li');
        li2.textContent = stripInline(m[1]);
        list.appendChild(li2);
        return;
      }
      closeList();
      para.push(stripInline(trimmed));
    });
    flush();
    return box;
  }

  function openLog() {
    if (!S.code) return;
    S.logText = '';
    var body = '<div class="state" id="logBox">正在读取团记…</div>';
    openDrawer('团记 · CASE ' + esc(S.code), body,
      '<button class="btn ghost" type="button" id="logCopy">复制</button>' +
      '<button class="btn" type="button" id="logDl" style="flex:1">下载</button>', { kind: 'log' });

    var copyBtn = $('#logCopy'), dlBtn = $('#logDl');
    if (dlBtn) dlBtn.addEventListener('click', function () {
      if (!S.logText) { toast('还没读完，稍等一下', 'err'); return; }
      download('CASE-' + S.code + '.md', S.logText, 'text/markdown');
      toast('已下载');
    });
    if (copyBtn) copyBtn.addEventListener('click', function () {
      if (!S.logText) { toast('还没读完，稍等一下', 'err'); return; }
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(S.logText).then(function () { toast('已复制'); },
          function () { toast('复制失败', 'err'); });
      } else {
        toast('这个浏览器不支持自动复制', 'err');
      }
    });

    apiText(roomUrl('/log') + '?format=md').then(function (md) {
      S.logText = md || '';
      var box = $('#logBox');
      if (!box) return;
      if (!S.logText.trim()) {
        box.className = 'state';
        box.textContent = '这份团记还是空的。';
        return;
      }
      var view = renderJournal(S.logText);
      box.parentNode.replaceChild(view, box);
    }, function (e) {
      var box = $('#logBox');
      if (box) { box.className = 'state err'; box.textContent = '读取团记失败：' + e.message; }
    });
  }

  function openDice() {
    if (!S.code) return;
    var opts = ['1d100', '1d20', '1d10', '1d6', '2d6', '3d6', '1d8', '1d4'];
    var body = '' +
      '<div class="dice-grid" style="display:grid;grid-template-columns:repeat(4,1fr);gap:var(--s2,8px)">' +
      opts.map(function (o) {
        return '<button class="btn ghost" type="button" data-act="dice" data-f="' + esc(o) + '">' + esc(o) + '</button>';
      }).join('') +
      '</div>' +
      '<div class="field" style="margin-top:var(--s3,12px)"><label>自定义</label>' +
      '<div class="row"><input id="dCustom" placeholder="1d100+10" autocomplete="off">' +
      '<button class="btn sm" type="button" id="dGo">掷</button></div></div>' +
      '<p class="state">COC 用 1d100：≤技能值成功，≤半值困难，≤1/5 极难，96–100 大失败。</p>';
    openDrawer('掷骰', body, null, { kind: 'dice' });
    var go = $('#dGo'), cs = $('#dCustom');
    var submit = function () {
      var f = cs && cs.value ? cs.value.trim() : '';
      if (!f) { toast('写个公式，例如 1d100', 'err'); return; }
      withBusy(go, function () { return doRoll(f); });
    };
    if (go) go.addEventListener('click', submit);
    if (cs) cs.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); submit(); }
    });
  }

  function doRoll(formula) {
    return api(roomUrl('/roll'), { method: 'POST', body: { pid: S.pid, formula: formula } })
      .then(function (j) {
        closeDrawer();
        if (j && j.text) toast(j.text);
      }, function (e) { fail('掷骰失败', e); });
  }

  function toggleWhisper() {
    S.whisper = !S.whisper;
    var b = $('#tWhisper');
    if (b) { b.classList.toggle('on', S.whisper); b.setAttribute('aria-pressed', S.whisper ? 'true' : 'false'); }
    var inp = $('#inp');
    if (inp) inp.placeholder = S.whisper ? '只对 KP 说' : '你的行动';
    toast(S.whisper ? '悄悄话：只有 KP 看到' : '已切回公开');
  }

  function openReset() {
    if (!S.code) return;
    var body = '' +
      '<div class="state">会清空这个房间的全部消息与检定记录，重开这一幕。场景、线索、人物备注、角色卡都保留。</div>' +
      '<div class="state">想留个底就先导出团记。</div>';
    openDrawer('重开这一幕', body,
      '<button class="btn ghost" type="button" data-act="drawer-close">算了</button>' +
      '<button class="btn danger" type="button" id="rsGo" style="flex:1">清空记录</button>', { kind: 'reset' });
    var go = $('#rsGo');
    if (go) go.addEventListener('click', function () {
      armed(go, '再点一次确认清空', function () {
        withBusy(go, function () {
          return api(roomUrl('/reset'), { method: 'POST', body: {} }).then(function () {
            closeDrawer();
            S.lastId = 0;
            S.seen = new Set();
            S.optChecks = {};
            S.checkResults = {};
            clearStream();
            var box = $('#msgs');
            if (box) box.innerHTML = '';
            disconnect();
            loadState().then(function () { connect(); });
            toast('已重开');
          }, function (e) { fail('重开失败', e); });
        });
      });
    });
  }

  function openRoster() {
    if (!S.code) return;
    var ps = (S.state && S.state.players) || [];
    var body = ps.length ? '<div class="list">' + ps.map(function (p) {
      var role = p.pid === S.pid ? '你' : (p.bot ? 'AI 同伴' : '玩家');
      var sheet = p.sheet || (p.pid === S.pid ? (S.sheet || readSheet()) : null);
      var sh = sheet && sheet.derived;
      var stats = '';
      if (sh) {
        stats = 'HP ' + esc(sh.hp == null ? '—' : sh.hp) + ' · SAN ' + esc(sh.san == null ? '—' : sh.san) +
          ' · MP ' + esc(sh.mp == null ? '—' : sh.mp);
      } else {
        stats = '无角色卡';
      }
      return '<div>' +
        '<span class="t">' + esc(p.name) + '</span>' +
        '<span class="m">' + role + '</span>' +
        '<span class="v num">' + stats + '</span>' +
        '</div>';
    }).join('') + '</div>' : '<div class="state">没有人在场。</div>';
    openDrawer('在场', body + '<p class="state">同伴由模型扮演，点「推进」时他们会先开口。</p>',
      '<button class="btn ghost wide" type="button" data-act="drawer-close">关闭</button>', { kind: 'roster' });
  }

  function openSettings() {
    api('/api/config').catch(function () { return {}; }).then(function (c) {
      var body = '' +
        '<div class="field"><label>API 地址</label>' +
        '<input id="cBase" value="' + esc(c.baseUrl || '') + '" placeholder="https://api.deepseek.com/v1"></div>' +
        '<div class="field"><label>Key</label>' +
        '<input id="cKey" type="password" placeholder="' + (c.hasKey ? '已保存，留空不改' : 'sk-...') + '"></div>' +
        '<div class="field"><label>模型</label>' +
        '<input id="cModel" value="' + esc(c.model || '') + '" placeholder="deepseek-chat"></div>' +
        '<div class="field"><label>代理</label>' +
        '<input id="cProxy" value="' + esc(c.proxy || '') + '" placeholder="http://127.0.0.1:7890"></div>' +
        '<p class="state">Key 只存在本机 config.json，不会下发到手机。</p>';
      openDrawer('AI 接口', body,
        '<button class="btn ghost" type="button" id="cTest">测试</button>' +
        '<button class="btn" type="button" id="cSave" style="flex:1">保存</button>', { kind: 'settings' });

      var payload = function () {
        var o = {
          baseUrl: ($('#cBase') || {}).value ? $('#cBase').value.trim() : '',
          model: ($('#cModel') || {}).value ? $('#cModel').value.trim() : '',
          proxy: ($('#cProxy') || {}).value ? $('#cProxy').value.trim() : ''
        };
        var k = ($('#cKey') || {}).value ? $('#cKey').value.trim() : '';
        if (k) o.apiKey = k;
        return o;
      };

      var sv = $('#cSave'), ts = $('#cTest');
      if (sv) sv.addEventListener('click', function () {
        withBusy(sv, function () {
          return api('/api/config', { method: 'POST', body: payload() }).then(function () {
            toast('已保存');
            closeDrawer();
          }, function (e) { fail('保存失败', e); });
        });
      });
      if (ts) ts.addEventListener('click', function () {
        withBusy(ts, function () {
          return api('/api/config', { method: 'POST', body: payload() }).then(function () {
            return api('/api/selftest', { method: 'POST', timeout: 60000 });
          }).then(function (j) {
            toast(j.ok ? ('连接正常 · ' + (j.model || '')) : ('失败 · ' + (j.error || '')), j.ok ? '' : 'err');
          }, function (e) { toast('失败 · ' + e.message, 'err'); });
        });
      });
    });
  }

  /* ===== 14. 事件委托与静态绑定 ===== */

  var ACTIONS = {
    'pick-mod': function (el) { pickModule(el.dataset.id); },
    'resume': function (el) { resume(el.dataset.code); },
    'arc-menu': function (el, ev) { if (ev) ev.stopPropagation(); openArcMenu(el.dataset.code); },
    'arc-rename': function (el) { openArcRename(el.dataset.code); },
    'arc-export': function (el) { exportRoom(el.dataset.code); },
    'arc-del': function (el) { deleteRoom(el.dataset.code, el); },
    'drawer-close': function () { closeDrawer(); },
    'scene-edit': function () { openScene(); },
    'clue-toggle': function (el) { toggleClue(el.dataset.id); },
    'clue-del': function (el, ev) { if (ev) ev.stopPropagation(); deleteClue(el.dataset.id); },
    'npc-edit': function (el) { openNpc(el.dataset.name); },
    'npc-new': function () { openNpc(''); },
    'check-pick': function (el) { pickCheckSkill(el); },
    'check-roll': function (el, ev) { if (ev) ev.stopPropagation(); doCheckRoll(el.dataset.check, el); },
    'dice': function (el) { withBusy(el, function () { return doRoll(el.dataset.f); }); },
    'side-clue-add': function () { addClue('#sideClueIn', $('#sideClueBtn')); }
  };

  function findAction(node) {
    if (!node) return null;
    if (node.closest) return node.closest('[data-act]');
    var n = node;
    while (n && n !== document && n.nodeType === 1) {
      if (n.dataset && n.dataset.act) return n;
      n = n.parentNode;
    }
    return null;
  }

  function bindDelegates() {
    document.addEventListener('click', function (ev) {
      var el = findAction(ev.target);
      if (!el) return;
      var fn = ACTIONS[el.dataset.act];
      if (!fn) return;
      if (el.tagName !== 'INPUT' && el.tagName !== 'TEXTAREA') ev.preventDefault();
      fn(el, ev);
    });

    /* 抽屉遮罩 */
    var drawer = $('#drawer');
    if (drawer) {
      drawer.addEventListener('click', function (ev) {
        if (ev.target === drawer) closeDrawer();
      });
    }

    /* Esc 关抽屉；Enter 触发 data-act 元素 */
    document.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape' && S.drawerOpen) { ev.preventDefault(); closeDrawer(); return; }
      if (ev.key === 'Enter' && !S.drawerOpen) {
        var t = ev.target;
        if (!t || !t.dataset || !t.dataset.act) return;
        if (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'BUTTON') return;
        ev.preventDefault();
        t.click();
      }
    });

    /* 长按：存档管理 / 删除线索 */
    var holdTimer = 0;
    var holdEl = null;
    var holdFired = false;
    var startX = 0, startY = 0;

    var cancelHold = function () {
      if (holdTimer) { clearTimeout(holdTimer); holdTimer = 0; }
      holdEl = null;
    };

    document.addEventListener('pointerdown', function (ev) {
      var el = ev.target && ev.target.closest ? ev.target.closest('[data-hold]') : null;
      if (!el) { cancelHold(); return; }
      if (ev.target.closest('.del, .arc-more')) { cancelHold(); return; }
      holdEl = el;
      holdFired = false;
      startX = ev.clientX;
      startY = ev.clientY;
      holdTimer = setTimeout(function () {
        holdTimer = 0;
        if (!holdEl) return;
        holdFired = true;
        var act = holdEl.dataset.hold;
        if (act === 'arc-menu') openArcMenu(holdEl.dataset.code);
        else if (act === 'clue-del') deleteClue(holdEl.dataset.id);
        holdEl = null;
      }, 620);
    }, true);

    document.addEventListener('pointermove', function (ev) {
      if (!holdTimer) return;
      if (Math.abs(ev.clientX - startX) > 10 || Math.abs(ev.clientY - startY) > 10) cancelHold();
    }, true);

    document.addEventListener('pointerup', function () { cancelHold(); }, true);
    document.addEventListener('pointercancel', function () { cancelHold(); }, true);

    /* 长按后吞掉随之而来的 click，避免同时切换 done */
    document.addEventListener('click', function (ev) {
      if (holdFired) {
        holdFired = false;
        ev.stopPropagation();
        ev.preventDefault();
      }
    }, true);
  }

  function bindStatic() {
    on('#btnStart', 'click', startSolo);
    on('#btnStartM', 'click', startSolo);
    on('#btnSet', 'click', openSettings);
    on('#btnRoster', 'click', openRoster);
    on('#btnMenu', 'click', function () { openSide(); });
    on('#btnLog', 'click', openLog);
    on('#btnSheet', 'click', function () { location.href = '/sheet.html'; });
    on('#btnSheetHome', 'click', function () { location.href = '/sheet.html'; });
    on('#sceneEdit', 'click', openScene);
    on('#clueAddBtn', 'click', function () { addClue('#clueInput', $('#clueAddBtn')); });
    on('#btnSend', 'click', sendSay);
    on('#tRoll', 'click', openDice);
    on('#tAdv', 'click', function (e) { advance(e.currentTarget); });
    on('#tNext', 'click', function (e) { nextAct(e.currentTarget); });
    on('#tCheck', 'click', openCheck);
    on('#tNote', 'click', openNote);
    on('#tClue', 'click', focusClue);
    on('#tWhisper', 'click', toggleWhisper);
    on('#tReset', 'click', openReset);

    /* 同伴数 */
    var seg = $('#segComp');
    if (seg) {
      $$('button', seg).forEach(function (b) {
        b.addEventListener('click', function () {
          S.companions = parseInt(b.dataset.n, 10) || 0;
          $$('button', seg).forEach(function (x) { x.classList.toggle('on', x === b); });
          updatePickBar();
        });
      });
    }

    /* 线索输入 */
    var ci = $('#clueInput');
    if (ci) {
      ci.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' && !e.isComposing && !S.composing) {
          e.preventDefault();
          addClue('#clueInput', $('#clueAddBtn'));
        }
      });
    }

    /* 输入框：Enter 发送 / Shift+Enter 换行 / 中文输入法不误发 */
    var inp = $('#inp');
    if (inp) {
      inp.addEventListener('compositionstart', function () { S.composing = true; });
      inp.addEventListener('compositionend', function () {
        /* 选词后紧跟的回车（确认候选）也会走 keydown，压 60ms 再放开 */
        setTimeout(function () { S.composing = false; }, 60);
      });
      inp.addEventListener('keydown', function (e) {
        if (e.key !== 'Enter') return;
        if (e.isComposing || S.composing || e.keyCode === 229) return;
        if (e.shiftKey) return; /* 换行 */
        e.preventDefault();
        sendSay();
      });
      inp.addEventListener('input', growInp);
      inp.addEventListener('blur', function () { S.composing = false; });
    }

    /* 首页输入留存 */
    var nm = $('#meName'), ch = $('#meChar');
    var t = 0;
    var saveHome = function () {
      if (nm) localStorage.setItem('aitrpg.name', nm.value.trim());
      if (ch) localStorage.setItem('aitrpg.char', ch.value.trim());
    };
    var debounced = function () { clearTimeout(t); t = setTimeout(saveHome, 400); };
    if (nm) { nm.addEventListener('input', debounced); nm.addEventListener('change', saveHome); }
    if (ch) { ch.addEventListener('input', debounced); ch.addEventListener('change', saveHome); }

    /* 回到前台：补状态、补连接 */
    document.addEventListener('visibilitychange', function () {
      if (document.hidden) return;
      renderCharBox();
      if (!S.code) { loadArchives(); return; }
      if (!S.es) connect();
      loadState();
    });

    /* 从角色卡页返回：刷新摘要（改完卡要立刻能看到） */
    window.addEventListener('focus', renderCharBox);
    window.addEventListener('pageshow', function () { renderCharBox(); });
  }

  /* ===== 15. 启动 ===== */

  function autoResumeFromQuery() {
    var rc = (QS.get('room') || '').toUpperCase();
    if (/^[A-Z0-9]{4,8}$/.test(rc)) { resume(rc); return true; }
    return false;
  }

  function boot() {
    S.sheet = readSheet();

    var nm = $('#meName'), ch = $('#meChar');
    if (nm) nm.value = localStorage.getItem('aitrpg.name') || '';
    if (ch) ch.value = localStorage.getItem('aitrpg.char') || '';
    renderCharBox();

    bindDelegates();
    bindStatic();
    growInp();

    loadModules();
    loadArchives();

    /* 首页闲着时刷新存档（不在房间里） */
    setInterval(function () { if (!S.code && !document.hidden) loadArchives(); }, 12000);

    autoResumeFromQuery();

    window.addEventListener('beforeunload', function () { disconnect(); });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();

  /* 调试入口（lead 联调用） */
  window.__trpg = {
    S: S,
    api: api,
    toast: toast,
    openDrawer: openDrawer,
    closeDrawer: closeDrawer,
    loadState: loadState,
    renderAll: function () { if (S.state) applyState(S.state); }
  };
})();
