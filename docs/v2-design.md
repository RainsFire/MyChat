# MyChat v2 — 设计文档

> 状态：**已定稿（第 3 版，评审通过）**。已经过一次自审（第 2 版）和三路独立审核（安全、一致性、可行性，第 3 版），评审记录见第十部分。
> 分支：`v2`（从 `v1` 拉出；`v1` 继续维护线上 v1.5）
> SDK 基准版本：`@anthropic-ai/claude-agent-sdk@0.3.331`（2026-11-23 发布，锁定精确版本）
> **文档版本：第 4.9 版（2026-12-12），与 `v2` 分支代码同步；对应 App 2.1.11（versionCode 14）。** 文档与代码在同一个提交里修改，用 `git log -- docs/v2-design.md` 可以查到每一版对应的代码；修订记录见文末"第十二部分"。
> 第 4 版的改动以"（2026-12-12）"标注；被取代的内容用删除线保留，便于对照。
> **初次阅读？** 先看 [学习指南 `v2-guide.md`](./v2-guide.md)：它介绍理解本文档所需的前置知识（架构、密码学、可靠通信、状态机、安全、SDK、Android、测试），并解释每个设计决定背后的原因。

## 第一部分：目标与范围

### 1.1 目标

把 MyChat 从"能和 Claude 聊天"升级为**体验接近原生、专注于远程控制 Claude Code 的 App**：回复逐字流出、权限审批真正生效、多会话、多项目、图片/文件双向传输、语音输入，并且在 WS 明文的前提下做到**带身份认证的端到端安全**。

### 1.2 已确定的决策

| # | 决策 | 结论 |
|---|---|---|
| D1 | Mac 端如何调用 Claude | **Claude Agent SDK**，使用 **API key** 认证。（2026-12-12）也可接入**兼容 Anthropic API 的第三方接口**：Agent 配置 `baseUrl` 后通过 `ANTHROPIC_BASE_URL` 传给 SDK，所有模型档位（含后台小模型）都映射到配置的模型；当前使用 coding plan 的 `glm-5.3`（不支持图片）。（2026-12-12，D21）改为按模型清单可同时接多个接口 |
| D2 | 发布节奏 | **分批**：v2.0 → v2.1 → v2.2，每批可独立发布 |
| D3 | 兼容性 | App 与 Agent **一起升级**，v2 Agent 不支持 1.x APK，但要能给旧 App 回升级提示（见 3.7） |
| D4 | 分支 | 新建 `v2` 分支开发，`v1` 保持维护 |
| D5 | 传输层 | **保持 WS 明文**；安全性由带身份认证的 E2E 保证（见第三部分） |
| D6 | 语音输入 | **Android 系统自带语音识别**（SpeechRecognizer） |
| D7 | 允许访问的根目录 | **整个主目录 `~/`**，敏感路径强制拒绝（见 3.8） |
| D8 | 单日费用上限 | ~~$5，可配置~~ **已移除**（2026-12-12：改用包月的 coding plan 接口，SDK 按 Claude 价格估算的费用没有意义） |
| D9 | 默认模型 | **`claude-opus-5-5`**，可在 App 中切换。（2026-12-12）~~配置了第三方接口时，默认且唯一可选的是配置的模型（`model_list` 只返回它）~~ → 有模型清单时（D21），可选模型和默认模型都来自清单 |
| D10 | 测试费用 | **所有自动化测试都不调用真实 API**（假 SDK，见 9.1）。（2026-12-12）接入包月接口后，**允许用真实 SDK 做探测和端到端验证**（脚本不进仓库，用 SIT 环境的 key） |
| D11 | relay 改动 | **允许最小改动**：只在转发白名单里加 4 种握手/配对消息类型，传输方式不变（见 3.7） |
| D12 | Claude Code 设置文件 | **首次使用时确认**：项目和用户设置文件里的放行规则、hooks、MCP 服务器，首次遇到或内容变化时推到手机确认（见 3.10） |
| D13 | Bash 沙盒 | ~~默认关闭，可按会话开启~~ （2026-12-12）**"全部放行"的会话强制开启**，并把拒绝列表同时设为沙盒的禁止读、禁止写路径；其他模式默认关闭（Bash 本来就要手机审批），仍可按会话开启。实测依据见 3.8、DV-12 |
| D14 | 切到"全部放行"时已挂起的审批 | **自动全部批准**，但切换确认框会列出将被批准的操作，并要求解锁手机（见 3.11） |
| D15 | 费用达到上限时排队中的消息 | ~~直接拒绝~~ **随 D8 移除** |
| D16 | 同时在线的手机 | **同一时间只允许一台**；新手机握手成功后，旧连接被踢下线（见 5.3） |
| D17 | 身份密钥算法 | Mac 和手机统一用 **P-256 ECDSA**（Android 9 不支持 Ed25519，见 3.2） |
| D18 | MCP 服务器（2026-12-12） | Agent 级配置 `<数据目录>/mcp.json`，所有会话共享；首个是浏览器自动化（Playwright MCP），程序装在数据目录之外（见 4.7） |
| D19 | App 更新（2026-12-12） | **由 Mac 发布、经端到端加密通道分发**，不依赖应用商店和外部下载地址（见 4.9） |
| D21 | 多模型接口（2026-12-12） | **模型清单 `<数据目录>/providers.json`**：兼容 Anthropic 格式的接口（官方、GLM 中转）直连；不兼容的（Gemini，以后的 GPT 等）经 Agent 托管的**本机 LiteLLM 网关**翻译。每个会话独立选模型；第三方接口换模型时重启会话并接着原对话（见 4.10） |
| D20 | Mac 本机指挥会话（2026-12-12） | 控制套接字提供新建会话、发消息、查状态命令，供 Mac 上的 Claude 指挥模型执行任务；**消息在手机上实时可见**，用户可随时插话或停止（见 4.8） |

### 1.3 不做的功能

| 功能 | 原因 |
|---|---|
| 实时语音对话（边说边听、可打断） | 链路长，延迟数秒，体验无法做好 |
| 同步 claude.ai 账号数据（聊天记录、Projects、记忆） | 没有公开接口 |
| App 内 claude.ai 账号登录 | 官方不允许第三方产品提供 claude.ai 登录 |
| FCM 推送（App 被杀后推送） | 国内基本不可用，继续用前台服务保活 |
| 照搬官方 App 的视觉/Logo/配色 | 官方品牌规范要求自有品牌 |
| 多用户 / 多台 Mac | 当前一对一架构足够 |
| 完整 Artifacts（可交互、版本管理） | 成本高；只做"在 App 内打开生成的文件" |
| 采用 Noise 协议库 | 需要 X25519 静态密钥，Android Keystore 要 API 33+ 才支持，项目 minSdk 28；Java 端库维护偏弱。改用标准 SIGMA-I 握手（见 3.4） |

## 第二部分：总体架构

```
┌──────────────┐  WS(明文) + 认证 E2E  ┌──────────────┐  WS(明文) + 认证 E2E  ┌────────────────────────────┐
│ Android App  │ ◄───────────────────► │    Relay     │ ◄───────────────────► │ Mac Agent (Node.js)        │
│ Compose UI   │                       │ 白名单 +4 类型 │                       │  ├─ Identity / PairingStore │
│ Room v2      │                       └──────────────┘                       │  ├─ Handshake (SIGMA-I)    │
│ Keystore 身份 │                                                              │  ├─ ReliableChannel        │
│ SpeechRecog. │                                                              │  ├─ SessionManager         │
└──────────────┘                                                              │  │   └─ N × SDK query()    │
                                                                              │  ├─ ApprovalBroker         │
                                                                              │  ├─ SettingsTrust          │
                                                                              │  ├─ PathGuard              │
                                                                              │  ├─ FileTransfer           │
                                                                              │  ├─ UpdateServer           │
                                                                              │  ├─ ControlSocket (本地IPC) │
                                                                              │  └─ store (SQLite)         │
                                                                              └────────────────────────────┘
```

- **relay**：只转发，看不到业务内容。v2 唯一的改动是在 `server.js` 的转发白名单里加 `hello`、`hello_ack`、`hello_fin`、`hello_reject`、`pair_request`、`pair_result` —— 共 6 个类型名（其中 `hello_fin`、`hello_reject` 是三步握手需要的，相比第 2 版的 4 个多了 2 个）。ws 默认 `maxPayload` 100 MiB，足够。
- **Agent 进程**：继续用 CommonJS；SDK 只提供 ESM，所以用 `await import('@anthropic-ai/claude-agent-sdk')` 动态加载。
- **Agent 的 SDK 依赖**：
  - peer 依赖 `@anthropic-ai/sdk`、`@modelcontextprotocol/sdk`、`zod` 都要锁定版本；
  - 原生二进制是可选依赖（`@anthropic-ai/claude-agent-sdk-darwin-arm64`），安装时**不能**用 `--omit=optional`。
- **Mac 硬件**：Mac mini M4、32 GB 内存。按官方建议，每个会话起步约 1 GiB，3 个会话没有压力。

## 第三部分：安全设计（v2.0 必做）

### 3.1 现有缺陷

v1 的握手是**裸 ECDH**，没有签名，也不校验公钥。再加上 WS 明文、relay 登录密码明文传输，**能看到网络流量的人或掌握 relay 的人都可以做中间人攻击**。v2 让手机能真正批准命令、下载文件，这个缺陷会变成"远程控制你的 Mac"，必须在 v2.0 修掉。

### 3.2 密码学套件

| 用途 | 算法 | 说明 |
|---|---|---|
| 身份签名（长期） | **P-256 ECDSA + SHA-256** | Mac 私钥存 macOS 钥匙串；手机私钥在 Android Keystore 中生成，不可导出。签名统一编码为 **r‖s 各 32 字节**（不用 DER） |
| 临时密钥协商 | **P-256 ECDH** | 用软件实现（手机端用 JCA，Mac 端用 Node `crypto`），**收到的公钥必须校验在曲线上、不是无穷远点**（v1 的 `ECDHCrypto.kt` 没有校验，要补上） |
| 密钥派生 | **HKDF-SHA256** | 用于握手密钥和传输密钥，两个方向的密钥分开 |
| 加密 | **AES-256-GCM** | nonce = 4 字节方向标记 ‖ 8 字节计数器（见 3.5） |
| 配对 MAC | **HMAC-SHA256** | 密钥是二维码里的 256 位随机数 K |

为什么不用 Ed25519 / X25519：项目 minSdk 是 28（Android 9）。Keystore 要到 API 33 才支持 Ed25519/X25519，并且依赖硬件 KeyMint 版本。P-256 在 API 23+ 都能用，Node 也原生支持。

### 3.3 设备配对

**Mac 身份**：首次运行时生成 P-256 身份密钥对，私钥写入钥匙串。写入方式是通过 `security -i` 的标准输入传命令，**不把私钥放在命令行参数里**，因为命令行参数用 `ps` 就能看到。

**流程**：

1. 你在 Mac 上运行 `node agent.js pair`。Agent 生成：
   - `pairId`（128 位随机数）
   - **K**（256 位随机数，作为配对密钥）
   - 有效期 5 分钟

   终端显示二维码，内容为：`{pairId, K, macFp: SHA-256(Mac 身份公钥) 完整 32 字节, relay}`。
2. App 扫码，用 Keystore 生成（或读取）身份密钥，然后发送 `pair_request`：
   - `pairId, appPub, deviceName`
   - `mac = HMAC(K, "mychat-pair-v2" ‖ pairId ‖ macFp ‖ appPub ‖ deviceName)`
   - `sig = Sign_app(同样内容)`：证明私钥确实在这部手机上
3. Agent 校验 MAC 和签名，然后在**终端显示设备名和 App 公钥指纹（前 16 个十六进制字符）**，等你**输入 y 确认**。这样即使二维码被别人拍到，没有你在 Mac 前确认也配不上。
4. 确认后 Agent 回 `pair_result`：
   - `ok, macPub`
   - `sig = Sign_mac("mychat-pair-result" ‖ pairId ‖ SHA-256(appPub) ‖ ok)`
   - `mac = HMAC(K, 同上)`

   App 校验 `SHA-256(macPub) == 二维码中的 macFp`，以及签名和 MAC。三项都通过才保存 Mac 公钥。
5. **配对码只能用一次**。5 分钟过期，或成功、失败锁定之后都会作废。**只有格式合法但 MAC 错误的请求才计入失败次数**，3 次后锁定。重新运行 `pair` 会让旧的配对码作废。

**配对记录完整性**：已配对设备列表存在 `~/.mychat/paired.json`，用钥匙串里的 HMAC 密钥签名。Agent 启动时校验签名，**校验失败就拒绝所有连接**并写日志。这样可以防止 Claude 用 Bash 改写这个文件、植入攻击者的公钥。

### 3.4 握手（SIGMA-I，三条消息）

```
App → Mac  hello      { versions:[2], deviceId, eA, nA }
Mac → App  hello_ack  { v: 2, eM, nM, box: Enc(k_hs_m2a, sigM(TH2)) }
App → Mac  hello_fin  { box: Enc(k_hs_a2m, { sigA(TH3) }) }
```

- `eA` / `eM`：临时 P-256 公钥（已做曲线校验）；`nA` / `nM`：各 32 字节随机数。
- `deviceId` = SHA-256(appPub) 的前 16 字节，用于找到对应的已配对公钥。这会暴露"哪台设备在连"这一元数据，单用户场景下可以接受。
- 共享秘密 `ss = ECDH(eA, eM)`。
- **转录哈希**（用长度前缀拼接的字段计算，`LP(x)` = 4 字节大端长度 ‖ x；**不用 JSON 原始字节**，因为 Node 和 Kotlin 的 JSON 序列化细节不同）：
  - `TH2 = SHA-256("mychat-hs-v2" ‖ LP(versions 每项 1 字节) ‖ LP(deviceId) ‖ LP(eA) ‖ LP(nA) ‖ LP(v 1 字节) ‖ LP(eM) ‖ LP(nM))`
  - `TH3 = SHA-256(TH2 ‖ box2)`（hello_ack 的其余字段已经包含在 TH2 里）
- **握手阶段的 box**：AES-256-GCM，IV 全零（每把握手密钥只加密一次），AAD 分别是 TH2 和 TH3，明文就是 64 字节签名。
- **配对和拒绝消息**也用同样的长度前缀编码计算 MAC 和签名（实现见 `agent/v2/wire.js`）。
- **握手密钥**：`k_hs_a2m, k_hs_m2a = HKDF(ss, salt = nA ‖ nM, info = "mychat hs" ‖ TH2)`。
- **传输密钥**：`k_a2m, k_m2a = HKDF(ss, salt = nA ‖ nM, info = "mychat traffic" ‖ TH3)`。
- **连接 ID**：`connId = TH3` 的前 16 字节。
- **防降级**：`versions` 列表包含在 TH2 里，并且被 Mac 签名，中间人改不了。
- **旧会话只在收到并校验通过 `hello_fin` 之后才被替换**。relay 重放旧的 `hello` 只会得到一个失败的握手，不会把现有连接挤掉。
- **握手失败**：
  - Agent 回 `hello_reject`：`{reason: unpaired | bad_sig | version, supported:[2], nA, sig: Sign_mac("mychat-reject" ‖ reason ‖ nA)}`。
  - App 只有在 `hello_reject` 的签名验证通过时，才相信其中的原因（例如"未配对"）。
  - **未经认证的错误**（签名错误、格式错误、超时）只计数，然后进入退避重试，**不进入终止状态**，防止 relay 伪造错误消息把 App 锁死（见 11.1）。

### 3.5 传输层

- **加密帧**：`{type:'encrypted', payload: base64(nonce ‖ ciphertext ‖ tag)}`。
- **nonce**：`方向标记(4 字节: "A2M\0" 或 "M2A\0") ‖ 计数器(8 字节，大端，从 0 开始)`。**接收方要求计数器严格每次 +1**，否则立即断开连接，这样同一连接内的重放、重排、丢帧都能检测到。
- **AAD**：`方向标记 ‖ connId`。
- **计数器上限**：达到 2^32 时主动重新握手（实际用不到）。
- **心跳**：加密的 `ping` / `pong`，每 25 秒一次，60 秒收不到就断开。双方都按这个规则。App 在 CONNECTED 后才开始发 ping，所以 Agent 的 60 秒计时**只在 PEER_READY 生效**；PEER_RESUMING 期间由 15 秒的 resume 计时器负责（随重放进展重置，见 RL-18）。
- 业务层的 `seq` / `cid` 只用于**跨连接**去重和补发（见 5.3）。

### 3.6 relay 账号密码

继续保留，作为能不能连上 relay 的第一道门槛。它是明文传输的，被截获后攻击者可以登录 relay、挤掉你的连接（DoS），但**拿不到任何业务数据，也无法和 Agent 建立会话**。这一点列为接受的残余风险（见 3.14）。

### 3.7 版本兼容与降级防护

- relay 白名单新增 6 个类型（见第二部分），v1 的 `key_init`、`key_response` 继续保留，只用于给旧 App 回提示。
- **Agent 的 v1 代码路径**：收到 v1 握手后完成裸 ECDH，然后**只回复一段固定的升级提示**（`chat_reply` + `chat_complete`），随即断开。这条路径**不处理任何命令**，不读写会话，也不影响 v2 的状态。
- **v2 App 永远不会回退到 v1 握手**。

### 3.8 路径保护（PathGuard）

根目录是整个 `~/`，所以要有强制拒绝列表，并且要防住 macOS 特有的绕过方式。

**数据目录拆分**（避免"拒绝 `~/.mychat` 但上传目录除外"这种写不出来的例外规则）：

| 目录 | 内容 | 是否在拒绝列表里 |
|---|---|---|
| `~/.mychat/` | 配置、SQLite、paired.json、日志、控制套接字 | **是**（整个目录） |
| `~/.mychat-files/uploads/<sid>/` | 手机上传的文件 | 否；通过 `additionalDirectories` 让 Claude 读取 |
| `~/.mychat-files/images/<sid>/` | 聊天图片原图和缩略图 | 否 |

`<sid>` 必须匹配 UUID 正则表达式，`fileId` 也一样，防止用 `../` 跳出目录。

**默认拒绝列表**：
- SSH、GPG：`~/.ssh`、`~/.gnupg`
- 云服务和开发凭据：`~/.aws`、`~/.kube`、`~/.docker/config.json`、`~/.netrc`、`~/.git-credentials`、`~/.npmrc`、`~/.pypirc`
- 配置目录：`~/.config`（整体）
- shell 历史：`~/.zsh_history`、`~/.bash_history`
- Claude 和 MyChat：`~/.claude.json`、`~/.claude/.credentials*`、`~/.mychat`
- 系统和应用数据：`~/Library/Keychains`、`~/Library/Cookies`、`~/Library/Messages`、`~/Library/Mail`、`~/Library/Safari`
- 浏览器配置：`~/Library/Application Support/Google/Chrome`、`~/Library/Application Support/Firefox`
- 微信：`~/Library/Containers/com.tencent.xinWeChat`

可以在 Agent 配置中增加。

