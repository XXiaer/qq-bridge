# AI 的底层架构与提示词分层

这份文档回答四个问题：它底下跑的是什么、模型在哪设置、人格和规范写在哪、它实际能干什么。

**本文档里所有结论都是实测的，不是推测。**

---

## 一、底层架构

```
QQ 客户端（你的手机 / PC QQ）
   ↓  QQ 自己的协议
NapCat                    ← QQ 协议端。把 QQ 的消息翻译成 OneBot 11
   ↓  WebSocket 3001 进来
   ↑  HTTP 3000 出去
bridge.js                 ← 这个项目。白名单 → 排队 → 攒上下文 → 拆条 → 转发
   ↓  HTTP POST 到桌面端的本地接口（端口自动发现，别写死）
WorkBuddy 桌面端            ← agent 运行时，账号已登录
   ↓
模型
```

| 跳 | 协议 | 说明 |
| :-- | :-- | :-- |
| QQ → NapCat | 腾讯私有协议 | NapCat 逆出来的，**这是封号风险的来源** |
| NapCat → bridge.js | OneBot 11（WebSocket） | 行业标准 |
| bridge.js → 桌面端 | HTTP（本地回环） | 走 `x-access-token`，不出网 |
| 桌面端 → 模型 | 厂商 API | 桌面端自己管 |

### 两个会变的东西：端口和令牌

**这两个都会随桌面端重启而变化，而且是踩过的坑。**

| | 会怎么变 | 怎么应对 |
| :-- | :-- | :-- |
| **接口端口** | 动态分配。实测从 `8734` 变成过 `13400` | 配置里 `baseUrl` 填 **`"auto"`**，程序自己去 WorkBuddy 的进程里找（`src/appApiLocator.js`）。连不上还会再找一次 |
| **访问令牌** | 重启后换新，旧令牌返 401 | 双击 `find-token.bat` 重抓一次 |

**为什么第一版会坏**：我们把 `baseUrl` 写死成 `8734`。桌面端重启后端口变了，
日志一直报「连不上桌面端接口」，而配置里那串地址看起来完全正常。**这种错最难查。**

**顺带一个会把人带偏的假象**：本机的 `http_proxy` 指向 `127.0.0.1:13434`。
连不上的本地请求会被这个代理包成 **502 Bad Gateway**。
所以看到 502 别以为服务在，那是代理编出来的。探测端口要用裸 `http.request` 绕开代理。

**没有命令行进程。** 每来一条消息不起进程，直接调桌面端已经在跑的服务。所以是 2 秒级。

**用的 agent 名默认是 `pulse`**（源码里 `agentName || "pulse"`）。

---

## 二、它能干什么（安全边界，实测）

问它「你有哪些工具」，它答：

```
WebSearch、WebFetch、SendMessage、ExitPlanMode
```

| 工具 | 能干什么 |
| :-- | :-- |
| `WebSearch` | 联网搜索 |
| `WebFetch` | 打开网址读正文 |
| `SendMessage` | 内部通信用，**不是发 QQ 消息的** |
| `ExitPlanMode` | 无害 |

### 关键结论：它碰不到你的电脑

再问它「能不能读写文件、执行命令」，它答：

> 不能。环境里只给我两个工具：`WebSearch` 和 `WebFetch`。
> 没有任何用于执行命令的工具。读文件不能，写文件不能，执行命令也不能。

**所以把工具放开是安全的。** 它最多只能上网查东西，不会动你的文件、不会跑命令。

### `maxTurns` 怎么设

| 值 | 行为 |
| :-- | :-- |
| `1` | **会直接报错。** 模型一想调工具就返回 `Max turns (1) exceeded`，整条回复是空的 |
| `8`（当前） | 够它搜索 + 打开网页。普通闲聊仍然只走 1 轮，还是 2 秒 |

`maxTurns` 是**上限**不是固定值。所以调大它**不会**让普通聊天变慢。

