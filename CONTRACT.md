# CONTRACT · ai-trpg v2 重构契约

> 三个子智能体并行改不同文件。**任何跨文件假设以本文件为准**。
> 工作目录：`C:\Users\huang'xu'guang\Desktop\04_娱乐\ai-trpg`
> 备份在 `..\ai-trpg-v1`（v1 可直接跑，作为行为参照）。

## 0. 目标

把「AI 跑团」从"能跑的 demo"重构成可日常使用的单机跑团工具，参考成熟文字跑团产品（Roll20 的场景卡/线索板/队伍状态、Foundry 的 macro 与 journal、D&D Beyond 的角色面板、纯文字团的手记与密语）。

## 1. 文件所有权（硬边界，不许越界）

| 谁 | 只能改这些 | 职责 |
|---|---|---|
| **A · 后端** | `server.py`、`selftest.py`、`solo_test.py`、`modules/*.json`（仅补字段） | 静态路由、新 API、流式、存档管理、导出、记忆摘要 |
| **B · 视觉** | `web/styles.css`、`web/sheet.css` | 全部样式，严格按第 5 节规范 |
| **C · 交互** | `web/app.js`、`web/sheet.js` | 全部前端逻辑 |
| **lead（我）** | `web/index.html`、`web/sheet.html`、`README.md`、集成 | DOM 骨架、契约、测试、截图 |

**不许新建 HTML**。不许改 `web/index.html` 的结构（只可读它的 id/class）。

## 2. 目录与路由

```
server.py
web/index.html       <- 我写的骨架，A 负责 serve
web/app.js           <- C
web/styles.css       <- B
web/sheet.html       <- 我写骨架
web/sheet.js         <- C
web/sheet.css        <- B
modules/*.json
```

服务器需支持：`GET /` → `web/index.html`；`GET /web/<file>` → 静态；
保留旧路径兼容：`GET /sheet.html` → `web/sheet.html`，`GET /ui.html` → `web/index.html`。
静态响应加 `Cache-Control: no-store`（开发期最省事）。

## 3. API 契约

已有（**不要破坏**，selftest/solo_test 依赖）：

```
GET  /api/modules                     -> {modules:[{id,title,subtitle,tags,difficulty,players,length,hook,companions[]}]}
GET  /api/config                      -> {baseUrl,model,hasKey,proxy,demo}
POST /api/config                      -> {ok,hasKey}
POST /api/selftest                    -> {ok,model?,error?}
GET  /api/rooms                       -> {rooms:[{code,title,players,messages,ts,moduleId,solo,act,cover,total}]}
POST /api/solo/start {moduleId,name,char,companions,sheet} -> {code,pid,state}
POST /api/rooms/{code}/join {pid?,name,char?,sheet?,bot?}  -> {ok,pid,code,state}
POST /api/rooms/{code}/say {pid,text,whisper}              -> {ok}
POST /api/rooms/{code}/advance {}                          -> {ok}
POST /api/rooms/{code}/roll {pid,formula}                  -> {ok,text}
POST /api/rooms/{code}/next {}                             -> {ok,act}
POST /api/rooms/{code}/config {...}                        -> {ok}
POST /api/rooms/{code}/reset {}                            -> {ok}
GET  /api/rooms/{code}/state                               -> 见 3.2
GET  /api/rooms/{code}/events?pid=&since=                  -> SSE: event:msg / event:ping / event:stream
GET  /api/rooms/{code}/prompt                              -> {chars,system}
```

新增（A 实现，C 消费）：

```
POST /api/rooms/{code}/scene {pid,title,note,clear?}   -> {ok,scene}
POST /api/rooms/{code}/clue  {pid,text,done?,id?,del?}  -> {ok,clues:[...]}
POST /api/rooms/{code}/npc   {pid,name,note,shown?}     -> {ok,npcs:[...]}
POST /api/rooms/{code}/note  {pid,text}                 -> {ok}          # 玩家手记，仅本地团记
POST /api/rooms/{code}/summary {pid}                    -> {ok,summary}  # AI 压缩前面剧情
POST /api/rooms/{code}/check {pid,skill,target}         -> {ok,id}       # 发起检定请求
POST /api/rooms/{code}/check/roll {pid,id}              -> {ok,text,level}
GET  /api/rooms/{code}/log?format=md|txt                -> text/plain     # 团记导出
DELETE /api/rooms/{code}                                -> {ok}           # 删档（C 需二次确认）
POST /api/rooms/{code}/rename {title}                   -> {ok}
```

### 3.1 流式（重要，C 需要）

`GET /api/rooms/{code}/events` 保留原 SSE，另加：

```
event: stream
data: {"id":12,"delta":"走廊尽头的灯"}
```

A 在调用 LLM 时用 `stream:true`，把增量文本以 `event:stream` 推给所有连接；
最终仍照旧写一条 `kind:'kp'` 的完整消息（`appendMsg` 幂等，C 要按 id 去重）。

若实现流式成本过高，可退化为：先推一条 `{"id":0,"delta":"","placeholder":true}` 让前端显示骨架，再推完整消息。**必须有一个"正在生成"的可见信号**。

### 3.2 state 响应（只增字段，不许改已有字段名）

