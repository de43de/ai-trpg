#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
AI 跑团 —— 手机可用的多人 TRPG 房间服务

零第三方依赖（Python 3.8+ 标准库即可）。
电脑跑这个脚本，手机浏览器打开地址，多人同一个房间，AI 当 KP/主持人。

    python server.py                 # 默认 0.0.0.0:8848
    python server.py --port 9000
    python server.py --demo          # 不接 API，用本地假 KP，先看界面

手机连电脑（USB）：
    adb reverse tcp:8848 tcp:8848
    手机浏览器打开 http://127.0.0.1:8848
手机连同一 WiFi：直接用打印出来的局域网地址。
"""

import argparse
import json
import os
import queue
import random
import re
import socket
import sys
import threading
import time
import traceback
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, parse_qs, quote, unquote

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
ROOM_DIR = os.path.join(BASE_DIR, 'rooms')
MODULE_DIR = os.path.join(BASE_DIR, 'modules')
WEB_DIR = os.path.join(BASE_DIR, 'web')
CONFIG_PATH = os.path.join(BASE_DIR, 'config.json')

LOCK = threading.RLock()
ROOMS = {}          # code -> dict
CFG = {}            # 全局配置
STREAM_SUBS = {}    # code -> [StreamSub]  正在收流式增量的 SSE 连接

DEMO = False


# ----------------------------------------------------------------- 配置 ----

DEFAULT_CFG = {
    'baseUrl': 'https://api.deepseek.com/v1',
    'apiKey': '',
    'model': 'deepseek-chat',
    'temperature': 0.85,
    'maxTokens': 1600,
    'proxy': '',            # 例：http://127.0.0.1:7890
    'timeout': 120,
}


def load_cfg():
    global CFG
    CFG = dict(DEFAULT_CFG)
    if os.path.exists(CONFIG_PATH):
        try:
            with open(CONFIG_PATH, 'r', encoding='utf-8') as f:
                CFG.update(json.load(f) or {})
        except Exception:
            traceback.print_exc()
    return CFG


def save_cfg():
    with open(CONFIG_PATH, 'w', encoding='utf-8') as f:
        json.dump(CFG, f, ensure_ascii=False, indent=2)


# ----------------------------------------------------------------- 房间 ----

DEFAULT_KP = (
    '桌上放着骰子、一杯凉茶和一盏灯。对面坐着一个人，他刚说了他要做什么。\n'
    '你要让他相信桌子对面真的有个世界，而不是让你显得会写小说。'
)

INFO_RULE = """
【怎么下笔】
段落长度不固定。有时一句话就够：「门开了。」然后停住。有时可以铺满一屏，如果那个地方值得看。
只写他能看见、听见、闻到、摸到的东西。情绪让他自己生，你不要替他命名。
不解释。怪事发生就发生，你不说明它为什么怪。留着他不知道的部分，下一轮、下下一轮再慢慢漏。
后果可以迟到：这一轮的动作，下一轮才显形。这是正常的，不是欠债。

【NPC】
每个人说话都不一样。给每个 NPC 固定的毛病：有人爱重复对方的话，有人答非所问，
有人只说半句就去干别的，有人一直在算钱。别让所有人都用同一种语气。
NPC 可以撒谎、可以记错、可以说废话、可以突然不说话了。他不是给你递线索的工具。

【不要写】
仿佛 / 似乎 / 好像 / 隐约 / 一丝 / 几分 / 某种 / 某种程度 / 不由得 / 不由自主。
空气、气息、氛围 + 弥漫、凝固、流动、沉重。
无声地诉说 / 命运的齿轮 / 什么东西正在苏醒 / 令人窒息 / 不寒而栗 / 脊背发凉。
内心深处 / 久久回荡 / 挥之不去 / 难以言喻 / 说不出的。
喉结动了一下 / 脸色很难看 / 瞳孔一缩 / 屏住了呼吸。
值得注意的是 / 不难看出 / 由此可见 / 总而言之 / 与此同时 / 在这一刻。
每段结尾都抛一个悬念或问句；三段排比；「不是……而是……」。
总结他做了什么（「你成功地推开了门」「你发现了一个惊人的事实」）——删掉，直接写门后面。

【反例】
坏：空气中弥漫着一股奇怪的味道，仿佛有什么东西正在苏醒。你不由得感到一阵寒意。
好：有股甜味，像放坏的水果。灯灭了一盏。

坏：你成功地推开了沉重的木门，眼前豁然开朗，一个尘封已久的房间展现在你面前。
好：门轴响了很久。里面是空的，一把椅子正对着门。

坏：他沉默片刻，缓缓开口：「你们不该挑今天来。」语气意味深长。
好：他翻了一下手里的钥匙。「今天？」又翻了一下。「今天不好。」

