/* ==========================================================================
   角色卡编辑器 · CoC 7E（v2）
   所有权：C · 交互。DOM 由 lead 的 web/sheet.html 提供，样式由 B 的 sheet.css 负责。
   骨架里的 onclick="back()/rollAll()/..." 需要全局函数，所以本文件不使用 IIFE 包裹。

   localStorage 约定（与 app.js / 后端一致，不许改）：
     aitrpg.sheet      导出的角色卡对象（{name,occupation,attrs,derived,skills,cur,...}）
     aitrpg.sheetRaw   编辑器内部完整状态（含 occ id、自定义技能、tab 等）
   分段：
     1 数据表（属性 / 技能 / 职业 / 姓名库）
     2 状态与随机
     3 派生与点数计算
     4 渲染
     5 交互
     6 导出 / 保存 / 同步房间
     7 启动
   ========================================================================== */

/* ===== 1. 数据表 ===== */

var ATTR_DEF = [
  { k: 'STR', n: '力量' }, { k: 'CON', n: '体质' }, { k: 'SIZ', n: '体型' }, { k: 'DEX', n: '敏捷' },
  { k: 'APP', n: '外貌' }, { k: 'INT', n: '智力' }, { k: 'POW', n: '意志' }, { k: 'EDU', n: '教育' }
];

var SKILLS = [
  ['会计', 'accounting', 5, '知识'], ['人类学', 'anthropology', 1, '知识'], ['估价', 'appraise', 5, '知识'],
  ['考古学', 'archaeology', 1, '知识'], ['博物学', 'natural', 10, '知识'], ['历史', 'history', 5, '知识'],
  ['法律', 'law', 5, '知识'], ['图书馆使用', 'library', 20, '知识'], ['医学', 'medicine', 1, '知识'],
  ['神秘学', 'occult', 5, '知识'], ['精神分析', 'psychoanalysis', 1, '知识'], ['心理学', 'psychology', 10, '知识'],
  ['科学(生物)', 'science_bio', 1, '知识'], ['科学(化学)', 'science_chem', 1, '知识'],
  ['科学(物理)', 'science_phy', 1, '知识'], ['追踪', 'track', 10, '知识'],

  ['魅惑', 'charm', 15, '交涉'], ['话术', 'fasttalk', 5, '交涉'], ['恐吓', 'intimidate', 15, '交涉'],
  ['说服', 'persuade', 10, '交涉'], ['信用评级', 'credit', 0, '交涉'],

  ['攀爬', 'climb', 20, '行动'], ['闪避', 'dodge', 'DEX/2', '行动'], ['跳跃', 'jump', 20, '行动'],
  ['潜行', 'stealth', 20, '行动'], ['游泳', 'swim', 20, '行动'], ['投掷', 'throw', 20, '行动'],
  ['骑术', 'ride', 5, '行动'], ['汽车驾驶', 'drive_auto', 20, '行动'], ['驾驶(船)', 'drive_boat', 1, '行动'],
  ['驾驶(飞行器)', 'pilot', 1, '行动'],

  ['格斗(斗殴)', 'fight_brawl', 25, '战斗'], ['格斗(斧)', 'fight_axe', 15, '战斗'],
  ['格斗(剑)', 'fight_sword', 20, '战斗'], ['格斗(矛)', 'fight_spear', 20, '战斗'],
  ['射击(手枪)', 'fire_pistol', 20, '战斗'], ['射击(步枪/霰弹)', 'fire_rifle', 25, '战斗'],

  ['急救', 'firstaid', 30, '技术'], ['锁匠', 'locksmith', 1, '技术'], ['机械维修', 'mech', 10, '技术'],
  ['电气维修', 'electric', 10, '技术'], ['电子学', 'electronics', 1, '技术'], ['摄影', 'photo', 5, '技术'],
  ['妙手', 'sleight', 10, '技术'], ['侦查', 'spot', 25, '技术'], ['聆听', 'listen', 20, '技术'],
  ['导航', 'navigate', 10, '技术'], ['操作重型机械', 'heavy', 1, '技术'], ['乔装', 'disguise', 5, '技术'],
  ['爆破', 'demolition', 1, '技术'], ['读唇', 'lipread', 1, '技术'], ['潜水', 'diving', 1, '技术'],

  ['母语', 'lang_native', 'EDU', '语言'], ['外语(英语)', 'lang_en', 1, '语言'],
  ['外语(拉丁语)', 'lang_latin', 1, '语言'], ['克苏鲁神话', 'cthulhu', 0, '语言']
];

