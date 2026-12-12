# MyChat v1 → v2 迁移说明

> 文档版本：与 `docs/v2-design.md` 第 4.9 版同步（2026-12-12，App 2.1.11）。日常运维见第 9 节。

> 适用：线上正在运行 v1.5（`agent/agent.js` + 1.x App），准备换成 v2（`agent/v2/main.js` + 2.0 App）。
> 预计停机 10～15 分钟。每一步都有验证方法，出问题可以按第 7 节回滚。

## 0. 先了解：变了什么

| | v1 | v2 |
|---|---|---|
| Mac 端程序 | `agent/agent.js`，调用 `claude -p` | `agent/v2/main.js`，使用 Claude Agent SDK |
| Claude 认证 | Claude CLI 的登录状态 | **只用 API key**（存在钥匙串）；可以用 Anthropic 官方 API，也可以用兼容的第三方接口 |
| relay 密码 | 明文写在 plist 里 | 存在钥匙串，plist 里不含任何密码 |
| 开机自启 label | `com.mychat.agent` | `com.mychat.agent.v2` |
| 手机连接 | 输入账号密码就能连 | 账号密码 + **首次扫码配对**，之后每次连接都校验 Mac 身份 |
| 加密 | 裸 ECDH（可被中间人攻击） | 签名握手（SIGMA-I）+ AES-256-GCM |
| App 版本 | 1.0.0（versionCode 1） | 2.0.0（versionCode 2），覆盖安装，v1 聊天记录自动导入为只读的"v1 历史" |

**兼容性**：v2 Agent 不支持 1.x App，旧 App 连上来只会收到一条"请升级"的提示。v2 App 也连不上 v1 Agent。所以 **Mac 端和手机要一起升级**。relay 新版同时兼容 v1 和 v2，可以先升级。

**升级顺序**：安全处理 → relay → Mac → 手机 → 验证。

---

## 1. 安全处理（先做）

v1 的 `agent/com.mychat.agent.plist` 和 `agent/com.mychat.agent.sit.plist` 里有明文的 relay 账号和密码，而且已经提交到了 git（仓库是公开的）。**这个密码要视为已经泄露。**

1. 换一个新的 relay 密码。在任意装了 relay 依赖的机器上生成 bcrypt 哈希（密码从标准输入读，不留在 shell 历史里）：
   ```bash
   cd relay && npm install
   read -s PW && node -e "require('bcrypt').hash(process.argv[1],10).then(console.log)" "$PW"; unset PW
   ```
2. 在 relay 服务器上把 `MYCHAT_PASS_HASH` 换成新的哈希，重启：
   ```bash
   pm2 restart mychat-relay --update-env
   ```
   生产（9090）和 SIT（9091）是两个实例，各自换。
3. 从仓库里移除这两个 plist，以后也不再提交（见第 8 节）。

> 换完密码后，v1 Agent 会因为密码不对连不上 relay，这是预期的。下面会换成 v2。

## 2. 升级 relay

v2 只在 relay 的转发白名单里加了 6 个消息类型（`pair_request`、`pair_result`、`hello`、`hello_ack`、`hello_fin`、`hello_reject`），对 v1 完全兼容。

```bash
# 在 relay 服务器上
cd MyChat && git fetch && git checkout v2 -- relay/server.js
pm2 restart mychat-relay --update-env
pm2 logs mychat-relay --lines 20      # 看到监听端口、没有报错即可
```

## 3. 升级 Mac 端

以下命令都在 Mac 的仓库根目录 `~/MyChat` 下执行。

### 3.1 代码和依赖

```bash
git fetch && git checkout v2 && git pull
cd agent && npm ci && cd ..
```

`npm ci` 会安装固定版本的 `@anthropic-ai/claude-agent-sdk` 和 `qrcode-terminal`。SDK 自带一个约 380 MB 的 Claude Code 程序，镜像源慢的话可以加 `--registry=https://registry.npmjs.org`。

