# qq-bridge

把 WorkBuddy 接到 QQ 里，让你在 QQ 群里 @ 一下就能使唤它。

> **第一次上手请直接打开 [`操作手册.md`](./操作手册.md)。** 那里是逐步的保姆级流程，
> 每一步都写了「做什么 / 跑什么命令 / 成功长什么样 / 出错怎么办」。
> 这份 README 只讲原理和参考信息。
>
> **想改它的性格、名字、规矩，或者搞清楚模型在哪设置，
> 看 [`AI架构与提示词.md`](./AI架构与提示词.md)。** 改人格就是改 `persona.md`，存盘即生效。

链路是四段：

```
QQ 客户端
   ↓  （QQ 自己的协议）
QQ 协议端 NapCat / Lagrange     ← 扫码登录小号，跑在你电脑上
   ↓  （OneBot 11 标准，WebSocket + HTTP）
桥接程序 bridge.js              ← 这个项目，负责认人、排队、转发
   ↓  （命令行）
WorkBuddy CLI                   ← 真正干活的那个
   ↓
回答原路返回，发回 QQ
```

---

## 零、先看三条事实

我在动手前把本机翻了一遍，有三个结论先摆在前面，免得你走弯路。

**1. 没有官方的 QQ 接入。** 我把连接器表全查了，QQ 家族只有「QQ 邮箱」，收发邮件用，跟聊天没关系。

**2. 官方有 IM 通道，但只支持微信那边。** WorkBuddy 内置了「通道」功能，支持的客户端类型是 `wechat`、`wechat-kf`、`wecom`。你机器上已经绑了一个微信机器人（`913fd379d899@im.bot`，轮询模式）。**想省事的话，用这个比接 QQ 简单一百倍。** QQ 只能自己搭。

**3. 大脑这一端不用你管。** 桌面端 WorkBuddy 在 `127.0.0.1:8734` 上自带一套本地 HTTP 接口，
而且账号本来就是登录状态。桥接程序直接调它，实测 **1.8 秒**出话。
配一次令牌就好（`node scripts/find-token.js` 会自动抓）。

顺带记一笔：那条「起命令行进程」的老路，坑很多（要 `SERVER__PORT`、要单独登录、
而且这个版本根本没有命令行交互界面）。已经降级成备选了，见操作手册附录一。

---

## 一、装 QQ 协议端

推荐 NapCat（基于 QQNT，不用装旧版 QQ）。另有 Lagrange.Core 备选。

1. 下载 NapCat，装在一个**专门的小号**上。**别用你的主号，这类非官方协议有封号风险。**
2. 打开 NapCat 的配置，开两个服务：
   - **WebSocket 服务端**：地址 `ws://127.0.0.1:3001`
   - **HTTP 服务端**：地址 `http://127.0.0.1:3000`
3. 在配置里把这两个服务的 `token` 记下来（如果你设了）。没设就留空。
4. 用手机 QQ 扫 NapCat 弹出的二维码登录那个小号。

登录成功后，NapCat 的日志里会出现 `self_id`，也就是机器人自己的 QQ 号。记下来。

---

## 二、配置

打开 `config.json`，最需要改的是这几块。

### 2.0 单例锁与一键启动（别关）

```json
"app": {
  "singletonPort": 3010
},
"napcat": {
  "dir": "D:/edgeload/NapCat.Shell",
  "launcher": "launcher-win10.bat",
  "quickLoginQQ": "2028243458"
}
```

**`singletonPort`**：桥接占着这个本地端口当锁，**防止你同时跑起两个桥接**。
两个桥接很难看：同一条消息回两遍，还会抢着写 `data/sessions.json`，
然后一直给你发 `EPERM` 的报错。端口被占时第二个会拒绝启动并告诉你怎么办。
进程一死端口自动释放，不会留脏锁。想彻底关掉就设成 `0`（不建议）。

**`napcat`** 段是给 `start-all.bat` 一键启动用的：

| 字段 | 说明 |
| :-- | :-- |
| `dir` | NapCat 的目录（就是放 `launcher-win10.bat` 那个） |
| `launcher` | 用哪个启动脚本。Win10/11 用 `launcher-win10.bat` |
| `quickLoginQQ` | **免扫码快速登录**用的 QQ 号。填了就传 `-q <号>` 给启动脚本。**这个号必须在这台设备上登录过才有效**；留空的话 NapCat 会显示二维码让你扫 |