var OCCS = [
  { id: 'antiquarian', n: '古董商', pts: 'EDU*4', occ: ['appraise', 'history', 'library', 'lang_en', 'spot', 'persuade', 'accounting', 'occult'] },
  { id: 'author', n: '作家', pts: 'EDU*4', occ: ['lang_native', 'history', 'library', 'psychology', 'spot', 'persuade', 'occult', 'fasttalk'] },
  { id: 'detective', n: '私家侦探', pts: 'EDU*2+DEX*2', occ: ['spot', 'listen', 'psychology', 'persuade', 'fasttalk', 'locksmith', 'stealth', 'fight_brawl'] },
  { id: 'doctor', n: '医生', pts: 'EDU*4', occ: ['medicine', 'firstaid', 'psychoanalysis', 'science_bio', 'science_chem', 'psychology', 'listen', 'spot'] },
  { id: 'reporter', n: '记者', pts: 'EDU*4', occ: ['fasttalk', 'persuade', 'spot', 'listen', 'library', 'psychology', 'photo', 'stealth'] },
  { id: 'professor', n: '教授', pts: 'EDU*4', occ: ['library', 'history', 'occult', 'lang_latin', 'anthropology', 'psychology', 'spot', 'persuade'] },
  { id: 'cop', n: '警探', pts: 'EDU*2+DEX*2', occ: ['spot', 'listen', 'psychology', 'intimidate', 'fire_pistol', 'fight_brawl', 'law', 'drive_auto'] },
  { id: 'soldier', n: '退伍军人', pts: 'EDU*2+DEX*2', occ: ['fire_rifle', 'fire_pistol', 'fight_brawl', 'dodge', 'stealth', 'firstaid', 'navigate', 'climb'] },
  { id: 'clergy', n: '牧师', pts: 'EDU*4', occ: ['lang_latin', 'occult', 'psychology', 'persuade', 'listen', 'history', 'library', 'firstaid'] },
  { id: 'psychologist', n: '心理咨询师', pts: 'EDU*4', occ: ['psychology', 'psychoanalysis', 'listen', 'persuade', 'library', 'medicine', 'spot', 'fasttalk'] },
  { id: 'photographer', n: '摄影师', pts: 'EDU*4', occ: ['photo', 'spot', 'sleight', 'stealth', 'library', 'climb', 'fasttalk', 'listen'] },
  { id: 'librarian', n: '图书馆员', pts: 'EDU*4', occ: ['library', 'history', 'occult', 'lang_latin', 'accounting', 'spot', 'listen', 'persuade'] },
  { id: 'criminal', n: '黑帮成员', pts: 'EDU*2+DEX*2', occ: ['stealth', 'locksmith', 'sleight', 'intimidate', 'fasttalk', 'fire_pistol', 'fight_brawl', 'spot'] },
  { id: 'occultist', n: '神秘学家', pts: 'EDU*4', occ: ['occult', 'library', 'anthropology', 'lang_latin', 'history', 'psychology', 'spot', 'persuade'] },
  { id: 'drifter', n: '流浪者', pts: 'EDU*2+DEX*2', occ: ['stealth', 'listen', 'spot', 'navigate', 'climb', 'firstaid', 'fasttalk', 'dodge'] },
  { id: 'pilot', n: '飞行员', pts: 'EDU*2+DEX*2', occ: ['pilot', 'navigate', 'mech', 'electric', 'spot', 'listen', 'science_phy', 'firstaid'] }
];

var SKILL_MAP = {};
SKILLS.forEach(function (row) { SKILL_MAP[row[1]] = { n: row[0], k: row[1], b: row[2], cat: row[3] }; });