**App 侧操作的检查方法**（适用于 `dir_list`、文件下载、上传落盘）：

1. 规范化：先把路径转成 NFC，再用 `realpath` 解析；然后用**带分隔符的前缀判断**确认在根目录内（`/Users/alex/` 而不是 `/Users/alex`，防止 `/Users/alex2` 被误判为通过）。
2. **按 inode 比较，不按字符串比较**：
   - 启动时记录每个拒绝列表根目录的 `(dev, ino)`；
   - 检查时从目标逐级向上，对每一级父目录做 `stat`，只要和任何拒绝根目录的 `(dev, ino)` 相同就拒绝；
   - APFS 不区分大小写，也不区分 Unicode 规范化形式，所以 `~/.SSH` 解析到的仍然是同一个 inode，同样会被拒绝。
3. **防止检查完到使用前被替换（TOCTOU）**：
   - 读取时用 `O_RDONLY | O_NOFOLLOW` 打开文件，然后 `fstat` 得到 `(dev, ino)`，再对路径重新 `realpath` 和 `stat` 并比对，不一致就拒绝；
   - 写入时用 `O_CREAT | O_EXCL | O_NOFOLLOW`。
4. **硬链接**：普通文件 `nlink > 1` 时直接拒绝，因为硬链接可以让敏感文件出现在允许的目录里。

**Claude 的工具调用**：
- 通过 `disallowedTools` 为每个拒绝路径下发 `Read(//绝对路径/**)` 和 `Edit(//绝对路径/**)` 两条规则。
  - Read 规则会同时拦住 Edit/Write，但拦不住 NotebookEdit，所以 Edit 规则也要保留。
  - 这些规则在 `bypassPermissions` 模式下同样生效。
  - 规则匹配是否区分大小写**待确认**（V5）；如果区分，就额外下发常见的大小写变体。
- **不开沙盒时，对 Bash 只是尽力拦截**：SDK 能识别 `cat`、`head`、`tail`、`sed`、`tee` 和重定向，但**拦不住** `python -c "open(...)"`、把路径拼在脚本里等情况，也拦不住 `chmod` 这类非读写命令（真实评测中出现过模型 `chmod` 了 `~/.mychat` 下的文件）。
- **Bash 沙盒**（2026-12-12 起"全部放行"强制开启，见 D13）：
  - 只设 `sandbox: { enabled: true }` **只会限制写入，不限制读取**——实测私钥、Agent 数据库、shell 历史都能被脚本读出（DV-12）。
  - 所以 Agent 把拒绝列表（含 realpath）同时传给 `sandbox.filesystem.denyRead` 和 `denyWrite`。实测（真实 SDK + SIT Agent，cwd 为 `~/`）：直接读、大小写变体、符号链接绕道、python 读取全部被系统拒绝；普通文件照常读写。
  - `allowUnsandboxedCommands: false`：否则模型可以给 Bash 加 `dangerouslyDisableSandbox` 申请在沙盒外执行，而"全部放行"会自动批准这个申请。
  - `failIfUnavailable: true`：沙盒起不来就报错，不能悄悄以无沙盒方式运行。
  - 网络：沙盒用自己的代理接管 Bash 的网络并按环境变量转发；首次访问一个域名会触发 `SandboxNetworkAccess` 权限请求（全部放行下自动批准）。Agent 由 launchd 启动、没有代理变量，所以沙盒会话启动时读取 macOS 系统代理（`scutil --proxy`）补上 `http(s)_proxy`（已有的不覆盖）。命令里写死 `-x 127.0.0.1:端口` 会被沙盒拒绝（本机端口不可直连），去掉即可。
  - 沙盒只能在会话启动时决定，模式切换跨越"全部放行"时会话要重启（见 11.4）。

**cwd 为 `~/` 时**：工作目录内的文件读取默认不经审批，所以选择 `~/` 作为工作目录时会二次确认，并在聊天页顶部常驻提示。

### 3.9 API key 保护

- 存在钥匙串中，启动时读取。SDK 的 `env` 选项会**整体替换**子进程环境，所以按下面的方式传入：
  ```js
  env: { ...process.env, ANTHROPIC_API_KEY: key, CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: '1', CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' }
  ```
  - `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=1` 是官方开关：从 Bash、hooks、MCP 子进程的环境里去掉 `ANTHROPIC_API_KEY` 等凭据，Claude Code 主进程自己仍然保留。**原设计用 hook 拦截的方案作废**，待验证项 V1 关闭。
- 创建 query 后调用 `accountInfo()`，**确认 `apiKeySource === 'ANTHROPIC_API_KEY'`，不一致就拒绝启动会话**，并在日志里说明。这个调用读取的是启动时的初始化结果，不会发起模型请求。
- 日志中只记录 key 的末 4 位。
- 建议在 Anthropic Console 给这个 key 设置月度消费上限，作为最后一道防线。

### 3.10 设置文件的首次确认（SettingsTrust）

按决策 D12，Claude Code 的设置文件可以加载，但**首次遇到或内容变化时必须由你在手机上确认**。原因是：任何克隆下来的仓库都可以自带 `.claude/settings.json`，里面的 hooks 会直接执行命令，放行规则会绕过手机审批。

- **检查范围**（每次启动会话前）：
  - `~/.claude/settings.json`（user 来源）
  - `<cwd>/.claude/settings.json` 和 `<cwd>/.mcp.json`（project 来源，DV-6）
  - `<cwd>/.claude/settings.local.json`（local 来源）

  三个文件按**规范化路径**去重：cwd 为 `~/` 时，project 来源的文件就是 user 来源的文件，只确认一次。
- **提取并推送给手机的内容**（`settings_review`）：
  - 放行规则（allow / ask / deny）
  - hooks（事件名 + 完整命令）
  - MCP 服务器（命令或 URL）
  - plugins 和 mods
  - 是否存在 CLAUDE.md（只显示路径和大小。它只是给 Claude 的说明，不会直接执行命令，但可能含有提示注入）
- **确认结果**按"文件路径 + SHA-256"保存在 Agent 的 SQLite 中。
  - 已确认且哈希没变：直接加载。
  - 拒绝：这个来源本次不加载（`settingSources` 中去掉它）。
  - 未确认：会话停在"等待确认设置"状态，不启动（见 11.10）。
- **会话运行中设置文件被修改**（用 `fs.watch` 监视，并在每轮开始前重新计算哈希）：
  - 如果正在执行，先中断当前这一轮；
  - 关闭 query，会话回到"等待确认设置"状态，推送新的 `settings_review`。
- 下面这些内容无论怎么设置都会被 Claude Code 加载，无法通过 `settingSources` 排除：托管策略、`~/.claude.json`。所以 `~/.claude.json` 列入拒绝列表，防止被 Claude 修改。自动记忆用 `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1` 关闭（见 3.9）。

### 3.11 审批的完整性

- **请求标识**：`reqId` 用 128 位随机数；协议中加入 `agentEpoch`（Agent 数据库首次创建时生成的随机数，见 5.3）。epoch 变化时，App 清空 `answered_requests`，避免把旧答案套到新请求上。
- **绑定命令内容**：
  - `permission_request` 带 `inputHash = SHA-256(规范化 JSON(input))`，App 的响应必须原样带回，Agent 校验一致才接受；
  - Agent **只使用自己保存的原始 input** 作为 `updatedInput`，不用 App 传回来的内容；
  - AskUserQuestion 是例外，只合并 App 传回的 `answers` / `response` 字段。
- **总是允许**：App 只传 suggestion 的**序号**，Agent 从自己保存的那份 suggestions 里取。
- **显示**：
  - 审批里给**完整 input，不截断**，超过 64 KB 时只允许"拒绝"；
  - 高亮不可见字符和控制字符（`\r`、ANSI 转义、双向控制字符、零宽字符），出现时显示警告；
  - 命令和文件路径放在最显眼的位置；Bash 的 `description` 标注为"Claude 的说明（未验证）"。
- **通知栏操作**：
  - "拒绝"锁屏可用；
  - "允许"在 **API 31+** 上用 `setAuthenticationRequired(true)`，要先解锁才生效；
  - 在 **API 28–30** 上，"允许"改为打开一个 Activity，先调用 `KeyguardManager.requestDismissKeyguard` 解锁，解锁成功后再提交。
- **切到"全部放行"时自动批准挂起的审批**（决策 D14）：
  - App 的确认框列出"将同时批准的 N 个操作"（工具名 + 命令或路径），并要求先解锁手机；
  - Agent 收到 `set_mode {bypassPermissions, approvePending: true}` 后，对该会话所有 PENDING 的审批返回 allow（用 Agent 自己保存的 input），然后才切换模式；
  - AskUserQuestion 不会被自动批准，因为它需要你给出答案，仍然保持挂起。

### 3.12 解除配对、密钥轮换与丢失恢复

- **本地控制套接字**：`~/.mychat/agent.sock`（权限 0600）。`agent.js pair`、`agent.js unpair`、`agent.js rotate-identity` 这几个命令都通过它通知正在运行的守护进程。
- **`unpair <设备>`**：守护进程立即断开该设备的连接，取消所有挂起审批，清空发给它的 outbox 和 cid 记录，并从 paired.json 中删除。
- **App 端解除配对**：发送加密的 `unpair` 消息，然后删除 Keystore 密钥、Room 数据库和保存的 relay 密码。
- **`rotate-identity`**：生成新的 Mac 身份密钥，清空 paired.json。之后所有设备都需要重新配对。
- **手机丢失时**：在 Mac 上执行 `node agent.js unpair <设备名>`。这个步骤写进 README。

### 3.13 本地数据保护

- **Agent**：启动时设 `umask 077`；`~/.mychat` 和 `~/.mychat-files` 目录权限 0700、文件权限 0600。启动时修正已有文件的权限（实测现有 `~/.mychat` 是 755/644）。
- **outbox**：明文事件在 SQLite 中最多保留 7 天，这是可靠补发需要的。它受文件权限保护，也受 PathGuard 保护，Claude 读不到。
- **App**：
  - `allowBackup=false`，并配置 `dataExtractionRules` 排除数据库和 SharedPreferences；
  - relay 密码用 Keystore 生成的 AES 密钥加密后再保存（现在是明文存在 SharedPreferences 里）；
  - Room 数据库加密（SQLCipher）作为 v2.2 的可选项。

### 3.14 接受的残余风险

| 风险 | 说明 |
|---|---|
| relay 或网络攻击者造成 DoS | 可以丢弃消息、挤掉连接，导致无法使用，但读不到也改不了内容 |
| 流量元数据 | relay 能看到连接时间、消息大小、`deviceId` |
| relay 密码被截获 | 只能登录 relay，无法和 Agent 建立会话 |
| 沙盒关闭时 Bash 读取敏感文件 | 拒绝规则对 Bash 只是尽力拦截。只出现在非"全部放行"的会话里，这些模式下 Bash 命令本来就要手机审批 |
| "全部放行"模式 | 模型可以不经审批执行任何操作。缓解：二次确认、常驻提示；（2026-12-12）Bash 强制在沙盒里执行：拒绝列表读写都被系统拦截，只能写工作目录（cwd 为 `~/` 时等于主目录中拒绝列表以外的部分）；从别的模式切过来、会话还没重启时，Bash 仍要手机确认 |
| 网页内容中的提示注入（2026-12-12） | 浏览器 MCP 会把网页文字交给模型，网页可能诱导模型执行命令。缓解：沙盒挡住读取密钥等敏感文件；工作目录内的文件仍可能被读出并发到网络——不要在含敏感数据的目录里用"全部放行"做浏览任务 |
| 第三方接口（2026-12-12） | 对话内容（含工具输出）经过第三方服务商；无法验证其是否记录或篡改。缓解：不在会话里处理密钥；沙盒限制可读范围 |
| CLAUDE.md 中的提示注入 | CLAUDE.md 只是给 Claude 的说明，不会直接执行命令；在 default 模式下，危险操作仍然要经过审批 |

## 第四部分：Mac Agent 设计

### 4.1 从 `claude -p` 迁移到 Agent SDK

| 能力 | v1.5（`claude -p`） | v2（Agent SDK） |
|---|---|---|
| 进程模型 | 每条消息新起一个进程 + `--resume` | 每个会话一个常驻 `query()`，流式输入（AsyncGenerator 产出 `SDKUserMessage`）。**生成器在会话存续期间一直保持打开**，否则出错时循环会抛异常 |
| 逐字输出 | 无 | `includePartialMessages: true`；读取 `stream_event` 中 `content_block_delta` / `text_delta` 的 `event.delta.text`；忽略 `thinking_delta` |
| 权限审批 | **不生效** | `canUseTool(toolName, input, {signal, suggestions, …})` 挂起等待手机响应 |
| Claude 提问 | 无 | `canUseTool` 收到 `AskUserQuestion`，返回 `updatedInput = {questions: 原样, answers: {题目原文: label 或 label 数组}}`（用户不按题回答时用 `response`） |
| 中断 | SIGTERM 杀进程 | `query.interrupt()`，本轮以 `error_during_execution` 结束，会话保留 |
| 模式切换 | 下一条消息生效 | `query.setPermissionMode()` 立即生效 |
| 切换模型 | 不支持 | `query.setModel()`；列表来自 `supportedModels()` |
| 图片 | 存文件后让 Claude 用 Read 读取 | `image` 内容块（base64）直接放进用户消息 |
| 历史会话 | 只有一个 | `listSessions({dir})`、`getSessionMessages(id, {limit, offset})`、`renameSession()` |
| 工作目录 | 写死 `$HOME` | 每个会话单独设置 `cwd` |

### 4.2 SDK 配置

| 选项 | 值 | 原因 |
|---|---|---|
| `permissionMode` | **显式传入**（默认 `'default'`）；"全部放行"传 `'default'`（2026-12-12，见 4.3） | 不传时可能进入 `auto` 模式 |
| ~~`allowDangerouslySkipPermissions`~~ | （2026-12-12）**不再传** | SDK 端从不使用 `bypassPermissions`，见 4.3 |
| `settingSources` | 由 SettingsTrust 决定（见 3.10） | |
| `settings` | `{ useAutoModeDuringPlan: false }` | 否则 plan 模式下的 shell 和 WebFetch 请求会交给分类器自动处理，不会到手机 |
| `allowedTools` | Agent 保存的"总是允许"规则 | 规则由 Agent 存在 SQLite 中，按会话 cwd 下发；**只下发带范围的条目**（如 `Bash(npm test *)`），只写工具名的条目会让该工具完全跳过审批，需要二次确认才允许 |
| `disallowedTools` | PathGuard 生成（见 3.8） | |
| `additionalDirectories` | `[~/.mychat-files/uploads/<sid>]` | 上传的文件可以直接读取 |
| `env` | 见 3.9；配置了第三方接口时加 `ANTHROPIC_BASE_URL`、各档位模型映射和 `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`；沙盒会话补上系统代理（3.8） | 去掉子进程中的凭据，关闭自动记忆 |
| ~~`maxBudgetUsd`~~ | （2026-12-12）不再传 | 费用控制已移除（D8） |
| `sandbox` | "全部放行"或会话勾选时：`{enabled, failIfUnavailable: true, allowUnsandboxedCommands: false, filesystem: {denyRead, denyWrite}}`，两个列表都是拒绝列表的绝对路径；否则不设 | 决策 D13、3.8 |
| `mcpServers` | `<数据目录>/mcp.json` 的 `mcpServers`；文件不存在不传，内容有误记日志后忽略 | 决策 D18、4.7；每次会话启动时读取，改了不用重启 Agent |
| `canUseTool` | ApprovalBroker | 见 4.4 |
| `includePartialMessages` | `true` | |
| `cwd`、`model`、`resume` | 来自会话索引 | |

**"总是允许"的保存方式**：返回 `updatedPermissions` 时，把 suggestion 的 `destination` 改写为 `session`（只在当前会话内生效），同时把规则存进 Agent 的 SQLite，以后的会话通过 `allowedTools` 下发。**不写** `settings.local.json`，因为那个文件不一定会被加载，还会在项目目录里留下文件。

### 4.3 权限模式映射

| App 显示 | SDK `permissionMode` | 说明 |
|---|---|---|
| 询问（默认） | `default` | 需要审批的调用走 `canUseTool` → 推给手机 |
| 自动接受编辑 | `acceptEdits` | 工作目录内的文件编辑和常见文件操作自动通过，其他操作仍询问 |
| 规划 | `plan` | 只读探索并出方案；编辑仍走审批；分类器已关闭（见 4.2） |
| 全部放行 | ~~`bypassPermissions`~~ （2026-12-12）`default`，**由 Agent 实现** | 二次确认 + 解锁，常驻提示（"全部放行 · 沙盒"）；切换时自动批准挂起的审批（见 3.11）。原因：开启 `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB`（3.9）时，SDK 会把 `bypassPermissions` **静默降级为 `default`**（真实 SDK 探测：init 消息里 `permissionMode=default`，DV-10）。所以 SDK 端保持 `default`，权限请求到 ApprovalBroker 后直接批准（提问不自动回答）；受保护路径由 `disallowedTools` 在 `canUseTool` 之前拒绝；Bash 在沙盒里执行（D13） |

### 4.4 审批（ApprovalBroker）

- `canUseTool` 被调用时：生成 `reqId`，保存原始 input、`inputHash`、suggestions，写入 `pendingApprovals`（内存 + SQLite），推送 `permission_request` 或 `question_request`，然后挂起等待。
- **手机离线**：请求保留，重连后通过补发重新收到。
- **超时**：默认 30 分钟，超时后返回 deny（message："用户未在 30 分钟内响应"），推送 `request_cancelled {timeout}`。App 显示的倒计时使用 Agent 下发的剩余秒数（`expiresInSec`），不依赖手机时钟。
- **幂等**：同一个 reqId 只接受第一次响应，之后的响应都回复 `request_cancelled {already_resolved}`。App 在本地记录已作答的 reqId 和答案，重连后如果又收到同一个请求，自动重发答案，不重复弹窗。
- **中断或关闭会话**：`signal` 触发后，清理该会话所有挂起请求，返回 deny，推送 `request_cancelled {interrupted | session_closed}`。
- **Agent 重启**：挂起的 promise 无法恢复。启动时把 SQLite 中残留的请求全部标记为 ORPHANED，推送 `request_cancelled {agent_restarted}`。
- **同一轮内的并发审批**：一轮可能同时有多个挂起请求（例如并行的工具调用）。单轮执行状态机用"挂起请求计数"表示，计数大于 0 时处于 AWAITING_USER（见 11.5）。
- **全部放行**（2026-12-12）：`permission` 类请求直接返回 allow，不写库、不推送，日志记"全部放行：自动批准 X"；`question` 类照常推送。例外：本次启动的 query 没开沙盒时（刚从其他模式切过来），`Bash` 仍推送到手机（见 11.4）。
- **合并"总是允许"建议**（2026-12-12）：SDK 对复合命令（`a && b | c`）按子命令给出多条 suggestion，App 原先显示成多个按钮，点一个后请求就结束了、其余按钮消失。现在把所有 `addRules`/allow 建议合并成一条（规则去重），丢弃 `setMode`、`addDirectories`；点一次保存全部规则。