【判定】
骰子已经掷过，结果就在对话里。不要复述数字，不要解释成功等级，直接写后果。
失败不等于「你没做到」，更常见的是：你做到了，但留下了痕迹；或者别人先一步到了。
"""


CHECK_KEEP = 5            # 只留最近 5 条检定
CLUE_MAX = 120            # 线索条数上限
NPC_MAX = 80              # 人物条数上限
SUMMARY_MAX = 2000        # 摘要长度上限


def _as_int(v, d=0):
    try:
        return int(v)
    except Exception:
        return d


def _as_float(v, d=0.0):
    try:
        return float(v)
    except Exception:
        return d


def ensure_state_fields(room):
    """老存档补齐新字段：缺什么补什么，类型不对就重置，绝不抛异常"""
    scene = room.get('scene')
    if isinstance(scene, dict):
        st = str(scene.get('title') or '')
        sn = str(scene.get('note') or '')
        # 空的场景卡等同没有
        room['scene'] = ({'title': st, 'note': sn, 'ts': _as_float(scene.get('ts'))}
                         if (st or sn) else None)
    else:
        room['scene'] = None
    if not isinstance(room.get('clues'), list):
        room['clues'] = []
    if not isinstance(room.get('npcs'), list):
        room['npcs'] = []
    if not isinstance(room.get('checks'), list):
        room['checks'] = []
    if not isinstance(room.get('summary'), str):
        room['summary'] = ''
    # 逐条兜底，防止手改过的存档让前端炸
    clean_clues = []
    for c in room['clues']:
        if not isinstance(c, dict):
            continue
        clean_clues.append({
            'id': str(c.get('id') or ''),
            'text': str(c.get('text') or ''),
            'done': bool(c.get('done')),
            'by': str(c.get('by') or ''),
            'ts': _as_float(c.get('ts')),
        })
    room['clues'] = clean_clues[-CLUE_MAX:]
    clean_npcs = []
    for n in room['npcs']:
        if not isinstance(n, dict):
            continue
        clean_npcs.append({
            'name': str(n.get('name') or ''),
            'note': str(n.get('note') or ''),
            'shown': bool(n.get('shown')),
            'ts': _as_float(n.get('ts')),
        })
    room['npcs'] = clean_npcs[-NPC_MAX:]
    clean_checks = []
    for k in room['checks']:
        if not isinstance(k, dict):
            continue
        clean_checks.append({
            'id': str(k.get('id') or ''),
            'skill': str(k.get('skill') or ''),
            'target': _as_int(k.get('target')),
            'by': str(k.get('by') or ''),
            'pid': str(k.get('pid') or ''),
            'result': k.get('result'),
            'level': k.get('level'),
            'ts': _as_float(k.get('ts')),
        })
    room['checks'] = clean_checks[-CHECK_KEEP:]
    return room


def next_local_id(items, prefix):
    """给 clues / checks 生成递增 id（前缀 + 数字）"""
    n = 0
    for it in items or []:
        s = str(it.get('id') or '')
        if s.startswith(prefix):
            try:
                n = max(n, int(s[len(prefix):]))
            except ValueError:
                pass
    return '%s%d' % (prefix, n + 1)


def new_room(code, title, scenario, kp_style, owner, module_id=None):
    room = {
        'code': code,
        'title': title or '未命名团',
        'scenario': scenario or '',
        'kpStyle': kp_style or DEFAULT_KP,
        'createdAt': time.time(),
        'owner': owner,
        'moduleId': module_id or '',
        'act': 0,                 # 当前幕（0-based）
        'players': {},
        'messages': [],
        'seq': 0,
        'pending': [],            # 待 KP 回应的玩家发言
        'busy': False,
        'bots': False,
        'solo': False,
        'autoAdvance': True,      # 所有在线真人玩家都发过言就自动推进
        'settings': {
            'model': CFG.get('model', ''),
            'baseUrl': CFG.get('baseUrl', ''),
            'apiKey': '',         # 房间级覆盖，空表示用全局
            'temperature': None,
        },
        'scene': None,            # {title,note,ts} 或 None
        'clues': [],              # [{id,text,done,by,ts}]
        'npcs': [],               # [{name,note,shown,ts}]
        'checks': [],             # 最近 5 条 [{id,skill,target,by,pid,result?,level?,ts}]
        'summary': '',            # AI 压缩的前情摘要
    }
    ROOMS[code] = room
    save_room(room)
    return room


def room_path(code):
    return os.path.join(ROOM_DIR, 'room-%s.json' % code)


def save_room(room):
    try:
        ensure_state_fields(room)
        os.makedirs(ROOM_DIR, exist_ok=True)
        tmp = room_path(room['code']) + '.tmp'
        with open(tmp, 'w', encoding='utf-8') as f:
            json.dump(room, f, ensure_ascii=False)
        os.replace(tmp, room_path(room['code']))
    except Exception:
        traceback.print_exc()


def delete_room_file(code):
    """删档：把 rooms/room-CODE.json 和残留的 .tmp 一起清掉"""
    for p in (room_path(code), room_path(code) + '.tmp'):
        try:
            if os.path.isfile(p):
                os.remove(p)
        except Exception:
            traceback.print_exc()


def load_rooms():
    os.makedirs(ROOM_DIR, exist_ok=True)
    for fn in os.listdir(ROOM_DIR):
        if not (fn.startswith('room-') and fn.endswith('.json')):
            continue
        try:
            with open(os.path.join(ROOM_DIR, fn), 'r', encoding='utf-8') as f:
                r = json.load(f)
            ensure_state_fields(r)      # v1 存档没有 scene/clues/npcs/checks/summary
            ROOMS[r['code']] = r
        except Exception:
            traceback.print_exc()


# --------------------------------------------------------------- 团本 ----

MODULES = {}


def load_modules():
    """读 modules/*.json 团本"""
    MODULES.clear()
    os.makedirs(MODULE_DIR, exist_ok=True)
    for fn in sorted(os.listdir(MODULE_DIR)):
        if not fn.endswith('.json'):
            continue
        path = os.path.join(MODULE_DIR, fn)
        try:
            with open(path, 'r', encoding='utf-8') as f:
                m = json.load(f)
            mid = m.get('id') or os.path.splitext(fn)[0]
            m['id'] = mid
            m['_file'] = fn
            MODULES[mid] = m
        except Exception:
            traceback.print_exc()
    return MODULES


def get_module(mid):
    if not MODULES:
        load_modules()
    return MODULES.get(mid or '')


def module_brief(m):
    return {
        'id': m.get('id'),
        'title': m.get('title'),
        'subtitle': m.get('subtitle', ''),
        'tags': m.get('tags', []),
        'difficulty': m.get('difficulty', ''),
        'players': m.get('players', ''),
        'length': m.get('length', ''),
        'cover': m.get('cover', '📖'),
        'accent': m.get('accent', '#7b5cff'),
        'hook': m.get('hook', ''),
        'companions': [{'name': c.get('name'), 'role': c.get('role', ''),
                        'persona': c.get('persona', '')} for c in (m.get('companions') or [])],
    }


def module_prompt(m):
    """把团本编译成给 KP 的结构化提示"""
    if not m:
        return ''
    parts = ['【团本：%s】' % m.get('title', '')]
    if m.get('subtitle'):
        parts.append(m['subtitle'])
    if m.get('setting'):
        parts.append('— 世界与背景 —\n' + m['setting'])
    if m.get('truth'):
        parts.append('— 真相（只有你知道，绝不直接告诉玩家）—\n' + m['truth'])
    for i, act in enumerate(m.get('acts') or []):
        lines = ['— 第 %d 幕：%s —' % (i + 1, act.get('name', ''))]
        if act.get('goal'):
            lines.append('玩家在这里要达成的：' + act['goal'])
        for b in act.get('beats') or []:
            lines.append('· ' + b)
        if act.get('clues'):
            lines.append('可给出的线索：' + '；'.join(act['clues']))
        parts.append('\n'.join(lines))
    if m.get('npcs'):
        np = []
        for n in m['npcs']:
            s = '- %s：%s' % (n.get('name', ''), n.get('desc', ''))
            if n.get('secret'):
                s += '（秘密：%s）' % n['secret']
            np.append(s)
        parts.append('— NPC —\n' + '\n'.join(np))
    if m.get('endings'):
        parts.append('— 可能的结局 —\n' + '\n'.join(
            '- %s：%s' % (e.get('name', ''), e.get('cond', '')) for e in m['endings']))
    parts.append('推进方式：玩家做出关键行动、拿到本幕核心线索后，自然过渡到下一幕；'
                 '没有明确指令时按上面的节拍自行组织事件，不要跳幕。')
    return '\n\n'.join(parts)


SHEET_RULE = (
    '判定方式：需要判定时不要自己编结果，用 [[1d100]] 让系统掷。'
    '掷骰后按角色卡上的对应技能值判断——≤技能值为成功，≤技能值/2 为困难成功，'
    '≤技能值/5 为极难成功，96~100 为大失败。技能表上没有的能力按 5~20 的默认值处理，'
    '并在叙述里说明你依据的是哪项技能（例：侦查 65）。')


def sheet_prompt(sheet, with_rules=True):
    """把玩家角色卡编译成给 KP 的提示"""
    if not sheet or not isinstance(sheet, dict):
        return ''
    try:
        d = sheet.get('derived') or {}
        a = sheet.get('attrs') or {}
        lines = ['【玩家角色卡 · CoC 7版】']
        head = '%s · %s' % (sheet.get('name') or '无名', sheet.get('occupation') or '')
        if sheet.get('age'):
            head += ' · %s 岁' % sheet['age']
        if sheet.get('sex'):
            head += ' · %s' % sheet['sex']
        lines.append(head)
        if a:
            lines.append('STR %s  CON %s  SIZ %s  DEX %s  APP %s  INT %s  POW %s  EDU %s  LUCK %s'
                         % tuple(a.get(k, '?') for k in
                                 ('STR', 'CON', 'SIZ', 'DEX', 'APP', 'INT', 'POW', 'EDU', 'LUCK')))
        if d:
            lines.append('HP %s  MP %s  SAN %s  MOV %s  DB %s  Build %s'
                         % (d.get('hp'), d.get('mp'), d.get('san'),
                            d.get('mov'), d.get('db'), d.get('build')))
        cur = sheet.get('cur') or {}
        if cur and (cur.get('hp') is not None or cur.get('san') is not None):
            lines.append('当前：HP %s  SAN %s  MP %s'
                         % (cur.get('hp', '?'), cur.get('san', '?'), cur.get('mp', '?')))
        sk = sheet.get('skills') or {}
        if sk:
            top = sorted(sk.items(), key=lambda x: -x[1])[:20]
            lines.append('技能：' + '、'.join('%s %s' % (k, v) for k, v in top))
        bg = sheet.get('background') or {}
        bgs = [('%s—%s' % (k, v)) for k, v in
               (('外貌', bg.get('look')), ('信念', bg.get('idea')), ('重要之人', bg.get('person')),
                ('特殊之地', bg.get('place')), ('宝贵之物', bg.get('item')), ('特质', bg.get('trait')))
               if v]
        if bgs:
            lines.append('背景：' + '；'.join(bgs))
        if with_rules:
            lines.append(SHEET_RULE)
        return '\n'.join(lines)
    except Exception:
        traceback.print_exc()
        return ''


def gen_code():
    alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
    for _ in range(200):
        c = ''.join(random.choice(alphabet) for _ in range(4))
        if c not in ROOMS:
            return c
    return str(int(time.time()))[-6:]


def add_msg(room, kind, name, text, pid=None, to=None, extra=None):
    room['seq'] += 1
    m = {
        'id': room['seq'],
        'ts': time.time(),
        'kind': kind,
        'name': name,
        'pid': pid,
        'text': text,
        'to': to,
    }
    if extra:
        m.update(extra)
    room['messages'].append(m)
    # 只留最近 800 条，避免文件无限增长
    if len(room['messages']) > 800:
        room['messages'] = room['messages'][-800:]
    return m


# ----------------------------------------------------------------- 骰子 ----

DICE_RE = re.compile(r'\[\s*\[(.{1,40}?)\s*\]\s*\]')
FORMULA_RE = re.compile(r'^\s*(\d{0,3})\s*[dD]\s*(\d{1,4})\s*([+-]\s*\d{1,4})?\s*$')


def roll(formula, quiet=False):
    """返回 (文本, 详情 dict)"""
    m = FORMULA_RE.match(formula.replace('暗骰', '').strip())
    if not m:
        return None, None
    n = int(m.group(1) or 1)
    faces = int(m.group(2))
    mod = int((m.group(3) or '0').replace(' ', ''))
    if n < 1 or n > 100 or faces < 2 or faces > 1000:
        return None, None
    rolls = [random.randint(1, faces) for _ in range(n)]
    total = sum(rolls) + mod
    detail = {'formula': '%dd%d%+d' % (n, faces, mod) if mod else '%dd%d' % (n, faces),
              'rolls': rolls, 'mod': mod, 'total': total, 'quiet': quiet}
    if n == 1 and faces == 100:
        tag = ''
        if total <= 5:
            tag = ' 大成功！'
        elif total >= 96:
            tag = ' 大失败…'
        text = '1d100 = %d%s' % (total, tag)
    else:
        body = '+'.join(str(x) for x in rolls)
        text = '%s = %s%s = %d' % (detail['formula'], body,
                                      ('%+d' % mod) if mod else '', total)
    return text, detail


def resolve_dice(text):
    """把 AI 输出里的 [[1d100]] 换成真实掷骰结果"""
    public = []
    secrets = []

    def repl(m):
        inner = m.group(1).strip()
        is_secret = inner.startswith('暗骰')
        txt, det = roll(inner, quiet=is_secret)
        if not txt:
            return m.group(0)
        if is_secret:
            secrets.append(txt)
            return '（暗骰）'
        public.append(txt)
        return txt

    out = DICE_RE.sub(repl, text)
    return out, public, secrets


# ------------------------------------------------------------------ LLM ----

def http_post_json(url, payload, headers=None, proxy='', timeout=120):
    data = json.dumps(payload).encode('utf-8')
    req = urllib.request.Request(url, data=data, method='POST')
    req.add_header('Content-Type', 'application/json')
    for k, v in (headers or {}).items():
        req.add_header(k, v)
    handlers = []
    if proxy:
        handlers.append(urllib.request.ProxyHandler({'http': proxy, 'https': proxy}))
    else:
        handlers.append(urllib.request.ProxyHandler({}))   # 不走系统代理
    opener = urllib.request.build_opener(*handlers)
    with opener.open(req, timeout=timeout) as r:
        return json.loads(r.read().decode('utf-8', 'replace'))


def http_post_stream(url, payload, headers=None, proxy='', timeout=120):
    """POST 但先不读响应体，返回连接对象给流式逐行读"""
    data = json.dumps(payload).encode('utf-8')
    req = urllib.request.Request(url, data=data, method='POST')
    req.add_header('Content-Type', 'application/json')
    req.add_header('Accept', 'text/event-stream')
    for k, v in (headers or {}).items():
        req.add_header(k, v)
    handlers = []
    if proxy:
        handlers.append(urllib.request.ProxyHandler({'http': proxy, 'https': proxy}))
    else:
        handlers.append(urllib.request.ProxyHandler({}))   # 不走系统代理
    opener = urllib.request.build_opener(*handlers)
    return opener.open(req, timeout=timeout)


def room_cfg(room):
    s = room.get('settings') or {}
    c = {
        'baseUrl': (s.get('baseUrl') or CFG.get('baseUrl') or '').rstrip('/'),
        'apiKey': s.get('apiKey') or CFG.get('apiKey') or '',
        'model': s.get('model') or CFG.get('model') or '',
        'temperature': s.get('temperature') if s.get('temperature') is not None else CFG.get('temperature'),
        'maxTokens': CFG.get('maxTokens'),
        'proxy': CFG.get('proxy') or '',
        'timeout': CFG.get('timeout') or 120,
    }
    return c


def llm_payload(c, messages, stream=False):
    return {
        'model': c['model'],
        'messages': messages,
        'temperature': c['temperature'],
        'max_tokens': c['maxTokens'],
        'presence_penalty': 0.4,
        'frequency_penalty': 0.3,
        'stream': bool(stream),
    }


def call_llm(room, messages, on_delta=None):
    """调模型。给了 on_delta 就走流式逐段回调；流式出错自动降级成一次拿完"""
    c = room_cfg(room)
    if DEMO:
        return demo_reply(room, messages, on_delta)
    if not c['apiKey']:
        raise RuntimeError('还没填 API Key：设置 → AI 接口 → 填 Key')
    if not c['baseUrl']:
        raise RuntimeError('还没填 API 地址')
    if on_delta is not None:
        try:
            return call_llm_stream(c, messages, on_delta)
        except Exception:
            # 流式不稳就退回一次性调用，不能让整轮对话失败
            traceback.print_exc()
    return call_llm_once(c, messages)


def call_llm_once(c, messages):
    url = c['baseUrl'] + '/chat/completions'
    try:
        resp = http_post_json(url, llm_payload(c, messages, False),
                              headers={'Authorization': 'Bearer ' + c['apiKey']},
                              proxy=c['proxy'], timeout=c['timeout'])
    except urllib.error.HTTPError as e:
        body = ''
        try:
            body = e.read().decode('utf-8', 'replace')[:400]
        except Exception:
            pass
        raise RuntimeError('接口返回 %s：%s' % (e.code, body))
    except urllib.error.URLError as e:
        raise RuntimeError('连不上接口（%s）。若开了代理，在设置里填代理地址。' % e.reason)
    except socket.timeout:
        raise RuntimeError('接口超时。')

    try:
        return resp['choices'][0]['message']['content'].strip()
    except Exception:
        raise RuntimeError('接口返回格式不对：%s' % json.dumps(resp, ensure_ascii=False)[:300])


def call_llm_stream(c, messages, on_delta):
    """读 data: {...} 增量。收到过内容就返回，一条都没收到才抛错交给上层降级"""
    url = c['baseUrl'] + '/chat/completions'
    try:
        resp = http_post_stream(url, llm_payload(c, messages, True),
                                headers={'Authorization': 'Bearer ' + c['apiKey']},
                                proxy=c['proxy'], timeout=c['timeout'])
    except urllib.error.HTTPError as e:
        body = ''
        try:
            body = e.read().decode('utf-8', 'replace')[:400]
        except Exception:
            pass
        raise RuntimeError('接口返回 %s：%s' % (e.code, body))
    except urllib.error.URLError as e:
        raise RuntimeError('连不上接口（%s）。若开了代理，在设置里填代理地址。' % e.reason)
    except socket.timeout:
        raise RuntimeError('接口超时。')

    parts = []
    err = None
    try:
        while True:
            raw = resp.readline()
            if not raw:
                break
            line = raw.decode('utf-8', 'replace').strip()
            if not line or line.startswith(':'):
                continue
            if line.startswith('data:'):
                line = line[5:].strip()
            if not line:
                continue
            if line == '[DONE]':
                break
            try:
                obj = json.loads(line)
                choice = (obj.get('choices') or [{}])[0] or {}
                delta = choice.get('delta') or {}
                piece = delta.get('content') or ''
                if not piece:
                    # 少数服务在流式里回完整 message
                    piece = (choice.get('message') or {}).get('content') or ''
            except Exception:
                if not parts:
                    raise RuntimeError('流式解析失败：%s' % line[:200])
                continue
            if piece:
                parts.append(piece)
                try:
                    on_delta(piece)
                except Exception:
                    traceback.print_exc()
    except Exception as e:
        err = e
    finally:
        try:
            resp.close()
        except Exception:
            pass

    text = ''.join(parts).strip()
    if text:
        return text
    raise err or RuntimeError('流式返回没有内容')


def llm_ping():
    """用全局配置打一个最小请求，验证 key / 地址 / 代理"""
    if DEMO:
        return {'ok': True, 'model': 'demo'}
    if not CFG.get('apiKey'):
        return {'ok': False, 'error': '还没填 API Key'}
    url = (CFG.get('baseUrl') or '').rstrip('/') + '/chat/completions'
    payload = {'model': CFG.get('model'), 'messages': [{'role': 'user', 'content': '回复 OK'}],
               'max_tokens': 8, 'stream': False}
    try:
        r = http_post_json(url, payload,
                           headers={'Authorization': 'Bearer ' + CFG['apiKey']},
                           proxy=CFG.get('proxy') or '', timeout=30)
        txt = r['choices'][0]['message']['content']
        return {'ok': True, 'model': CFG.get('model'), 'reply': txt[:40]}
    except urllib.error.HTTPError as e:
        body = ''
        try:
            body = e.read().decode('utf-8', 'replace')[:300]
        except Exception:
            pass
        return {'ok': False, 'error': 'HTTP %s %s' % (e.code, body)}
    except Exception as e:
        return {'ok': False, 'error': str(e)}


DEMO_LINES = [
    '走廊尽头的灯闪了两下。有股铁锈味，不重，但一直在。\n\n隔壁房间传来敲击声，很轻，很规律，像有人在数数。',
    '墙上有一排名字，被刮掉了。刮得很深，露出里面的砖。\n\n他把灯举高：「这地方三十年前就封了。」',
    '门缝里塞着张纸条，同一句话写了七遍：别回头。\n\n你们身后只有一堵墙。墙上有一道新划的印子。',
    '楼梯上坐着一个人，背对着你们，肩膀在动。\n\n他手里攥着一把钥匙。钥匙串上只有一把。',
    '桌上摆着两副碗筷。一副是干净的。\n\n另一副里的汤还热着。',
    '窗玻璃上有个手印，在外侧。这是三楼。',
]


def demo_reply(room, messages, on_delta=None):
    text = random.choice(DEMO_LINES) + '\n\n— 演示模式：未连接真实 API —'
    if on_delta is None:
        time.sleep(0.8)
        return text
    # 演示模式也把流式演一遍，前端不用等真 Key 就能联调
    time.sleep(0.2)
    step = 5
    for i in range(0, len(text), step):
        on_delta(text[i:i + step])
        time.sleep(0.03)
    time.sleep(0.15)
    return text


# ---------------------------------------------------------- 流式广播 ----

class StreamSub(object):
    """一个 SSE 连接对应的流式增量队列"""

    def __init__(self, pid=''):
        self.pid = pid
        self.q = queue.Queue(maxsize=600)

    def put(self, name, data):
        try:
            self.q.put_nowait((name, data))
        except queue.Full:
            pass            # 客户端太慢就丢增量，别把服务拖住

    def drain(self):
        out = []
        while True:
            try:
                out.append(self.q.get_nowait())
            except queue.Empty:
                return out


def stream_sub(room, pid=''):
    sub = StreamSub(pid)
    with LOCK:
        STREAM_SUBS.setdefault(room['code'], []).append(sub)
    return sub


def stream_unsub(room, sub):
    with LOCK:
        lst = STREAM_SUBS.get(room['code']) or []
        if sub in lst:
            lst.remove(sub)
        if not lst:
            STREAM_SUBS.pop(room['code'], None)


def stream_push(room, delta, mid=None):
    """把一段增量推给这个房间所有连接"""
    with LOCK:
        subs = list(STREAM_SUBS.get(room['code']) or [])
    for s in subs:
        s.put('stream', {'id': mid or 0, 'delta': delta})


def stream_done(room, mid=None):
    with LOCK:
        subs = list(STREAM_SUBS.get(room['code']) or [])
    for s in subs:
        s.put('stream', {'id': mid or 0, 'done': True})


def memory_prompt(room):
    """把摘要 / 场景 / 未结线索压成一段给 KP 的记忆提示"""
    parts = []
    summary = (room.get('summary') or '').strip()
    if summary:
        parts.append('【前情摘要】\n' + summary)
    scene = room.get('scene')
    if isinstance(scene, dict):
        st = (scene.get('title') or '').strip()
        sn = (scene.get('note') or '').strip()
        if st or sn:
            parts.append('【当前场景】\n标题：%s\n描述：%s' % (st or '未命名', sn or '（无）'))
    todo = [c for c in (room.get('clues') or []) if not c.get('done')]
    if todo:
        lines = ['【玩家已掌握的线索】']
        for c in todo[-12:]:
            t = (c.get('text') or '').strip()
            if t:
                lines.append('· ' + t)
        if len(lines) > 1:
            parts.append('\n'.join(lines))
    return '\n\n'.join(parts)


def build_llm_messages(room, pending):
    """构造发给 AI 的上下文"""
    sys_parts = [room.get('kpStyle') or DEFAULT_KP, INFO_RULE]
    if room.get('scenario'):
        sys_parts.append('【剧本 / 世界设定】\n' + room['scenario'])
    mod = get_module(room.get('moduleId'))
    if mod:
        sys_parts.append(module_prompt(mod))
        acts = mod.get('acts') or []
        if acts:
            i = min(room.get('act', 0), len(acts) - 1)
            sys_parts.append('【当前进度】第 %d 幕 / 共 %d 幕 · %s'
                             % (i + 1, len(acts), acts[i].get('name', '')))
    roster = []
    for pid, p in room['players'].items():
        if p.get('left'):
            continue
        desc = p.get('char') or ''
        tag = '（AI 同伴，由模型单独扮演，你不要替他们说话）' if p.get('bot') else ''
        roster.append('- %s%s%s' % (p.get('name', pid), ('：' + desc) if desc else '', tag))
    if roster:
        sys_parts.append('【在场角色】\n' + '\n'.join(roster))

    # 真人玩家的角色卡（CoC 数据），判定规则单独放最后
    has_sheet = False
    for pid, p in room['players'].items():
        if p.get('left') or p.get('bot'):
            continue
        sp = sheet_prompt(p.get('sheet'), with_rules=False)
        if sp:
            sys_parts.append(sp)
            has_sheet = True
    # 团本、角色卡之后 —— 记忆层（摘要 / 场景 / 已掌握线索）
    mem = memory_prompt(room)
    if mem:
        sys_parts.append(mem)
    if has_sheet:
        sys_parts.append(SHEET_RULE)
    sys_msg = {'role': 'system', 'content': '\n\n'.join(sys_parts)}

    pend_ids = set(m['id'] for m in pending)
    msgs = [sys_msg]
    # 历史（去掉系统提示、只取叙事与玩家行动），本轮待回应的那条单独放到最后
    hist = room['messages'][-40:]
    for m in hist:
        if m['id'] in pend_ids:
            continue
        if m['kind'] == 'kp':
            msgs.append({'role': 'assistant', 'content': m['text']})
        elif m['kind'] == 'player':
            if m.get('to') and not m.get('whisper'):
                continue
            text = '%s：%s' % (m['name'], m['text'])
            if m.get('whisper'):
                text = '（悄悄对你说）' + text
            msgs.append({'role': 'user', 'content': text})
    if pending:
        for m in pending:
            t = '%s：%s' % (m['name'], m['text'])
            if m.get('whisper'):
                t = '（只有你能听见）' + t
            msgs.append({'role': 'user', 'content': t})
    return msgs


# ------------------------------------------------------------ 推进/回应 ----

def do_advance(room, force_prompt=None):
    """把 pending 交给 AI，生成 KP 回应"""
    with LOCK:
        if room.get('busy'):
            return
        pending = [m for m in room['pending'] if m['kind'] == 'player']
        if not pending and not force_prompt:
            return
        room['busy'] = True
        room['pending'] = []
        # 先把本回合玩家发言归档进消息流（不在 pending 里重复）
        save_room(room)

    err = None
    with LOCK:
        bots = [p for p in room['players'].values()
                if p.get('bot') and not p.get('left')] if room.get('solo') else []
    try:
        # AI 同伴先接一句，再让 KP 统一回应
        for b in bots:
            try:
                line = make_bot_line(room, b, pending)
                if not line:
                    continue
                with LOCK:
                    mm = add_msg(room, 'player', b['name'], line, pid=b['pid'],
                                 extra={'bot': True})
                    pending.append(mm)
                    save_room(room)
            except Exception:
                traceback.print_exc()
        msgs = build_llm_messages(room, pending)
        if force_prompt:
            msgs.append({'role': 'user', 'content': force_prompt})
        with LOCK:
            mid = room['seq'] + 1          # 这条 KP 消息将来的 id，流式增量按它归组
        text = call_llm(room, msgs, on_delta=lambda d: stream_push(room, d, mid))
        text, pubs, secrets = resolve_dice(text)
        stream_done(room, mid)
        with LOCK:
            for s in secrets:
                add_msg(room, 'dice', '暗骰', s, to='kp')
            add_msg(room, 'kp', 'KP', text)
            room['busy'] = False
            room['lastAdvance'] = time.time()
            save_room(room)
    except Exception as e:
        err = str(e)
        stream_done(room)
        with LOCK:
            add_msg(room, 'sys', '系统', '❌ ' + err)
            room['busy'] = False
            save_room(room)


def maybe_auto_advance(room):
    if not room.get('autoAdvance') or room.get('busy'):
        return
    real = [p for pid, p in room['players'].items()
            if not p.get('left') and not p.get('bot') and p.get('online')]
    # 至少要两个真人在场才自动推进；一个人玩时由自己点「让 KP 回应」
    if len(real) < 2:
        return
    spoke = set()
    for m in room['pending']:
        if m['kind'] == 'player':
            spoke.add(m['pid'])
    if all(p.get('pid') in spoke for p in real):
        threading.Thread(target=do_advance, args=(room,), daemon=True).start()


DEMO_BOT_LINES = [
    '（同伴）我先去看看那扇门，你留意身后。',
    '（同伴）等等——你听见了吗。',
    '（同伴）这地方的灰太干净了，像刚有人扫过。',
    '（同伴）我数过了，十三把椅子。',
    '（同伴）别急。让我先闻闻。',
    '（同伴）这锁是新的。',
]


def make_bot_line(room, bot, pending=None):
    """AI 队友发言"""
    if DEMO:
        time.sleep(0.3)
        return random.choice(DEMO_BOT_LINES).replace('（同伴）', '')
    lead = ''
    if pending:
        lead = '玩家这一轮做了：' + ' / '.join('%s：%s' % (m['name'], m['text'][:60]) for m in pending[-4:])
    msgs = build_llm_messages(room, [])
    msgs.append({'role': 'user', 'content':
                 '现在轮到你扮「%s」%s。\n%s\n'
                 '只写你要说的话或要做的动作。可以短到只有三四个字，也可以一句都不说只做动作。'
                 '不要旁白，不要替玩家或别人行动，不要重复玩家刚说的，不要总结。'
                 % (bot['name'], ('（' + (bot.get('char') or '') + '）') if bot.get('char') else '', lead)})
    text = call_llm(room, msgs)
    return text.strip().strip('"“”').split('\n')[0][:120]


# --------------------------------------------------------- 记忆 / 团记 ----

def player_name(room, pid):
    p = room['players'].get(pid) if pid else None
    return ((p or {}).get('name') or '玩家')


def set_scene(room, title, note='', clear=False):
    """设置或清空场景卡；title 和 note 都空等于清空"""
    title = (title or '').strip()[:60]
    note = (note or '').strip()[:600]
    if clear or (not title and not note):
        room['scene'] = None
        add_msg(room, 'sys', '系统', '场景卡已清除')
        return None
    scene = {'title': title or '未命名场景', 'note': note, 'ts': time.time()}
    room['scene'] = scene
    add_msg(room, 'sys', '系统',
            '场景：%s%s' % (scene['title'], (' · ' + note[:80]) if note else ''))
    return scene


def add_clue(room, pid, text):
    text = (text or '').strip()[:200]
    if not text:
        return None
    item = {'id': next_local_id(room['clues'], 'c'), 'text': text, 'done': False,
            'by': player_name(room, pid), 'ts': time.time()}
    room['clues'].append(item)
    room['clues'] = room['clues'][-CLUE_MAX:]
    add_msg(room, 'sys', '系统', '记下线索：' + text)
    return item


def toggle_clue(room, pid, cid, done):
    for c in room['clues']:
        if c.get('id') == cid:
            c['done'] = bool(done)
            if pid:
                c['by'] = player_name(room, pid)
            return c
    return None


def remove_clue(room, cid):
    for i, c in enumerate(room['clues']):
        if c.get('id') == cid:
            return room['clues'].pop(i)
    return None


def set_npc(room, pid, name, note='', shown=None):
    """同名则更新，否则新增"""
    name = (name or '').strip()[:40]
    if not name:
        return None
    note = (note or '').strip()[:400]
    for n in room['npcs']:
        if n.get('name') == name:
            if note:
                n['note'] = note
            if shown is not None:
                n['shown'] = bool(shown)
            n['ts'] = time.time()
            return n
    item = {'name': name, 'note': note, 'shown': bool(shown), 'ts': time.time()}
    room['npcs'].append(item)
    room['npcs'] = room['npcs'][-NPC_MAX:]
    add_msg(room, 'sys', '系统', '人物登场：' + name)
    return item


def add_note(room, pid, text):
    text = (text or '').strip()[:2000]
    if not text:
        return None
    return add_msg(room, 'note', player_name(room, pid), text, pid=pid)


def transcript_for_summary(room, limit=6000):
    lines = []
    for m in room['messages']:
        k = m.get('kind')
        if k == 'kp':
            lines.append('KP：' + (m.get('text') or ''))
        elif k == 'player':
            lines.append('%s：%s' % (m.get('name') or '', m.get('text') or ''))
        elif k in ('dice', 'check'):
            lines.append('（%s）%s' % ('骰子' if k == 'dice' else '检定', m.get('text') or ''))
        elif k == 'note':
            lines.append('（手记）%s：%s' % (m.get('name') or '', m.get('text') or ''))
    txt = '\n'.join(lines)
    if len(txt) > limit:
        txt = txt[-limit:]        # 只压最近的剧情，别把 token 吃爆
    return txt


def summary_messages(room):
    """摘要提示：只读 room 不调模型，调用方自己在锁外发请求"""
    convo = transcript_for_summary(room)
    if not convo.strip():
        raise RuntimeError('还没有剧情可以压缩，先说两句')
    mod = get_module(room.get('moduleId'))
    head = '这是《%s》的跑团记录。' % ((mod or {}).get('title') or room.get('title'))
    scene = room.get('scene')
    if isinstance(scene, dict) and scene.get('title'):
        head += '当前场景：%s。' % scene['title']
    return [
        {'role': 'system', 'content':
         '你是跑团记录员。把给出的团记压成 200~300 字的前情提要，第三人称。'
         '只写已经发生、确定发生的事：去过哪、见过谁、拿到了什么、失去了什么、'
         '还没解开的是什么。不写推测，不写修辞，不写「接下来」。直接输出提要正文。'},
        {'role': 'user', 'content': head + '\n\n' + convo},
    ]


def sheet_skill(room, pid, skill):
    """从角色卡里取技能值，取不到返回 None"""
    p = room['players'].get(pid) if pid else None
    sk = ((p or {}).get('sheet') or {}).get('skills') or {}
    try:
        if skill in sk:
            return int(sk[skill])
    except Exception:
        pass
    return None


def request_check(room, pid, skill, target):
    """发起检定：写一条 check 消息并记进 checks。返回 (item, error)"""
    skill = (skill or '').strip()[:24]
    if not skill:
        return None, '缺少技能名'
    if target is None or target == '':
        v = sheet_skill(room, pid, skill)
        target = v if v is not None else 50       # 角色卡没有这项就按 50
    try:
        target = int(target)
    except Exception:
        return None, '目标值要填数字'
    if target < 1 or target > 999:
        return None, '目标值要在 1~999 之间'
    item = {'id': next_local_id(room['checks'], 'k'), 'skill': skill, 'target': target,
            'by': player_name(room, pid), 'pid': pid or '', 'result': None,
            'level': None, 'ts': time.time()}
    room['checks'].append(item)
    room['checks'] = room['checks'][-CHECK_KEEP:]
    add_msg(room, 'check', 'KP', 'KP 要求：%s 检定，目标 %d' % (skill, target),
            extra={'checkId': item['id'], 'skill': skill, 'target': target})
    return item, None


def coc_level(v, target):
    """COC 7 版等级：1-5 大成功，96-100 大失败，其余按 /5 /2 /1 分档"""
    if v <= 5:
        return '大成功'
    if v >= 96:
        return '大失败'
    if v <= max(1, target // 5):
        return '极难成功'
    if v <= max(1, target // 2):
        return '困难成功'
    if v <= target:
        return '常规成功'
    return '失败'


def roll_check(room, pid, cid):
    """掷 1d100 判定并写回。返回 (dict, error)"""
    item = None
    for k in room['checks']:
        if k.get('id') == cid:
            item = k
            break
    if not item:
        return None, '检定不存在（可能已被挤出最近 5 条）'
    v = random.randint(1, 100)
    level = coc_level(v, item['target'])
    item['result'] = v
    item['level'] = level
    text = '%s 检定：1d100 = %d / 目标 %d → %s' % (item['skill'], v, item['target'], level)
    add_msg(room, 'check', 'KP', text, pid=pid,
            extra={'checkId': item['id'], 'skill': item['skill'],
                   'target': item['target'], 'roll': v, 'level': level})
    return {'text': text, 'level': level, 'roll': v}, None


def fmt_ts(ts):
    try:
        return time.strftime('%Y-%m-%d %H:%M', time.localtime(float(ts)))
    except Exception:
        return ''


def export_log(room, fmt='md'):
    """整局导出成纯文本团记。fmt=md 加标题层级，txt 只留分隔线"""
    md = (fmt or 'md').lower() != 'txt'
    title = room.get('title') or '未命名团'
    L = []
    if md:
        L.append('# ' + title)
        L.append('')
        L.append('> 房间码 %s · 导出于 %s' % (room.get('code'), fmt_ts(time.time())))
    else:
        L.append(title)
        L.append('=' * 40)
        L.append('房间码 %s  导出于 %s' % (room.get('code'), fmt_ts(time.time())))

    def h2(s):
        L.append('')
        if md:
            L.append('## ' + s)
        else:
            L.append('── %s ──' % s)

    mod = get_module(room.get('moduleId'))
    if mod:
        acts = mod.get('acts') or []
        idx = min(room.get('act', 0), max(len(acts) - 1, 0))
        h2('团本')
        L.append('%s · 第 %d 幕 / 共 %d 幕%s'
                 % (mod.get('title') or '',
                    room.get('act', 0) + 1, len(acts),
                    (' · ' + acts[idx].get('name', '')) if acts else ''))

    h2('人物')
    people = [p for p in room['players'].values() if not p.get('left')]
    if people:
        for p in people:
            s = '- %s' % (p.get('name') or '')
            if p.get('bot'):
                s += '（AI 同伴）'
            if p.get('char'):
                s += ' · ' + p['char']
            L.append(s)
    else:
        L.append('（无）')

    h2('场景')
    scene = room.get('scene')
    if isinstance(scene, dict) and (scene.get('title') or scene.get('note')):
        L.append((scene.get('title') or '').strip())
        if scene.get('note'):
            L.append(scene['note'])
    else:
        L.append('（未设定）')

    h2('线索')
    clues = room.get('clues') or []
    if clues:
        for c in clues:
            L.append('%s %s' % ('[x]' if c.get('done') else '[ ]', c.get('text') or ''))
    else:
        L.append('（无）')

    if (room.get('summary') or '').strip():
        h2('前情摘要')
        L.append(room['summary'])

    h2('记录')
    for m in room['messages']:
        k = m.get('kind')
        text = m.get('text') or ''
        name = m.get('name') or ''
        if k == 'sys':
            L.append('> 系统：' + text if md else '-- 系统：' + text)
        elif k == 'dice':
            L.append('- 骰子 · %s：%s' % (name, text))
        elif k == 'check':
            L.append('- 检定 · %s' % text)
        elif k == 'note':
            L.append('- 手记 · %s：%s' % (name, text))
        elif k == 'player':
            L.append('**%s**：%s' % (name, text) if md else '%s：%s' % (name, text))
        elif k == 'kp':
            L.append('')
            L.append(text)
        else:
            if text:
                L.append(text)
    return '\n'.join(L).rstrip() + '\n'


# ---------------------------------------------------------------- HTTP -----

MIME = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.png': 'image/png',
    '.svg': 'image/svg+xml',
    '.ico': 'image/x-icon',
}

# /web/ 下允许直出的扩展名（白名单，其余一律 404）
STATIC_EXT = ('.html', '.css', '.js', '.svg', '.png', '.ico')


def web_static_path(rel):
    """把 /web/ 下的相对路径映射成磁盘路径；目录穿越 / 扩展名不符返回 None"""
    if not rel:
        return None
    rel = rel.replace('\\', '/').lstrip('/')
    if '\x00' in rel:
        return None
    if '..' in rel.split('/'):          # 防目录穿越
        return None
    ext = os.path.splitext(rel)[1].lower()
    if ext not in STATIC_EXT:
        return None
    root = os.path.abspath(WEB_DIR)
    path = os.path.abspath(os.path.join(root, rel))
    if path != root and not path.startswith(root + os.sep):
        return None
    return path


class Handler(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'
    server_version = 'AITRPG/1.0'

    def log_message(self, fmt, *args):
        if os.environ.get('AITRPG_VERBOSE'):
            sys.stderr.write('%s - %s\n' % (self.address_string(), fmt % args))

    # ---------- helpers ----------
    def _json(self, obj, code=200):
        body = json.dumps(obj, ensure_ascii=False).encode('utf-8')
        self.send_response(code)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Access-Control-Allow-Origin', '*')
        self.end_headers()
        self.wfile.write(body)

    def _read_json(self):
        n = int(self.headers.get('Content-Length') or 0)
        if not n:
            return {}
        raw = self.rfile.read(n)
        try:
            return json.loads(raw.decode('utf-8'))
        except Exception:
            return {}

    def _file(self, rel):
        return self._send_file(os.path.join(BASE_DIR, rel))

    def _page(self, *rels):
        """按顺序找第一个存在的页面（新 web/ 优先，旧根目录兜底）"""
        for rel in rels:
            path = os.path.join(BASE_DIR, rel)
            if os.path.isfile(path):
                return self._send_file(path)
        return self.send_error(404)

    def _send_file(self, path):
        if not os.path.isfile(path):
            return self.send_error(404)
        try:
            with open(path, 'rb') as f:
                body = f.read()
        except OSError:
            return self.send_error(404)
        ext = os.path.splitext(path)[1].lower()
        self.send_response(200)
        self.send_header('Content-Type', MIME.get(ext, 'application/octet-stream'))
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Cache-Control', 'no-store')
        self.end_headers()
        self.wfile.write(body)

    def _serve_web(self, rel):
        """GET /web/<file> —— 只放行 web/ 目录 + 白名单扩展名"""
        path = web_static_path(unquote(rel))
        if not path:
            return self.send_error(404)
        return self._send_file(path)

    def _text(self, body, filename=None):
        data = body.encode('utf-8')
        self.send_response(200)
        self.send_header('Content-Type', 'text/plain; charset=utf-8')
        self.send_header('Content-Length', str(len(data)))
        self.send_header('Cache-Control', 'no-store')
        if filename:
            self.send_header('Content-Disposition',
                             'attachment; filename="%s"; filename*=UTF-8\'\'%s'
                             % (filename, quote(filename)))
        self.end_headers()
        self.wfile.write(data)

    def _room(self, code):
        r = ROOMS.get(code) or ROOMS.get((code or '').upper())
        if not r:
            self._json({'error': '房间不存在'}, 404)
        return r

    # ---------- GET ----------
    def do_GET(self):
        u = urlparse(self.path)
        path, qs = u.path, parse_qs(u.query)

        if path in ('/', '/index.html'):
            return self._page('web/index.html', 'ui.html')
        if path == '/ui.html':
            return self._page('web/index.html', 'ui.html')
        if path == '/sheet.html':
            return self._page('web/sheet.html', 'sheet.html')
        if path in ('/web', '/web/'):
            return self._page('web/index.html', 'ui.html')
        if path.startswith('/web/'):
            return self._serve_web(path[5:])
        if path in ('/manifest.json', '/icon-192.png', '/icon-512.png',
                    '/apple-touch-icon.png', '/app.ico'):
            return self._file(path.lstrip('/'))
        if path == '/api/modules':
            if not MODULES:
                load_modules()
            return self._json({'modules': [module_brief(m) for m in MODULES.values()]})

        if path == '/api/config':
            with LOCK:
                return self._json({
                    'baseUrl': CFG.get('baseUrl'),
                    'model': CFG.get('model'),
                    'hasKey': bool(CFG.get('apiKey')),
                    'proxy': CFG.get('proxy'),
                    'demo': DEMO,
                })
        if path == '/api/rooms':
            with LOCK:
                out = []
                for r in sorted(ROOMS.values(), key=lambda x: -x['createdAt'])[:50]:
                    mod = get_module(r.get('moduleId'))
                    out.append({
                        'code': r['code'], 'title': r['title'],
                        'players': len([p for p in r['players'].values() if not p.get('left')]),
                        'messages': len(r['messages']), 'ts': r['createdAt'],
                        'moduleId': r.get('moduleId') or '',
                        'solo': bool(r.get('solo')),
                        'act': r.get('act', 0),
                        'cover': (mod or {}).get('cover', '🎲'),
                        'total': len((mod or {}).get('acts') or []),
                    })
                return self._json({'rooms': out})

        m = re.match(r'^/api/rooms/([A-Za-z0-9]+)(?:/(state|events|prompt|log))?$', path)
        if m:
            code, sub = m.group(1), m.group(2)
            room = self._room(code)
            if not room:
                return
            if sub == 'state':
                return self._json(public_state(room))
            if sub == 'events':
                return self.sse(room, qs)
            if sub == 'log':
                fmt = ((qs.get('format') or ['md'])[0] or 'md').lower()
                fmt = 'txt' if fmt == 'txt' else 'md'
                with LOCK:
                    body = export_log(room, fmt)
                return self._text(body, filename='room-%s.%s' % (room['code'], fmt))
            if sub == 'prompt':
                try:
                    msgs = build_llm_messages(room, [])
                except Exception:
                    msgs = []
                sysmsg = msgs[0]['content'] if msgs else ''
                return self._json({'chars': len(sysmsg), 'system': sysmsg})
            return self._json(public_state(room))

        return self.send_error(404)

    # ---------- POST ----------
    def do_POST(self):
        u = urlparse(self.path)
        path = u.path
        body = self._read_json()

        if path == '/api/config':
            with LOCK:
                for k in ('baseUrl', 'apiKey', 'model', 'proxy', 'temperature', 'maxTokens'):
                    if k in body:
                        CFG[k] = body[k]
                save_cfg()
                return self._json({'ok': True, 'hasKey': bool(CFG.get('apiKey'))})

        if path == '/api/selftest':
            return self._json(llm_ping())

        # ------- 单机开局：选团本 → 建房间 → 加我 → 加 AI 同伴 → 说开场白 -------
        if path == '/api/solo/start':
            mid = body.get('moduleId') or ''
            mod = get_module(mid)
            with LOCK:
                code = gen_code()
                title = (mod.get('title') if mod else body.get('title')) or '自由团'
                kp_style = body.get('kpStyle') or (mod.get('kpStyle') if mod else '') or None
                room = new_room(code, title, ('' if mod else body.get('scenario')),
                                kp_style, '', mid)
                room['solo'] = True
                room['act'] = 0

                sheet = body.get('sheet') if isinstance(body.get('sheet'), dict) else None
                name = (body.get('name') or (sheet or {}).get('name') or '我')[:16]
                pid = 'p' + str(int(time.time() * 1000))[-9:]
                room['players'][pid] = {
                    'pid': pid, 'name': name,
                    'char': (body.get('char') or '')[:200],
                    'sheet': sheet,
                    'online': True, 'left': False, 'bot': False,
                    'lastSeen': time.time(),
                }

                # AI 同伴
                want = int(body.get('companions') or 0)
                pool = list((mod or {}).get('companions') or [])
                added = []
                for i in range(min(want, len(pool)) if pool else 0):
                    c = pool[i]
                    bpid = 'bot' + str(int(time.time() * 1000) + i + 1)[-8:]
                    room['players'][bpid] = {
                        'pid': bpid, 'name': (c.get('name') or ('同伴%d' % (i + 1)))[:16],
                        'char': ('%s %s' % (c.get('role', ''), c.get('persona', ''))).strip()[:200],
                        'online': True, 'left': False, 'bot': True,
                        'lastSeen': time.time(),
                    }
                    added.append(room['players'][bpid]['name'])

                # 开场
                if mod:
                    add_msg(room, 'sys', '系统',
                            '团本：%s · %s' % (mod.get('title', ''), mod.get('subtitle', '')))
                if added:
                    add_msg(room, 'sys', '系统', '同伴：' + '、'.join(added))
                intro = (mod or {}).get('intro') or ''
                if intro:
                    text, pubs, secrets = resolve_dice(intro)
                    add_msg(room, 'kp', 'KP', text)
                else:
                    add_msg(room, 'kp', 'KP',
                            '请先描述你想从哪里开始，我会据此铺开场景。')
                save_room(room)
                return self._json({'code': code, 'pid': pid, 'state': public_state(room)})

        if path == '/api/rooms':
            with LOCK:
                code = gen_code()
                room = new_room(code, body.get('title'), body.get('scenario'),
                                body.get('kpStyle'), body.get('owner') or '')
                add_msg(room, 'sys', '系统',
                        '房间已创建。把房间码 %s 发给队友，或让他们扫描同一地址。' % code)
                if room['scenario']:
                    add_msg(room, 'sys', '系统', '剧本：' + room['scenario'][:200])
                save_room(room)
                return self._json({'code': code})

        m = re.match(r'^/api/rooms/([A-Za-z0-9]+)/(join|say|advance|roll|config|reset|bot|next'
                     r'|scene|clue|npc|note|summary|check/roll|check|rename)$', path)
        if not m:
            return self.send_error(404)
        code, act = m.group(1), m.group(2)
        room = self._room(code)
        if not room:
            return

        if act == 'join':
            with LOCK:
                pid = body.get('pid') or ('p' + str(int(time.time() * 1000))[-9:])
                p = room['players'].get(pid) or {}
                p.update({
                    'pid': pid,
                    'name': (body.get('name') or p.get('name') or '玩家')[:16],
                    'char': (body.get('char') or p.get('char') or '')[:200],
                    'online': True,
                    'left': False,
                    'lastSeen': time.time(),
                    'bot': bool(body.get('bot')),
                })
                if isinstance(body.get('sheet'), dict):
                    p['sheet'] = body['sheet']
                is_new = pid not in room['players']
                room['players'][pid] = p
                if is_new:
                    add_msg(room, 'sys', '系统', '%s 加入了房间' % p['name'])
                save_room(room)
                return self._json({'ok': True, 'pid': pid, 'code': code,
                                   'state': public_state(room)})

        if act == 'say':
            with LOCK:
                pid = body.get('pid')
                p = room['players'].get(pid)
                if not p:
                    return self._json({'error': '先加入房间'}, 400)
                text = (body.get('text') or '').strip()
                if not text:
                    return self._json({'error': '空消息'}, 400)
                p['lastSeen'] = time.time()
                p['online'] = True

                # 骰子指令
                if text.startswith('/r') or text.startswith('。r'):
                    txt, det = roll(text.split(' ', 1)[1] if ' ' in text else '1d100')
                    if not txt:
                        return self._json({'error': '骰子格式如 /r 1d20+3'}, 400)
                    add_msg(room, 'dice', p['name'], txt, pid=pid)
                    save_room(room)
                    return self._json({'ok': True})

                whisper = bool(body.get('whisper'))
                m = add_msg(room, 'player', p['name'], text[:1000], pid=pid,
                            to='kp' if whisper else None, extra={'whisper': whisper})
                room['pending'].append(m)
                save_room(room)

            threading.Thread(target=maybe_auto_advance, args=(room,), daemon=True).start()
            return self._json({'ok': True})

        if act == 'advance':
            threading.Thread(target=do_advance, args=(room,), daemon=True).start()
            return self._json({'ok': True})

        if act == 'next':
            with LOCK:
                mod = get_module(room.get('moduleId'))
                acts = (mod or {}).get('acts') or []
                if not acts:
                    return self._json({'error': '这个团没有分幕'}, 400)
                if room.get('act', 0) >= len(acts) - 1:
                    return self._json({'error': '已经是最后一幕了'}, 400)
                room['act'] = room.get('act', 0) + 1
                cur = acts[room['act']]
                add_msg(room, 'sys', '系统',
                        '—— 第 %d 幕：%s ——' % (room['act'] + 1, cur.get('name', '')))
                save_room(room)
                prompt = ('【导演提示】推进到第 %d 幕「%s」。本幕玩家要达成：%s。'
                          '请用两三句做场景过渡，把玩家带进新的场面，然后停在一个需要他们行动的点上。'
                          % (room['act'] + 1, cur.get('name', ''), cur.get('goal', '')))
            threading.Thread(target=do_advance, args=(room, prompt), daemon=True).start()
            return self._json({'ok': True, 'act': room['act']})

        if act == 'roll':
            with LOCK:
                pid = body.get('pid')
                p = room['players'].get(pid)
                name = p['name'] if p else '玩家'
                txt, det = roll(body.get('formula') or '1d100')
                if not txt:
                    return self._json({'error': '骰子格式不对'}, 400)
                add_msg(room, 'dice', name, txt, pid=pid)
                save_room(room)
                return self._json({'ok': True, 'text': txt})

        if act == 'config':
            with LOCK:
                s = room.setdefault('settings', {})
                for k in ('model', 'baseUrl', 'apiKey', 'temperature'):
                    if k in body:
                        s[k] = body[k]
                for k in ('autoAdvance', 'bots'):
                    if k in body:
                        room[k] = bool(body[k])
                save_room(room)
                return self._json({'ok': True})

        if act == 'reset':
            with LOCK:
                room['messages'] = []
                room['pending'] = []
                room['seq'] = 0
                add_msg(room, 'sys', '系统', '本团记录已清空，重新开始。')
                save_room(room)
                return self._json({'ok': True})

        if act == 'bot':
            with LOCK:
                name = (body.get('name') or 'AI 队友')[:16]
                pid = 'bot' + str(int(time.time() * 1000))[-8:]
                room['players'][pid] = {'pid': pid, 'name': name, 'char': body.get('char') or '',
                                        'online': True, 'left': False, 'bot': True,
                                        'lastSeen': time.time()}
                add_msg(room, 'sys', '系统', 'AI 队友「%s」加入' % name)
                save_room(room)
                return self._json({'ok': True, 'pid': pid})

        # ------- 场景卡 -------
        if act == 'scene':
            with LOCK:
                scene = set_scene(room, body.get('title'), body.get('note'),
                                  clear=bool(body.get('clear')))
                save_room(room)
                return self._json({'ok': True, 'scene': scene})

        # ------- 线索：text 新增 / id+done 切态 / id+del 删除 -------
        if act == 'clue':
            with LOCK:
                cid = str(body.get('id') or '')
                if cid and body.get('del'):
                    if not remove_clue(room, cid):
                        return self._json({'error': '线索不存在'}, 404)
                    save_room(room)
                    return self._json({'ok': True, 'clues': room['clues']})
                if cid and 'done' in body:
                    if not toggle_clue(room, body.get('pid'), cid, body.get('done')):
                        return self._json({'error': '线索不存在'}, 404)
                    save_room(room)
                    return self._json({'ok': True, 'clues': room['clues']})
                text = (body.get('text') or '').strip()
                if not text:
                    return self._json({'error': '线索内容不能为空'}, 400)
                add_clue(room, body.get('pid'), text)
                save_room(room)
                return self._json({'ok': True, 'clues': room['clues']})

        # ------- 人物卡：同名更新 -------
        if act == 'npc':
            with LOCK:
                name = (body.get('name') or '').strip()
                if not name:
                    return self._json({'error': '人物名不能为空'}, 400)
                shown = body.get('shown')
                set_npc(room, body.get('pid'), name, body.get('note'),
                        None if shown is None else bool(shown))
                save_room(room)
                return self._json({'ok': True, 'npcs': room['npcs']})

        # ------- 玩家手记：只进团记，不动 pending -------
        if act == 'note':
            with LOCK:
                text = (body.get('text') or '').strip()
                if not text:
                    return self._json({'error': '手记内容不能为空'}, 400)
                mm = add_note(room, body.get('pid'), text)
                save_room(room)
                return self._json({'ok': True, 'id': mm['id'] if mm else 0})

        # ------- AI 压前情摘要：调模型时不占锁 -------
        if act == 'summary':
            with LOCK:
                try:
                    msgs = summary_messages(room)
                except RuntimeError as e:
                    return self._json({'error': str(e)}, 400)
            try:
                text = (call_llm(room, msgs) or '').strip()
            except Exception as e:
                return self._json({'error': str(e)}, 500)
            if not text:
                return self._json({'error': '模型返回空摘要'}, 500)
            text = text[:SUMMARY_MAX]
            with LOCK:
                room['summary'] = text
                add_msg(room, 'sys', '系统',
                        '前情摘要已生成（%d 字），之后的叙事会带着它走。' % len(text))
                save_room(room)
                return self._json({'ok': True, 'summary': room['summary']})

        # ------- 发起检定 -------
        if act == 'check':
            with LOCK:
                item, err = request_check(room, body.get('pid'), body.get('skill'),
                                          body.get('target'))
                if err:
                    return self._json({'error': err}, 400)
                save_room(room)
                return self._json({'ok': True, 'id': item['id'],
                                   'skill': item['skill'], 'target': item['target']})

        # ------- 掷检定 -------
        if act == 'check/roll':
            with LOCK:
                cid = str(body.get('id') or '')
                if not cid:
                    return self._json({'error': '缺少检定 id'}, 400)
                res, err = roll_check(room, body.get('pid'), cid)
                if err:
                    return self._json({'error': err}, 404)
                save_room(room)
                return self._json({'ok': True, 'text': res['text'],
                                   'level': res['level'], 'roll': res['roll']})

        # ------- 改团名 -------
        if act == 'rename':
            with LOCK:
                title = (body.get('title') or '').strip()[:60]
                if not title:
                    return self._json({'error': '标题不能为空'}, 400)
                room['title'] = title
                add_msg(room, 'sys', '系统', '团名改为「%s」' % title)
                save_room(room)
                return self._json({'ok': True, 'title': title})

        return self.send_error(404)

    # ---------- DELETE ----------
    def do_DELETE(self):
        u = urlparse(self.path)
        m = re.match(r'^/api/rooms/([A-Za-z0-9]+)$', u.path)
        if not m:
            return self.send_error(404)
        code = m.group(1)
        with LOCK:
            room = ROOMS.get(code) or ROOMS.get(code.upper())
            if not room:
                return self._json({'error': '房间不存在'}, 404)
            real = room['code']
            room['deleted'] = True          # 通知挂着的 SSE 断开
            ROOMS.pop(code, None)
            ROOMS.pop(real, None)
            STREAM_SUBS.pop(real, None)
        delete_room_file(real)
        return self._json({'ok': True})

    # ---------- SSE ----------
    def sse(self, room, qs):
        try:
            since = int((qs.get('since') or ['0'])[0])
        except Exception:
            since = 0
        pid = (qs.get('pid') or [''])[0]

        self.send_response(200)
        self.send_header('Content-Type', 'text/event-stream; charset=utf-8')
        self.send_header('Cache-Control', 'no-cache, no-transform')
        self.send_header('Connection', 'keep-alive')
        self.send_header('X-Accel-Buffering', 'no')
        self.send_header('Transfer-Encoding', 'chunked')
        self.end_headers()

        def chunk(payload):
            b = payload.encode('utf-8') if isinstance(payload, str) else payload
            self.wfile.write(('%x\r\n' % len(b)).encode() + b + b'\r\n')
            self.wfile.flush()

        def ev(name, data):
            chunk('event: %s\ndata: %s\n\n' % (name, json.dumps(data, ensure_ascii=False)))

        sub = stream_sub(room, pid)
        last_beat = 0
        try:
            while True:
                # 1) 先冲刷流式增量：有就立刻推，不等消息轮询
                for name, data in sub.drain():
                    if name == 'stream':
                        ev('stream', data)
                if room.get('deleted'):
                    break
                with LOCK:
                    if pid and pid in room['players']:
                        room['players'][pid]['lastSeen'] = time.time()
                        room['players'][pid]['online'] = True
                    new = [m for m in room['messages'] if m['id'] > since]
                    # 私聊：只有收件人能看到
                    visible = []
                    for m in new:
                        if m.get('to') == 'kp' and m.get('pid') != pid:
                            continue
                        visible.append(m)
                    busy = room.get('busy')
                    seq_now = room['seq']
                if visible:
                    for m in visible:
                        ev('msg', m)
                    since = max(m['id'] for m in visible)
                    if seq_now > since:
                        since = seq_now
                now = time.time()
                if now - last_beat > 15:
                    ev('ping', {'t': now, 'busy': busy})
                    last_beat = now
                # 生成中加密轮询，平时慢一点也不吵
                time.sleep(0.12 if busy else 0.4)
        except (BrokenPipeError, ConnectionResetError, OSError):
            with LOCK:
                if pid and pid in room['players']:
                    room['players'][pid]['online'] = False
            return
        except Exception:
            traceback.print_exc()
        finally:
            stream_unsub(room, sub)


def module_state(room):
    mod = get_module(room.get('moduleId'))
    if not mod:
        return None
    acts = mod.get('acts') or []
    i = min(room.get('act', 0), max(len(acts) - 1, 0))
    return {
        'id': mod.get('id'),
        'title': mod.get('title'),
        'act': room.get('act', 0),
        'total': len(acts),
        'actName': (acts[i].get('name', '') if acts else ''),
        'acts': [a.get('name', '') for a in acts],
        'solo': bool(room.get('solo')),
    }


def public_state(room):
    with LOCK:
        return {
            'code': room['code'],
            'title': room['title'],
            'scenario': room['scenario'],
            'module': module_state(room),
            'players': [
                {'pid': p['pid'], 'name': p['name'], 'char': p.get('char', ''),
                 'online': p.get('online', False), 'bot': p.get('bot', False),
                 'sheet': p.get('sheet') or None}
                for p in room['players'].values() if not p.get('left')
            ],
            'busy': room.get('busy', False),
            'autoAdvance': room.get('autoAdvance', True),
            'messages': room['messages'][-300:],
            'seq': room['seq'],
            'settings': {
                'model': (room.get('settings') or {}).get('model', ''),
                'baseUrl': (room.get('settings') or {}).get('baseUrl', ''),
                'hasKey': bool((room.get('settings') or {}).get('apiKey') or CFG.get('apiKey')),
            },
            'scene': room.get('scene'),
            'clues': room.get('clues') or [],
            'npcs': room.get('npcs') or [],
            'checks': (room.get('checks') or [])[-CHECK_KEEP:],
            'summary': room.get('summary') or '',
        }


# ---------------------------------------------------------------- main -----

def lan_ips():
    ips = []
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None):
            ip = info[4][0]
            if ':' not in ip and not ip.startswith('127.') and ip not in ips:
                ips.append(ip)
    except Exception:
        pass
    # 再补一个：连外网路由用的源地址
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(('8.8.8.8', 80))
        ip = s.getsockname()[0]
        s.close()
        if ip not in ips:
            ips.insert(0, ip)
    except Exception:
        pass
    return ips


def main():
    global DEMO
    ap = argparse.ArgumentParser()
    ap.add_argument('--port', type=int, default=8848)
    ap.add_argument('--host', default='0.0.0.0')
    ap.add_argument('--demo', action='store_true', help='不调用真实 API，用本地假 KP')
    args = ap.parse_args()
    DEMO = args.demo

    load_cfg()
    load_rooms()
    load_modules()
    print('  团本：      %d 个' % len(MODULES))

    srv = ThreadingHTTPServer((args.host, args.port), Handler)
    srv.daemon_threads = True

    print('=' * 56)
    print('  AI 跑团 · 房间服务已启动')
    print('=' * 56)
    print('  本机：      http://127.0.0.1:%d' % args.port)
    for ip in lan_ips():
        print('  局域网：    http://%s:%d' % (ip, args.port))
    print('  USB 连手机：adb reverse tcp:%d tcp:%d' % (args.port, args.port))
    print('             手机打开 http://127.0.0.1:%d' % args.port)
    if DEMO:
        print('  模式：      演示（不调用真实 API）')
    elif not CFG.get('apiKey'):
        print('  ⚠ 还没配 API Key，进网页后点右上角「设置」填。')
    print('  房间数：    %d' % len(ROOMS))
    print('=' * 56)
    print('  Ctrl+C 停止')
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print('\n已停止。')


if __name__ == '__main__':
    main()