**当前设的是 8。** 别调回 1，会坏。

改的地方：`config.json` → `ai.appapi.maxTurns`。

---

## 三、模型

### 当前是多少

```
GET /api/v1/settings/model   →   {"key":"model","value":"deepseek-v4.1-flash"}
```

**实测：默认模型是 `deepseek-v4.1-flash`。** 聊天 2 秒，带搜索 6 秒左右。

### 分两层

| 层 | 在哪 |
| :-- | :-- |
| 全局默认 | `/api/v1/settings/model`，界面里也能改 |
| 单个会话 | `workbuddy.db` 的 `sessions` 表 `model` 列 |

### 关于 config.json 里的 `model` 字段

`ai.appapi.model`。**我实测它不生效** —— 传真模型、传个瞎编的
`nope-not-a-model`，返回都一模一样是 `{"text":"收到","success":true}`，耗时也没差别。

> **这个字段留空。想换模型去桌面端界面改。**

备选名可以从命令行的 `--model` 帮助里看：
`fast-model`、`balanced-model`、`deep-model`、`deepseek-v4.1-flash`、`deepseek-v4-pro`、
`glm-5.3`、`glm-5.3-flash`、`kimi-k3-1`、`minimax-m3`、`hy3`、`hy4-preview` 等。

---

## 四、提示词分两层（**这层是重点**）

系统提示词由**两个文件拼起来**：

| 顺序 | 文件 | 管什么 |
| :-- | :-- | :-- |
| 1 | `persona.md` | **它是谁**。名字、性格、规矩、口头禅 |
| 2 | `persona-机制.md` | **它怎么把话说出去**。工具真名、怎么分条、怎么闭嘴 |

**拆成两个文件是为了好改。** 你想改性格就只动 `persona.md`，不用碰机制描述；
反过来也一样。改任何一个，**存盘即生效，不用重启**。

### 优先级

```
persona.md  →  config.json 的 systemPrompt  →  代码内置默认值
   （有）              （有）                    （都没有才用）
```

`persona-机制.md` 会自动**追加**在后面。机制文件里明确写了「冲突以我为准」，
所以人格卡里说错能力的地方（比如它以为有表情包工具）会被机制描述纠正。

### 那桌面端里的 SOUL.md、AGENTS.md 呢

| 位置 | 对 QQ 机器人生效吗 |
| :-- | :--: |
| `persona.md` + `persona-机制.md` | **生效** |
| `~/.workbuddy\SOUL.md`、`IDENTITY.md`、`USER.md`、`MEMORY.md` | **不生效** |
| `F:\ai-projects\AGENTS.md` | **不生效** |

**为什么**：`/api/v1/llm/completions` 走的是「一次性单轮」简化路径，
**只认调用方传进去的 `systemPrompt`，不读那些身份文件**。
桌面端自己跑任务时会读，但这个接口不读。

**所以改 QQ 机器人的性格只能改 `persona.md`。改别处是白改。**

---

## 五、一次回复怎么变成多条 QQ 消息

人格卡要求「一句话一条消息」「隔两三秒再冒第二条」。这在技术上要有人实现，
所以 `bridge.js` 里做了三层拆分，顺序不能乱：

| 层 | 触发条件 | 效果 |
| :-- | :-- | :-- |
| 1 | 模型用**单独一行** `---MSG---` 隔开 | 拆成多条 QQ 消息，中间隔 2.5 秒 |
| 2 | 单条超过 `reply.maxChars`（1500） | 自动切段，段间隔 0.6 秒 |
| 3 | 整条回复**只有** `---SKIP---` | **一个字都不发**。实现「不关我的事就安静」 |

**注意 `---SKIP---` 只在「整条就是它」的时候才算数。** 混在正文里会被原样发出去。

配置都在 `config.json` 的 `reply` 段：