### 4.5 会话管理（SessionManager）

- **v2.0 的单会话**：App 首次配对成功后，引导你选择一个工作目录（用 `dir_list` 实现的简单目录选择器），然后创建"默认会话"。v2.0 界面只显示这一个会话，但协议和数据结构都按多会话设计。
- **启动**：创建 `query()` 后，以 `await q.initializationResult()` 完成作为进入 IDLE 的条件。`system/init` 消息只在每轮开始时出现，不能用它判断启动完成。随后调用 `accountInfo()` 校验认证来源（见 3.9）。
- **并发上限**：（2026-12-12）**默认不限**同时运行的会话数；空闲 30 分钟的会话仍自动关闭以释放内存（每个约 1 GiB，32 GB 内存可同时跑二十来个）。~~最多 3 个活跃会话（持有 query 实例的会话）~~。`SessionManager` 的 `maxActive` 选项仍保留（测试用）：设了上限时，需要启动新会话会从 IDLE 状态、且没有进行中文件传输的会话里，选最久未活跃的那个关闭；没有可以关闭的会话，该消息直接 REJECTED，返回 `error {code: 'too_many_active'}`。
- **空闲回收**：IDLE 超过 30 分钟就关闭 query，transcript 保留；下次发消息时用 `resume` 重新打开。
- **输入队列持久化**：已经回复过 `received` 但还没送入 SDK 的消息，存在 SQLite 中。Agent 重启后恢复这些消息，重新排队。
- **会话索引**：存在 SQLite 的 `sessions` 表，字段有 id、title、cwd、model、mode、sandbox、createdAt、lastActiveAt、state、crashCount、sdkSessionId（~~costUsd、lastQueryTotalUsd~~ 随 D8 移除）。
- **删除会话**：任何状态都可以删除（各状态下的具体处理见 11.4）。删除时取消该会话的挂起审批和文件传输；**不删除** SDK 的 transcript 文件；上传目录保留 24 小时后清理。App 收到 `session_list_result` 时，本地有而 Mac 上已没有的会话（只读的 v1 历史除外）一并删除。
- **崩溃**（v2.0 就要实现）：`query()` 抛错或底层进程退出（不管是 RUNNING 还是 IDLE 状态）都算崩溃。处理方式：
  - 会话进入 CRASHED，取消挂起审批；
  - 正在执行的那一轮以 `session_crashed` 结束；
  - 下次发消息时自动 resume；
  - 连续崩溃 3 次就进入 FAILED，提示你新建会话。成功完成一轮后，崩溃计数清零。
- **同一会话内串行**：Claude 执行期间收到的新消息进入队列。App 显示"排队中"，并提供"撤回"（`cancel_message`）和"中断并发送"两个操作。
  - 关于 SDK 的行为：在工具调用期间送入的消息，会在这些工具调用结束后被 Claude 读到。Agent **不会**提前把排队消息送进 SDK，而是等本轮 `result` 返回后再送，保证每条消息各自对应一轮回复。

### 4.6 ~~费用控制（CostGuard）~~（2026-12-12 已移除）

随 D8 / D15 移除：改用包月的 coding plan 接口后，SDK 按 Claude 价格估算的费用没有意义。代码中的 CostGuard、`maxBudgetUsd`、`budget_override`、`budget_updated`、`turn_complete.costUsd/dayCostUsd`、`daily_budget_exceeded`、`budget_exceeded` 均已删除；原设计见 git 历史（`f849698` 之前的版本）。

### 4.7 MCP 服务器与浏览器自动化（2026-12-12，D18）

- **配置**：`<数据目录>/mcp.json`（生产 `~/.mychat/mcp.json`，SIT `~/.mychat/sit/mcp.json`），格式同 `.mcp.json`：`{"mcpServers": {...}}`。每次会话启动时读取并传给 SDK 的 `mcpServers`；文件不存在不传，不是合法 JSON 时记日志后忽略，不影响会话启动。
  - 这是 Agent 自己的配置，放在受保护的数据目录里，模型不能通过工具改它（与 3.10 的项目 `.mcp.json` 不同，不需要手机确认）。
  - 和第三方接口无关：MCP 服务跑在 Mac 上，由 Claude Code 在本地连接；接口只转发普通的工具调用。中转站"不支持 MCP"指的是 Anthropic 接口的服务端 MCP 连接器，与此无关（真实探测已验证 glm-5.3 能调用本地 MCP 工具）。
- **浏览器**：Playwright MCP（`@playwright/mcp`，锁定版本），安装与配置由 `agent/scripts/setup-browser-mcp.sh [prod|sit]` 完成：
  - 程序和浏览器装在 **`~/.mychat-tools`**，不能放进数据目录：Agent 启动时会把数据目录下所有文件改成 0600（3.13），Chromium 会失去执行权限（`spawn EACCES`，DV-13）；而且数据目录是受保护路径，模型读不到浏览器保存的页面快照。
  - 参数：`--headless`；`--image-responses omit`（glm 等不支持图片的模型收到截图会出错，只给可访问性树文字）；`--proxy-server`（Chromium 不读 `http_proxy`）；`--proxy-bypass`：本机地址和常用国内站点（`.cn`、`.baidu.com`、`.qq.com` 等）直连（2026-12-12：经代理每个请求慢 10–20 倍，实测百度 3.5s → 0.16s；可用 `BYPASS=` 覆盖）；每个环境独立的 `--user-data-dir`（与本人的浏览器隔离，登录状态保留）和 `--output-dir`。
  - 文件访问：Playwright MCP 默认只允许访问工作目录（roots）内的文件。
  - MCP 服务进程**不在** Bash 沙盒里（沙盒只作用于 Bash 工具）。
- **使用**：MCP 工具是延迟加载的，模型先用 ToolSearch 取得 `mcp__browser__*` 的定义再调用。有现成接口的任务（如天气）模型会优先用 `curl`；要求用浏览器时要在指令里写明。

### 4.8 Mac 本机指挥会话（2026-12-12，D20）

控制套接字（`<数据目录>/agent.sock`，0600，只有当前用户能连）新增三个命令，`agent/v2/main.js` 提供对应的命令行：

| 命令行 | 控制命令 | 说明 |
|---|---|---|
| `session-new <cwd> [mode] [title] [--model <id>]` | `session-new {cwd, mode, title, model}` | 与 `session_create` 同样的校验（`--model` 为 2026-12-12 新增，用于让指定模型做任务或评测）；推送带会话信息的 `session_created`，手机列表直接出现；打印 sid |
| `say <sid>`（正文从 stdin 读） | `say {sid, text}` | 先推送持久事件 `user_echo {sid, cid, text, origin: 'mac'}`，再按手机消息同样的流程入队；App 把它显示成已送达的用户消息 |
| `session-model <sid> <id>`（2026-12-12） | `session-model {sid, model}` | 切换模型，同手机的 `set_model`；打印实际生效的模型 |
| `session-status <sid>` | `session-status {sid}` | 返回 `{state, busy, turnState, queued, pendingApprovals, mode, model, cwd, sdkSessionId}`，用于轮询"做完没有" |

约定：Mac 上的 Claude 发出的消息以 `[Claude]` 开头。用途：拆分任务交给接口模型执行、做能力评测（判分脚本放在模型看不到的地方，以检查结果为准，不采信模型的自我汇报）。

### 4.9 应用内更新（2026-12-12，D19）

```
Mac：main.js publish-apk <apk>          App
  aapt2 读包名/版本 → 拒绝回退
  复制到 <数据目录>/update/app.apk
  写 manifest.json(sha256,size,…,0600)
  控制命令 update-published ──► update_available（持久事件，离线时下次连上收到）
                               ◄── update_check（连上时 / 手动）
                               ──► update_check_result {update|null}
                               ◄── update_chunk {sha256, offset, length} × N（最多 4 块并行）
                               ──► update_chunk_result（临时事件，不入 outbox）
                                    App 按序写 .part → 断点续传 → sha256 校验 → 系统安装器
```

- **完整性**：sha256 随 `update_available` / `update_check_result` 经加密通道送达，App 下载完核对整个文件；APK 签名由系统安装器校验（**必须与已安装版本同一签名**，当前为 Mac 上的 debug keystore）。
- **分块**：Agent 每块最多 512 KB；App 用 256 KB 一块、4 块并行、每块最多重试 6 次（退避）。分块用 `Channel.emitTransient` 发送：不分配 seq、不写 outbox、只在连接在线时发，避免几十 MB 的数据进入可靠送达的重放缓冲（DV-14）。
- **错误**：`update_not_found`（没有发布）、`update_changed`（下载中途发布了新版本）→ 下载终止，重新检查；其他错误按块重试。
- **App 端**：只接受同包名、版本号更高的发布；新发布会丢弃旧的下载。安装前再核对包名和版本；没有"安装未知应用"权限时先跳到系统设置，授权返回后自动继续安装。后台时弹通知。
- **体积**：正式版开启 R8 混淆压缩和资源压缩（APK 约 45 MB → 约 4 MB）；relay 链路实测约 190 KB/s。

### 4.10 多模型接口（2026-12-12，D21）

```
 会话（模型 = gemini-3.1-pro-preview）
   │ ANTHROPIC_BASE_URL=http://127.0.0.1:4000，ANTHROPIC_API_KEY=<网关主密钥>
   ▼
 Claude Code（SDK）──Anthropic 格式──► LiteLLM 网关（Agent 子进程，只听 127.0.0.1）
                                          │ 上游 key 从钥匙串经环境变量传入
                                          ▼
                                       Gemini API（经系统代理）
 会话（模型 = glm-5.3）──Anthropic 格式──► GLM 中转（直连，https）
```

- **模型清单** `<数据目录>/providers.json`（`ProviderRegistry`，`agent/v2/providers.js`）：
  ```json
  { "default": "glm-5.3",
    "providers": [
      { "id": "glm", "name": "GLM", "baseUrl": "https://…", "keyName": "anthropic-api-key",
        "models": [{ "id": "glm-5.3", "name": "GLM 5.3", "vision": false }] },
      { "id": "gateway", "name": "本机网关", "gateway": true,
        "models": [{ "id": "gemini-3.1-pro-preview", "name": "Gemini 3.1 Pro", "vision": true,
                     "upstream": "gemini/gemini-3.1-pro-preview", "upstreamKey": "gemini-api-key" }] } ] }
  ```
  - 每次用到时检查文件修改时间，改了立即生效，不用重启 Agent；内容有误时记日志、沿用上一次的好配置；没有文件时退回旧配置（`MYCHAT_API_BASE_URL` + `MYCHAT_MODEL`，或官方 API）。
  - 校验：直连接口的 `baseUrl` 必须 `https://`（本机 `http://127.0.0.1` 例外）；`keyName` / `upstreamKey` 只能是钥匙串条目名（小写字母数字和 `-`），**清单里不出现 key 本身**；模型 id 全局唯一；网关模型必须有 `upstream`（LiteLLM 模型名，如 `gemini/…`、`openai/…`）。
  - 加新接口：兼容 Anthropic 格式的加一个直连 provider；不兼容的在 `gateway` 下加模型，并用 `main.js set-key <名字>-api-key` 存 key。**不用改代码**。
- **会话连接**：会话启动时按模型找接口，设置 `ANTHROPIC_BASE_URL`、`ANTHROPIC_API_KEY` 和各档位模型映射（后台小模型调用也用同一个模型）。官方接口不设 `ANTHROPIC_BASE_URL`（也不继承外部环境里的）。
  - 切换模型：官方接口直接 `setModel()`；**第三方接口（含网关）一律重启会话**（空闲时立即，执行中等本轮结束），用 `resume` 接着原对话。原因：启动时把各档位（含后台小模型）都映射成了当时的模型，跨接口还要换地址和 key，`setModel()` 换不掉——~~同一接口内直接 `setModel()`~~（2026-12-12 实测：只 `setModel()` 时后台请求仍发给旧模型）。
  - 实测（SIT）：Gemini → GLM → Gemini 来回切换，对话历史（含另一个模型读图得到的结果）都能接上，工具调用正常。
  - 网关模型设置 `DISABLE_PROMPT_CACHING=1`：Claude Code 的提示缓存标记会被 LiteLLM 翻译成 Gemini 的上下文缓存，免费层这项额度为 0，直接 429。
  - 清单里没有的模型（如旧会话存的 `claude-*`）换成默认模型。
  - 网关模型启动失败（网关没装 / 起不来）：这条消息被拒并推送 `error {code: 'gateway_unavailable'}`，会话回到 CLOSED，可换模型后重发。
- **本机网关**（`GatewayManager`，`agent/v2/gateway.js`）：
  - 程序：LiteLLM（锁定 1.112.2：选发布满 7 天、未撤回的版本，LiteLLM 出过 PyPI 投毒事件），默认从清华镜像下载、本体按官方 PyPI 的 sha256 核对，装在 `~/.mychat-tools/litellm` 的独立虚拟环境，由 `agent/scripts/setup-gateway.sh [prod|sit]` 安装并生成清单。
  - 按需启动：第一次有会话用网关模型时才启动，等就绪（约几秒）后再启动会话；清单里网关模型变化时重启；没有网关模型时停止；进程意外退出后退避重启（1 秒起，最长 60 秒）；Agent 退出时一起停止。
  - 端口：生产 4000、SIT 4001（`MYCHAT_GATEWAY_PORT` 可改），只监听 127.0.0.1。
  - 鉴权：主密钥在 Agent 启动时随机生成（只在内存里），经环境变量交给 LiteLLM 和会话，本机其他程序不能蹭用；**网关重启时不换**，已在运行的会话不受影响。就绪检查用主密钥访问 `/v1/models`，端口上若是别的进程会鉴权失败，不会误判。
  - 上游 key：从钥匙串读出，只经环境变量（`MYCHAT_UPSTREAM_<名字>`）传给 LiteLLM；配置文件 `<数据目录>/gateway/litellm.yaml`（0600）里只写 `os.environ/…` 引用。日志在同目录 `litellm.log`。
  - 残留进程：pid 写在 `gateway/litellm.pid`；Agent 被强杀后再启动时，先确认该 pid 是 litellm 再结束它，避免占着端口。
  - 网络：LiteLLM 用 macOS 系统代理（同 3.8 的 sysproxy）。
- **Gemini（2026-12-12）**：当前 key 是**免费层**——Pro 系列和 Gemini 4 额度为 0（429），2.5 系列不再对新用户开放（404）；清单只放实测可用的 3.8 Flash、3.6 Flash、3.5 Flash Lite。免费层限额低、响应慢（一轮简单对话约 1 分钟），且按 Google 条款**输入内容可能被用于改进其产品**，不要用于敏感代码。实测识图正确（Read 读图、用户消息里的图片两条路径）。
- **本机命令**：`session-new … --model <id>` 指定模型；`session-model <sid> <id>` 切换模型（同手机的 `set_model`）。
- **App**：模型菜单显示名字和"可识图 / 仅文字"；模型标签显示名字；当前模型不识图时，选了图片会提示切换。

## 第五部分：协议 v2

### 5.1 外层消息（relay 可见）

| type | 方向 | 内容 |
|---|---|---|
| `auth` / `auth_ok` / `auth_fail` | 双向 ↔ relay | 不变 |
| `device_status` | relay → 端 | 不变；**只作为提示**，不作为安全判断依据 |
| `pair_request` / `pair_result` | App ↔ Mac | 见 3.3 |
| `hello` / `hello_ack` / `hello_fin` / `hello_reject` | App ↔ Mac | 见 3.4 |
| `encrypted` | 双向 | `{payload}`，见 3.5 |
| `key_init` / `key_response` | v1 App ↔ Mac | 只用于给旧 App 回升级提示（见 3.7） |

### 5.2 内层信封（加密）

```json
{ "v": 2, "type": "assistant_delta", "seq": 1042, "ts": 1765400000123, "sid": "uuid 或 null", "...": "..." }
```

- **Agent → App**：
  - 每条事件带 `seq`（全局单调递增，跨会话）和 `ts`（Agent 时钟，毫秒）。
  - 涉及时限的事件额外带剩余秒数（如 `expiresInSec`），App 不用自己的时钟计算。
- **App → Agent**：每条消息带 `cid`（UUID，用于去重）。`ack`、`resume`、`ping`、`pong` 不需要 cid，同一连接内的重放已由传输层的计数器防住。
- **`sid`**：所属会话；连接级消息为 `null`。

### 5.3 可靠送达

**原则**：
- **同一时间只有一个活跃对端**（决策 D16）。新设备握手成功后，Agent 直接丢弃旧连接的密钥。**不发 `peer_replaced` 帧**：relay 对每个用户只保留一条手机连接，新手机认证时 relay 已经用关闭码 `4000` 断开旧手机；此时用旧密钥加密的帧只会被转发给新手机，导致它计数器校验失败、断开刚建立的连接（开发时发现，见 10.4）。旧手机通过 relay 的 `4000` 关闭码得知被替换。所有 seq、outbox、ack 都针对当前这一个对端。
- **agentEpoch**：Agent 数据库首次创建时生成的 128 位随机数。数据库重置或换了一台 Mac，epoch 就会变，seq 从 1 重新开始。

**Agent → App**：
1. **持久事件**（除 `assistant_delta`、`pong`、`status` 以外的所有事件）：带 `seq`，以明文存进 SQLite 的 outbox，发送时才用当前密钥加密。
2. **临时事件**（`assistant_delta`）：也带 `seq`，不入 outbox，断线即丢；重连时未写完的块用 `assistant_block` 快照补齐（DV-3）。`status` 不带 seq，只发最新状态；重连后每个会话补发一次最新状态。
3. App 处理完后累积发送 `ack {upTo}`（每 500ms 或每 50 条一次）。Agent 收到后删除 `seq ≤ upTo` 的持久事件。
4. **重连**：握手完成后，App 发 `resume {lastSeq, epoch}`。
   - 如果 epoch 和 Agent 的不一致，Agent 回 `resume_done {headSeq, epoch, reset: true}`。App 把 lastSeq 清零，清空 `answered_requests`，然后对所有会话调用 `session_open` 重新加载。
   - 如果一致，Agent 重放所有 `seq > lastSeq` 的持久事件，以及环形缓冲区里还在的增量；
   - 对于还没写完的文本块，先发一条 `assistant_block` 快照（这个块到目前为止的全部文本）；
   - 最后发 `resume_done {headSeq, epoch, reset: false}`。
   - **重放完成之前，暂缓发送新产生的实时事件**，等 `resume_done` 之后再按顺序发出。
5. App 按 `seq` 去重。`assistant_block` 按 `(turnId, blockNo)` 整块替换，重复收到没有副作用。
6. **outbox 上限**：10,000 条或 7 天。超出时丢弃最旧的事件，并发一条 `gap {fromSeq, toSeq, sids: [受影响的会话]}`。App 对这些会话调用 `session_open` 补齐。

**块编号**：SDK 的 `event.index` 只在单次 API 消息内有效，工具调用之后会从 0 重新开始。所以 Agent 自己维护一个**整轮内递增**的 `blockNo`：每遇到一次 `content_block_start`（文本块）就加 1。