### 2.1 白名单（**必填，不填它谁都不理**）

```json
"access": {
  "requireWhitelist": true,
  "allowUsers": ["你的QQ号", "允许使唤它的其他人QQ号"],
  "allowGroups": ["允许它进群的群号"],
  "allowPrivate": true,
  "enableGroups": false,
  "logBlocked": true
}
```

| 字段 | 说明 |
| :-- | :-- |
| `allowUsers` | 谁能使唤它。**填人的号，不是机器人的号**。可以填多个 |
| `allowGroups` | 允许它在哪些群干活。群号 |
| `allowPrivate` | 私聊总开关。默认 `true` |
| `enableGroups` | **群聊总开关。设 `false` 就是「只私聊」，所有群消息直接丢掉** |
| `requireWhitelist` | 两个列表都空着时是否拒绝所有人。默认 `true` |
| `logBlocked` | 被拦下时是否把对方 QQ 号和群号打进日志（只记号码和昵称，不记内容）。默认 `true` |
| `owners` | **谁能用 `/allow`、`/deny`、`/users` 管名单**。**空着就谁都不能用** |

**多用户已经天然隔离。** `session.scope` 默认 `user`，意思是每个 QQ 号一套独立上下文，
互不串。多拉几个人进来只要往 `allowUsers` 里加号。

**加人有两种方式**：改 `allowUsers` 再重启；或者先重启一次，
之后在私聊里用 `/allow <QQ号>`（只有 `owners` 里的人能用，改完立刻生效不用重启）。

**最省事的配法：只私聊。** 把 `allowUsers` 填上你自己（和别人）的号，`enableGroups` 设 `false`，
`allowGroups` 留空。然后**用大号加小号好友**——QQ 私聊要好友关系，不加就发不出去。

两个列表都空着、`requireWhitelist` 又是 `true` 的时候，程序会拒绝所有人并在日志里警告。
这是故意的：**它这双手能读你的文件、能跑命令，默认放开等于把钥匙插在锁上。**

### 2.2 触发方式

```json
"trigger": {
  "groupRequireAt": true,     // 群里必须 @ 它才理
  "prefixes": ["/ask", "/ai"],// 或者用这些前缀开头，也算触发
  "privateAlwaysOn": true     // 私聊直接说就行
}
```

### 2.3 AI 后端

```json
"ai": {
  "backend": "appapi"
}
```

可选四个值：`appapi`（**默认，推荐**，调桌面端本地接口，2 秒出话）、
`cli`（起命令行进程，慢，要登录）、`http`（把这句 POST 给任意接口）、`mock`（假回答，测试用）。

`appapi` 后端的关键字段：

| 字段 | 说明 |
| :-- | :-- |
| `baseUrl` | **填 `"auto"`。** 别写具体端口 —— 桌面端重启会换端口（实测从 `8734` 变成过 `13400`），写死就会一直报「连不上」 |
| `accessToken` | **必填**。跑 `find-token.bat` 自动抓。**桌面端重启后令牌也会变**，变了会返 401，重抓一次即可 |
| `maxTurns` | **保持 `8`**。设成 `1` 会坏掉（模型一想联网就报 `Max turns (1) exceeded`，整条回复是空的） |
| `historyTurns` | 每次带最近几轮上下文，默认 `6` |
| `systemPromptFile` | 人格文件，默认 `persona.md`。**它是谁** |
| `systemPromptSuffixFile` | 环境说明文件，默认 `persona-机制.md`。**它怎么说话** |
| `personaName` | 名字。给验证脚本用的 |
| `model` | **留空。实测这个字段不生效，换模型去桌面端界面改** |

**`baseUrl: "auto"` 是怎么找的**：从 `tasklist` 拿到所有 `WorkBuddy.exe` 的进程号，
从 `netstat` 拿到它们在听哪些端口，再挨个请求 `/api/v1/auth/status`，
谁返回 WorkBuddy 那套 JSON 谁就是接口。连不上还会重新找一次。
见 `src/appApiLocator.js`。

