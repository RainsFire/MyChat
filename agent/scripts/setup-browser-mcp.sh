#!/bin/zsh
# 给 Agent 配置浏览器自动化（Playwright MCP）。用法：agent/scripts/setup-browser-mcp.sh [prod|sit]
#
# 程序装在 ~/.mychat-tools，**不能放进数据目录 ~/.mychat**：Agent 启动时会把数据目录下所有文件权限统一改成 600，
# 浏览器会失去执行权限（spawn EACCES）；而且数据目录是受保护路径，模型读不到浏览器保存的页面快照。
# 配置写到 <数据目录>/mcp.json，Agent 每次会话启动时读取，改了不用重启。
#   --image-responses omit：glm 等不支持图片的模型收到截图会报错，只给文字结构
#   --proxy-server：Chromium 不读 http_proxy 环境变量，需要显式指定（按本机代理端口修改 PROXY）
set -e
ENV=${1:-prod}
T=$HOME/.mychat-tools
DATA=$([ "$ENV" = prod ] && echo $HOME/.mychat || echo $HOME/.mychat/$ENV)
PROXY=${PROXY:-http://127.0.0.1:10808}
# 国内站点直连：走代理会绕境外一圈，页面加载从 1s 变成 40s+
# 用 ".cn" 这种前缀点写法：Playwright 的 Node 侧匹配会自动补前导点，
# 它同时会把 ".cn" 映射成 Chromium 认的 "*.cn"，两边都生效，不必重复写。
BYPASS=${BYPASS:-"localhost,127.0.0.1,.cn,.baidu.com,.qq.com,.taobao.com,.jd.com,.163.com,.sina.com.cn,.weibo.com,.bilibili.com,.zhihu.com,.douyin.com,.aliyun.com"}
VERSION=0.0.87
mkdir -p $T/mcp $T/profile-$ENV $T/output-$ENV && chmod 700 $T
[ -f $T/mcp/package.json ] || echo '{"private":true}' > $T/mcp/package.json
(cd $T/mcp && npm install --no-fund --no-audit @playwright/mcp@$VERSION >/dev/null)
CHROME="$T/browser/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing"
if [ ! -x "$CHROME" ]; then
  (cd $T/mcp && node node_modules/playwright-core/cli.js install chromium)
  SRC=$(ls -d $HOME/Library/Caches/ms-playwright/chromium-*/chrome-mac-arm64 | sort -V | tail -1)
  mkdir -p $T/browser && ditto "$SRC" $T/browser/chrome-mac-arm64
fi
python3 - "$DATA/mcp.json" "$(command -v node)" "$T" "$ENV" "$CHROME" "$PROXY" "$BYPASS" <<'PY'
import json, os, sys
out, node, t, env, chrome, proxy, bypass = sys.argv[1:]
cfg = {"mcpServers": {"browser": {"type": "stdio", "command": node, "args": [
    f"{t}/mcp/node_modules/@playwright/mcp/cli.js", "--headless", "--executable-path", chrome,
    "--image-responses", "omit", "--proxy-server", proxy, "--proxy-bypass", bypass,
    "--user-data-dir", f"{t}/profile-{env}", "--output-dir", f"{t}/output-{env}"]}}}
open(out, "w").write(json.dumps(cfg, ensure_ascii=False, indent=2) + "\n"); os.chmod(out, 0o600)
print("已写入", out)
PY