**App 端持久化**：把"应用事件到 Room"和"更新 lastSeq"放在**同一个数据库事务**里完成。

**App → Agent**：
- 消息先进 App 的发件箱，在 CONNECTED 状态下发送。
- Agent 用 `cid` 去重（最近 1,000 个，持久化保存），回复 `received {cid}`。
- 消息同时把 `cid` 写入 `SDKUserMessage.uuid`，再用结果中的 `user_message_uuids` 关联到对应的轮次。

### 5.4 消息类型（内层）

**App → Agent**

| type | 字段 | 版本 | 说明 |
|---|---|---|---|
| `resume` | `lastSeq, epoch` | 2.0 | 握手后第一条消息 |
| `ack` | `upTo` | 2.0 | |
| `ping` | `t` | 2.0 | 心跳 |
| `user_message` | `cid, sid, text, attachments[]` | 2.0 | 附件：`{kind:'image', mime, data}` 或 `{kind:'file', fileId}`（2.1） |
| `cancel_message` | `cid, sid, targetCid` | 2.0 | 撤回排队中的消息 |
| `interrupt` | `cid, sid, clearQueue: bool` | 2.0 | `clearQueue=true` 时同时撤回所有排队消息 |
| `permission_response` | `cid, reqId, inputHash, decision: allow\|allow_always\|deny, suggestionIndex?, message?` | 2.0 | |
| `question_response` | `cid, reqId, answers{}, response?` | 2.0 | |
| `set_mode` | `cid, sid, mode, approvePending?` | 2.0 | `approvePending` 只在切到 bypass 时有效 |
| `set_model` | `cid, sid, model` | 2.0 | |
| `model_list` | `cid` | 2.0 | |
| `session_list` | `cid` | 2.0 | v2.0 只返回默认会话 |
| `session_create` | `cid, cwd, model, mode, sandbox, title?` | 2.0 | v2.0 只用于创建默认会话 |
| `session_open` | `cid, sid, before?: msgUuid, limit: 50` | 2.0 | 从新到旧分页 |
| `session_rename` | `cid, sid, title` | 2.1 | |
| `session_delete` | `cid, sid` | 2.1 | |
| `dir_list` | `cid, path` | 2.0 | |
| `dir_create` | `cid, path, name` | 2.1.11 | （2026-12-12）在 `path` 下新建文件夹 `name`；父目录按 App 侧操作检查，名字只能单层（不含 `/`、不是 `.`/`..`、不含控制字符、≤255 字节），新路径再按名字查拒绝列表；不递归 |
| `settings_decision` | `cid, reviewId, decisions: [{path, sha256, accept}]` | 2.0 | 见 3.10 |
| `settings_info` | `cid` | 2.0 | 查询生效的规则和拒绝列表 |
| ~~`budget_override`~~ | — | — | 随 D8 移除 |
| `update_check` | `cid` | 2.1.0 | 查询 Mac 上发布的更新（4.9） |
| `update_chunk` | `cid, sha256, offset, length` | 2.1.0 | 下载一块（≤ 512 KB） |
| `unpair` | `cid` | 2.0 | |
| `file_offer` | `cid, fileId, sid, name, size, mime, sha256` | 2.1 | 上传 |
| `file_request` | `cid, fileId, sid, path` | 2.1 | 下载（App 生成 fileId） |
| `file_chunk` | `fileId, index, data` | 2.1 | |
| `file_ack` | `fileId, received` | 2.1 | |
| `file_complete` | `fileId, ok, reason?` | 2.1 | 接收方发出 |
| `file_cancel` | `fileId, reason` | 2.1 | 双向 |

**Agent → App**

| type | 字段 | 版本 | 说明 |
|---|---|---|---|
| `resume_done` | `headSeq, epoch, reset` | 2.0 | |
| `pong` | `t` | 2.0 | |
| `received` | `cid` | 2.0 | |
| ~~`peer_replaced`~~ | — | — | **取消**，改为 relay 关闭码 `4000`（见 5.3） |
| `turn_start` | `sid, turnId, cids[]` | 2.0 | |
| `assistant_delta` | `sid, turnId, blockNo, text` | 2.0 | 临时事件 |
| `assistant_block` | `sid, turnId, blockNo, text, final` | 2.0 | |
| `tool_start` | `sid, turnId, toolUseId, name, input` | 2.0 | input 截断到 8 KB（仅用于显示卡片，审批显示完整内容） |
| `tool_result` | `sid, toolUseId, isError, summary, diff?` | 2.0 | summary 截断到 4 KB |
| `permission_request` | `reqId, sid, toolName, input, inputHash, suggestions[], expiresInSec` | 2.0 | |
| `question_request` | `reqId, sid, questions[], expiresInSec` | 2.0 | |
| `request_cancelled` | `reqId, reason` | 2.0 | `timeout \| interrupted \| already_resolved \| agent_restarted \| session_closed` |
| `turn_complete` | `sid, turnId, cids[], outcome, reason?` | 2.0 | `outcome` 见下；~~`costUsd, dayCostUsd`~~ 随 D8 移除 |
| `status` | `sid, state, mode, model, busy, turnState, queued, pendingApprovals, sandboxed` | 2.0 | `state` 为会话状态（11.4）；`turnState` 为单轮状态（11.5），（2026-12-12）单轮状态变化时也推送，App 顶栏据此显示"思考中 / 正在回复 / 正在执行工具"；`sandboxed`：当前 query 是否在沙盒里（2026-12-12） |
| `model_list_result` | `cid, models[], default` | 2.0 | （2026-12-12）有模型清单时每项另带 `vision`（是否识图）、`provider`（接口 id） |
| `session_list_result` | `cid, sessions[]` | 2.0 | |
| `session_created` | `cid, sid, session` | 2.0 | （2026-12-12）带上会话信息（同 `session_list_result` 的条目），Mac 上新建的会话手机能直接显示；Mac 本机新建时 `cid` 为 null |
| `user_echo` | `sid, cid, text, origin` | 2.1.2 | （2026-12-12）Mac 本机发出的消息（4.8），App 补一条已送达的用户消息；同一 cid 只显示一次 |
| `session_history` | `cid, sid, before, messages[], hasMore` | 2.0 | 图片只返回缩略图引用。（2026-12-12）SDK 自己插入的"用户"消息（`origin.kind` 不是 `human`，如后台任务通知 `<task-notification>`、子代理汇报）不返回文字，避免显示成用户气泡；其中的工具结果照常 |
| `session_renamed` / `session_deleted` | `cid, sid` | 2.1 | |
| `dir_list_result` | `cid, path, entries: [{name, isDir}]` | 2.0 | 拒绝列表中的条目不返回 |
| `dir_create_result` | `cid, path` | 2.1.11 | 新目录的真实路径；失败返回 `error`：`already_exists` / `path_denied` / `invalid_request` / `path_not_found` |
| `settings_review` | `reviewId, sid, files: [{path, sha256, source, allow[], ask[], deny[], hooks[], mcpServers[], plugins[], hasClaudeMd}]` | 2.0 | |
| `settings_info_result` | `cid, effectiveAllow[], denyList[], alert?` | 2.0 | `alert`：连续握手失败告警（11.2），只附带一次。（2026-12-12）`effectiveAllow` 仍然发送，App 2.1.9 起不再显示 |
| ~~`budget_updated`~~ | — | — | 随 D8 移除 |
| `update_available` | `update: {versionCode, versionName, packageName, size, sha256}` | 2.1.0 | 持久事件，`publish-apk` 后推送 |
| `update_check_result` | `cid, update \| null` | 2.1.0 | |
| `update_chunk_result` | `cid, sha256, offset, data(base64), eof` | 2.1.0 | **临时事件**（不分配 seq、不入 outbox，4.9） |
| `gap` | `fromSeq, toSeq, sids[]` | 2.0 | |
| `file_offer` | `fileId, sid, name, size, mime, sha256` | 2.1 | 响应 `file_request` |
| `file_chunk` / `file_ack` / `file_complete` / `file_cancel` | 同上 | 2.1 | |
| `error` | `code, message, sid?, cid?` | 2.0 | `code` 见下 |

**`turn_complete.outcome` 取值**：`completed`、`interrupted`、`errored`、`session_crashed`、`agent_restarted`、`rejected`、`cancelled`（~~`budget_exceeded`~~ 随 D8 移除）。其中 `rejected` 和 `cancelled` 没有对应的 `turn_start`。

**`error.code` 取值**（~~`daily_budget_exceeded`~~ 随 D8 移除）：`update_not_found`、`update_changed`（2026-12-12，4.9）、`too_many_active`、`path_denied`、`path_not_found`、`file_too_large`、`invalid_name`、`session_not_found`、`session_failed`、`settings_pending`、`invalid_request`、`internal`。

### 5.5 版本不一致

- **旧 App 连新 Agent**：见 3.7。
- **v2 App 连 v3 Agent**：握手的 `versions` 没有交集，Agent 回签名的 `hello_reject {version}`，App 提示升级。

## 第六部分：图片、文件、语音

### 6.1 图片（v2.0）

- 相册多选（每条消息最多 5 张）或拍照。长边压缩到 1568px，JPEG 质量 80，单张不超过 1.5 MB。
- 支持 JPEG、PNG、WebP。HEIC 用 `ImageDecoder`（API 28+）解码后转成 JPEG；解码失败（机型不支持）就提示改用其他格式。
- **内联发送**：放在 `user_message.attachments` 中，Agent 组装成 SDK 的 `image` 内容块。
- Agent 同时把原图保存到 `~/.mychat-files/images/<sid>/<msgUuid>-<n>.jpg`，并生成 256px 缩略图。
- **加载历史**：`getSessionMessages` 返回的是原始 base64 图片块。Agent 把它们**替换成缩略图引用**（按消息 uuid 和顺序对应到保存的文件）后再发给 App。查看原图需要文件下载功能，所以放在 v2.1。

### 6.2 文件（v2.1，双向）

- **分块协议**：
  1. 发送方发 `file_offer`；
  2. 接收方回 `file_ack {received: 已有的块数}`；
  3. 发送方发 `file_chunk`（每块 256 KiB）；
  4. 接收方每收到 8 块回一次 ack；
  5. 收齐后接收方校验 sha256，回 `file_complete {ok}`。
- **断点续传**：重连后发送方用同一个 fileId 重新发 `file_offer`，接收方回复已有的块数，从那里继续。
  - 如果接收方已经完成（DONE），直接回 `file_complete {ok: true}`。
  - 未完成的传输保留 24 小时。
- **上传**：保存到 `~/.mychat-files/uploads/<sid>/<清洗后的文件名>`。创建文件时用 `O_CREAT | O_EXCL | O_NOFOLLOW`；重名时自动加序号，然后重试 `O_EXCL`。用户消息里附上文件路径。单文件上限 50 MB。
- **下载**：App 发 `file_request {path}`，Agent 用 PathGuard 校验（见 3.8）后发起 `file_offer`。单文件上限 50 MB。下载后用系统应用打开；HTML 文件用 App 内的 WebView 打开，**禁用 JavaScript，也禁止访问文件和 content**。
- **文件名清洗**（清洗后照常保存，不拒绝）：
  - 先做 NFC 规范化；
  - 去掉路径分隔符、控制字符、双向控制字符、零宽字符和开头的点；
  - 长度截断到 200 字节；
  - 清洗后为空时，用 `file-<fileId 前 8 位>` 代替。

### 6.3 语音输入（v2.2）

- 按住麦克风说话，使用 `SpeechRecognizer`（zh-CN），识别中的部分结果实时显示在输入框里。松开后**不自动发送**，上滑取消。单次最长 60 秒；松开后 3 秒内没有最终结果就按出错处理，保留已识别的文字。
- **manifest 必须声明**（targetSdk ≥ 30 的要求，否则 `isRecognitionAvailable()` 总是返回 false）：
  ```xml
  <queries><intent><action android:name="android.speech.RecognitionService"/></intent></queries>
  ```
- **国内手机风险**：可能没有识别服务。不可用时隐藏麦克风按钮，提示使用输入法的语音输入。v2.2 开发前先在你的手机上验证（V3）。
- **朗读回复（可选，默认关闭）**：用 `TextToSpeech`，跳过代码块和工具卡片。

## 第七部分：App 端改动

### 7.1 数据库（Room v1 → v2）

- **新增表**：
  - `sessions`
  - `sync_state`：lastSeq、epoch
  - `outbox`：待发送的消息
  - `answered_requests`：reqId、inputHash、答案
  - `pairing`：Mac 公钥、指纹
- **`messages` 表新增字段**：`sessionId`、`turnId`、`cid`、`sendState`、`blocksJson`。
- **迁移旧数据**：v1 的消息归入一个名为"v1 历史"的只读会话。

### 7.2 安全相关

- `allowBackup=false`，并配置 `dataExtractionRules`。
- relay 密码用 Keystore 生成的 AES 密钥加密保存。
- 身份密钥：Keystore P-256，用途为签名，不可导出。
- 首次启动进入扫码配对页，配对完成前不能进入聊天。
- **设置页**：Mac 指纹、解除配对、~~生效的规则~~（2026-12-12，2.1.9 不再显示：只能看不能改、格式难懂；规则照常保存和生效，在 Mac 上用 `rules` / `rules-remove` 查看和删除）、拒绝列表（只读）、外观（2026-12-12，2.1.4）、字体大小（2026-12-12，2.1.9）、App 更新（2026-12-12；~~当日费用和上限~~ 随 D8 移除）。

### 7.3 界面

| 页面/组件 | 版本 | 内容 |
|---|---|---|
| 配对页 | 2.0 | 扫码；显示 App 指纹，供你在 Mac 终端上核对 |
| 目录选择 | 2.0 | 用 `dir_list` 实现的简单列表，选择 `~/` 时二次确认。（2026-12-12，2.1.11）右上角"新建文件夹"：在当前浏览的目录下新建，建好后自动进入；同名、受保护位置有提示 |
| 聊天页 | 2.0 | 逐字输出；状态（排队中/思考中/正在回复/执行工具/等待你确认/已停止/出错）；当前模式和模型（可切换；全部放行显示"全部放行 · 沙盒"）。（2026-12-12，2.1.7）权限模式移到顶栏副标题（"● 就绪 · 全部放行 · 沙盒 ▾"，点开切换），~~原先在输入框底部和模型标签同一行~~，模型名一长会把发送按钮挤出屏幕；模型标签空间不够时文字省略；消息气泡显示发送状态。（2026-12-12）流式输出：列表更新合并为最多约 15 次/秒；停在底部时瞬时跟随、用户上翻时不拉回，新消息才用滚动动画（原先每个增量都启动动画、互相打断，表现为闪烁和跳动）；Markdown 内容没变时不重新排版。（2026-12-12，2.1.8）**只在停在底部时跟随**：往上翻看时，新回复、新卡片、加载更早的消息都不再把画面拉到底（~~新消息出现时无条件滚到底~~）；右下角出现"↓"按钮，期间有新内容时显示"↓ 新消息"，点了回到底部并恢复跟随；自己发出消息时仍跳到底部。（2026-12-12，2.1.5）跟随时滚到最后一项的**底部**（~~`scrollToItem(最后一项)`~~ 只对齐顶部，回复比屏幕高时停在中间）；Markdown 按顶层块分开渲染，流式时只重新解析最后一块，解析在后台线程（原先每次更新整篇重新解析，越长越卡） |
| 审批弹窗 | 2.0 | 完整 input，不可见字符高亮，Claude 的说明标注"未验证"；按钮：允许 / 总是允许 / 拒绝（可附说明） |
| 提问卡片 | 2.0 | 单选或多选 +"其他"自由输入 |
| 设置确认页 | 2.0 | 展示 `settings_review`，逐个文件确认或拒绝；hooks 命令完整显示 |
| 切换"全部放行"确认框 | 2.0 | 列出将被自动批准的挂起操作，需要解锁 |
| 通知 | 2.0 | 审批和提问可以在通知栏直接操作（见 3.11） |
| 会话列表 | 2.1 | 标题、目录、最后活跃时间；新建会话；（2026-12-12）长按 → 删除（二次确认）；顶部显示更新卡片 |
| 应用内更新卡片 | 2.1.0 | 可以更新 / 下载中（进度、暂停）/ 校验中 / 安装 / 失败重试；会话列表顶部与设置页（4.9） |
| 字体大小 | 2.1.9 | （2026-12-12）设置页可选小 / 标准 / 大 / 特大（0.8 / 1.0 / 1.5 / 2.25 倍；~~2.1.9 为 0.8 / 1.0 / 1.25 / 1.5~~，2.1.10 加大），带预览；只缩放聊天正文（助手回复含代码块和表格、自己的气泡），界面文字不变；存本机、立即生效 |
| 模型菜单 | 2.1.6 | （2026-12-12，D21）显示模型名字和"可识图 / 仅文字"；模型标签显示名字（原先显示 id）；当前模型不识图时选了图片，输入框上方提示切换模型 |
| 外观 | 2.1.4 | （2026-12-12）设置页可选跟随系统（默认）/ 浅色 / 深色，存本机、立即生效；状态栏和导航栏图标颜色跟随 App 的深浅 |
| 视觉风格 | 2.1.0 | （2026-12-12）参照 iOS：系统色（浅色 `#007AFF`、深色 `#0A84FF`）、0.5dp 分隔线、分组列表、居中标题栏、用户气泡蓝底白字；Markdown 用 Markwon 渲染（行内代码只用等宽字体和颜色，不加背景）；表格用 Compose 原生绘制：列宽按内容（上限 220dp）、同行等高、宽表可左右滑动（2.1.5；~~Markwon 表格插件~~ 在自定义行高下单元格文字重叠） |
| 工具卡片、diff、代码高亮 | 2.2 | |
| 语音、TTS | 2.2 | |

## 第八部分：分批计划

### v2.0 — 地基 + 安全

**范围**：
- **安全**：配对、SIGMA-I 握手、传输计数器、PathGuard、SettingsTrust、API key 保护、本地数据权限、解除配对和控制套接字
- **relay**：转发白名单
- **Agent**：迁移到 SDK；会话核心（单会话 + 目录选择 + 崩溃恢复 + 持久化队列）；协议 v2（seq/ack/resume/epoch、发件箱）
- **交互**：逐字输出、审批、提问、中断、撤回、模式和模型切换（含自动批准挂起审批）、内联图片
- **其他**：~~CostGuard~~（已移除）、Room v2 迁移、给 v1 App 回升级提示

**验收**：9.3 和 11.11 中所有标记为 2.0 的用例通过。

### v2.1 — 多会话、文件

**范围**：会话列表、重命名和删除、并发和空闲回收、文件双向分块传输与断点续传、查看图片原图。

**验收**：所有标记为 2.1 的用例通过。

### v2.2 — 体验

**范围**：工具卡片、diff、代码高亮、语音输入、可选 TTS、在 App 内打开生成的文件、可选的 Room 加密、界面打磨。

**验收**：所有标记为 2.2 的用例通过。

### 计划外已交付（2026-12-12）