顺带一个坑：本机的 `http_proxy` 指向 `127.0.0.1:13434`，
连不上的本地请求会被代理变成 **502 Bad Gateway**。
所以看到 502 别以为服务在，那是代理编的。

### 2.4 消息怎么拆

```json
"reply": {
  "splitToken": "---MSG---",
  "splitDelayMs": 2500,
  "maxSegments": 4,
  "skipToken": "---SKIP---"
}
```

- 模型用一行 `---MSG---` 隔开时，就拆成多条 QQ 消息发，中间隔 2.5 秒。**这是「像真人打字」的关键。**
- 模型整条只写 `---SKIP---` 时，一个字都不发。
- 详细的拆分规则和实测效果见 [`AI架构与提示词.md`](./AI架构与提示词.md) 第五节。

---

## 三、跑起来

```bash
# 装依赖（只有一个 ws）
npm install

# 第一步：把大脑接上（自动抓取本地接口令牌）
node scripts/find-token.js

# 第二步：体检一遍，它会把还缺的东西翻译成人话
node scripts/check.js

# 第三步：正式启动
npm start
```

**懒得敲命令就双击这几个 bat：**

| 文件 | 干什么 |
| :-- | :-- |
| **`start-all.bat`** | **一键启动**。协议端没起就帮你拉起 NapCat，然后干净重启桥接。日常就点这个 |
| `find-token.bat` | 自动抓取本地接口令牌，写进 config.json |
| `check.bat` | 环境体检（七项检查 + 人话结论） |
| `restart.bat` | 只重启桥接（先把旧的杀掉） |
| `start.bat` | 启动桥接（不杀旧的。已经有一个在跑的时候别用它） |
| `login-cli.bat` | 打开 WorkBuddy 的网页控制台（一般是排障时才用） |

启动后日志里应该看到 `协议端已连上` 和 `协议端登录账号：xxxx 昵称`。

然后你在群里 @ 一下它，试试。

---

## 四、自带的测试

四个脚本，各管一件事。**都不用装 NapCat。**

| 脚本 | 测什么 | 耗时 |
| :-- | :-- | :-- |
| `node test/decision.test.js` | 白名单和触发逻辑（纯逻辑，不联网） | 0.1 秒 |
| `node test/access-list.test.js` | 白名单读写 + 管理员判断（纯逻辑，不联网） | 0.1 秒 |
| `node test/reply-shape.test.js` | 分条/沉默的拆分逻辑（纯逻辑，不联网） | 0.1 秒 |
| `node test/e2e.js` | 端到端：假协议端 + 桥接，六项断言 | 约 12 秒 |
| `node test/ai-probe.js` | 只测大脑，不牵扯 QQ | 约 2 秒 |
| `node test/chat-probe.js <一句话>` | **在命令行直接跟它说一句，看它怎么回** | 约 2 秒 |
| `node test/memory-probe.js` | 多轮上下文到底接上没有 | 约 5 秒 |
| `node test/persona-probe.js` | 人格文件生效没 | 约 2 秒 |

### decision.test.js —— 最该跑的那个

它是桥接的**安全边界**。判错的后果不是「答非所问」，而是「不该理的人把它使唤了」。
11 项断言覆盖：白名单空着、群聊关掉、私聊关掉、@ 与不 @、前缀触发、
不在白名单的用户和群、`groupAlwaysReply`。

当前状态：**11 项全过。**

### e2e.js —— 端到端联调

起一个假的 QQ 协议端，把 AI 后端换成 mock，按剧本推五条消息，检查六件事：

1. 群里 @ 它，正常提问 → 应该回一条
2. 白名单外的人 @ 它 → 应该一条都不回
3. 群里不 @ 它 → 应该一条都不回
4. 私聊 → 应该回一条
5. 群里发 `/reset` → 应该回「清空」
6. 同一个人先群聊后私聊 → 应该复用同一个会话 ID

当前状态：**六项全过。**

### memory-probe.js —— 多轮上下文

桌面端那个接口**服务端不记上下文**，多轮是桥接程序自己攒历史拼进 prompt 的。
这个环节最容易假性正常——它每一句都当新话题，看起来却没问题。

