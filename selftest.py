# -*- coding: utf-8 -*-
"""端到端自测：房间创建 / 加入 / 发言 / 掷骰 / 推进 / 状态 / SSE / 场景 / 线索 / 检定 / 导出"""
import json, sys, threading, time, urllib.request, urllib.error

BASE = 'http://127.0.0.1:%s' % (sys.argv[1] if len(sys.argv) > 1 else '8848')
ok = fail = 0


def call(path, body=None, method=None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(BASE + path, data=data, method=method or ('POST' if data else 'GET'))
    req.add_header('Content-Type', 'application/json')
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            return r.status, json.loads(r.read().decode())
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode()[:300]


def raw(path):
    """返回 (status, headers, text)：给导出 / 静态页这类非 JSON 响应用"""
    req = urllib.request.Request(BASE + path)
    try:
        with urllib.request.urlopen(req, timeout=20) as r:
            return r.status, dict(r.headers), r.read().decode('utf-8', 'replace')
    except urllib.error.HTTPError as e:
        return e.code, dict(e.headers), e.read().decode('utf-8', 'replace')


def check(name, cond, extra=''):
    global ok, fail
    if cond:
        ok += 1
        print('  PASS  %s' % name)
    else:
        fail += 1
        print('  FAIL  %s %s' % (name, extra))


print('== 1. 静态页 ==')
try:
    with urllib.request.urlopen(BASE + '/', timeout=10) as r:
        html = r.read().decode()
    check('GET / 返回页面', '<title>AI 跑团</title>' in html and r.status == 200)
except Exception as e:
    check('GET / 返回页面', False, str(e))

print('== 2. 配置 ==')
s, c = call('/api/config')
check('GET /api/config', s == 200 and 'demo' in c, str(c))

print('== 3. 建房 ==')
s, r = call('/api/rooms', {'title': '雨夜的疗养院', 'scenario': '1920 年代，废弃疗养院，失踪案。'})
check('POST /api/rooms', s == 200 and len(r.get('code', '')) == 4, str(r))
code = r.get('code', 'XXXX')

print('== 4. 加入 ==')
s, j1 = call('/api/rooms/%s/join' % code, {'name': '李明', 'char': '记者'})
check('玩家1 加入', s == 200 and j1.get('pid'), str(j1))
s, j2 = call('/api/rooms/%s/join' % code, {'name': '王雪', 'char': '医生'})
check('玩家2 加入', s == 200 and j2.get('pid') and j2['pid'] != j1.get('pid'), str(j2))
pid1, pid2 = j1.get('pid'), j2.get('pid')

print('== 5. 发言 ==')
s, _ = call('/api/rooms/%s/say' % code, {'pid': pid1, 'text': '我推开大门，手电照进去。'})
check('玩家1 发言', s == 200)
s, _ = call('/api/rooms/%s/say' % code, {'pid': pid2, 'text': '我在门外查看车辙。', 'whisper': True})
check('玩家2 悄悄话', s == 200)
s, _ = call('/api/rooms/%s/say' % code, {'pid': pid1, 'text': '/r 1d100'})
check('骰子指令', s == 200)
s, rr = call('/api/rooms/%s/roll' % code, {'pid': pid2, 'formula': '2d6+1'})
check('POST /roll', s == 200 and '=' in rr.get('text', ''), str(rr))

print('== 6. 推进（demo KP）==')
s, _ = call('/api/rooms/%s/advance' % code, {})
time.sleep(2.5)
s, st = call('/api/rooms/%s/state' % code)
kps = [m for m in st.get('messages', []) if m['kind'] == 'kp']
check('生成 KP 消息', len(kps) >= 1, 'kps=%d' % len(kps))
check('KP 闲聊未泄露悄悄话', all('车辙' not in m['text'] for m in kps))

print('== 7. 私聊可见性（SSE 层面验证用状态近似）==')
wh = [m for m in st.get('messages', []) if m.get('to') == 'kp']
check('悄悄话标记存在', len(wh) >= 1)

print('== 8. SSE ==')
events = []


def sse():
    url = BASE + '/api/rooms/%s/events?pid=%s&since=0' % (code, pid1)
    req = urllib.request.Request(url)
    try:
        with urllib.request.urlopen(req, timeout=6) as r:
            t0 = time.time()
            while time.time() - t0 < 3:
                line = r.readline().decode('utf-8', 'replace')
                if line.strip():
                    events.append(line.strip())
                if len(events) > 40:
                    break
    except Exception:
        pass


t = threading.Thread(target=sse, daemon=True)
t.start()
time.sleep(1.0)
call('/api/rooms/%s/say' % code, {'pid': pid2, 'text': '这条应该能实时的推过去。'})
time.sleep(2.5)
check('SSE 有推送', any(e.startswith('event:') or e.startswith('data:') for e in events),
      'got=%d' % len(events))

print('== 9. 房间列表 ==')
s, rl = call('/api/rooms')
check('房间出现在列表', any(r['code'] == code for r in rl.get('rooms', [])))

print('== 10. 配置与重开 ==')
s, _ = call('/api/rooms/%s/config' % code, {'autoAdvance': False})
check('房间配置', s == 200)
s, _ = call('/api/rooms/%s/reset' % code, {})
s, st2 = call('/api/rooms/%s/state' % code)
check('重开清空', len(st2.get('messages', [])) <= 1)

print('== 11. 新字段 ==')
s, st = call('/api/rooms/%s/state' % code)
check('state 带 scene/clues/npcs/checks/summary',
      all(k in st for k in ('scene', 'clues', 'npcs', 'checks', 'summary')), list(st.keys()))
check('新字段类型正确',
      isinstance(st.get('clues'), list) and isinstance(st.get('npcs'), list)
      and isinstance(st.get('checks'), list) and isinstance(st.get('summary'), str),
      'clues=%s npcs=%s checks=%s summary=%s'
      % (type(st.get('clues')), type(st.get('npcs')), type(st.get('checks')), type(st.get('summary'))))

print('== 12. 场景卡 ==')
s, r = call('/api/rooms/%s/scene' % code,
            {'pid': pid1, 'title': '疗养院门厅', 'note': '雨停了，玻璃上全是水'})
check('POST /scene 设置场景',
      s == 200 and (r.get('scene') or {}).get('title') == '疗养院门厅', str(r))
s, st = call('/api/rooms/%s/state' % code)
check('state 带 scene', (st.get('scene') or {}).get('title') == '疗养院门厅', st.get('scene'))

print('== 13. 线索 ==')
s, r = call('/api/rooms/%s/clue' % code, {'pid': pid1, 'text': '登记簿缺了三页'})
clues = r.get('clues') or []
check('POST /clue 新增', s == 200 and len(clues) == 1 and clues[0]['text'] == '登记簿缺了三页', str(r))
cid = clues[0]['id'] if clues else 'c1'
s, r = call('/api/rooms/%s/clue' % code, {'pid': pid1, 'id': cid, 'done': True})
check('clue 切换完成态', s == 200 and r['clues'][0]['done'] is True, str(r))
s, r = call('/api/rooms/%s/clue' % code, {'pid': pid1, 'text': '走廊尽头有脚步声'})
check('clue 再新增一条', s == 200 and len(r['clues']) == 2, str(r))
s, r = call('/api/rooms/%s/clue' % code, {'pid': pid1, 'id': cid, 'del': True})
check('clue 删除', s == 200 and len(r['clues']) == 1
      and r['clues'][0]['text'] == '走廊尽头有脚步声', str(r))
s, r = call('/api/rooms/%s/clue' % code, {'pid': pid1, 'text': ''})
check('clue 空内容返回 400', s == 400, s)
s, r = call('/api/rooms/%s/clue' % code, {'pid': pid1, 'id': 'c999', 'del': True})
check('clue 删不存在的 id 返回 404', s == 404, s)

print('== 14. 人物 ==')
s, r = call('/api/rooms/%s/npc' % code, {'pid': pid1, 'name': '老周', 'note': '管理员'})
check('POST /npc 新增', s == 200 and len(r.get('npcs') or []) == 1, str(r))
s, r = call('/api/rooms/%s/npc' % code,
            {'pid': pid1, 'name': '老周', 'note': '管理员，左手少了两个指头', 'shown': True})
npcs = r.get('npcs') or []
check('同名 npc 更新而不是新增',
      len(npcs) == 1 and '两个指头' in npcs[0]['note'] and npcs[0]['shown'] is True, str(r))
s, r = call('/api/rooms/%s/npc' % code, {'pid': pid1, 'name': ''})
check('npc 缺名字返回 400', s == 400, s)

print('== 15. 手记 ==')
s, r = call('/api/rooms/%s/note' % code, {'pid': pid1, 'text': '二楼窗户从里面钉死了'})
check('POST /note', s == 200 and r.get('ok'), str(r))
s, st = call('/api/rooms/%s/state' % code)
notes = [m for m in st.get('messages', []) if m['kind'] == 'note']
check('手记进消息流且带 kind:note',
      len(notes) == 1 and notes[0]['text'] == '二楼窗户从里面钉死了' and notes[0]['pid'] == pid1,
      notes)
s, _ = call('/api/rooms/%s/note' % code, {'pid': pid1, 'text': '   '})
check('空手记返回 400', s == 400, s)

print('== 16. 检定 ==')
s, r = call('/api/rooms/%s/check' % code, {'pid': pid1, 'skill': '侦查', 'target': 65})
kid = r.get('id') if isinstance(r, dict) else None
check('POST /check', s == 200 and kid, str(r))
s, st = call('/api/rooms/%s/state' % code)
ck = [c for c in st.get('checks', []) if c['id'] == kid]
check('checks 记下请求',
      len(ck) == 1 and ck[0]['skill'] == '侦查' and ck[0]['target'] == 65 and ck[0]['by'] == '李明',
      st.get('checks'))
s, r = call('/api/rooms/%s/check/roll' % code, {'pid': pid1, 'id': kid})
lv = r.get('level') if isinstance(r, dict) else ''
check('POST /check/roll',
      s == 200 and lv in ('大成功', '极难成功', '困难成功', '常规成功', '失败', '大失败')
      and '目标 65' in (r.get('text') or ''), str(r))
s, st = call('/api/rooms/%s/state' % code)
ck = [c for c in st.get('checks', []) if c['id'] == kid]
check('检定结果回写 result/level',
      len(ck) == 1 and isinstance(ck[0].get('result'), int) and ck[0].get('level') == lv, ck)
s, r = call('/api/rooms/%s/check' % code, {'pid': pid1, 'target': 50})
check('check 缺 skill 返回 400', s == 400, s)
s, r = call('/api/rooms/%s/check/roll' % code, {'pid': pid1, 'id': 'k999'})
check('roll 不存在的检定返回 404', s == 404, s)

print('== 17. 摘要 ==')
s, r = call('/api/rooms/%s/summary' % code, {'pid': pid1})
summ = r.get('summary', '') if isinstance(r, dict) else ''
check('POST /summary 生成摘要', s == 200 and len(summ) > 0, str(r)[:120])
s, st = call('/api/rooms/%s/state' % code)
check('summary 存入 state', st.get('summary') == summ, st.get('summary'))
check('摘要带 sys 消息', any(m['kind'] == 'sys' and '摘要' in m['text'] for m in st['messages']))

print('== 18. 摘要 / 场景 / 线索注入 system prompt ==')
s, pr = call('/api/rooms/%s/prompt' % code)
sysmsg = pr.get('system', '')
check('prompt 含【前情摘要】', '【前情摘要】' in sysmsg, sysmsg[:80])
check('prompt 含【当前场景】', '【当前场景】' in sysmsg and '疗养院门厅' in sysmsg)
check('prompt 含未完成线索', '走廊尽头有脚步声' in sysmsg)
check('已完成线索不注入', '登记簿缺了三页' not in sysmsg)
check('记忆层在判定规则之前', sysmsg.find('【当前场景】') < sysmsg.find('判定方式')
      if '判定方式' in sysmsg else True)

print('== 19. 团记导出 ==')
s, hd, txt = raw('/api/rooms/%s/log?format=md' % code)
check('GET /log md', s == 200 and txt.startswith('# ') and '## 记录' in txt, txt[:60])
check('log 是 text/plain', 'text/plain' in hd.get('Content-Type', ''), hd.get('Content-Type'))
check('log 带 attachment', 'attachment' in hd.get('Content-Disposition', ''),
      hd.get('Content-Disposition'))
check('log 含线索与人物', '走廊尽头有脚步声' in txt and '老周' in txt)
s, hd, txt2 = raw('/api/rooms/%s/log?format=txt' % code)
check('GET /log txt', s == 200 and not txt2.startswith('# ') and '── 记录 ──' in txt2, txt2[:60])

print('== 20. 改名 ==')
s, r = call('/api/rooms/%s/rename' % code, {'title': '雨夜的疗养院 · 第二稿'})
check('POST /rename', s == 200 and r.get('title') == '雨夜的疗养院 · 第二稿', str(r))
s, st = call('/api/rooms/%s/state' % code)
check('state 标题同步', st.get('title') == '雨夜的疗养院 · 第二稿')
s, r = call('/api/rooms/%s/rename' % code, {'title': ''})
check('空标题返回 400', s == 400, s)

print('== 21. 场景清除 ==')
s, r = call('/api/rooms/%s/scene' % code, {'pid': pid1, 'clear': True})
check('scene clear', s == 200 and r.get('scene') is None, str(r))
s, st = call('/api/rooms/%s/state' % code)
check('state 中 scene 已清空', st.get('scene') is None, st.get('scene'))

print('== 22. 流式输出 ==')
stream_ev = []


def sse_stream():
    url = BASE + '/api/rooms/%s/events?pid=%s&since=99999' % (code, pid1)
    req = urllib.request.Request(url)
    try:
        with urllib.request.urlopen(req, timeout=10) as r:
            t0 = time.time()
            while time.time() - t0 < 5:
                line = r.readline().decode('utf-8', 'replace').strip()
                if line:
                    stream_ev.append(line)
    except Exception:
        pass


ts = threading.Thread(target=sse_stream, daemon=True)
ts.start()
time.sleep(1.0)
call('/api/rooms/%s/say' % code, {'pid': pid2, 'text': '我把手电举高，照亮走廊。'})
call('/api/rooms/%s/advance' % code, {})
time.sleep(3.5)
check('SSE 推 event:stream', 'event: stream' in stream_ev, stream_ev[:6])
check('stream 增量带 delta',
      any('"delta"' in e for e in stream_ev if e.startswith('data:')), stream_ev[:6])
check('stream 结束带 done',
      any('"done": true' in e for e in stream_ev if e.startswith('data:')), stream_ev[-4:])
s, st = call('/api/rooms/%s/state' % code)
check('流式后仍有完整 kp 消息',
      any(m['kind'] == 'kp' for m in st.get('messages', [])), len(st.get('messages', [])))

print('== 23. 静态资源 ==')
s, hd, txt = raw('/web/index.html')
check('GET /web/index.html', s == 200 and '<title>AI 跑团</title>' in txt, s)
check('静态带 no-store', hd.get('Cache-Control') == 'no-store', hd.get('Cache-Control'))
s, hd, txt = raw('/manifest.json')
check('GET /manifest.json', s == 200)
s, hd, txt = raw('/ui.html')
check('GET /ui.html 兼容', s == 200 and '<title>AI 跑团</title>' in txt, s)
s, hd, txt = raw('/sheet.html')
check('GET /sheet.html 兼容', s == 200, s)
s, hd, txt = raw('/web/../config.json')
check('目录穿越被拒', s == 404, s)
s, hd, txt = raw('/web/../web/index.html')
check('嵌套 ../ 也被拒', s == 404, s)

print('== 24. 删档 ==')
s, r = call('/api/rooms/%s' % code, {}, method='DELETE')
check('DELETE /api/rooms/{code}', s == 200 and (r or {}).get('ok'), str(r))
s, r = call('/api/rooms/%s/state' % code)
check('删档后 state 404', s == 404, s)
s, rl = call('/api/rooms')
check('删档后不在列表', not any(r['code'] == code for r in rl.get('rooms', [])))

print()
print('结果：%d 通过 / %d 失败' % (ok, fail))
sys.exit(1 if fail else 0)