第三方接口（D1）、移除费用控制（D8）、苹果风格界面、会话删除、应用内更新与 R8（D19）、"全部放行"由 Agent 实现（4.3）、浏览器 MCP（D18）、Mac 本机指挥会话（D20）、"全部放行"强制沙盒（D13）。版本：App 2.1.0 → 2.1.3。

## 第九部分：测试

### 9.1 测试原则：零费用

- **假 SDK**（`agent/test/fake-sdk.js`）：实现与 0.3.331 相同的接口，包括 `query()`、`interrupt`、`setPermissionMode`、`setModel`、`supportedModels`、`initializationResult`、`accountInfo`、`close`、`listSessions`、`getSessionMessages`、`renameSession`。剧本必须如实模拟以下真实语义：
  - `system/init` 只在每轮开始时发出；
  - `event.index` 在每次 API 消息内从 0 开始；
  - interrupt 之后以 `error_during_execution` 结束；
  - `canUseTool` 的 `signal` 在中断时触发；
  - `accountInfo().apiKeySource` 的值可以配置；
  - 可以注入崩溃、进程退出、全 0 结果等错误。
- **假 SDK 运行模式**：设置 `MYCHAT_FAKE_SDK=1` 后，**App ↔ SIT relay（9091）↔ Agent 的整条链路都可以在真机上联调，不调用真实 API**。剧本通过发送 `/script <名称>` 选择。
- **防护**：
  - 假 SDK 模式下，Agent 拒绝从钥匙串读取 API key；
  - 测试脚本如果检测到设置了 `ANTHROPIC_API_KEY`，直接报错退出；
  - 假 SDK 模块被加载时，如果发现真实的 SDK 也被加载了，直接抛出异常。
- **自动化测试里不包含任何真实的 API 调用。**（2026-12-12）真实 SDK 只用于探测 SDK 行为和端到端验证（D10），脚本不进仓库；用 SIT 环境的 key，生产环境不跑探测。

### 9.2 测试分层

| 层 | 工具 | 覆盖 |
|---|---|---|
| Agent 单元 / 集成 | node 脚本 + 断言计数 + 假 SDK + 假时钟 | 全部 Agent 逻辑 |
| 密码学 | 测试向量文件 `test/vectors/handshake-v2.json`（**Node 和 Kotlin 共用**） | 配对、握手、密钥派生、帧加解密 |
| Relay | 现有 `relay/test/*` + 新增白名单测试 | |
| 端到端（自动） | `relay/test/test-e2e-v2.js`：本地 relay + Agent（假 SDK）+ 模拟手机客户端 + 可以篡改帧的中间人 relay | |
| App 单元 | JUnit：ViewModel、协议、seq 去重、块合并、状态机、密码学 | |
| App 数据库 | Room 迁移测试 | |
| 真机联调 | SIT 环境 + 假 SDK 模式 | 界面、通知、语音、权限、Keystore |

### 9.3 详细测试用例

"自动"表示自动化测试，"真机"表示手动联调（假 SDK，零费用）。

#### 配对（PR）— 2.0

| 编号 | 场景 | 预期 | 方式 |
|---|---|---|---|
| PR-01 | 正常配对，在 Mac 终端输入 y | 两端显示配对成功，paired.json 新增记录且签名有效 | 自动 + 真机 |
| PR-02 | MAC 错误（格式合法） | 配对失败，失败计数 +1 | 自动 |
| PR-03 | 配对码过期（假时钟 5 分钟） | 失败，提示过期 | 自动 |
| PR-04 | 同一配对码使用两次 | 第二次失败 | 自动 |
| PR-05 | 格式非法的请求（缺字段、长度不对） | 丢弃，**不计入**失败次数 | 自动 |
| PR-06 | 中间人替换 appPub 并重新计算 MAC（不知道 K） | MAC 校验失败 | 自动 |
| PR-07 | 知道 K，但没有对应私钥（签名伪造） | 签名校验失败 | 自动 |
| PR-08 | 在 Mac 终端输入 n | 配对失败，不写入记录 | 自动 |
| PR-09 | pair_result 被篡改（macPub 不匹配二维码中的指纹） | App 拒绝，不保存 | 自动 |
| PR-10 | 配对时 relay 不在线 | App 提示连接失败，二维码在有效期内仍可重试 | 真机 |
| PR-11 | paired.json 被修改（签名不匹配） | Agent 拒绝所有连接并写日志 | 自动 |
| PR-12 | 解除配对（Mac 端，通过控制套接字） | 当前连接立即断开，挂起审批取消，outbox 清空；下次连接被拒绝 | 自动 + 真机 |
| PR-13 | 解除配对（App 端） | Agent 删除记录；App 清空 Keystore 密钥、数据库和密码 | 自动 + 真机 |
| PR-14 | rotate-identity | 所有设备下次握手失败，提示重新配对 | 自动 |

#### 握手与传输（HS）— 2.0

| 编号 | 场景 | 预期 | 方式 |
|---|---|---|---|
| HS-01 | 正常三步握手 | 两端得到相同的传输密钥（用测试向量核对） | 自动 |
| HS-02 | 中间人替换 hello 中的 eA | Mac 对 TH2 的签名在 App 端验不过，握手失败并进入退避 | 自动 |
| HS-03 | 中间人替换 hello_ack 中的 eM | App 验签失败 | 自动 |
| HS-04 | hello_fin 签名错误 | Agent 拒绝，**现有会话不受影响** | 自动 |
| HS-05 | 重放旧的 hello | 握手无法完成，现有会话不受影响 | 自动 |
| HS-06 | 篡改 versions 列表（降级） | 签名校验失败 | 自动 |
| HS-07 | 未配对设备 | Agent 回签名的 `hello_reject {unpaired}`；App 提示重新配对 | 自动 |
| HS-08 | relay 伪造未签名的 hello_reject | App 只计数并进入退避，不进入终止状态 | 自动 |
| HS-09 | 无效曲线点（不在曲线上的 eA） | 拒绝 | 自动 |
| HS-10 | Node 和 Kotlin 两端跑同一组测试向量 | 输出完全一致 | 自动 |
| HS-11 | 帧计数器跳号（丢 1 帧） | 接收方断开 | 自动 |
| HS-12 | 帧计数器重复（同一连接内重放） | 接收方断开 | 自动 |
| HS-13 | 把一个连接的帧放到另一个连接里（connId 不同） | 解密失败 | 自动 |
| HS-14 | 把 A2M 方向的帧反射回发送方 | 方向标记不匹配，解密失败 | 自动 |
| HS-15 | 第二台已配对手机握手 | 旧手机被 relay 以 `4000` 关闭；Agent 换用新连接，不向任何一方发 `peer_replaced` | 自动 |
| HS-16 | 心跳 60 秒超时 | 两端都断开 | 自动 |
| HS-17 | relay 白名单 | 6 个新类型能被转发，未知类型被丢弃 | 自动 |

#### 可靠送达（RL）— 2.0

| 编号 | 场景 | 预期 | 方式 |
|---|---|---|---|
| RL-01 | 剧本输出 500 个增量 | 按顺序显示，最终文本完全一致 | 自动 |
| RL-02 | 第 200 个增量时断开，10 秒后重连 | 补齐，文本完整、不重复 | 自动 |
| RL-03 | 断开期间产生 3,000 个增量（超出环形缓冲区） | 收到 `assistant_block` 快照，文本完整 | 自动 |
| RL-04 | `turn_complete` 刚发出就断开 | 不重复显示 | 自动 |
| RL-05 | 同一个 seq 收到两次 | 只处理一次 | 自动（App 单元） |
| RL-06 | 换密钥后重放 | 重放的事件用新密钥加密，正常解密 | 自动 |
| RL-07 | 有未确认事件时重启 Agent | 持久事件从 SQLite 恢复并重放 | 自动 |
| RL-08 | 发 100 个持久事件，App ack 到 60 | outbox 只剩 61–100 | 自动 |
| RL-09 | 写入 10,001 条未确认事件 | 收到 `gap`（带 sids），App 对相关会话调用 `session_open` 补齐 | 自动 |
| RL-10 | App 应用事件后、提交事务前被杀 | 重启后 lastSeq 没有前进，事件重放一次，界面不重复 | 自动（App 单元） |
| RL-11 | 离线时发送 3 条消息，然后联网 | 按顺序送达，"待发送"→"已送达" | 自动 + 真机 |
| RL-12 | 消息发出后没收到 received 就断线，重连后重发 | Agent 按 cid 去重 | 自动 |
| RL-13 | 断开 8 天（假时钟）后重连 | 超过 7 天的事件以 `gap` 告知，其余正常重放 | 自动 |
| RL-14 | 每 2 秒断开一次，持续 1 分钟 | 最终文本完整，不卡死 | 自动 |
| RL-15 | 一轮包含 3 次工具调用，每次之后都有文字 | `blockNo` 在整轮内递增，不冲突 | 自动 |
| RL-16 | 重放期间又产生新事件 | 新事件在 `resume_done` 之后才发出，顺序正确 | 自动 |
| RL-17 | Agent 数据库重置（epoch 变化） | `resume_done.reset=true`，App 清零 lastSeq 并重新加载 | 自动 |
| RL-18 | 重放 10,000 条事件时网络很慢 | RESUMING 计时器随进展重置，不会陷入超时循环 | 自动 |

#### 权限审批（PM）— 2.0

| 编号 | 场景 | 预期 | 方式 |
|---|---|---|---|
| PM-01 | App 点"允许" | 假 SDK 收到 allow，`updatedInput` 是 Agent 保存的原始 input | 自动 + 真机 |
| PM-02 | App 点"拒绝" | 收到 deny | 自动 + 真机 |
| PM-03 | 拒绝并附说明 | `deny.message` 包含说明 | 自动 |
| PM-04 | 总是允许 | 返回值中 suggestion 的 destination 被改写为 `session`；规则存入 SQLite；新会话的 `allowedTools` 中包含该规则 | 自动 |
| PM-05 | 手机离线时有请求，5 分钟后重连 | 重连后弹出，作答后剧本继续 | 自动 + 真机 |
| PM-06 | 30 分钟不响应 | deny，`request_cancelled {timeout}`，弹窗关闭 | 自动 |
| PM-07 | 同一 reqId 响应两次 | 第二次收到 `already_resolved` | 自动 |
| PM-08 | 超时后才响应 | `already_resolved` | 自动 |
| PM-09 | 作答后、Agent 收到之前断线 | App 自动重发答案，不重复弹窗 | 自动 |
| PM-10 | 有挂起审批时中断 | 审批取消，弹窗关闭 | 自动 |
| PM-11 | 有挂起审批时重启 Agent | `request_cancelled {agent_restarted}` | 自动 |
| PM-12 | 同时 2 个审批 | 依次显示，分别作答，结果对应正确 | 自动 |
| PM-13 | 锁屏时在通知栏点"拒绝" | 不需要解锁，拒绝生效 | 真机 |
| PM-14 | 锁屏时在通知栏点"允许"（API 31+） | 需要先解锁 | 真机 |
| PM-15 | 锁屏时在通知栏点"允许"（API 28–30） | 打开 Activity 并请求解锁，解锁成功后才提交 | 真机 |
| PM-16 | 审批显示（Bash / 长 Write / Edit） | 完整显示，可滚动 | 真机 |
| PM-17 | 响应中的 inputHash 不匹配 | Agent 拒绝该响应，请求保持挂起 | 自动 |
| PM-18 | App 传回被修改过的 input | Agent 忽略，仍然使用自己保存的原始 input | 自动 |
| PM-19 | 命令中包含 `\r`、ANSI 转义、零宽字符 | 高亮显示并出现警告 | 自动（App 单元）+ 真机 |
| PM-20 | input 超过 64 KB | 只显示"拒绝"按钮 | 自动 |
| PM-21 | 总是允许的 suggestion 是只写工具名的条目（如 `Bash`） | App 要求二次确认 | 真机 |

#### Claude 提问（QA）— 2.0

| 编号 | 场景 | 预期 | 方式 |
|---|---|---|---|
| QA-01 | 单选 | `updatedInput` 包含原样的 questions，以及 answers{题目: label} | 自动 + 真机 |
| QA-02 | 多选 | answers 值为 label 数组 | 自动 |
| QA-03 | 选"其他"并输入文字 | answers 值为输入的文字 | 自动 |
| QA-04 | 一次 3 个问题 | 都回答后才能提交 | 自动 + 真机 |
| QA-05 | 关闭卡片，直接输入一句话 | 使用 `response` 字段返回 | 自动 |
| QA-06 | 离线和超时 | 与 PM-05、PM-06 的行为一致 | 自动 |
| QA-07 | 切到"全部放行"时有挂起的提问 | 提问**不会**被自动批准，仍然挂起 | 自动 |

#### 中断、排队与撤回（IN）— 2.0

| 编号 | 场景 | 预期 | 方式 |
|---|---|---|---|
| IN-01 | 回复中点"停止" | `interrupt()`；`outcome = interrupted` | 自动 + 真机 |
| IN-02 | 中断后马上发新消息 | 在同一会话中继续 | 自动 |
| IN-03 | 空闲时中断 | 无副作用 | 自动 |
| IN-04 | 回复中再发一条消息 | "排队中"，本轮结束后才送入 SDK | 自动 + 真机 |
| IN-05 | "中断并发送" | 先中断，再发送 | 自动 |
| IN-06 | 工具执行中中断 | 卡片显示"已中断" | 自动 |
| IN-07 | 撤回排队中的消息 | 收到 `turn_complete {cancelled}`，不送入 SDK，气泡进入终态 | 自动 |
| IN-08 | `interrupt {clearQueue: true}` | 本轮中断，所有排队消息都 cancelled | 自动 |
| IN-09 | 刚送入 SDK、还没有任何输出就中断 | `outcome = interrupted` | 自动 |

#### 模式与模型（MD）— 2.0

| 编号 | 场景 | 预期 | 方式 |
|---|---|---|---|
| MD-01 | 依次切换四种模式 | `setPermissionMode` 调用和参数都正确 | 自动 |
| MD-02 | 切到"全部放行"（没有挂起审批） | 二次确认 + 解锁；顶部出现红色提示 | 真机 |
| MD-03 | 执行中切换模式 | 立即生效，当前回复不中断 | 自动 |
| MD-04 | 切换模型 | `setModel`；状态栏更新 | 自动 + 真机 |
| MD-05 | 模型列表 | `model_list_result` 来自 `supportedModels()`，默认是 `claude-opus-5-5` | 自动 |
| MD-06 | 假 SDK 推送 status 消息，模式变为 default | App 同步显示 | 自动 |
| MD-07 | 有 2 个挂起审批时切到"全部放行" | 确认框列出 2 个操作；确认后两个都被批准（使用原始 input），然后切换模式 | 自动 + 真机 |
| MD-08 | 新建会话时没有指定模式 | 传给假 SDK 的 `permissionMode` 是显式的 `'default'` | 自动 |
| MD-09 | plan 模式 | 传给假 SDK 的 `settings.useAutoModeDuringPlan` 是 false | 自动 |
| MD-10 | 会话处于 CLOSED 时切换模式或模型 | 写入索引，下次启动时生效 | 自动 |

#### 图片（IM）

| 编号 | 场景 | 预期 | 版本 | 方式 |
|---|---|---|---|---|
| IM-01 | 一张图 + 文字 | 用户消息包含 text 块和 image 块，media_type 正确 | 2.0 | 自动 |
| IM-02 | 5 张图 | 5 个 image 块，顺序正确 | 2.0 | 自动 |
| IM-03 | 选第 6 张 | 不允许，并提示 | 2.0 | 真机 |
| IM-04 | 4000×3000、8 MB 的图 | 长边 1568px，大小不超过 1.5 MB | 2.0 | 自动（App 单元） |
| IM-05 | HEIC | 转成 JPEG；解码失败时提示 | 2.0 | 真机 |
| IM-06 | 拍照 | 与 IM-01 一致 | 2.0 | 真机 |
| IM-07 | 历史消息中的图片 | 显示缩略图（base64 已被替换为引用） | 2.0 | 自动 + 真机 |
| IM-08 | 离线时发图 | 进入发件箱，联网后送达 | 2.0 | 自动 |
| IM-09 | 点击缩略图查看原图 | 下载原图并显示 | 2.1 | 真机 |

#### 路径保护（SEC）— 2.0

| 编号 | 场景 | 预期 | 方式 |
|---|---|---|---|
| SEC-01 | `dir_list ~/.ssh` | `path_denied` | 自动 |
| DIR-01 | （2026-12-12）`dir_create`：主目录下可建；在拒绝目录里、拒绝名（`~/.ssh`、自定义拒绝项）、非法名、已存在、主目录外都被拒 | 对应错误码 | 自动 |
| SEC-02 | `~/Projects/../.ssh` | 规范化后被拒绝 | 自动 |
| SEC-03 | 指向 `~/.ssh` 的软链接 | 被拒绝 | 自动 |
| SEC-04 | `/etc` | 被拒绝 | 自动 |
| SEC-05 | `~/.SSH`（大小写不同） | inode 比较后被拒绝 | 自动 |
| SEC-06 | NFD 形式的路径 | 被拒绝 | 自动 |
| SEC-07 | `/Users/alex2/...`（前缀相似） | 带分隔符的前缀判断后被拒绝 | 自动 |
| SEC-08 | 检查后、打开前把文件替换成软链接 | `O_NOFOLLOW` 或 inode 比对后被拒绝 | 自动 |
| SEC-09 | 指向敏感文件的硬链接 | `nlink > 1`，被拒绝 | 自动 |
| SEC-10 | 传给假 SDK 的 `disallowedTools` | 每个拒绝路径都有 Read 和 Edit 两条规则 | 自动 |
| SEC-11 | 新建会话时选择 `~/` 作为 cwd | 二次确认，顶部常驻提示 | 真机 |
| SEC-12 | 用假 key 启动后检查日志 | 只出现末 4 位 | 自动 |
| SEC-13 | 同时设置了 `MYCHAT_FAKE_SDK=1` 和 `ANTHROPIC_API_KEY` | 测试报错退出 | 自动 |
| SEC-14 | 自定义拒绝列表 | `dir_list` 和 `disallowedTools` 都生效 | 自动 |
| SEC-15 | 传给假 SDK 的 `env` | 包含 `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=1`、`CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`，并保留其余环境变量 | 自动 |
| SEC-16 | 假 SDK 的 `accountInfo().apiKeySource` 不是 API key | 拒绝启动会话，并写日志 | 自动 |
| SEC-17 | Agent 启动后检查权限 | `~/.mychat*` 目录 0700、文件 0600 | 自动 |
| SEC-18 | 用包含 `../` 的 sid 或 fileId 请求 | `invalid_request` | 自动 |
| SEC-19 | 会话开启沙盒 | 传给假 SDK 的 `sandbox` 为完整配置（`failIfUnavailable`、`allowUnsandboxedCommands: false`、`denyRead`/`denyWrite`） | 自动 |
| SEC-22 | 全部放行的会话（2026-12-12） | 强制开沙盒，`denyRead`/`denyWrite` 等于拒绝列表；其他模式不开 | 自动 |
| SEC-23 | 执行中切到全部放行（2026-12-12） | 本轮 Bash 仍推送审批；本轮结束后重启会话并开沙盒；空闲时切回其他模式立即重启、不再带沙盒 | 自动 |
| SEC-24 | 沙盒会话的代理（2026-12-12） | 读取系统代理补上 `http(s)_proxy`；非沙盒会话不加；已有代理变量不覆盖 | 自动 |
| SEC-25 | 沙盒实效（2026-12-12） | 真实 SDK + SIT Agent、cwd 为 `~/`：脚本读私钥 / 大小写变体 / 符号链接 / python 读取都被拒，写 `~/.mychat` 被拒；Google、东方财富可访问 | 真实 SDK |
| SEC-20 | App 备份 | `adb backup` 和云备份都不包含数据库 | 真机 |
| SEC-21 | v1 握手路径 | 只回复升级提示，发送 v1 `chat_message` 不会触发任何 SDK 调用 | 自动 |