### 3.2 把密码和 API key 存进钥匙串

```bash
node agent/v2/main.js set-relay-password    # 输入第 1 步的新密码，回车后按 Ctrl-D
node agent/v2/main.js set-api-key           # 粘贴 API key（sk-ant-...），回车后按 Ctrl-D
```

API key 可以是 Anthropic 官方的（<https://console.anthropic.com> 创建，按用量计费，和 Claude 订阅分开），也可以是兼容 Anthropic API 的第三方接口的 key（这时 3.4 要设置接口地址和模型）。日志里只会出现末 4 位。

### 3.3 停掉 v1

```bash
launchctl bootout gui/$(id -u)/com.mychat.agent
mv ~/Library/LaunchAgents/com.mychat.agent.plist ~/com.mychat.agent.plist.v1-backup   # 留着回滚用
launchctl print gui/$(id -u)/com.mychat.agent 2>/dev/null || echo "v1 已停止"
```

### 3.4 安装 v2 开机自启

```bash
MYCHAT_RELAY_URL=ws://<relay 地址>:9090 MYCHAT_USER=<relay 账号> node agent/v2/main.js install-service
```

- 生成 `~/Library/LaunchAgents/com.mychat.agent.v2.plist`（权限 0600，**不含密码**），并立即启动；
- 以下情况会拒绝安装，并说明原因：没设置 relay 地址或账号、钥匙串里缺密码或 API key、v1 还在运行、设置了 `MYCHAT_PASS`；
- 用第三方兼容接口时，再加上 `MYCHAT_API_BASE_URL=https://接口地址 MYCHAT_MODEL=模型名`（地址必须是 https；主模型和后台小模型都会用这个模型）；
- 可选：`MYCHAT_EXTRA_DENY=work/secret,Documents/私人` 额外禁止 Claude 访问的目录。

### 3.5 检查

```bash
node agent/v2/main.js status          # relay: RELAY_UP 即可（手机还没配对，"手机"一行是 PEER_OFFLINE）
tail -f ~/.mychat/logs/agent.log      # 应看到"MyChat v2 Agent 启动"和 -> RELAY_UP
```

日志里如果有"没有 relay 密码"，说明 3.2 没存成功；如果 `~/.mychat/logs/agent-error.log` 里反复出现 `auth_fail`，说明密码和 relay 上的哈希不一致。

## 4. 升级手机 App

### 4.1 打包

```bash
cd app && ./gradlew assembleRelease -Pmychat.versionCode=<整数> -Pmychat.versionName=<x.y.z>
# 输出：app/app/build/outputs/apk/release/MyChat-<versionName>.apk（R8 压缩后约 4 MB）
# 不加 -P 时使用 build.gradle.kts 里的默认版本；之后的版本用应用内更新分发，见 9.2
```

> **签名必须和 v1 一致，才能覆盖安装、保留聊天记录。** 目前 release 用的是 `~/.android/debug.keystore`，所以要在**打包 v1 的同一台 Mac** 上打包。换了机器或换了 keystore，系统会拒绝覆盖安装，只能卸载重装，v1 的聊天记录也会丢失。

### 4.2 安装和配对

1. 把 APK 传到手机上，直接安装（覆盖 v1）。
2. 打开 App，输入 relay 账号和**新密码**，进入"连接你的 Mac"页面，页面上会显示本机指纹。
3. 在 Mac 上运行：
   ```bash
   node agent/v2/main.js pair
   ```
   终端显示二维码。用 App 扫码（扫不了就点"手动输入配对内容"，粘贴终端里"配对内容："那一行；2026-12-12 起 `pair` 才真正打印这一行，连前缀一起粘贴也可以）。
4. 终端会显示请求配对的设备名和指纹。**核对它和 App 页面上的指纹一致**，再输入 `y`。
5. App 进入会话列表，并请求通知权限，请允许（拒绝也能用，只是后台不会提醒）。

