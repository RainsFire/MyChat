#!/bin/bash
# 安装本机模型网关（LiteLLM，设计 4.10），并生成 providers.json（模型清单）。
#
# 用法：agent/scripts/setup-gateway.sh [prod|sit]
#   1. 先存 key：  node agent/v2/main.js set-key gemini-api-key        （SIT 加 MYCHAT_ENV=sit）
#   2. 再运行本脚本；之后增删模型直接改 <数据目录>/providers.json，不用重启 Agent
#
# - LiteLLM 装在 ~/.mychat-tools/litellm 的独立虚拟环境，版本锁定（不能放数据目录：Agent 启动时会把里面的文件改成 0600，见 DV-13）
# - providers.json 已存在时不覆盖（只打印建议内容）
# - 版本选择：LiteLLM 几乎每天发版，且出过 PyPI 投毒事件；锁定一个**发布满 7 天、未撤回**的版本，升级时同样按这个规则挑
# - 下载：默认从清华镜像直连（经代理约 0.2 MB/s、装不完；镜像约 15 MB/s、40 秒装完）。
#   LiteLLM 本体先用官方 PyPI 公布的 sha256 核对，一致才安装；MIRROR= 置空则直接用官方 PyPI
set -euo pipefail
ENV=${1:-prod}
VERSION=1.112.2
MIRROR=${MIRROR-https://pypi.tuna.tsinghua.edu.cn/simple}
T=$HOME/.mychat-tools
V=$T/litellm
DATA=$([ "$ENV" = prod ] && echo $HOME/.mychat || echo $HOME/.mychat/$ENV)
mkdir -p $T && chmod 700 $T
# 先取出已装版本再比较（pipefail 下 `pip show | grep -q` 会因 SIGPIPE 误判为没装）
HAVE=$([ -x $V/bin/pip ] && $V/bin/pip show litellm 2>/dev/null | sed -n 's/^Version: //p' || true)
if [ ! -x $V/bin/litellm ] || [ "$HAVE" != "$VERSION" ]; then
  python3 -m venv $V
  if [ -n "$MIRROR" ]; then
    W=$(mktemp -d)
    # 从镜像下载本体，按官方 PyPI 的 sha256 核对
    python3 - "$VERSION" "$MIRROR" "$W" <<'PY'
import json, re, sys, hashlib, platform, urllib.request
v, mirror, out = sys.argv[1:]
arch = 'macosx_11_0_arm64' if platform.machine() == 'arm64' else 'macosx_10_12_x86_64'
f = f'litellm-{v}-cp310-abi3-{arch}.whl'
want = [u['digests']['sha256'] for u in json.load(urllib.request.urlopen(f'https://pypi.org/pypi/litellm/{v}/json', timeout=30))['urls'] if u['filename'] == f][0]
direct = urllib.request.build_opener(urllib.request.ProxyHandler({}))
idx = mirror.rstrip('/') + '/litellm/'
href = re.search(r'href="([^"]*' + re.escape(f) + r'[^"]*)"', direct.open(idx, timeout=30).read().decode()).group(1)
data = direct.open(urllib.request.urljoin(idx, href.split('#')[0]), timeout=300).read()
if hashlib.sha256(data).hexdigest() != want: sys.exit(f'{f} 的 sha256 与官方 PyPI 不一致，停止安装')
open(f'{out}/{f}', 'wb').write(data); print(f'{f} 已核对 sha256')
PY
    # macOS 上 Python 会读系统代理：no_proxy='*' 才能真正直连镜像
    env -u http_proxy -u https_proxy -u all_proxy -u HTTP_PROXY -u HTTPS_PROXY -u ALL_PROXY no_proxy='*' NO_PROXY='*' \
      $V/bin/pip install --disable-pip-version-check --progress-bar off --timeout 20 --retries 5 -i "$MIRROR" "$(ls $W/litellm-*.whl)[proxy]"
    rm -rf $W
  else
    $V/bin/pip install --disable-pip-version-check --progress-bar off --timeout 20 --retries 10 "litellm[proxy]==$VERSION"
  fi
fi
echo "LiteLLM $($V/bin/pip show litellm | sed -n 's/^Version: //p')：$V/bin/litellm"

python3 - "$DATA/providers.json" "${MYCHAT_API_BASE_URL:-https://yuanyuaicloud.cn}" "${MYCHAT_MODEL:-glm-5.3}" <<'PY'
import json, os, sys
out, glm_url, glm_model = sys.argv[1:]
cfg = {
  "default": glm_model,
  "providers": [
    {"id": "glm", "name": "GLM", "baseUrl": glm_url, "keyName": "anthropic-api-key",
     "models": [{"id": glm_model, "name": glm_model.upper().replace("-", " ", 1), "vision": False}]},
    {"id": "gateway", "name": "本机网关", "gateway": True,
     # 免费层可用的模型（2026-12-12 实测）：Pro 系列和 Gemini 4 免费层额度为 0；2.5 系列不再对新用户开放
     "models": [
       {"id": "gemini-3.8-flash", "name": "Gemini 3.8 Flash", "vision": True, "upstream": "gemini/gemini-3.8-flash", "upstreamKey": "gemini-api-key"},
       {"id": "gemini-3.6-flash", "name": "Gemini 3.6 Flash", "vision": True, "upstream": "gemini/gemini-3.6-flash", "upstreamKey": "gemini-api-key"},
       {"id": "gemini-3.5-flash-lite", "name": "Gemini 3.5 Flash Lite", "vision": True, "upstream": "gemini/gemini-3.5-flash-lite", "upstreamKey": "gemini-api-key"},
     ]},
  ],
}
text = json.dumps(cfg, ensure_ascii=False, indent=2) + "\n"
if os.path.exists(out):
    print(f"{out} 已存在，不覆盖。建议内容：\n{text}")
else:
    open(out, "w").write(text); os.chmod(out, 0o600)
    print("已写入", out)
PY