它让机器人记住一个词，再问一遍。答对了才通过。当前状态：**通过。**

---

## 五、五个坑（都是实测踩出来的）

### 坑一：命令行不给端口就静默卡死

WorkBuddy 桌面端自己占着 `127.0.0.1:8734`。命令行单开一个进程时也会去抢这个端口，抢不到就**不报错、不输出、一直挂着**。

我实测过：不设环境变量，跑 75 秒零输出；把它放到一个空闲端口上，立刻正常返回。

桥接程序会自动挑一个空闲端口塞进 `SERVER__PORT`，你不用管。但如果你自己要手搓命令行调用，记住这一点。

### 坑二：命令行要单独登录一次

没登录时命令行会打印：

```
Authentication required. Please use /login command to sign in to your account
```

**注意：这句话走的是 stdout，退出码是 0。** 只看退出码会以为成功了。桥接程序里专门对这句话做了识别。

两种解法，选一个：

- **在终端里直接跑一次 `codebuddy`，然后执行 `/login` 登录。** 登录状态会存下来。
- 或者给 `config.json` 的 `ai.cli.env` 填上 `CODEBUDDY_API_KEY`。

### 坑三：这个版本没有命令行交互界面

源码里 `TuiModeService` 的实现是：

```js
isTuiMode() { return !!process.stdout.isTTY && !1 }
```

后面那个 `!1` 就是 `false`，写死了。所以**裸敲 `codebuddy` 什么都不出来**，
不是坏了，是压根没有交互界面。想在界面里执行 `/login` 是走不通的。

真正的入口是 `codebuddy --serve`：起一个本地 HTTP 服务，带一个网页控制台
（页面标题是 `CodeBuddy Remote Control`），启动时会把「网址 + 密码」打印出来，
密码直接带在网址的 query 里。`login-cli.bat` 就是干这个的。

### 坑四：老路（起命令行进程）的三个连锁问题

如果你非要用 `cli` 后端：

1. **不给 `SERVER__PORT` 就静默卡死。** 桌面端占着 `127.0.0.1:8734`，命令行进程也去抢，
   抢不到**不报错、不输出、不退出**。我实测挂满 75 秒零字节输出。
2. **要单独登录。** 未登录时打印 `Authentication required...`，
   **这句话走 stdout，退出码却是 0**，判成功不能只看退出码。
3. **慢。** 每次冷启动几十秒。桌面端接口那条路只要 2 秒。

### 坑五：权限范围

`appapi` 后端默认 `maxTurns: 1`，也就是**纯问答，不会去动你的电脑**。这是故意的：
它挂在 QQ 群里，能读你文件、能跑命令的话，等于把家门钥匙递出去。

想让它真的干活，把 `ai.appapi.maxTurns` 调大。**调大之前先想清楚群里还有谁。**

用 `cli` 后端的话，`workspace` 指向一个**专门建的空目录**，`addDirs` 尽量留空。

---

## 六、会话是怎么管的

`config.json` 里有个 `session.scope`：

- `user`（默认）—— 同一个 QQ 号在群里、私聊都共用一个上下文。像跟一个人聊天。
- `chat` —— 每个群、每个私聊各自独立。像在多个房间里分别聊。

映射关系存在 `data/sessions.json`，重启不丢。

**上下文是桥接程序自己攒的。** 因为桌面端那个 `/api/v1/llm/completions` 接口是「一次性」的，
服务端不记上下文。所以每问一次，桥接程序会把最近 `ai.appapi.historyTurns` 轮
（默认 6 轮）拼进 prompt 一起发过去。攒下的历史也写在 `data/sessions.json` 里。

这个环节最容易出问题，而且表现很隐蔽——它每一句都当新话题，看起来却很正常。
想验证就跑 `node test/memory-probe.js`。

想清空某个人的上下文，让他在对话里发 `/reset`。

---

## 七、目录结构