var SURNAME = ['林', '陈', '沈', '顾', '周', '吴', '许', '叶', '苏', '陆', '何', '唐', '温', '江', '罗', '简', '裴', '秦'];
var GIVEN = ['岸', '晚', '昼', '青', '岚', '书', '默', '禾', '川', '砚', '矜', '澈', '梧', '迟', '野', '寒', '烛', '昀', '若', '白'];
var HOMES = ['波士顿', '阿卡姆', '普罗维登斯', '纽约', '新奥尔良', '伦敦', '上海', '香港', '北平'];

var SHEET_KEY = 'aitrpg.sheet';
var RAW_KEY = 'aitrpg.sheetRaw';

/* ===== 2. 状态与随机 ===== */

var S = null;
var curTab = '全部';

function $(sel) { return document.querySelector(sel); }
function $$(sel) { return Array.prototype.slice.call(document.querySelectorAll(sel)); }
var ESC_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return ESC_MAP[c]; }); }

function d(n, faces) { var s = 0; for (var i = 0; i < n; i++) s += 1 + Math.floor(Math.random() * faces); return s; }
function r3() { return d(3, 6) * 5; }
function r2() { return (d(2, 6) + 6) * 5; }

function freshAttr() {
  return { STR: r3(), CON: r3(), SIZ: r2(), DEX: r3(), APP: r3(), INT: r2(), POW: r3(), EDU: r2(), LUCK: r3() };
}
function randName() {
  return SURNAME[Math.floor(Math.random() * SURNAME.length)] + GIVEN[Math.floor(Math.random() * GIVEN.length)];
}
function newSheet() {
  return {
    name: randName(), occ: OCCS[0].id, age: 22 + Math.floor(Math.random() * 18),
    sex: Math.random() < 0.5 ? '男' : '女', home: HOMES[Math.floor(Math.random() * HOMES.length)],
    attrs: freshAttr(), skills: {}, custom: [],
    look: '', idea: '', person: '', place: '', item: '', trait: '',
    cur: { hp: null, san: null, mp: null }
  };
}

/* ===== 3. 派生与点数 ===== */

function occOf() {
  for (var i = 0; i < OCCS.length; i++) if (OCCS[i].id === S.occ) return OCCS[i];
  return OCCS[0];
}
function baseOf(k) {
  var s = SKILL_MAP[k];
  if (!s) return 0;
  if (s.b === 'DEX/2') return Math.floor(S.attrs.DEX / 2);
  if (s.b === 'EDU') return S.attrs.EDU;
  return s.b;
}
function derived() {
  var a = S.attrs;
  var hp = Math.floor((a.CON + a.SIZ) / 10);
  var mp = Math.floor(a.POW / 5);
  var san = a.POW;
  var mov = 8;
  if (a.DEX < a.SIZ && a.STR < a.SIZ) mov = 7;
  else if (a.STR > a.SIZ && a.DEX > a.SIZ) mov = 9;
  var sum = a.STR + a.SIZ;
  var db = '0', build = 0;
  if (sum <= 64) { db = '−2'; build = -2; }
  else if (sum <= 84) { db = '−1'; build = -1; }
  else if (sum <= 124) { db = '0'; build = 0; }
  else if (sum <= 164) { db = '+1D4'; build = 1; }
  else if (sum <= 204) { db = '+1D6'; build = 2; }
  else if (sum <= 284) { db = '+2D6'; build = 3; }
  else if (sum <= 364) { db = '+3D6'; build = 4; }
  else if (sum <= 444) { db = '+4D6'; build = 5; }
  else { db = '+5D6'; build = 6; }
  return { hp: hp, mp: mp, san: san, mov: mov, db: db, build: build };
}
function occPoints() {
  var o = occOf(), a = S.attrs;
  var occ = 0;
  o.pts.split('+').forEach(function (t) {
    t = t.trim();
    if (t === 'EDU*4') occ += a.EDU * 4;
    else if (t === 'EDU*2') occ += a.EDU * 2;
    else if (t === 'DEX*2') occ += a.DEX * 2;
    else if (t === 'INT*2') occ += a.INT * 2;
  });
  return { occ: occ, interest: a.INT * 2 };
}
function spent() {
  var occSet = {};
  occOf().occ.forEach(function (k) { occSet[k] = true; });
  var o = 0, i = 0;
  Object.keys(S.skills).forEach(function (k) {
    if (occSet[k]) o += S.skills[k] | 0; else i += S.skills[k] | 0;
  });
  S.custom.forEach(function (c) { i += c.v | 0; });
  return { occ: o, interest: i };
}
function totalOf(k) { return Math.min(99, baseOf(k) + (S.skills[k] | 0)); }

