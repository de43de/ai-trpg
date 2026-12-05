# -*- coding: utf-8 -*-
"""单机跑团流程自测：团本 / 开局 / 同伴 / 推进 / 分幕 / 存档 / 场景 / 线索 / 检定 / 导出 / 删档"""
import json, sys, time, urllib.request, urllib.error

BASE = 'http://127.0.0.1:%s' % (sys.argv[1] if len(sys.argv) > 1 else '8848')
ok = fail = 0


def call(path, body=None, method=None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(BASE + path, data=data,
                                 method=method or ('POST' if data else 'GET'))
    req.add_header('Content-Type', 'application/json')
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            return r.status, json.loads(r.read().decode())
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode()[:300]


def raw(path):
    """返回 (status, headers, text)：导出 / 静态页用"""
    req = urllib.request.Request(BASE + path)
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            return r.status, dict(r.headers), r.read().decode('utf-8', 'replace')
    except urllib.error.HTTPError as e:
        return e.code, dict(e.headers), e.read().decode('utf-8', 'replace')


def check(name, cond, extra=''):
    global ok, fail
    if cond:
        ok += 1; print('  PASS  ' + name)
    else:
        fail += 1; print('  FAIL  ' + name + ' ' + str(extra))


print('== 1. 团本库 ==')
s, j = call('/api/modules')
mods = j.get('modules', [])
check('返回团本', s == 200 and len(mods) >= 5, 'n=%d' % len(mods))
ids = [m['id'] for m in mods]
check('含 5 个内置团本', all(x in ids for x in
      ['sanatorium', 'third-watch', 'guixu', 'parents-meeting', 'white-deer']), ids)
check('卡片字段齐全', all(m.get('title') and m.get('hook') and m.get('tags') for m in mods))
check('团本带同伴', any(m.get('companions') for m in mods))

print('== 2. 单机开局 ==')
s, j = call('/api/solo/start', {'moduleId': 'sanatorium', 'name': '林岸',
                                'char': '记者', 'companions': 1})
check('开局成功', s == 200 and j.get('code'), j)
code, pid = j.get('code'), j.get('pid')
st = j.get('state', {})
check('开场白已生成', any(m['kind'] == 'kp' for m in st.get('messages', [])),
      [m['kind'] for m in st.get('messages', [])])
players = st.get('players', [])
check('我已在场', any(p['pid'] == pid and p['name'] == '林岸' for p in players), players)
check('AI 同伴已加入', any(p.get('bot') for p in players), players)
check('分幕信息', (st.get('module') or {}).get('total') == 3, st.get('module'))

print('== 3. 同伴先接话 + KP 推进 ==')
call('/api/rooms/%s/say' % code, {'pid': pid, 'text': '我推开门，用手电照向门厅。'})
call('/api/rooms/%s/advance' % code, {})
time.sleep(4)
s, st = call('/api/rooms/%s/state' % code)
msgs = st.get('messages', [])
bots = [m for m in msgs if m.get('bot')]
kps = [m for m in msgs if m['kind'] == 'kp']
check('同伴说了话', len(bots) >= 1, 'bots=%d' % len(bots))
check('同伴发言带 bot 标记', all(m.get('bot') for m in bots))
check('KP 有第二轮叙事', len(kps) >= 2, 'kp=%d' % len(kps))

print('== 4. 分幕推进 ==')
s, j = call('/api/rooms/%s/next' % code, {})
check('进入下一幕', s == 200 and j.get('act') == 1, j)
time.sleep(4)
s, st = call('/api/rooms/%s/state' % code)
check('幕信息更新', (st.get('module') or {}).get('act') == 1, st.get('module'))

print('== 5. 存档 ==')
s, j = call('/api/rooms')
rows = j.get('rooms', [])
mine = [r for r in rows if r['code'] == code]
check('出现在存档列表', len(mine) == 1, rows[:3])
check('存档带团本封面与幕数', mine and mine[0].get('cover') and mine[0].get('total') == 3,
      mine[0] if mine else None)

print('== 6. 恢复存档 ==')
s, j = call('/api/rooms/%s/join' % code, {'pid': pid, 'name': '林岸'})
check('重进同一个人', s == 200 and j.get('pid') == pid, j.get('pid'))

print('== 7. state 新字段 ==')
s, st = call('/api/rooms/%s/state' % code)
check('state 带 scene/clues/npcs/checks/summary',
      all(k in st for k in ('scene', 'clues', 'npcs', 'checks', 'summary')), list(st.keys()))
check('新字段类型正确',
      isinstance(st.get('clues'), list) and isinstance(st.get('npcs'), list)
      and isinstance(st.get('checks'), list) and isinstance(st.get('summary'), str),
      'clues=%s npcs=%s checks=%s summary=%s'
      % (type(st.get('clues')), type(st.get('npcs')), type(st.get('checks')), type(st.get('summary'))))
check('场景初始为 null', st.get('scene') is None, st.get('scene'))

print('== 8. 场景 / 线索 / 人物 ==')
s, j = call('/api/rooms/%s/scene' % code,
            {'pid': pid, 'title': '疗养院门厅', 'note': '手电光柱里全是灰'})
check('设置场景', s == 200 and (j.get('scene') or {}).get('title') == '疗养院门厅', j)
s, j = call('/api/rooms/%s/clue' % code, {'pid': pid, 'text': '登记簿缺了三页'})
check('新增线索', s == 200 and len(j.get('clues') or []) == 1, j)
s, j = call('/api/rooms/%s/npc' % code,
            {'pid': pid, 'name': '值夜的老周', 'note': '左手少了两个指头', 'shown': True})
check('新增人物', s == 200 and (j.get('npcs') or [{}])[0].get('name') == '值夜的老周', j)
s, j = call('/api/rooms/%s/npc' % code,
            {'pid': pid, 'name': '值夜的老周', 'note': '左手少了两个指头，怕光'})
npcs = j.get('npcs') or []
check('同名人物更新', len(npcs) == 1 and '怕光' in npcs[0]['note'], j)

print('== 9. 手记 / 检定 / 摘要 ==')
s, j = call('/api/rooms/%s/note' % code, {'pid': pid, 'text': '二楼窗户从里面钉死了'})
check('写手记', s == 200 and j.get('ok'), j)
s, st = call('/api/rooms/%s/state' % code)
check('手记进消息流', any(m['kind'] == 'note' and m['text'] == '二楼窗户从里面钉死了'
                    for m in st.get('messages', [])),
      [m['kind'] for m in st.get('messages', [])][-6:])
s, j = call('/api/rooms/%s/check' % code, {'pid': pid, 'skill': '侦查', 'target': 65})
kid = j.get('id') if isinstance(j, dict) else None
check('发起检定', s == 200 and kid, j)
s, j = call('/api/rooms/%s/check/roll' % code, {'pid': pid, 'id': kid})
check('掷检定', s == 200 and j.get('level') and '目标 65' in j.get('text', ''), j)
s, st = call('/api/rooms/%s/state' % code)
ck = [c for c in st.get('checks', []) if c['id'] == kid]
check('检定结果回写', ck and isinstance(ck[0].get('result'), int) and ck[0].get('level'),
      st.get('checks'))
s, j = call('/api/rooms/%s/summary' % code, {'pid': pid})
summ = j.get('summary', '') if isinstance(j, dict) else ''
check('生成摘要', s == 200 and len(summ) > 0, str(j)[:120])
s, st = call('/api/rooms/%s/state' % code)
check('摘要存入 state', st.get('summary') == summ, st.get('summary'))

print('== 10. 摘要注入 prompt ==')
s, j = call('/api/rooms/%s/prompt' % code)
sysmsg = j.get('system', '')
check('prompt 含【前情摘要】', '【前情摘要】' in sysmsg, sysmsg[:60])
check('prompt 含【当前场景】', '【当前场景】' in sysmsg and '疗养院门厅' in sysmsg)
check('prompt 含未完成线索', '登记簿缺了三页' in sysmsg)

print('== 11. 团记导出 ==')
s, hd, txt = raw('/api/rooms/%s/log?format=md' % code)
check('导出 md', s == 200 and txt.startswith('# ') and '## 线索' in txt, txt[:60])
check('导出带 attachment', 'attachment' in hd.get('Content-Disposition', ''),
      hd.get('Content-Disposition'))
check('导出含团本与场景', '疗养院门厅' in txt and '登记簿缺了三页' in txt)

print('== 12. 改名 ==')
s, j = call('/api/rooms/%s/rename' % code, {'title': '雨夜的疗养院 · 第二稿'})
check('改团名', s == 200 and j.get('title') == '雨夜的疗养院 · 第二稿', j)
s, st = call('/api/rooms/%s/state' % code)
check('state 标题同步', st.get('title') == '雨夜的疗养院 · 第二稿', st.get('title'))

print('== 13. 删档 ==')
s, j = call('/api/rooms/%s' % code, {}, method='DELETE')
check('删档', s == 200 and (j or {}).get('ok'), j)
s, j = call('/api/rooms/%s/state' % code)
check('删档后 404', s == 404, s)
s, j = call('/api/rooms')
check('删档后不在存档列表', not any(r['code'] == code for r in j.get('rooms', [])), code)

print()
print('结果：%d 通过 / %d 失败' % (ok, fail))
sys.exit(1 if fail else 0)