```
qq-bridge/
├── 操作手册.md            第一次上手看这个，逐步的保姆级流程
├── AI架构与提示词.md        架构、模型在哪设、人格和规范写在哪、它能干什么
├── persona.md                **它是谁**（性格、规矩、口头禅），存盘即生效
├── persona-机制.md            **它怎么说话**（工具真名、分条、沉默标记）
├── config.json              配置，改这个（里面有令牌，别外发）
├── package.json
├── start-all.bat            **一键启动**：需要的话拉起 NapCat，再干净重启桥接
├── find-token.bat           双击它抓取本地接口令牌
├── check.bat                双击它做环境体检
├── restart.bat              只重启桥接
├── start.bat                启动桥接（不杀旧的）
├── login-cli.bat            双击它开 WorkBuddy 网页控制台（排障用）
├── src/
│   ├── bridge.js            主程序：收消息 -> 判断 -> 排队 -> 回话
│   ├── onebot.js            OneBot 11 协议翻译，只管通信
│   ├── sessionStore.js      QQ 号 <-> 会话 ID 的映射表 + 上下文
│   ├── accessList.js        白名单的读写（给 /allow 这类命令用）
│   ├── taskQueue.js         按会话串行、全局限并发
│   ├── logger.js            日志
│   └── backends/
│       ├── index.js         后端工厂
│       ├── appapi.js        调桌面端本地接口（**默认，推荐**）
│       ├── cli.js           起命令行进程（慢，备选）
│       ├── http.js          把这句 POST 给任意接口（兜底）
│       └── mock.js          假回答（测试用）
├── scripts/
│   ├── check.js             环境体检：七项检查 + 人话结论
│   ├── start-all.js         一键启动的脑子（bat 只是三行空壳）
│   ├── napcat.js            探测协议端在不在、等它就绪、读 NapCat 配置
│   ├── restart.js           干净重启桥接（按 pid + 单例端口杀旧的）
│   ├── watch.js             原始事件监听器（查「消息到底进没进来」）
│   ├── find-token.js        自动抓取本地接口令牌并写进配置
│   └── open-cli.js          开 WorkBuddy 网页控制台
├── test/
│   ├── mock-onebot.js       假的 QQ 协议端
│   ├── decision.test.js     白名单/触发逻辑单测（11 项，不联网）
│   ├── access-list.test.js  白名单读写单测（12 项，不联网）
│   ├── reply-shape.test.js  分条/沉默的拆分逻辑单测（10 项，不联网）
│   ├── e2e.js               端到端联调（六项断言）
│   ├── ai-probe.js          单独测大脑，不牵扯 QQ
│   ├── chat-probe.js        在命令行跟它说一句话，看它怎么回
│   ├── memory-probe.js      单独测多轮上下文有没有接上
│   ├── persona-probe.js     单独测人格文件生效没
│   └── launch-mechanism.js  验「开新窗口拉启动脚本」这个机制能用
├── workspace/               它干活的工作目录
├── data/                    会话映射与上下文落盘
└── logs/                    日志
```

---

## 八、出问题了看这里

| 现象 | 先查什么 |
| :-- | :-- |
| 启动后一条消息都不回 | `config.json` 的白名单填了没？日志里有没有「白名单是空的」 |
| 日志里一直「准备重连」 | NapCat 的 WebSocket 服务端开了吗？端口对不对？token 对不对？ |
| 回了「Authentication required」 | 命令行还没登录，见坑二 |
| 回了「命令行超过 N 秒没回应」 | 把 `ai.timeoutMs` 调大，或者换 `ai.backend: "http"` |
| 收到的中文是乱码 | NapCat 的编码设置，通常改成 UTF-8 |
| 回答被切成好几条 | 正常。QQ 单条有长度上限，超过 `reply.maxChars` 就分段发 |
| 想知道它刚才收到啥 | 看 `logs/bridge.log` |

---

## 九、安全底线

再啰嗦一次，这几条不是可选项：

1. **用小号**登录协议端，主号别碰。
2. **白名单只放自己**。不要图省事放开。
3. **工作目录单独建**，不要让 `addDirs` 指向你的资料盘。
4. **别在这个目录里放密码文件**，它能读得到。
5. 这个方案走的是非官方 QQ 协议，**随时可能失效或封号**，你要接受这个前提。

如果你只是想「用手机跟它聊」，其实官方那条微信通道更稳、更简单、也不用小号。QQ 这条路，本质上是拿稳定性换一个你更顺手的入口。