/* ===== 4. 渲染 ===== */

function render() {
  var D = derived();
  if (S.cur.hp == null) S.cur.hp = D.hp;
  if (S.cur.san == null) S.cur.san = D.san;
  if (S.cur.mp == null) S.cur.mp = D.mp;

  $('#f_name').value = S.name;
  $('#f_age').value = S.age;
  $('#f_sex').value = S.sex;
  $('#f_home').value = S.home;
  $('#f_occ').innerHTML = OCCS.map(function (o) {
    return '<option value="' + o.id + '"' + (o.id === S.occ ? ' selected' : '') + '>' + o.n + '</option>';
  }).join('');

  $('#attrs').innerHTML = ATTR_DEF.map(function (a) {
    var v = S.attrs[a.k];
    return '<button class="attr" type="button" onclick="rerollAttr(\'' + a.k + '\')">' +
      '<div class="k">' + a.n + '</div><div class="v">' + v + '</div>' +
      '<div class="q">' + Math.floor(v / 2) + ' / ' + Math.floor(v / 5) + '</div></button>';
  }).join('') +
    '<button class="attr luck" type="button" onclick="rerollAttr(\'LUCK\')">' +
    '<div class="k">幸运</div><div class="v">' + S.attrs.LUCK + '</div>' +
    '<div class="q">' + Math.floor(S.attrs.LUCK / 2) + ' / ' + Math.floor(S.attrs.LUCK / 5) + '</div></button>';

  renderStats();

  var cats = ['全部', '知识', '交涉', '行动', '战斗', '技术', '语言', '本职'];
  if (cats.indexOf(curTab) < 0) curTab = '全部';
  $('#tabs').innerHTML = cats.map(function (c) {
    return '<button type="button" class="' + (c === curTab ? 'on' : '') + '" onclick="setTab(\'' + c + '\')">' + c + '</button>';
  }).join('');

  var occMap = {};
  occOf().occ.forEach(function (k) { occMap[k] = true; });

  var rows = [];
  SKILLS.forEach(function (row) {
    var n = row[0], k = row[1], cat = row[3];
    if (curTab === '本职' && !occMap[k]) return;
    if (curTab !== '全部' && curTab !== '本职' && cat !== curTab) return;
    var base = baseOf(k), add = S.skills[k] | 0, tot = Math.min(99, base + add);
    var isOcc = !!occMap[k];
    rows.push('<div class="sk' + (isOcc ? ' occ' : '') + '">' +
      '<div class="nm">' + n + (isOcc ? '<i>本职</i>' : '') + '</div>' +
      '<div class="bs">' + base + '</div>' +
      '<input type="number" min="0" max="99" value="' + add + '" aria-label="' + n + '加点" ' +
      'onchange="setSkill(\'' + k + '\',this.value)">' +
      '<div class="tt' + (tot > base ? ' up' : '') + '">' + tot + '</div>' +
      '<div></div>' +
      '</div>');
  });
  S.custom.forEach(function (c, i) {
    rows.push('<div class="sk">' +
      '<div class="nm">' + esc(c.n) + '</div>' +
      '<div class="bs">0</div>' +
      '<input type="number" min="0" max="99" value="' + (c.v | 0) + '" aria-label="' + esc(c.n) + '" ' +
      'onchange="setCustom(' + i + ',this.value)">' +
      '<div class="tt' + (c.v > 0 ? ' up' : '') + '">' + Math.min(99, c.v | 0) + '</div>' +
      '<button class="del" type="button" onclick="delCustom(' + i + ')" aria-label="删除">×</button>' +
      '</div>');
  });
  $('#skills').innerHTML = rows.join('') ||
    '<div class="state" style="padding:var(--s3) 0">这个分类下没有技能。</div>';

  $('#b_look').value = S.look || '';
  $('#b_idea').value = S.idea || '';
  $('#b_person').value = S.person || '';
  $('#b_place').value = S.place || '';
  $('#b_item').value = S.item || '';
  $('#b_trait').value = S.trait || '';
}

