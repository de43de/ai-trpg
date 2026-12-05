# -*- coding: utf-8 -*-
"""初始化并推送到 GitHub"""
import json, os, subprocess, sys, urllib.request, urllib.error

os.chdir(os.path.dirname(os.path.abspath(__file__)))
GIT = r"C:\Users\huang'xu'guang\.workbuddy\binaries\PortableGit\versions\1.3.0\cmd\git.exe"
OWNER, REPO = 'de43de', 'ai-trpg'

def sh(args, check=True):
    p = subprocess.run([GIT] + args, capture_output=True, text=True, encoding='utf-8', errors='replace')
    if check and p.returncode != 0:
        print('GIT FAIL:', ' '.join(args))
        print(p.stdout, p.stderr)
        sys.exit(1)
    return (p.stdout or '') + (p.stderr or '')

# 1. 清掉临时脚本
for junk in ['_gh_check.py']:
    if os.path.exists(junk):
        try:
            sh(['rm', '--cached', junk], check=False)
        except Exception:
            pass
        os.remove(junk)
        print('removed', junk)

# 2. 暂存
sh(['add', '-A'])
files = [l[3:] for l in sh(['status', '--short']).splitlines() if l.strip()]
print('staged files:', len(files))
bad = [f for f in files if f.strip() in ('config.json',) or f.startswith('rooms/')]
if bad:
    print('!! 敏感文件被暂存:', bad)
    sys.exit(1)

# 3. 提交
msg = """feat: AI 跑团 v2 —— 本地单机 AI TRPG 工具

能跑的完整闭环：选团本 → AI 当 KP → 你写行动 → 同伴接话 → 判定 → 存档。

后端 server.py（零依赖，Python 3.8+）
- 房间 / 存档 / SSE 实时推送 / 流式输出（失败自动降级）
- 场景卡、线索板、人物、手记、团记 Markdown 导出
- COC 检定：服务端真掷 1d100，按目标值判成功等级
- 前情摘要压缩，长团不丢线索
- 静态资源路由 + 旧链接兼容

前端 web/（原生 JS，无框架无构建）
- 案卷风视觉：墨绿主色 + 琥珀点缀，宋体/黑体/等宽三役
- 双栏工作区：场景卡 · 线索板 · 人物 | 队伍状态 · 幕进度 · 消息流
- 六态齐全、focus-visible 可见、触屏 44px 命中区
- 中文输入法不误发、滚动不抢视口、抽屉焦点闭环

角色卡 web/sheet.*
- CoC 7 版：16 职业、属性重掷、派生值、技能点分配、背景、导出
- 保存后注入 KP 提示，判定按角色卡技能值走

团本 modules/
- 5 个原创三幕短模组：归墟站 / 第七次家长会 / 雨夜的疗养院 / 三更鼓 / 白鹿夜市
- 每个含钩子、开场白、真相、三幕节拍、线索、NPC 秘密、多结局、可选同伴

测试
- selftest.py 70 项 / solo_test.py 42 项 / v2_test.py 25 项，全绿
"""

sh(['commit', '-q', '-m', msg])
print(sh(['log', '--oneline', '-1']).strip())

# 4. 取 token
inp = "protocol=https\nhost=github.com\n\n"
out = subprocess.run([GIT, 'credential', 'fill'], input=inp, capture_output=True, text=True).stdout
tok = ''
for line in out.splitlines():
    if line.startswith('password='):
        tok = line.split('=', 1)[1].strip()

def api(path, method='GET', body=None):
    req = urllib.request.Request('https://api.github.com' + path, method=method)
    req.add_header('Authorization', 'token ' + tok)
    req.add_header('Accept', 'application/vnd.github+json')
    req.add_header('User-Agent', 'ai-trpg')
    if body is not None:
        req.add_header('Content-Type', 'application/json')
        req.data = json.dumps(body).encode()
    try:
        with urllib.request.urlopen(req, timeout=40) as r:
            return r.status, json.loads(r.read().decode())
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode()[:300]

# 5. 建仓库（不存在才建）
s, r = api('/repos/%s/%s' % (OWNER, REPO))
if s == 404:
    print('creating repo ...')
    s, r = api('/user/repos', 'POST', {
        'name': REPO,
        'description': '本地单机的 AI 跑团工具：AI 当 KP 兼同伴，选了团本就能跑（CoC 7 版角色卡 + 检定 + 线索板 + 团记导出）',
        'private': False,
        'has_issues': True,
        'has_wiki': False,
        'has_projects': False,
    })
    print('create:', s, r.get('full_name') if isinstance(r, dict) else r)
elif s == 200:
    print('repo exists:', r.get('full_name'))

# 6. 远端 + 推送
sh(['branch', '-M', 'main'])
sh(['remote', 'remove', 'origin'], check=False)
sh(['remote', 'add', 'origin', 'https://github.com/%s/%s.git' % (OWNER, REPO)])
print('pushing ...')
print(sh(['push', '-u', 'origin', 'main'], check=False))
print('done')