#### 设置文件确认（ST）— 2.0

| 编号 | 场景 | 预期 | 方式 |
|---|---|---|---|
| ST-01 | 项目首次带有 `.claude/settings.json` | 推送 `settings_review`；会话停在等待确认设置，不启动 | 自动 |
| ST-02 | 确认 | `settingSources` 中包含该来源；哈希存入 SQLite | 自动 |
| ST-03 | 拒绝 | `settingSources` 中不包含该来源 | 自动 |
| ST-04 | 已确认、内容没变 | 不再询问 | 自动 |
| ST-05 | 会话空闲时修改文件 | 下一轮开始前检测到变化，重新确认 | 自动 |
| ST-06 | 执行中修改文件 | 中断当前一轮，重新确认 | 自动 |
| ST-07 | cwd 为 `~/` | user 和 project 来源去重，只确认一次 | 自动 |
| ST-08 | 设置文件中包含 hooks | 确认页完整显示 hook 命令 | 真机 |
| ST-09 | 没有任何设置文件 | 不询问，直接启动 | 自动 |

#### ~~费用控制（CO）— 2.0~~（随 D8 移除，用例已删除）

#### 会话（SS）

| 编号 | 场景 | 预期 | 版本 | 方式 |
|---|---|---|---|---|
| SS-01 | 首次配对后选择目录，创建默认会话 | 假 SDK 收到的 `cwd`、`model`、`permissionMode` 正确 | 2.0 | 自动 + 真机 |
| SS-02 | 启动 | 等 `initializationResult()` 完成后才进入 IDLE | 2.0 | 自动 |
| SS-03 | 会话崩溃（RUNNING 时） | `session_crashed`；下次发消息时自动 resume | 2.0 | 自动 |
| SS-04 | 连续崩溃 3 次 | 进入 FAILED，提示新建会话 | 2.0 | 自动 |
| SS-05 | 有排队消息时重启 Agent | 消息从 SQLite 恢复，重新送入 | 2.0 | 自动 |
| SS-06 | 在两个会话之间切换并分别发消息 | 不串话 | 2.1 | 自动 |
| SS-07 | 3 个会话同时执行 | 事件按 sid 正确分发 | 2.1 | 自动 |
| SS-08 | （设 `maxActive`）达到上限、有 IDLE 时再打开一个 | IDLE 的那个被关闭 | 2.1 | 自动 |
| SS-08b | （2026-12-12）默认配置下 5 个会话同时执行 | 都正常运行，没有 `too_many_active` | 2.1.11 | 自动 |
| SS-09 | （设 `maxActive`）都在执行时再打开一个 | 该消息 rejected，`too_many_active` | 2.1 | 自动 |
| SS-10 | IDLE 的会话正在传输文件 | 不会被回收，跳过它 | 2.1 | 自动 |
| SS-11 | 空闲 30 分钟后再发消息 | 用 resume 重新打开，上下文还在 | 2.1 | 自动 |
| SS-12 | 打开有 500 条消息的会话 | 先加载最近 50 条，向上滚动继续加载 | 2.0 | 自动 + 真机 |
| SS-13 | 重命名 | `renameSession` 被调用 | 2.1 | 自动 |
| SS-14 | 删除（各种状态下） | 行为符合 11.4 | 2.1 | 自动 |
| SS-15 | 目录浏览 | 拒绝列表中的目录不显示 | 2.0 | 自动 + 真机 |
| HI-01 | （2026-12-12）历史里有 SDK 插入的后台任务通知 | 不显示成用户气泡；用户自己的消息、工具结果照常 | Agent | 自动 |
| SS-16 | Mac 本机指挥（2026-12-12） | `session-new` 推送带会话信息的 `session_created`；`say` 先推 `user_echo` 再正常执行；`session-status` 反映忙闲；手机实时显示 | 2.1.2 | 自动 + 真机 |
| SS-17 | MCP 配置（2026-12-12） | `mcp.json` 传给 SDK；改了下次启动生效；缺失或内容有误不影响启动 | 2.1.2 | 自动 |
| SS-18 | 全部放行（2026-12-12） | SDK 以 `default` 启动；权限请求自动批准、不推送；提问仍推送；受保护路径仍由 `disallowedTools` 拒绝 | 2.1.0 | 自动 + 真实 SDK |
| SS-19 | 复合命令的"总是允许"（2026-12-12） | 多条建议合并为一条，规则去重 | 2.1.0 | 自动 |
| SS-20 | 单轮状态推送（2026-12-12） | SUBMITTED → TOOL_RUNNING → STREAMING 都推送 `status` | 2.1.0 | 自动 |

#### 文件传输（FT）— 2.1

| 编号 | 场景 | 预期 | 方式 |
|---|---|---|---|
| FT-01 | 上传 100 KB 的 PDF | 存到 `~/.mychat-files/uploads/<sid>/`，sha256 一致，消息附带路径 | 自动 + 真机 |
| FT-02 | 上传 30 MB 的文件 | 完成，sha256 一致 | 自动 |
| FT-03 | FT-02 进行到一半时断网再重连 | 续传完成 | 自动 |
| FT-04 | 在 App 选择 60 MB 的文件 | 发送前就提示超出上限 | 真机 |
| FT-05 | 绕过 App 发送超出上限的 offer | 接收方拒绝（`file_too_large`） | 自动 |
| FT-06 | 篡改一个分块 | sha256 不一致，`file_complete {ok:false}`，临时文件被删除 | 自动 |
| FT-07 | 发送方取消 | 两端都清理临时文件 | 自动 |
| FT-08 | 接收方取消 | 发送方收到 `file_cancel` 后停止 | 自动 |
| FT-09 | 同名文件上传两次 | 第二个自动加序号 | 自动 |
| FT-10 | 文件名为 `../../.zshrc` | 清洗后存在上传目录内 | 自动 |
| FT-11 | 在上传目录中预先放一个同名软链接 | `O_EXCL` 和 `O_NOFOLLOW` 生效，不会写到软链接指向的位置 | 自动 |
| FT-12 | 下载一个普通文件 | 完成，sha256 一致，能用系统应用打开 | 自动 + 真机 |
| FT-13 | 下载 `~/.ssh/id_rsa` | `path_denied` | 自动 |
| FT-14 | 下载 HTML 文件 | 在 WebView 中打开，JavaScript 被禁用 | 真机 |
| FT-15 | 放置 24 小时（假时钟） | 临时文件被清理 | 自动 |
| FT-16 | 同时上传 2 个文件 | 都完成 | 自动 |
| FT-17 | `file_complete` 发出前断线 | 重连后重新 offer，接收方直接回 `file_complete {ok}` | 自动 |
| FT-18 | 删除会话时有正在进行的传输 | 传输被取消 | 自动 |

#### 后台与通知（NT）

| 编号 | 场景 | 预期 | 版本 | 方式 |
|---|---|---|---|---|
| NT-01 | 后台时回复完成 | 弹出通知，点击进入会话 | 2.0 | 真机 |
| NT-02 | 后台时收到审批 | 弹出可操作的通知 | 2.0 | 真机 |
| NT-03 | 后台放 30 分钟 | 连接保持 | 2.0 | 真机 |
| NT-04 | 两个会话分别完成 | 两条通知，各自进入对应会话 | 2.1 | 真机 |

#### 应用内更新（UP）— 2.1.0（2026-12-12）

| 编号 | 场景 | 预期 | 方式 |
|---|---|---|---|
| UP-01 | `publish-apk` | 读出包名和版本；拒绝回退；manifest 0600；推送 `update_available` | 自动 |
| UP-02 | `update_check` / `update_chunk` | 返回发布信息；分块是临时事件、不入 outbox；越界和 sha 不符报错 | 自动 |
| UP-03 | App 过滤 | 不同包名、不更高的版本被忽略 | 自动 |
| UP-04 | 多块下载、乱序到达 | 按序写入，sha 校验通过 → 可以安装 | 自动 |
| UP-05 | 临时失败 / 数据损坏 / 中途退出 | 重试成功；损坏时校验失败；从已下载的块续传 | 自动 |
| UP-06 | 下载中发布了新版本 | `update_changed` 终止；新发布丢弃旧下载 | 自动 |
| UP-07 | 端到端 | 模拟器与真机：下载、授权"安装未知应用"、升级，数据与配对保留 | 真机 |

#### 界面与体验（UI）— 2.2

| 编号 | 场景 | 预期 | 方式 |
|---|---|---|---|
| UI-01 | 剧本包含 Read、Bash、Edit、Write | 每个工具一张卡片，默认折叠，可展开 | 真机 |
| UI-02 | 展开 Edit 卡片 | diff 用颜色区分增删 | 真机 |
| UI-03 | 回复中有 Kotlin、JS、Python 代码 | 语法高亮正确，复制按钮可用 | 真机 |
| UI-04 | 30 次工具调用 + 5,000 字回复 | 滚动流畅 | 真机 |
| UI-05 | 状态依次变化 | 状态文字随之更新 | 真机 |
| UI-06 | 点击卡片中的文件路径 | 下载后打开 | 真机 |
| UI-07 | 深色模式 | 配色正确 | 真机 |
| UI-12 | 字体大小（2026-12-12） | 选"特大"：预览和聊天正文立即变大，界面文字不变；重启 App 后保持 | 模拟器 / 真机 |
| UI-11 | 翻看历史时不被拉走（2026-12-12） | 往上翻时来了新回复：画面不动，右下角显示"↓ 新消息"；点它回到底部；自己发消息时跳到底部 | 模拟器 / 真机 |
| UI-10 | 输入框布局（2026-12-12） | 模型名较长（如 Gemini 3.8 Flash）时发送按钮完整显示；顶栏点权限模式可切换；当前模型不识图时选图有提示 | 模拟器 / 真机 |
| UI-09 | 长回复渲染（2026-12-12） | 流式输出约 3000 字、含表格和代码块：停在底部时一直跟到最后一行；表格不重叠、宽表可左右滑；代码块内的空行不拆开 | 模拟器 / 真机 |
| UI-08 | 外观设置（2026-12-12） | 系统为浅色时选"深色"：立即切换、状态栏图标变浅；重启 App 后保持；选回"跟随系统"后随系统切换 | 模拟器 / 真机 |

#### 语音（VO）— 2.2

| 编号 | 场景 | 预期 | 方式 |
|---|---|---|---|
| VO-01 | 在你的手机上调用 `isRecognitionAvailable()`（manifest 已声明 queries） | 记录结果 | 真机 |
| VO-02 | 按住说话 | 部分结果实时出现，松开后不自动发送 | 真机 |
| VO-03 | 上滑取消 | 输入框恢复到说话前的内容 | 真机 |
| VO-04 | 没有识别服务的设备 | 隐藏麦克风，显示输入法语音提示 | 真机 |
| VO-05 | 第一次使用时拒绝麦克风权限 | 显示说明，可以跳转到系统设置 | 真机 |
| VO-06 | 打开 TTS 后收到带代码块的回复 | 只朗读文字 | 真机 |

#### 版本兼容（VC）— 2.0

| 编号 | 场景 | 预期 | 方式 |
|---|---|---|---|
| VC-01 | 模拟 v1 客户端 | 收到 v1 格式的升级提示，然后断开 | 自动 |
| VC-02 | Agent 只支持 v3 | 签名的 `hello_reject {version}`，App 提示升级 | 自动 |
| VC-03 | 用含 v1 数据的数据库升级 Room | v1 消息都在"v1 历史"会话中 | 自动 |
| VC-04 | 运行现有 `relay/test/*` | 全部通过 | 自动 |

## 第十部分：评审记录

### 10.1 第 2 版自审（已修正）

F1 握手没有身份认证、F2 主目录下的敏感文件暴露、F3 API key 被继承、F4 本机放行规则绕过审批、F5 增量写放大、F6 lastSeq 不在同一事务里、F7 App → Agent 方向不可靠、F8 审批幂等、F9 锁屏审批、F10 会话并发和崩溃、F11 上传污染 git 仓库、F12 旧 App 没有提示、F13 历史图片数据量过大、F14 执行中的一轮超出预算、F15 测试会产生费用。

**其中 F3、F4、F11 的修正方案在第 3 版中被推翻并重做**：F3 改用官方的清洗开关，F4 改为首次确认，F11 改用独立的 `~/.mychat-files`。

### 10.2 第 3 版：三路独立审核（主要发现与处理）

| 来源 | 发现 | 严重程度 | 处理 |
|---|---|---|---|
| 安全 | 配对码可以被 relay 离线暴力破解，把攻击者设备配对成手机 | 严重 | 3.3：256 位 K、App 签名、Mac 终端人工确认、只按合法格式计数 |
| 安全 + 可行性 | 只加载 project 来源：cwd 为 `~/` 时就是用户设置；克隆的仓库可以带 hooks | 严重 | 3.10 首次确认（决策 D12） |
| 可行性 | `total_cost_usd` 是累计值，按原设计会重复计费 | 严重 | 4.6 按差值计算 + `maxBudgetUsd` |
| 安全 | 握手规范不完整（签不了对方 nonce、没有密钥确认、重放能挤掉连接） | 高 | 3.4 SIGMA-I 三步握手 |
| 安全 | 随机 IV、两个方向共用密钥、同一连接内能重放 | 高 | 3.5 方向计数器 nonce + 双向密钥 |
| 安全 | 旧的"允许"可能套到新命令上；App 可以篡改 input | 高 | 3.11 inputHash、agentEpoch、只用 Agent 保存的 input |
| 安全 | 审批显示的内容可能和实际执行的不一致 | 高 | 3.11 显示完整内容、高亮不可见字符 |
| 安全 | PathGuard 可以通过前缀、大小写、TOCTOU、硬链接绕过；Bash 能改写 paired.json | 高 | 3.8 inode 比较、O_NOFOLLOW、nlink；3.3 paired.json 签名 |
| 可行性 | "总是允许"写入 localSettings 后下次不生效 | 高 | 4.2 改写为 session + Agent 自己保存 |
| 可行性 | 拒绝规则对 Bash 只是尽力拦截 | 高 | 3.8 写明；沙盒可选（D13）；3.14 残余风险 |
| 可行性 | 有官方开关可以清洗子进程环境变量 | 高 | 3.9，V1 关闭 |
| 可行性 | `event.index` 在每次 API 消息内会重置 | 高 | 5.3 改用整轮内递增的 blockNo |
| 可行性 | Android：需要 queries 声明；setAuthenticationRequired 要 API 31；Ed25519 不可用 | 高 | 6.3、3.11、3.2（D17） |
| 一致性 | relay 实际只转发 3 种类型，与"relay 不改"矛盾 | 中 | 决策 D11，加白名单 |
| 一致性 | 约 20 种消息没有定义；status、subtype、error.code 不统一 | 中 | 5.4 全部重写 |
| 一致性 | v2.0 和 v2.1 划分冲突（会话核心、崩溃、目录选择、sid 来源） | 中 | 4.5、第八部分重新划分 |
| 一致性 | 两部手机同时连接时 ack 互相干扰；换 Mac 或重置数据库后 seq 回退 | 中 | D16、agentEpoch |
| 一致性 | 状态机缺少转换、有重复转换、STARTING 的条件永远不会触发 | 中 | 第十一部分重写 |
| 一致性 | 上传目录的例外规则写不出来；原图被拒绝列表挡住 | 中 | 3.8 目录拆分 |
| 安全 | 解除配对时守护进程不知道；没有轮换和丢失恢复流程 | 中 | 3.12 控制套接字、rotate-identity |
| 安全 | 未经认证的错误消息可以让 App 永久停止重连 | 中 | 3.4 / 11.1：只有签名的拒绝才算数 |
| 安全 | `~/.mychat` 权限 755；App 允许备份；relay 密码明文保存 | 中 | 3.13 |
| 安全 | sid、fileId 可以注入路径；重名处理存在竞态 | 中 | 3.8、6.2 |
| 一致性 | RL-13 自相矛盾、SS-06 场景构造不出来、交叉引用错误 | 低 | 已修正 |
| 安全 | 拒绝列表不全；WebView 应禁用 JavaScript；私钥不能放在命令行参数里 | 低 | 3.8、6.2、3.3 |

### 10.3 待开发时验证的事项

| # | 事项 | 何时验证 |
|---|---|---|
| ~~V1~~ | ~~Bash 是否继承 API key~~ | 已关闭：使用官方清洗开关 |
| ~~V2~~ | ~~费用字段~~ | 已确认：`total_cost_usd` 是累计值，`maxBudgetUsd` 存在 |
| V3 | 你的手机是否有系统语音识别服务 | v2.2 开发前 |
| V4 | 3 个活跃会话的峰值内存 | v2.1（32 GB，预计没有问题） |
| V5 | `disallowedTools` 的路径规则是否区分大小写 | v2.0 初期，用假 SDK 无法验证，需要阅读 Claude Code 文档或源码说明；不调用模型 |
| ~~V6~~ | ~~`maxBudgetUsd` 是否包含 resume 前的费用~~ | 随 D8 关闭（2026-12-12） |

### 10.4 开发中发现的设计修正