/* 只刷新数字区块，不动输入框（避免打字时被重写、光标乱跳） */
function renderStats() {
  var D = derived();
  if (S.cur.hp == null) S.cur.hp = D.hp;
  if (S.cur.san == null) S.cur.san = D.san;
  if (S.cur.mp == null) S.cur.mp = D.mp;

  $('#derived').innerHTML = [
    ['HP', D.hp], ['MP', D.mp], ['SAN', D.san], ['MOV', D.mov], ['DB', D.db], ['Build', D.build]
  ].map(function (r) {
    return '<div class="dv"><div class="k">' + r[0] + '</div><div class="v">' + r[1] + '</div></div>';
  }).join('');

  var P = occPoints(), U = spent();
  var oLeft = P.occ - U.occ, iLeft = P.interest - U.interest;
  $('#pts').innerHTML =
    '<span>职业点 <b>' + P.occ + '</b> 用 ' + U.occ + ' 余 <b class="' + (oLeft < 0 ? 'over' : '') + '">' + oLeft + '</b></span>' +
    '<span>兴趣点 <b>' + P.interest + '</b> 用 ' + U.interest + ' 余 <b class="' + (iLeft < 0 ? 'over' : '') + '">' + iLeft + '</b></span>';

  $('#cur_hp').textContent = S.cur.hp + ' / ' + D.hp;
  $('#cur_san').textContent = S.cur.san + ' / ' + D.san;
  $('#cur_mp').textContent = S.cur.mp + ' / ' + D.mp;
}

/* ===== 5. 交互 ===== */

function onEdit(k, v) {
  if (k === 'age') {
    var n = parseInt(v, 10);
    S.age = isFinite(n) ? Math.max(15, Math.min(90, n)) : 22;
    renderStats(); /* 不整页重绘，避免输入框被写回 */
    return;
  }
  S[k] = v;
}

function onOcc(id) {
  S.occ = id;
  S.skills = {};
  autoSpend();
  render();
}

function rerollAttr(k) {
  S.attrs[k] = (k === 'SIZ' || k === 'INT' || k === 'EDU') ? r2() : r3();
  S.cur = { hp: null, san: null, mp: null };
  render();
}

function rollAttrs() {
  S.attrs = freshAttr();
  S.cur = { hp: null, san: null, mp: null };
  render();
  toast('属性已重掷');
}

function rollAll() {
  var keep = S.name;
  S = newSheet();
  S.name = keep;
  autoSpend();
  render();
  toast('整卡已重掷');
}

function rollName() {
  S.name = randName();
  render();
}

function setTab(c) {
  curTab = c;
  render();
}

function setSkill(k, v) {
  var n = Math.max(0, Math.min(99, parseInt(v, 10) || 0));
  var base = baseOf(k);
  if (base + n > 99) n = 99 - base;
  S.skills[k] = n;
  render();
}

function addCustom() {
  var el = $('#addSkill');
  var raw = (el.value || '').trim();
  if (!raw) return;
  var m = raw.match(/^(.*?)\s+(\d{1,2})$/);
  var n = m ? m[1].trim() : raw;
  var v = m ? parseInt(m[2], 10) : 0;
  if (!n) return;
  S.custom.push({ n: n, v: Math.max(0, Math.min(99, v)) });
  el.value = '';
  render();
}

function setCustom(i, v) {
  if (!S.custom[i]) return;
  S.custom[i].v = Math.max(0, Math.min(99, parseInt(v, 10) || 0));
  render();
}

function delCustom(i) {
  S.custom.splice(i, 1);
  render();
}