配对码 5 分钟内有效，只能用一次。以后重装 App 或换手机，都要重新配对；手机丢了就运行 `node agent/v2/main.js unpair <设备名>`。

### 4.3 后台保活（国产手机）

v2 用前台服务在后台保持连接，通知栏里会有一条常驻的"已连接到 Mac"。国产系统可能还会杀后台，需要在系统设置里给 MyChat 打开：**自启动**、**后台运行 / 无限制耗电**、**锁屏后不清理**。

## 5. 验证清单

| # | 操作 | 预期 |
|---|---|---|
| 1 | 会话列表点"新会话"，选一个项目目录 | 进入聊天页，状态"就绪" |
| 2 | 发"你好" | 回复逐字出现 |
| 3 | 发"列出当前目录的文件" | 出现审批卡片，命令为 `ls` 之类；点"允许"后继续执行 |
| 4 | 发一张图片并问"图里是什么" | Claude 描述图片内容 |
| 5 | 按 Home 切到后台，再发一条需要执行命令的消息 | 通知栏出现审批通知；锁屏时点"允许"会先要求解锁 |
| 6 | 会话列表里的"v1 历史" | 能看到 v1 的聊天记录（只读） |
| 7 | 重启 Mac | 登录后 Agent 自动运行，手机自动重新连上 |

> 第 2～4 项会调用真实的模型接口。

## 6. SIT 测试环境

和生产完全隔离：数据在 `~/.mychat/sit`，钥匙串条目前缀是 `mychat-sit`，label 是 `com.mychat.agent.v2.sit`，App 是 debug 包（`com.mychat.sit`，可以和正式版同时安装）。

```bash
export MYCHAT_ENV=sit
node agent/v2/main.js set-relay-password
node agent/v2/main.js set-api-key        # 只测界面可以不设，改用假 SDK：export MYCHAT_FAKE_SDK=1（不调用 API，零费用）
launchctl bootout gui/$(id -u)/com.mychat.agent.sit   # 停掉 v1 的 SIT
MYCHAT_RELAY_URL=ws://<relay 地址>:9091 MYCHAT_USER=<SIT 账号> node agent/v2/main.js install-service
node agent/v2/main.js pair
```

## 7. 回滚到 v1

**Mac 端：**
```bash
node agent/v2/main.js uninstall-service
mv ~/com.mychat.agent.plist.v1-backup ~/Library/LaunchAgents/com.mychat.agent.plist
# 如果第 1 步换过密码：编辑这个 plist，把 MYCHAT_PASS 改成新密码
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.mychat.agent.plist
git checkout v1
```

**手机：** Android 不允许直接装回更低的版本，只能**卸载 v2 再装 v1**。卸载会清空 App 数据：v1 的聊天记录在 v2 里没有被改动过，但卸载后同样会丢失。

relay 不用回滚，新版本兼容 v1。

## 8. 清理仓库里的旧 plist

```bash
git rm --cached agent/com.mychat.agent.plist agent/com.mychat.agent.sit.plist
printf 'agent/com.mychat.agent.plist\nagent/com.mychat.agent.sit.plist\n' >> .gitignore
git commit -m "chore: 移除含密码的 v1 plist"
```

这样只是不再跟踪这两个文件，**旧密码仍然留在 git 历史里**，所以第 1 步换密码不能省。如果要连历史一起清掉，需要用 `git filter-repo` 改写历史并强制推送，所有已有的克隆都要重新拉取。

## 9. 日常运维（2026-12-12）

### 9.1 第三方接口

```bash
# 安装开机自启时带上这两个变量，install-service 会把它们写进 launchd 配置
MYCHAT_API_BASE_URL=https://<接口地址> MYCHAT_MODEL=<模型名> node agent/v2/main.js install-service --force
node agent/v2/main.js set-api-key     # 第三方接口的 key，同样存钥匙串
```