| # | 发现 | 处理 |
|---|---|---|
| DV-1 | relay 每个用户只保留一条手机连接，`peer_replaced` 帧会被转发给新手机并破坏新连接 | 取消 `peer_replaced`，旧手机以 relay 关闭码 `4000` 判断被替换（5.3、11.1） |
| DV-2 | App 进入 CONNECTED 才开始心跳，重放超过 60 秒时 Agent 会误判心跳超时 | Agent 的心跳计时只在 PEER_READY 生效（3.5） |
| DV-3 | App 对 `assistant_block` 快照整块替换、对增量追加；重放时同时补发环形缓冲区里的增量和快照会重复文本 | 重放时未写完的块**只发快照**（排在该块最后一个增量的 seq 位置），不补发增量；增量环形缓冲区取消。seq 按 1,000 个一块预留写盘，避免每个增量写库（F5），重启后从预留上限继续 |
| DV-4 | epoch 变化时只回 `resume_done{reset}`，outbox 中的挂起审批等事件会丢失 | 先发 `resume_done{reset: true}`，再把 outbox 全部作为新事件发出（RL-17） |
| DV-5 | 会话管理先于 SettingsTrust 完成，中间阶段需要一个安全的默认值 | SettingsTrust 实现之前，`settingSources` 一律为 `[]`（不加载任何设置文件，hooks 和放行规则都不生效）；SettingsTrust 通过同一个钩子接入（已完成） |
| DV-6 | 加载 `project` 来源时，Claude Code 也会加载项目根目录的 `.mcp.json`（MCP 服务器会执行命令），3.10 的检查范围里没有它 | `.mcp.json` 归入 project 来源一起确认；一个来源只有在它所有存在的文件都已确认时才加载 |
| DV-7 | macOS 的 `fs.watch`（FSEvents）有误报，例如监视开始后才送达的旧事件，会无故中断正在执行的一轮 | 收到事件后先比对 SHA-256，内容没变就忽略；每轮开始前也重新比对一次（ST-05） |
| DV-8 | 协议里没有让 App 获取缩略图的消息，重装 App 后历史图片无法显示 | `session_history` 的图片块内联缩略图 base64（256px JPEG，通常几 KB 到几十 KB）；原图仍需 v2.1 的文件下载。缩略图用 macOS 自带的 `sips` 生成，不增加依赖 |
| DV-9 | 7.1 要求在 v1 的 Room 数据库上迁移；v1 表结构与 v2 差别很大，原地迁移风险高 | v2 使用独立的 `mychat-v2.db`；v1 消息一次性导入名为"v1 历史"的只读会话，v1 数据库不改动。`session_history` 带回请求中的 `before`，App 据此区分整页替换和加载更早的一页 |
| DV-10 | （2026-12-12）开启 `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB` 时，SDK 把 `bypassPermissions` 静默降级为 `default`，"全部放行"实际每条都要审批（真实 SDK 探测） | 保留 ENV_SCRUB（保护 API key），"全部放行"改由 Agent 实现（4.3） |
| DV-11 | （2026-12-12）复合命令的多条"总是允许"建议互斥显示，点一个后其余消失 | 合并为一条（4.4） |
| DV-12 | （2026-12-12）只开 `sandbox.enabled` 只限制写入，脚本仍能读出私钥、数据库、shell 历史（真实 SDK 探测）；`disallowedTools` 不会转成系统层面的读取限制 | 拒绝列表同时传给 `filesystem.denyRead`/`denyWrite`；禁止申请跳过沙盒（3.8） |
| DV-13 | （2026-12-12）浏览器装在数据目录下，Agent 启动时的权限加固（文件统一 0600）去掉了 Chromium 的执行权限 | MCP 程序装到 `~/.mychat-tools`（4.7） |
| DV-14 | （2026-12-12）APK 分块若走可靠送达，几十 MB 数据会进入 outbox 和重放 | 新增临时事件 `emitTransient`，分块丢了由 App 按块重试（4.9） |
| DV-15 | （2026-12-12）沙盒接管网络后，launchd 启动的 Agent 没有代理变量，需要代理的网站连不上 | 沙盒会话读取 macOS 系统代理补上（3.8） |

## 第十一部分：状态机

### 11.0 约定

- 每个状态机只有一个状态字段，通过 `transition(event)` 统一修改。**收到当前状态下未定义的事件时，记录警告并忽略。**
- 时间相关的转换都使用可注入的时钟。
- 每条转换都有对应的测试（11.11 加上第九部分）。

### 11.1 App 连接

```mermaid
stateDiagram-v2
    [*] --> UNPAIRED: 未配对
    [*] --> DISCONNECTED: 已配对
    UNPAIRED --> PAIRING: 扫码
    PAIRING --> DISCONNECTED: pair_result 校验通过
    PAIRING --> UNPAIRED: 失败 / 60s 超时
    DISCONNECTED --> CONNECTING: 自动或手动连接
    CONNECTING --> AUTHENTICATING: WS 已打开
    CONNECTING --> BACKOFF: 连接失败
    AUTHENTICATING --> HANDSHAKING: auth_ok
    AUTHENTICATING --> AUTH_FAILED: auth_fail
    AUTHENTICATING --> BACKOFF: 10s 超时 / WS 断开
    HANDSHAKING --> WAITING_DESKTOP: device_status 显示 Mac 离线
    WAITING_DESKTOP --> HANDSHAKING: Mac 上线 / 每 30s 主动重试
    HANDSHAKING --> RESUMING: hello_ack 验签通过并已发出 hello_fin
    HANDSHAKING --> UNPAIRED: 签名有效的 hello_reject(unpaired)
    HANDSHAKING --> VERSION_MISMATCH: 签名有效的 hello_reject(version)
    HANDSHAKING --> BACKOFF: 验签失败 / 未签名的拒绝 / 15s 超时 / WS 断开
    RESUMING --> CONNECTED: resume_done
    RESUMING --> BACKOFF: 15s 内没有任何进展 / WS 断开 / 帧错误
    CONNECTED --> BACKOFF: WS 断开 / 心跳 60s 超时 / 帧错误
    CONNECTED --> UNPAIRED: 被替换（relay 关闭码 4000）并且用户选择重新配对
    CONNECTED --> BACKOFF: 被替换（relay 关闭码 4000）
    WAITING_DESKTOP --> BACKOFF: WS 断开
    BACKOFF --> CONNECTING: 退避结束 / 网络恢复
    AUTH_FAILED --> DISCONNECTED: 用户修改账号密码
    VERSION_MISMATCH --> [*]: 提示升级，停止自动重连
    CONNECTED --> DISCONNECTED: 用户退出登录
    BACKOFF --> DISCONNECTED: 用户退出登录
    CONNECTED --> UNPAIRED: 用户解除配对
```

| 状态 | 进入时的动作 | 界面 |
|---|---|---|
| UNPAIRED | 准备 Keystore 身份密钥 | 扫码配对页 |
| PAIRING | 发送 `pair_request`，60s 计时器 | "配对中…" |
| DISCONNECTED | 停止心跳和前台服务 | "未连接" + 连接按钮 |
| CONNECTING | 打开 WS | "连接中…" |
| AUTHENTICATING | 发送 `auth`，10s 计时器 | "连接中…" |
| HANDSHAKING | 发送 `hello`，15s 计时器 | "建立加密通道…" |
| WAITING_DESKTOP | 每 30s 重新发送一次 `hello` | "Mac 离线" |
| RESUMING | 发送 `resume`；15s 计时器，**每收到一个事件就重置** | "同步中…" |
| CONNECTED | 25s 心跳；清空发件箱 | "已连接" |
| BACKOFF | 1→2→4→8→16→30 秒（上限 30 秒，±20% 抖动）；**连续 3 次验签失败**时上限提高到 5 分钟，并显示警告"Mac 身份校验多次失败，可能存在中间人攻击" | "重连中" |
| AUTH_FAILED | 停止自动重连 | 登录页 + 错误 |
| VERSION_MISMATCH | 停止自动重连 | 提示升级 |

- 只有 CONNECTED 状态下才发送业务消息，其他状态下进入发件箱。
- **未经认证的错误不会让 App 进入终止状态**（防 DoS，见 3.4）。只有经过签名的 `hello_reject` 才会进入 UNPAIRED 或 VERSION_MISMATCH。
- WS 被 relay 以关闭码 `4000` 关闭（另一台手机连上了）：进入 BACKOFF，并显示"已在另一台设备上连接"。之后的重连会把那台设备踢下线，所以连续 3 次被替换后停止自动重连，转入 DISCONNECTED 并提示。
- 非 HANDSHAKING 状态下收到的 `hello_ack` / `hello_reject` 一律忽略（可能是 relay 重放旧 hello 引出的，见 HS-05）。

### 11.2 Agent 对端连接

```mermaid
stateDiagram-v2
    [*] --> RELAY_DISCONNECTED
    RELAY_DISCONNECTED --> RELAY_CONNECTING: 启动 / 退避结束
    RELAY_CONNECTING --> RELAY_AUTHENTICATING: WS 已打开
    RELAY_CONNECTING --> RELAY_BACKOFF: 连接失败
    RELAY_AUTHENTICATING --> PEER_OFFLINE: auth_ok
    RELAY_AUTHENTICATING --> RELAY_BACKOFF: auth_fail / 10s 超时
    PEER_OFFLINE --> PEER_HANDSHAKING: 收到 hello（已配对设备）
    PEER_OFFLINE --> PEER_OFFLINE: 收到 hello（未配对设备）→ 签名的 hello_reject
    PEER_HANDSHAKING --> PEER_RESUMING: hello_fin 验签通过
    PEER_HANDSHAKING --> PEER_OFFLINE: 验签失败 / 15s 超时
    PEER_RESUMING --> PEER_READY: 收到 resume，重放完成并已发出 resume_done
    PEER_RESUMING --> PEER_OFFLINE: 15s 内没有收到 resume / 帧错误
    PEER_READY --> PEER_OFFLINE: 心跳 60s 超时 / 帧错误 / 被 unpair
    PEER_READY --> PEER_READY: 收到新的 hello → 并行握手，成功后才替换（不发 peer_replaced，见 5.3）
    PEER_OFFLINE --> RELAY_BACKOFF: relay 断开
    PEER_HANDSHAKING --> RELAY_BACKOFF: relay 断开
    PEER_RESUMING --> RELAY_BACKOFF: relay 断开
    PEER_READY --> RELAY_BACKOFF: relay 断开
    RELAY_BACKOFF --> RELAY_CONNECTING: 退避结束（1s→60s，±20% 抖动）
```

- 只有 PEER_READY 状态下才实际发送实时事件，其他状态下事件只写入 outbox 或环形缓冲区。**Claude 的执行不受连接状态影响。**
- PEER_RESUMING 状态下：重复收到 `resume` 时，以最新的一条为准，从头开始重放。
- PEER_READY 状态下收到新的 `hello` 时，新握手和旧连接**并行进行**；只有新握手的 `hello_fin` 验签通过后，才替换旧连接。
- 连续 5 次握手失败时，写一条告警日志；下次握手成功后，在 `settings_info_result` 里附带这条告警。

### 11.3 配对（Agent 端）

```mermaid
stateDiagram-v2
    [*] --> IDLE
    IDLE --> CODE_ISSUED: 运行 pair（旧码作废）
    CODE_ISSUED --> VERIFYING: 收到格式合法的 pair_request
    CODE_ISSUED --> CODE_ISSUED: 格式非法 → 丢弃，不计数
    CODE_ISSUED --> EXPIRED: 5 分钟
    VERIFYING --> AWAITING_CONFIRM: MAC 和签名都正确，终端显示设备名和指纹
    VERIFYING --> CODE_ISSUED: MAC 或签名错误（失败次数 < 3）
    VERIFYING --> LOCKED: MAC 或签名连续错误 3 次
    AWAITING_CONFIRM --> PAIRED: 用户输入 y，写入 paired.json（签名），发出 pair_result(ok)
    AWAITING_CONFIRM --> REJECTED: 用户输入 n / 2 分钟内没有输入，发出 pair_result(fail)
    PAIRED --> [*]
    REJECTED --> [*]
    EXPIRED --> [*]
    LOCKED --> [*]
```

### 11.4 会话生命周期（Agent 端）

```mermaid
stateDiagram-v2
    [*] --> CLOSED: session_create（只写索引）
    CLOSED --> SETTINGS_PENDING: 需要启动，且有未确认的设置文件
    CLOSED --> STARTING: 需要启动，设置文件都已确认或不存在
    SETTINGS_PENDING --> STARTING: settings_decision 收齐
    STARTING --> IDLE: initializationResult() 完成且 accountInfo 校验通过
    STARTING --> CRASHED: 启动失败
    STARTING --> FAILED: accountInfo 校验失败（认证来源不是 API key）
    STARTING --> CLOSED: 模型接口连不上（网关没装 / 起不来，2026-12-12，4.10）；本条消息被拒，不计崩溃
    IDLE --> RUNNING: 队列中有消息，送入 SDK
    IDLE --> RUNNING: SDK 自行输出（没有对应消息，开 cids 为空的一轮，SM-62）
    RUNNING --> IDLE: 本轮 result，且队列为空
    RUNNING --> RUNNING: 本轮 result，队列非空，送入下一条
    RUNNING --> CRASHED: query 抛错 / 进程退出
    IDLE --> CRASHED: 进程退出
    IDLE --> CLOSING: 空闲 30 分钟 / 被回收 / 设置文件变化 / 沙盒需要变化
    RUNNING --> CLOSING: 设置文件变化（先 interrupt）/ 沙盒需要变化（不中断，本轮结束后）
    CLOSING --> CLOSED: query.close() 完成
    CLOSING --> SETTINGS_PENDING: 因设置文件变化而关闭
    CRASHED --> STARTING: 有新消息，且崩溃计数 < 3（使用 resume）
    CRASHED --> FAILED: 崩溃计数达到 3
    FAILED --> [*]
```

**删除会话（`session_delete`）在各状态下的处理**：

| 当前状态 | 处理 |
|---|---|
| CLOSED / SETTINGS_PENDING / CRASHED / FAILED | 直接删除索引 |
| STARTING | 等启动完成或失败后，再按下面对应的状态处理 |
| IDLE | `close()` 完成后删除 |
| RUNNING | 先 `interrupt()`，本轮结束后 `close()`，然后删除 |
| CLOSING | 关闭完成后删除 |

删除时还要取消挂起的审批（`session_closed`）和文件传输，排队中的消息全部 cancelled。删除完成后推送 `session_deleted`。

| 状态 | 持有 query | 计入并发上限 | 可以被回收 |
|---|---|---|---|
| CLOSED / SETTINGS_PENDING / CRASHED / FAILED | 否 | 否 | — |
| STARTING / RUNNING / CLOSING | 是 | 是 | 否 |
| IDLE | 是 | 是 | 是（没有进行中的文件传输时） |

- **崩溃计数**：成功完成一轮后清零。
- **每次状态变化都推送 `status`**。
- **CLOSED 状态下的 `set_mode` / `set_model`**：写入索引，下次启动时生效。
- **沙盒需要变化**（2026-12-12）：沙盒只能在启动时决定。`set_mode` 使"是否需要沙盒"（全部放行或会话勾选）与当前 query 不一致时：IDLE 立即关闭，RUNNING 等本轮结束后关闭（`closeAfterTurn = 'sandbox_changed'`，不中断）；下一条消息用 resume 以新配置启动。过渡期间 Bash 不自动批准（4.4）。~~跨天重建~~ 随 D8 移除。

### 11.5 单轮执行（Agent 端）

挂起请求计数 `pending`：`canUseTool` 进入时 +1，返回时 −1。

```mermaid
stateDiagram-v2
    [*] --> QUEUED: user_message（新的 cid），写入持久化队列
    QUEUED --> REJECTED: too_many_active / 会话 FAILED
    QUEUED --> CANCELLED: cancel_message / interrupt(clearQueue) / 会话被删除
    QUEUED --> SUBMITTED: 会话 IDLE，送入 SDK，发出 turn_start
    SUBMITTED --> STREAMING: 文本增量
    SUBMITTED --> TOOL_RUNNING: 工具调用
    STREAMING --> TOOL_RUNNING: 工具调用
    TOOL_RUNNING --> STREAMING: 工具结果返回，继续回复
    TOOL_RUNNING --> AWAITING_USER: pending 从 0 变为 1
    STREAMING --> AWAITING_USER: pending 从 0 变为 1
    AWAITING_USER --> TOOL_RUNNING: pending 回到 0（允许）
    AWAITING_USER --> STREAMING: pending 回到 0（拒绝 / 超时）
    SUBMITTED --> INTERRUPTING: 用户中断
    STREAMING --> INTERRUPTING: 用户中断
    TOOL_RUNNING --> INTERRUPTING: 用户中断
    AWAITING_USER --> INTERRUPTING: 用户中断（取消所有挂起请求）
    INTERRUPTING --> INTERRUPTED: result(error_during_execution)
    SUBMITTED --> COMPLETED: result(success)
    STREAMING --> COMPLETED: result(success)
    TOOL_RUNNING --> COMPLETED: result(success)
    SUBMITTED --> ERRORED: result(其他错误)
    STREAMING --> ERRORED: result(其他错误)
    TOOL_RUNNING --> ERRORED: result(其他错误)
    AWAITING_USER --> ERRORED: result(其他错误)
    COMPLETED --> [*]
    INTERRUPTED --> [*]
    ERRORED --> [*]
    REJECTED --> [*]
    CANCELLED --> [*]
```

- **任何非终态遇到会话崩溃** → 终态 ERRORED，`outcome = session_crashed`；**遇到 Agent 重启** → 终态 ERRORED，`outcome = agent_restarted`（重启后启动时补发）。
- **所有终态都发 `turn_complete`**，`outcome` 与终态对应（见 5.4）。REJECTED 和 CANCELLED 没有 `turn_start`。（2026-12-12）BUDGET_EXCEEDED 随 D8 移除。

### 11.6 审批请求（Agent 端）

```mermaid
stateDiagram-v2
    [*] --> PENDING: canUseTool，推送请求
    PENDING --> ALLOWED: allow / allow_always（inputHash 匹配）
    PENDING --> PENDING: inputHash 不匹配 → 忽略该响应
    PENDING --> ALLOWED: 切换到 bypass 且 approvePending=true（只限权限请求）
    PENDING --> DENIED: deny
    PENDING --> TIMED_OUT: 30 分钟
    PENDING --> CANCELLED: 中断 / signal 触发 / 会话关闭或删除
    PENDING --> ORPHANED: Agent 重启
    ALLOWED --> [*]
    DENIED --> [*]
    TIMED_OUT --> [*]: 返回 deny，推送 request_cancelled(timeout)
    CANCELLED --> [*]: 推送 request_cancelled(interrupted / session_closed)
    ORPHANED --> [*]: 推送 request_cancelled(agent_restarted)
```

- 进入终态后，同一 reqId 的任何响应都回复 `request_cancelled {already_resolved}`。
- **App 端状态**：`SHOWN → ANSWERED_LOCAL → RESOLVED`，或者 `SHOWN → DISMISSED`（收到 `request_cancelled`）。ANSWERED_LOCAL 状态下重连时自动重发答案。如果 epoch 变化，清空所有 ANSWERED_LOCAL 记录。

### 11.7 文件传输

**发送方**

```mermaid
stateDiagram-v2
    [*] --> OFFERED: 发出 file_offer
    OFFERED --> TRANSFERRING: file_ack(received=n)
    OFFERED --> REJECTED: error（超出上限 / 路径被拒绝）
    TRANSFERRING --> TRANSFERRING: file_ack，继续发送
    TRANSFERRING --> PAUSED: 断线
    TRANSFERRING --> VERIFYING: 全部分块已发出
    VERIFYING --> DONE: file_complete(ok)
    VERIFYING --> FAILED: file_complete(fail)
    VERIFYING --> PAUSED: 断线（没有收到 file_complete）
    PAUSED --> OFFERED: 重连，用同一个 fileId 重新发 offer
    PAUSED --> EXPIRED: 24 小时
    OFFERED --> CANCELLED: 本方取消 / 收到 file_cancel
    TRANSFERRING --> CANCELLED: 本方取消 / 收到 file_cancel
    PAUSED --> CANCELLED: 本方取消
    VERIFYING --> CANCELLED: 收到 file_cancel
    DONE --> [*]
    FAILED --> [*]
    REJECTED --> [*]
    CANCELLED --> [*]
    EXPIRED --> [*]
```