var PRIORITY = ['spot', 'listen', 'library', 'psychology', 'dodge', 'persuade', 'fasttalk', 'stealth',
  'firstaid', 'medicine', 'occult', 'fight_brawl', 'fire_pistol', 'fire_rifle', 'credit', 'locksmith',
  'climb', 'photo', 'mech', 'electric', 'navigate', 'lang_native', 'lang_latin', 'lang_en',
  'psychoanalysis', 'history', 'law'];
function idxOf(k) {
  var i = PRIORITY.indexOf(k);
  return i < 0 ? -1 : (100 - i);
}

function autoSpend() {
  var occSet = occOf().occ.slice();
  var P = occPoints();
  S.skills = {};

  var pool = P.occ;
  var order = occSet.slice().sort(function (a, b) { return idxOf(b) - idxOf(a); });
  var target = {};
  order.forEach(function (k) { target[k] = 0; });
  var guard = 0;
  while (pool > 0 && guard++ < 4000) {
    for (var i = 0; i < order.length; i++) {
      if (pool <= 0) break;
      var k = order[i];
      var cap = 99 - baseOf(k);
      if (target[k] >= cap) continue;
      var step = target[k] < 50 ? 10 : (target[k] < 70 ? 5 : 2);
      var add = Math.min(step, pool, cap - target[k]);
      if (add <= 0) continue;
      target[k] += add;
      pool -= add;
    }
  }
  order.forEach(function (k) { S.skills[k] = target[k] || 0; });

  var ip = P.interest;
  var util = ['spot', 'listen', 'library', 'psychology', 'dodge', 'stealth', 'firstaid', 'persuade', 'photo', 'climb', 'locksmith'];
  util.forEach(function (k) {
    if (ip <= 0) return;
    if (occSet.indexOf(k) >= 0) return;
    var cap = 99 - baseOf(k);
    var add = Math.min(cap, Math.min(ip, 25));
    if (add > 0) { S.skills[k] = (S.skills[k] | 0) + add; ip -= add; }
  });
  var g2 = 0;
  while (ip > 0 && g2++ < 200) {
    var k2 = util[g2 % util.length];
    var cap2 = 99 - baseOf(k2);
    var cur = S.skills[k2] | 0;
    if (cur >= cap2) continue;
    var add2 = Math.min(cap2 - cur, ip, 5);
    S.skills[k2] = cur + add2;
    ip -= add2;
  }
}

function adjust(k, dv) {
  var D = derived();
  var maxv = k === 'hp' ? D.hp : (k === 'san' ? D.san : D.mp);
  var cur = S.cur[k] == null ? maxv : S.cur[k];
  S.cur[k] = Math.max(0, Math.min(maxv, cur + dv));
  renderStats();
}

function fullHeal() {
  var D = derived();
  S.cur = { hp: D.hp, san: D.san, mp: D.mp };
  renderStats();
  toast('已回满');
}

/* ===== 6. 导出 / 保存 / 同步房间 ===== */

function sheetText() {
  var D = derived(), a = S.attrs, occ = occOf();
  var L = [];
  L.push(S.name + ' · ' + occ.n + ' · ' + S.age + '岁 · ' + S.sex);
  L.push('STR ' + a.STR + '  CON ' + a.CON + '  SIZ ' + a.SIZ + '  DEX ' + a.DEX);
  L.push('APP ' + a.APP + '  INT ' + a.INT + '  POW ' + a.POW + '  EDU ' + a.EDU + '  LUCK ' + a.LUCK);
  L.push('HP ' + D.hp + '  MP ' + D.mp + '  SAN ' + D.san + '  MOV ' + D.mov + '  DB ' + D.db + '  Build ' + D.build);
  var sk = SKILLS.map(function (row) { return { n: row[0], v: totalOf(row[1]) }; })
    .filter(function (x) { return x.v > 0; })
    .sort(function (x, y) { return y.v - x.v; })
    .slice(0, 18)
    .map(function (x) { return x.n + ' ' + x.v; }).join('、');
  L.push('技能：' + (sk || '—'));
  S.custom.forEach(function (c) { if (c.v > 0) L.push('　' + c.n + ' ' + c.v); });
  var bg = [['外貌', S.look], ['信念', S.idea], ['重要之人', S.person],
    ['特殊之地', S.place], ['宝贵之物', S.item], ['特质', S.trait]]
    .filter(function (p) { return p[1] && String(p[1]).trim(); });
  if (bg.length) L.push('背景：' + bg.map(function (p) { return p[0] + '—' + p[1]; }).join('；'));
  return L.join('\n');
}