~~使用第三方接口时，App 的模型列表只有 `MYCHAT_MODEL` 这一个。~~ 有模型清单 `providers.json` 时以清单为准（见 9.6）；没有清单时仍按这两个变量。

### 9.2 发布 App 新版本（应用内更新）

```bash
cd app && ./gradlew assembleRelease -Pmychat.versionCode=<比上一版大> -Pmychat.versionName=<x.y.z>
cd .. && node agent/v2/main.js publish-apk app/app/build/outputs/apk/release/MyChat-<x.y.z>.apk
```

手机在线时立刻出现更新卡片，离线时下次连上出现。versionCode 必须递增（拒绝回退），签名必须和已安装的一致（见 4.1）。

### 9.3 浏览器自动化（MCP）

```bash
agent/scripts/setup-browser-mcp.sh prod    # SIT 用 sit；代理端口不同时：PROXY=http://127.0.0.1:<端口> agent/scripts/...
```

程序装在 `~/.mychat-tools`，配置写到数据目录的 `mcp.json`，新会话生效，不用重启 Agent。

### 9.4 在 Mac 上指挥会话

```bash
SID=$(node agent/v2/main.js session-new ~/某个项目 bypassPermissions "[Claude] 任务名")
echo "[Claude] 要做的事……" | node agent/v2/main.js say $SID
node agent/v2/main.js session-status $SID   # busy=false 表示这一轮做完了
```

消息和执行过程在手机上实时可见。

### 9.5 重启 Agent

```bash
launchctl kickstart -k gui/$(id -u)/com.mychat.agent.v2     # SIT：com.mychat.agent.v2.sit
```

重启会打断正在执行的会话：先看日志 `~/.mychat/logs/agent.log` 里会话是否已经 `RUNNING -> IDLE`。

### 9.6 接入更多模型（Gemini、GPT 等，2026-12-12）

```bash
# 1. 存 key（从标准输入读，不出现在命令行）；SIT 前面加 MYCHAT_ENV=sit
node agent/v2/main.js set-key gemini-api-key
# 2. 安装本机网关（LiteLLM，锁定版本）并生成模型清单 <数据目录>/providers.json（已存在则不覆盖）
agent/scripts/setup-gateway.sh prod        # SIT 用 sit
```

- 安装默认从清华镜像直连下载（约 40 秒；经代理要半小时以上），LiteLLM 本体会按官方 PyPI 的 sha256 核对。要直接用官方 PyPI：`MIRROR= agent/scripts/setup-gateway.sh prod`。
- 当前 Gemini key 是免费层：只有 Flash 系列能用，较慢，输入内容可能被 Google 用于改进产品（见设计文档 4.10）。换付费 key 后可以在清单里加 Pro 模型。
- 本机切换模型：`node agent/v2/main.js session-model <sid> <模型 id>`；新建时指定：`session-new … --model <模型 id>`。
- 之后增删模型直接改 `providers.json`，**不用重启 Agent**，App 里重新打开模型菜单就能看到。格式见设计文档 4.10。
- 加 GPT：`set-key openai-api-key`，然后在 `gateway` 的 `models` 里加一项 `{"id": "gpt-…", "name": "…", "vision": true, "upstream": "openai/gpt-…", "upstreamKey": "openai-api-key"}`。
- 兼容 Anthropic 格式的中转站不需要网关：加一个带 `baseUrl` 和 `keyName` 的 provider 即可（key 用 `set-key <名字>-api-key` 存）。
- 排查：网关日志 `<数据目录>/gateway/litellm.log`；Agent 日志里搜 `[GATEWAY]`。

### 9.7 "总是允许"的规则（2026-12-12）

手机上点"总是允许"保存的规则，App 2.1.9 起不在设置页显示，照常保存和生效。在 Mac 上管理：

```bash
node agent/v2/main.js rules              # 列出（编号、规则、目录、时间）
node agent/v2/main.js rules-remove <编号> # 删除一条；已在运行的会话重启后生效
```