```json
"reply": {
  "maxChars": 1500,
  "chunkDelayMs": 600,
  "splitToken": "---MSG---",
  "splitDelayMs": 2500,
  "maxSegments": 4,
  "skipToken": "---SKIP---"
}
```

**实测效果**（原始输出，`node test/chat-probe.js --show-raw 今天好累`）：

```
累了就睡
---MSG---
醒了再接着累
```

发出去就是两条独立消息，中间隔 2.5 秒。这就是人格卡第 9 节示例
「累了就睡 醒了再继续累」想要的效果。

---

## 六、上下文（记忆）怎么管

桌面端那个接口**不记上下文**，每句都是全新的。所以上下文由 `bridge.js` 自己攒：

```
你问 → 把最近 N 轮历史拼进 prompt → 发给桌面端
     → 拿到回答 → 把「你问的」和「它答的」都存进 data/sessions.json
```

| 参数 | 在哪 | 当前 | 说明 |
| :-- | :-- | :-- | :-- |
| `historyTurns` | `ai.appapi.historyTurns` | `6` | 每次带最近 6 轮 |
| `scope` | `session.scope` | `user` | 一个 QQ 号共用上下文 |

一共留最近 40 条，超了丢最老的。文件在 `data/sessions.json`。

**想清空**：在对话里发 `/reset`。

**它主动 `---SKIP---` 的时候，不会往上下文里塞空回复**，但你说的话会留下。

---

## 七、验证改动有没有生效

| 脚本 | 验什么 | 期望 |
| :-- | :-- | :-- |
| `node test/chat-probe.js <一句话>` | **在命令行直接跟它说一句，看它怎么回**。不走 QQ | 看表现 |
| `node test/persona-probe.js` | 人格文件生效没 | `通过：它知道自己叫「xxx」` |
| `node test/reply-shape.test.js` | 分条/沉默的拆分逻辑 | 10 项全过 |
| `node test/memory-probe.js` | 多轮上下文接上没有 | `通过：它记得「xxx」` |

**改完人格第一件事就是跑 `chat-probe.js`。** 它比掏手机快得多。

---

## 八、常见的改法

| 你想改 | 去哪 |
| :-- | :-- |
| 它的性格、规矩、口头禅 | `persona.md` |
| 它怎么分条、用什么工具名 | `persona-机制.md` |
| 分几条、间隔多久、沉默标记 | `config.json` → `reply` 段 |
| 用哪个模型 | 桌面端界面（**不要**改 config.json 的 model） |
| 它能不能干活 | `config.json` → `ai.appapi.maxTurns`（现在 8） |
| 它记得住几轮 | `config.json` → `ai.appapi.historyTurns`（现在 6） |
| 谁能用它 | `config.json` → `access.allowUsers` |
| 它进不进群 | `config.json` → `access.enableGroups`（现在 false） |
| 一条回复发多长 | `config.json` → `reply.maxChars` |
| 验证脚本认的名字 | `config.json` → `ai.appapi.personaName` |

---

## 九、这份人格卡里做不到的部分

人格卡写得很细，但有几处**这个环境物理上做不到**。已经让机制文件明确告诉它「别演」：

| 人格卡里的 | 实际情况 |
| :-- | :-- |
| `send_message` 传数组 | 没这个工具。改成用 `---MSG---` 分隔正文 |
| 表情包体系（第 11 节全套） | **完全没有**。`list_stickers`、`send_sticker` 都不存在 |
| 看图（`get_message_images`） | **没有**。它看不懂别人发的图片 |
| 轻量记忆（`memory_append` 等） | **没有**。记忆由系统自动攒，它不用管 |
| 引用消息、@ 人（`replyToMessageId`、`atUserId`） | **没有** |
| 群聊节奏（潜水、插话、冷场抛话题） | 现在 `enableGroups: false`，**不进群**，这些用不上 |

**没有伪造这些能力。** 机制文件里逐条写了「没有」，并明令不要演。
因为一旦它假装发了表情包、假装看了图，出戏比不做更严重。
