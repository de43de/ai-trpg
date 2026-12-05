# -*- coding: utf-8 -*-
"""v2 新增功能自测：场景 / 线索 / 人物 / 手记 / 摘要 / 检定 / 团记 / 删档 / 静态路由"""
import json, sys, time, urllib.request, urllib.error

BASE = 'http://127.0.0.1:%s' % (sys.argv[1] if len(sys.argv) > 1 else '8848')
ok = fail = 0


def call(path, body=None, method=None, raw=False):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(BASE + path, data=data,
                                 method=method or ('POST' if data is not None else 'GET'))
    req.add_header('Content-Type', 'application/json')
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            txt = r.read().decode('utf-8', 'replace')
            return r.status, (txt if raw else json.loads(txt))
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode('utf-8', 'replace')[:200]


def check(name, cond, extra=''):
    global ok, fail
    if cond:
        ok += 1
        print('  PASS  ' + name)
    else:
        fail += 1
        print('  FAIL  ' + name + ' ' + str(extra))


print('== 0. 静态路由 ==')
try:
    with urllib.request.urlopen(BASE + '/', timeout=10) as r:
        html = r.read().decode('utf-8', 'replace')
    check('GET / 返回 index', '<meta charset' in html and 'app.js' in html)
except Exception as e:
    check('GET / 返回 index', False, e)
for f in ['/web/styles.css', '/web/app.js', '/web/sheet.js', '/web/sheet.css', '/sheet.html']:
    s, _ = call(f, raw=True)
    check('GET ' + f, s == 200, s)

print('== 1. 开局 ==')
s, j = call('/api/solo/start', {'moduleId': 'sanatorium', 'name': '林岸',
                                'char': '记者', 'companions': 1})
check('开局', s == 200 and j.get('code'), j)
code, pid = j.get('code'), j.get('pid')
st = j.get('state', {})
check('state 含新字段', all(k in st for k in ('scene', 'clues', 'npcs', 'checks', 'summary')),
      list(st.keys()))

print('== 2. 场景 ==')
s, j = call('/api/rooms/%s/scene' % code, {'pid': pid, 'title': '门厅', 'note': '煤油灯还亮着，雨在门外。'})
check('写场景', s == 200, j)
s, st = call('/api/rooms/%s/state' % code)
check('场景已存', (st.get('scene') or {}).get('title') == '门厅', st.get('scene'))

print('== 3. 线索 ==')
s, j = call('/api/rooms/%s/clue' % code, {'pid': pid, 'text': '登记簿最后一页字迹相同'})
check('加线索', s == 200 and len(j.get('clues', [])) >= 1, j)
cid = j['clues'][0]['id']
s, j = call('/api/rooms/%s/clue' % code, {'pid': pid, 'id': cid, 'done': True})
check('勾选线索', s == 200 and any(c['id'] == cid and c['done'] for c in j.get('clues', [])), j)
s, j = call('/api/rooms/%s/clue' % code, {'pid': pid, 'id': cid, 'del': True})
check('删线索', s == 200 and not any(c['id'] == cid for c in j.get('clues', [])), j)

print('== 4. 人物 / 手记 ==')
s, j = call('/api/rooms/%s/npc' % code, {'pid': pid, 'name': '老周', 'note': '守夜人，怕事'})
check('加 NPC', s == 200 and any(n['name'] == '老周' for n in j.get('npcs', [])), j)
s, _ = call('/api/rooms/%s/note' % code, {'pid': pid, 'text': '别信老周说的时间。'})
check('写手记', s == 200)
s, st = call('/api/rooms/%s/state' % code)
check('手记进消息流', any(m['kind'] == 'note' for m in st.get('messages', [])))

print('== 5. 检定 ==')
s, j = call('/api/rooms/%s/check' % code, {'pid': pid, 'skill': '侦查', 'target': 65})
check('发起检定', s == 200 and j.get('id'), j)
chid = j.get('id')
s, j = call('/api/rooms/%s/check/roll' % code, {'pid': pid, 'id': chid})
check('执行检定', s == 200 and j.get('level'), j)
s, st = call('/api/rooms/%s/state' % code)
ck = [c for c in (st.get('checks') or []) if c['id'] == chid]
check('检定结果入 state', ck and ck[0].get('result') is not None, ck)

print('== 6. 摘要 ==')
s, j = call('/api/rooms/%s/summary' % code, {'pid': pid})
check('生成摘要', s == 200 and (j.get('summary') or j.get('ok')), str(j)[:120])

print('== 7. 团记导出 ==')
st_code, txt = call('/api/rooms/%s/log?format=md' % code, raw=True)
check('导出 markdown', st_code == 200 and len(txt) > 50, str(txt)[:80])

print('== 8. 改名 / 删档 ==')
s, _ = call('/api/rooms/%s/rename' % code, {'title': '雨夜的疗养院 · 重开'})
check('改名', s == 200)
s, st = call('/api/rooms/%s/state' % code)
check('标题已更新', '重开' in (st.get('title') or ''), st.get('title'))
s, _ = call('/api/rooms/%s' % code, method='DELETE')
check('删档', s == 200)
s, _ = call('/api/rooms/%s/state' % code)
check('删后 404', s == 404, s)

print()
print('结果：%d 通过 / %d 失败' % (ok, fail))
sys.exit(1 if fail else 0)