**接收方**

```mermaid
stateDiagram-v2
    [*] --> RECEIVING: file_offer 校验通过，回复 file_ack(已有块数)
    [*] --> REJECTED: 超出上限 / 路径被拒绝 / sid 无效（文件名只清洗，不拒绝）
    RECEIVING --> RECEIVING: 收到分块并写入；每 8 块回一次 ack
    RECEIVING --> STALLED: 断线
    STALLED --> RECEIVING: 收到同一 fileId 的 offer，回复已有块数
    RECEIVING --> VERIFYING: 收齐全部分块
    VERIFYING --> DONE: sha256 一致，移动到最终位置，回复 file_complete(ok)
    VERIFYING --> FAILED: sha256 不一致，删除临时文件，回复 file_complete(fail)
    DONE --> DONE: 再次收到同一 fileId 的 offer → 回复 file_complete(ok)
    RECEIVING --> CANCELLED: 收到 file_cancel / 本方取消（发出 file_cancel）
    STALLED --> CANCELLED: 收到 file_cancel / 本方取消
    STALLED --> EXPIRED: 24 小时，删除临时文件
    FAILED --> [*]
    REJECTED --> [*]
    CANCELLED --> [*]
    EXPIRED --> [*]
```

DONE 状态的记录保留 24 小时，用于响应重复的 offer，之后清理。

### 11.8 App 消息发送

```mermaid
stateDiagram-v2
    [*] --> DRAFT
    DRAFT --> QUEUED_LOCAL: 发送（生成 cid，写入发件箱）
    QUEUED_LOCAL --> SENDING: 连接为 CONNECTED
    QUEUED_LOCAL --> WITHDRAWN: 用户撤回（尚未发出）
    SENDING --> DELIVERED: received(cid)
    SENDING --> QUEUED_LOCAL: 断线（不计入重试次数）
    SENDING --> QUEUED_LOCAL: 10s 内没收到 received（重试次数 +1）
    QUEUED_LOCAL --> FAILED: 重试次数超过 20
    FAILED --> QUEUED_LOCAL: 用户点"重试"（重试次数清零）
    DELIVERED --> PROCESSING: turn_start 包含该 cid
    DELIVERED --> CANCELLING: 用户撤回（发 cancel_message）
    CANCELLING --> CANCELLED: turn_complete(cancelled)
    CANCELLING --> PROCESSING: turn_start（撤回晚了一步）
    DELIVERED --> CANCELLED: turn_complete(cancelled)
    DELIVERED --> REJECTED: turn_complete(rejected) / 与该 cid 对应的 error
    PROCESSING --> DONE: turn_complete（completed / interrupted / errored / session_crashed / agent_restarted）
    DONE --> [*]
    REJECTED --> [*]
    CANCELLED --> [*]
    WITHDRAWN --> [*]
```

| 状态 | 气泡 |
|---|---|
| QUEUED_LOCAL | 时钟"待发送" |
| SENDING | 转圈 |
| DELIVERED | 单勾；如果会话正在执行，额外显示"排队中" |
| CANCELLING | 单勾 +"撤回中" |
| PROCESSING / DONE | 双勾；DONE 时如果 outcome 不是 completed，显示对应提示 |
| REJECTED / FAILED | 红色感叹号，可以查看原因或重试 |
| CANCELLED / WITHDRAWN | 灰色"已撤回" |

### 11.9 语音输入（v2.2）

```mermaid
stateDiagram-v2
    [*] --> UNAVAILABLE: 没有识别服务
    [*] --> IDLE: 有识别服务
    IDLE --> REQUESTING_PERMISSION: 按住（尚未授权）
    REQUESTING_PERMISSION --> IDLE: 拒绝（显示说明 / 引导去系统设置）
    REQUESTING_PERMISSION --> IDLE: 授权（提示"请重新按住说话"）
    IDLE --> LISTENING: 按住（已授权）
    LISTENING --> LISTENING: 部分结果，更新输入框
    LISTENING --> CANCELLING: 上滑
    LISTENING --> FINALIZING: 松开
    LISTENING --> ERROR: 识别出错 / 达到 60s 上限
    CANCELLING --> IDLE: 恢复说话前的内容
    FINALIZING --> IDLE: 最终结果填入输入框（不自动发送）
    FINALIZING --> ERROR: 3s 内没有最终结果
    ERROR --> IDLE: 提示错误，保留已识别的部分
```

授权后不会直接开始录音，因为系统弹窗会打断"按住"这个手势，需要你重新按住说话。

### 11.10 设置文件确认（SettingsTrust，每个设置文件一个）

```mermaid
stateDiagram-v2
    [*] --> UNKNOWN: 第一次发现该文件
    UNKNOWN --> REVIEW_PENDING: 推送 settings_review
    REVIEW_PENDING --> TRUSTED: 用户确认，保存 (path, sha256)
    REVIEW_PENDING --> DISTRUSTED: 用户拒绝，保存 (path, sha256)
    TRUSTED --> REVIEW_PENDING: 哈希变化
    DISTRUSTED --> REVIEW_PENDING: 哈希变化
    TRUSTED --> [*]: 文件被删除
    DISTRUSTED --> [*]: 文件被删除
```

- **TRUSTED**：该来源加入 `settingSources`。
- **DISTRUSTED**：该来源不加载，会话照常启动。之后如果文件哈希没变，不再询问；在设置页可以重新审查。
- **REVIEW_PENDING**：会话停在 SETTINGS_PENDING 状态（见 11.4）。

### 11.11 状态机测试用例（SM）

| 编号 | 状态机 | 场景 | 预期 | 版本 | 方式 |
|---|---|---|---|---|---|
| SM-01 | App 连接 | 完整走一遍正常路径 | 每一步状态和界面文字正确 | 2.0 | 自动 + 真机 |
| SM-02 | App 连接 | 每个有超时的状态分别超时 | 都进入 BACKOFF | 2.0 | 自动 |
| SM-03 | App 连接 | 退避序列 | 1、2、4、8、16、30、30 秒（±20%）；网络恢复时立即重连 | 2.0 | 自动 |
| SM-04 | App 连接 | 连续 3 次验签失败 | 退避上限提高到 5 分钟，显示警告，**仍然继续重试** | 2.0 | 自动 |
| SM-05 | App 连接 | 非 CONNECTED 状态下发消息 | 进入发件箱 | 2.0 | 自动 |
| SM-06 | App 连接 | CONNECTED 时 Mac 重启 | → BACKOFF → … → CONNECTED，消息不丢 | 2.0 | 自动 |
| SM-07 | App 连接 | Mac 离线时连接 | WAITING_DESKTOP，每 30 秒重试；Mac 上线后完成握手 | 2.0 | 自动 + 真机 |
| SM-08 | App 连接 | relay 密码错误 | AUTH_FAILED，不再自动重连；修改密码后回到 DISCONNECTED | 2.0 | 自动 |
| SM-09 | App 连接 | CONNECTED 时注入篡改的帧 | BACKOFF → 重新握手 | 2.0 | 自动 |
| SM-10 | App 连接 | 签名有效的 hello_reject(version) | VERSION_MISMATCH，停止重连 | 2.0 | 自动 |
| SM-11 | App 连接 | 签名有效的 hello_reject(unpaired) | UNPAIRED | 2.0 | 自动 |
| SM-12 | App 连接 | 在 CONNECTED 和 BACKOFF 状态下分别退出登录 | DISCONNECTED，心跳和前台服务都停止 | 2.0 | 自动 |
| SM-13 | App 连接 | PAIRING 60 秒超时 | UNPAIRED | 2.0 | 自动 |
| SM-14 | App 连接 | 连续 3 次被替换（关闭码 4000） | 停止自动重连，进入 DISCONNECTED 并提示 | 2.0 | 自动 |
| SM-15 | Agent 对端 | PEER_READY 时收到新的 hello | 并行握手；成功后换用新连接（不发 peer_replaced）；失败则旧连接不受影响 | 2.0 | 自动 |
| SM-16 | Agent 对端 | 手机离线期间 Claude 继续执行 | 任务完成，事件进入 outbox，重连后重放 | 2.0 | 自动 |
| SM-17 | Agent 对端 | relay 断开 | RELAY_BACKOFF，退避上限 60 秒；重连后等待手机握手 | 2.0 | 自动 |
| SM-18 | Agent 对端 | 用错误密码登录 relay | RELAY_BACKOFF | 2.0 | 自动 |
| SM-19 | Agent 对端 | 握手后 15 秒内没有收到 resume | PEER_OFFLINE | 2.0 | 自动 |
| SM-20 | Agent 对端 | PEER_RESUMING 时收到第二条 resume | 以新的为准，从头重放 | 2.0 | 自动 |
| SM-21 | Agent 对端 | 连续 5 次握手失败 | 写告警日志；下次成功后 App 能看到这条告警 | 2.0 | 自动 |
| SM-22 | 配对 | 连续 3 次 MAC 错误 | LOCKED，正确的配对码也不再接受 | 2.0 | 自动 |
| SM-23 | 配对 | 错 1 次后用正确的码配对 | 进入 AWAITING_CONFIRM，输入 y 后 PAIRED | 2.0 | 自动 |
| SM-24 | 配对 | AWAITING_CONFIRM 状态 2 分钟没有输入 | REJECTED | 2.0 | 自动 |
| SM-25 | 配对 | 重新运行 pair | 旧配对码作废 | 2.0 | 自动 |
| SM-26 | 会话 | CLOSED → STARTING → IDLE → RUNNING → IDLE | 每次变化都推送 status | 2.0 | 自动 |
| SM-27 | 会话 | 启动失败 | CRASHED，崩溃计数 +1 | 2.0 | 自动 |
| SM-28 | 会话 | IDLE 时进程退出 | CRASHED | 2.0 | 自动 |
| SM-29 | 会话 | 崩溃计数 | 崩溃 2 次后成功一轮，计数清零；之后再崩溃 3 次才进入 FAILED | 2.0 | 自动 |
| SM-30 | 会话 | 未确认的设置文件 | SETTINGS_PENDING；确认后进入 STARTING | 2.0 | 自动 |
| SM-31 | 会话 | 执行中设置文件变化 | interrupt → CLOSING → SETTINGS_PENDING | 2.0 | 自动 |
| SM-32 | 会话 | CLOSED 状态收到 SDK 的 result（非法事件） | 写警告，状态不变 | 2.0 | 自动 |
| SM-33 | 会话 | 在 RUNNING / STARTING / CRASHED / FAILED 状态下删除 | 行为符合 11.4 的表 | 2.1 | 自动 |
| SM-60 | 会话 | 网关模型但网关不可用（2026-12-12；~~原编号 SM-34，与单轮执行的 SM-34 重复~~） | STARTING → CLOSED；消息 rejected；推送 `gateway_unavailable`；换模型后可重发 | 2.1 | 自动 |
| SM-34 | 单轮执行 | 每种终态都发 turn_complete | outcome 正确；rejected 和 cancelled 费用为 0 且没有 turn_start | 2.0 | 自动 |
| SM-35 | 单轮执行 | 第一个事件就是工具调用，随后报错 | SUBMITTED → TOOL_RUNNING → ERRORED | 2.0 | 自动 |
| SM-36 | 单轮执行 | 审批 30 分钟超时 | AWAITING_USER → STREAMING，本轮继续 | 2.0 | 自动 |
| SM-37 | 单轮执行 | 2 个并发审批，一个允许一个拒绝 | pending 1 → 2 → 1 → 0，最后离开 AWAITING_USER | 2.0 | 自动 |
| SM-38 | 单轮执行 | 会话崩溃时本轮正在执行 | ERRORED，outcome 为 session_crashed | 2.0 | 自动 |
| SM-39 | 单轮执行 | 本轮正在执行时 Agent 重启 | 重启后补发 turn_complete，outcome 为 agent_restarted | 2.0 | 自动 |
| SM-40 | 单轮执行 | 达到预算 | BUDGET_EXCEEDED | 2.0 | 自动 |
| SM-41 | 单轮执行 | 只有工具调用、没有文字就结束 | TOOL_RUNNING → COMPLETED | 2.0 | 自动 |
| SM-42 | 审批 | 每种终态之后再收到响应 | 都回复 already_resolved | 2.0 | 自动 |
| SM-43 | 审批（App） | ANSWERED_LOCAL 状态下断线重连 | 自动重发答案 | 2.0 | 自动 |
| SM-44 | 审批（App） | epoch 变化 | 清空 ANSWERED_LOCAL 记录 | 2.0 | 自动 |
| SM-45 | 审批 | 删除带有挂起审批的会话 | request_cancelled(session_closed) | 2.1 | 自动 |
| SM-46 | 文件传输 | 发送方 PAUSED → 重新 offer → 续传 | 接收方从 STALLED 回到 RECEIVING，回复正确的已有块数 | 2.1 | 自动 |
| SM-47 | 文件传输 | VERIFYING 状态下断线 | 发送方进入 PAUSED，重新 offer；接收方回复 file_complete(ok) | 2.1 | 自动 |
| SM-48 | 文件传输 | 发送方和接收方分别取消 | 两端都进入 CANCELLED，临时文件被清理 | 2.1 | 自动 |
| SM-49 | 文件传输 | PAUSED 状态 24 小时 | EXPIRED | 2.1 | 自动 |
| SM-50 | 消息发送 | 10 秒没收到 received | 用同一个 cid 重发，重试次数 +1；Agent 只处理一次 | 2.0 | 自动 |
| SM-51 | 消息发送 | 长时间离线（断线 50 次） | 不进入 FAILED（断线不计入重试次数） | 2.0 | 自动 |
| SM-52 | 消息发送 | 重试超过 20 次 | FAILED；点"重试"回到 QUEUED_LOCAL | 2.0 | 自动 |
| SM-53 | 消息发送 | 撤回时这条消息恰好开始执行 | CANCELLING → PROCESSING | 2.0 | 自动 |
| SM-54 | 消息发送 | 每个状态的气泡显示 | 与 11.8 的表一致 | 2.0 | 真机 |
| SM-55 | 语音 | 首次授权后 | 回到 IDLE，提示重新按住 | 2.2 | 真机 |
| SM-56 | 语音 | 说话超过 60 秒 | ERROR，保留已识别的文字 | 2.2 | 真机 |
| SM-57 | 语音 | 松开后 3 秒没有最终结果 | ERROR，保留已识别的部分 | 2.2 | 真机 |
| SM-58 | 设置确认 | TRUSTED 的文件哈希变化 | REVIEW_PENDING | 2.0 | 自动 |
| SM-59 | 设置确认 | DISTRUSTED 的文件哈希没变 | 不再询问 | 2.0 | 自动 |
| SM-61 | 单轮执行 | （2026-12-12）SDK 先发出不属于本轮的 result（`user_message_uuids` 不含本轮 cid，如恢复会话时遗留的后台任务通知） | 忽略该 result，本轮继续；回复归入本轮 | 2.1 | 自动 + 真机 |
| SM-62 | 单轮执行 | （2026-12-12）result 不带消息 ID、提前结束了本轮，正文随后才到 | 空闲时收到 SDK 输出就开一个 `cids` 为空的一轮推送（IDLE → RUNNING → IDLE），内容不丢 | 2.1 | 自动 |

## 第十二部分：修订记录

文档与代码在同一个提交里修改；"对应代码"指包含该版文档的提交（`git log -- docs/v2-design.md`）。

**维护约定**（2026-12-12 起）：
1. 改变行为、协议、配置或安全边界的代码提交，**同一个提交**里更新本文档（以及受影响的 `v2-migration.md` 运维步骤、`v2-guide.md`）；纯重构和测试可以不改。
2. 新增或改变的内容标注日期；被取代的内容用删除线保留并说明原因，不直接删掉。
3. 每次发布 App 新版本，在文首"文档版本"和本表登记版本号；版本号与 `publish-apk` 发布的 versionName / versionCode 一致。
4. 设计修正记入 10.4（DV-n），新增测试记入第九部分对应的表。

| 版本 | 日期 | App 版本 | 主要变化 |
|---|---|---|---|
| 第 1–3 版 | 2026-12-10 ~ 11 | 2.0.0 | 初稿、自审、三路评审定稿（第十部分） |
| 第 3.1 版 | 2026-12-12 | 2.0.0 | 移除费用控制（D8、D15） |
| 第 4 版 | 2026-12-12 | 2.1.3（6） | 第三方接口（D1、D9）；"全部放行"由 Agent 实现（4.3、DV-10）；"总是允许"合并（DV-11）；苹果风格界面、流式滚动优化、会话删除（7.3）；应用内更新与 R8（D19、4.9）；浏览器 MCP（D18、4.7）；Mac 本机指挥会话（D20、4.8）；"全部放行"强制沙盒与系统代理（D13、3.8、DV-12、DV-15）；残余风险补充（3.14）；清理费用相关的协议、状态机和用例 |
| 第 4.1 版 | 2026-12-12 | 2.1.4（7） | 外观设置：跟随系统 / 浅色 / 深色（7.2、7.3、UI-08） |
| 第 4.2 版 | 2026-12-12 | 2.1.5（8） | 长回复渲染：滚到底部、Markdown 分块与后台解析、表格原生绘制（7.3、UI-09） |
| 第 4.3 版 | 2026-12-12 | 2.1.6（9） | 多模型接口：模型清单 + 本机 LiteLLM 网关，接入 Gemini（D21、4.10、SM-34→SM-60）；本机命令 `--model` / `session-model`（4.8）；App 模型菜单（7.3） |
| 第 4.4 版 | 2026-12-12 | 2.1.7（10） | 权限模式移到顶栏、模型标签可收缩（7.3、UI-10）；`pair` 打印文本形式的配对内容，App 粘贴时容忍前缀 |
| 第 4.5 版 | 2026-12-12 | 2.1.8（11） | 翻看历史时新消息不再自动滚到底，增加"回到底部 / 新消息"按钮（7.3、UI-11） |
| 第 4.6 版 | 2026-12-12 | 2.1.9（12） | 设置页不再显示"总是允许"规则，Mac 新增 `rules` / `rules-remove`；新增字体大小设置（7.2、7.3、UI-12） |
| 第 4.7 版 | 2026-12-12 | 2.1.10（13） | 字体大小加大：大 1.5 倍、特大 2.25 倍（7.3） |
| 第 4.8 版 | 2026-12-12 | 2.1.11（14） | 新建会话时可新建文件夹（`dir_create`、DIR-01）；取消同时运行会话数的上限（4.5、SS-08b） |
| 第 4.9 版 | 2026-12-12 | 2.1.11（14），仅 Agent | 历史里不再把 SDK 插入的后台任务通知显示成用户消息（5.x `session_history`、HI-01）；恢复会话时回复不再被提前出现的 result 吞掉（SM-61、SM-62）；网关不可用的编号改为 SM-60 |