function exportObj() {
  var D = derived();
  var skills = {};
  SKILLS.forEach(function (row) {
    var v = totalOf(row[1]);
    if (v > 0) skills[row[0]] = v;
  });
  S.custom.forEach(function (c) { if (c.v > 0) skills[c.n] = c.v; });
  return {
    version: 1, system: 'CoC7',
    name: S.name, occupation: occOf().n, age: S.age, sex: S.sex, home: S.home,
    attrs: S.attrs, derived: D, skills: skills, cur: S.cur,
    background: { look: S.look, idea: S.idea, person: S.person, place: S.place, item: S.item, trait: S.trait },
    summary: sheetText()
  };
}

function saveSheet() {
  try {
    localStorage.setItem(SHEET_KEY, JSON.stringify(exportObj()));
    localStorage.setItem(RAW_KEY, JSON.stringify(S));
    return true;
  } catch (e) {
    return false;
  }
}

/* 当前房间码：优先 URL ?room=，其次 app.js 记下的最后房间 */
function roomCode() {
  var q = '';
  try { q = new URLSearchParams(location.search).get('room') || ''; } catch (e) { q = ''; }
  if (q) return String(q).toUpperCase();
  return String(localStorage.getItem('aitrpg.lastRoom') || '').toUpperCase();
}

/* 把最新角色卡推给房间（pid 必须是本机上已在房间里的那个） */
function syncToRoom(obj) {
  var code = roomCode();
  if (!/^[A-Z0-9]{4,8}$/.test(code)) return Promise.resolve(false);
  var pid = localStorage.getItem('aitrpg.pid.' + code);
  if (!pid) return Promise.resolve(false);
  var name = localStorage.getItem('aitrpg.name') || obj.name || '调查员';
  return fetch('/api/rooms/' + encodeURIComponent(code) + '/join', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    keepalive: true,
    body: JSON.stringify({ pid: pid, name: name, sheet: obj })
  }).then(function (r) { return r.ok; }, function () { return false; });
}

/* 给同步加个上限：接口卡住也要让保存流程走完 */
function withTimeout(p, ms) {
  return Promise.race([
    p,
    new Promise(function (resolve) { setTimeout(function () { resolve(false); }, ms); })
  ]);
}

function saveAndBack() {
  var btn = $('#btnSave');
  if (btn && btn.classList.contains('loading')) return; /* 防重复提交 */
  if (btn) { btn.classList.add('loading'); btn.disabled = true; }

  var ok = saveSheet();
  if (!ok) {
    if (btn) { btn.classList.remove('loading'); btn.disabled = false; }
    toast('保存失败：浏览器存不下');
    return;
  }

  var obj = exportObj();
  withTimeout(syncToRoom(obj), 3000).then(function (synced) {
    if (btn) { btn.classList.remove('loading'); btn.disabled = false; }
    toast(synced ? '已保存 · 角色卡已同步给房间' : '已保存');
    setTimeout(back, 420);
  });
}

function back() {
  if (document.referrer && document.referrer.indexOf(location.host) >= 0) history.back();
  else location.href = '/';
}

/* --- 导出浮层：结构按 sheet.css 的 .mask > .panel / pre.exp --- */
function closeMask() {
  var m = document.getElementById('mask');
  if (m && m.parentNode) m.parentNode.removeChild(m);
}