```json
{
  "code":"N3NY","title":"雨夜的疗养院","scenario":"",
  "module":{"id","title","act","total","actName","acts":[],"solo"},
  "players":[{"pid","name","char","online","bot","sheet"?}],
  "busy":false,"autoAdvance":true,
  "messages":[{"id","ts","kind","name","pid","text","to","whisper"?,"bot"?}],
  "seq":123,
  "settings":{"model","baseUrl","hasKey"},
  "scene":{"title","note","ts"},              // 新增，可为 null
  "clues":[{"id","text","done","by","ts"}],   // 新增
  "npcs":[{"name","note","shown","ts"}],      // 新增
  "checks":[{"id","skill","target","by","pid","result"?,"level"?,"ts"}], // 新增，最近 5 条
  "summary":""                                 // 新增
}
```

`kind` 允许新增值：`note`（玩家手记）、`check`（检定结果行）。C 负责渲染。

## 4. DOM 契约（我写的骨架，C 只能按这些 id 接线）

`web/index.html` 顶层：

```
#hdrNo #hdrSub #hdrTitle
#btnSet #btnRoster #btnSheet #btnLog #btnMenu
#app
  #home
    #charBox                      角色卡摘要（C 渲染）
    #meName #meChar
    #mods                         团本列表（C 渲染）
    #segComp (button[data-n])     同伴数
    #btnStart #mbar #mbarPick
  #room
    #sceneCard   #sceneTitle #sceneNote #sceneEdit
    #clueList    #clueAdd #clueInput
    #npcList
    #actBar
    #msgs
    #partyBar                     HP/SAN/MP 横条（C 渲染）
#foot  #tRoll #tAdv #tNext #tWhisper #tReset #tClue #tNote
#inp #btnSend
#drawer (通用浮层容器，C 用 innerHTML 填)
#toastWrap
```

`web/sheet.html` 骨架沿用 v1 的 id（`#attrs #derived #pts #tabs #skills #f_name #f_occ #f_age #f_sex #f_home #cur_hp #cur_san #cur_mp #b_* #btnSave #btnExport`）。C 把 v1 的 JS 迁到 `web/sheet.js` 并按新 API 补同步。

## 5. 视觉规范（B 必须遵守，命中任一条即重写）

**参照物**：1970 年代警局案卷夹。马尼拉纸标签、打字机稿纸横线、油印页码。

硬禁令：
1. 禁 indigo/violet/blue→purple 渐变、渐变文字、渐变描边。
2. 禁 emoji 当图标。图标单套 1.6px stroke 线性 SVG。
3. 禁全站单一无衬线。三役：标题宋体系、正文黑体系、数字等宽。
4. 禁玻璃拟态、彩光斑、点阵背景、装饰 blob。
5. 禁白卡浮灰底 + 大圆角 + 柔影。层级用分割线、底色差、边距。
6. 禁全站同圆角：卡片 3px / 按钮与输入 6px / 标记 2px / 浮层 14px。
7. 禁 pill 徽章满天飞、禁居中 hero、禁三卡并排、禁"复述标题的副标题"。
8. 禁纯黑 #000 配纯白 #fff。底色带绿相。
9. 禁 hover 统一上浮、禁整页 fade-in、禁三点跳动 loading（用骨架屏或确定性进度）。
10. 禁 Lorem、禁占位人名、禁"10k+ users"。

令牌（沿用，可扩展不可替换）：

```css
--c0:#0D110F --c1:#141A17 --c2:#1B231E --c3:#232D27 --c4:#2D3831 --c5:#3A463F
--ink:#E6EDE8 --ink2:#9AA69F --ink3:#6B776F
--brand:#2E4A3F --brand-hi:#3A5C4E --brand-dim:#22362D
--amber:#C98A34 --amber-dim:#8A5F22 --danger:#B5584C
--s1:4 --s2:8 --s3:12 --s4:16 --s5:24 --s6:32 --s7:48
--serif:"Songti SC","Noto Serif SC",SimSun,serif
--sans:"PingFang SC","Microsoft YaHei",sans-serif
--mono:ui-monospace,"SF Mono",Consolas,monospace
```

每个交互元素六态：default / hover / active / focus-visible / disabled / loading。
`focus-visible` 必须可见。触屏（`pointer:coarse`）命中区 ≥44px。

**B 需要新增的组件**（骨架里已有 class 钩子，样式自己接）：
`.scene`（场景卡）、`.clue`（线索项，含 `.done` 态）、`.npc`、`.partybar`（三段进度条）、`.check`（检定胶囊）、`.drawer`、`.journal`、`.streambox`（流式生成中的占位）。

## 6. 交付门槛

- A：`python -m py_compile server.py` 过；`python selftest.py 8848` 与 `python solo_test.py 8848` 全 PASS；新 API 每题都能用 curl 打通（自测脚本里加用例）。
- B：`web/styles.css` 无语法错误；不依赖任何外部字体/CDN；`grep -c "emoji" 0`；不含 `linear-gradient` 造成的紫蓝；1280 与 768 两档布局不破。
- C：`node --check` 等价（用浏览器跑通）；无 console 报错；SSE 断线重连；流式去重；检定流程可点完一轮。
- 三者都不许改别人的文件。冲突留给 lead 集成。

## 7. 联调方式

我起服务在 **8848**。A 完成后我跑两套回归；B/C 是纯静态文件，我直接刷新页面截图验证。
子智能体不需要自己起端口（可起 8901-8909 自测，用完关掉）。