function showExport() {
  closeMask();
  var wrap = document.createElement('div');
  wrap.className = 'mask';
  wrap.id = 'mask';
  wrap.innerHTML =
    '<div class="panel" role="dialog" aria-modal="true" aria-label="导出角色卡">' +
    '<button class="iconbtn x" type="button" id="expX" aria-label="关闭">' +
    '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">' +
    '<path d="M6 6l12 12M18 6L6 18" stroke-linecap="round"/></svg></button>' +
    '<h2 class="h2">导出</h2>' +
    '<pre class="exp"></pre>' +
    '<div class="row" style="display:flex;gap:8px;margin-top:var(--s3,12px)">' +
    '<button class="btn ghost" type="button" id="expCopy">复制</button>' +
    '<button class="btn ghost" type="button" id="expDl">下载 JSON</button>' +
    '<button class="btn" type="button" id="expOk">好</button>' +
    '</div>' +
    '<p class="state">保存后开局，这张卡会一并交给 AI；检定按上面的技能值投 1d100。</p>' +
    '</div>';
  document.body.appendChild(wrap);

  var pre = wrap.querySelector('.exp');
  if (pre) pre.textContent = sheetText();   /* 用 textContent，避免任何注入 */

  wrap.addEventListener('click', function (e) { if (e.target === wrap) closeMask(); });
  var x = document.getElementById('expX');
  var ok = document.getElementById('expOk');
  var cp = document.getElementById('expCopy');
  var dl = document.getElementById('expDl');
  if (x) x.addEventListener('click', closeMask);
  if (ok) ok.addEventListener('click', closeMask);
  if (cp) cp.addEventListener('click', copyText);
  if (dl) dl.addEventListener('click', downloadJson);
  setTimeout(function () { if (ok && ok.focus) { try { ok.focus(); } catch (e) {} } }, 30);
}

function copyText() {
  var t = sheetText();
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(t).then(function () { toast('已复制'); }, function () { toast('复制失败'); });
  } else {
    toast('这个浏览器不支持自动复制');
  }
}

function downloadJson() {
  var blob = new Blob([JSON.stringify(exportObj(), null, 2)], { type: 'application/json' });
  var url = URL.createObjectURL(blob);
  var a = document.createElement('a');
  a.href = url;
  a.download = (S.name || 'character') + '-coc.json';
  document.body.appendChild(a);
  a.click();
  setTimeout(function () {
    if (a.parentNode) a.parentNode.removeChild(a);
    URL.revokeObjectURL(url);
  }, 3000);
}

function toast(msg, kind) {
  var el = document.createElement('div');
  el.className = 'toast' + (kind === 'err' ? ' err' : '');
  el.textContent = String(msg == null ? '' : msg);
  document.body.appendChild(el);
  setTimeout(function () { if (el.parentNode) el.parentNode.removeChild(el); }, 2200);
}

/* ===== 7. 启动 ===== */

(function init() {
  var raw = localStorage.getItem(RAW_KEY);
  if (raw) {
    try { S = JSON.parse(raw); } catch (e) { S = null; }
  }
  if (!S || !S.attrs) S = newSheet();
  if (!S.custom) S.custom = [];
  if (!S.skills) S.skills = {};
  if (!S.cur) S.cur = { hp: null, san: null, mp: null };
  /* 老存档可能缺属性键，补齐再算派生，免得出现 NaN */
  var defaults = freshAttr();
  Object.keys(defaults).forEach(function (k) {
    if (!isFinite(Number(S.attrs[k]))) S.attrs[k] = defaults[k];
  });
  if (Object.keys(S.skills).length === 0) autoSpend();

  /* 年龄输入：失焦时把夹紧后的值写回（打字过程中不动输入框） */
  var ageEl = $('#f_age');
  if (ageEl) {
    ageEl.addEventListener('blur', function () {
      ageEl.value = S.age;
    });
  }

  /* 自定义技能：回车即添加 */
  var addEl = $('#addSkill');
  if (addEl) {
    addEl.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !e.isComposing) {
        e.preventDefault();
        addCustom();
      }
    });
  }

  /* Esc 关导出浮层；Ctrl/⌘+S 保存 */
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && document.getElementById('mask')) {
      e.preventDefault();
      closeMask();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && String(e.key).toLowerCase() === 's') {
      e.preventDefault();
      saveAndBack();
    }
  });

  render();
})();
