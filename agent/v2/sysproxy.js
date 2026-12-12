/**
 * 读取 macOS 系统代理（scutil --proxy），转成 http_proxy / https_proxy 环境变量。
 *
 * 用途：Bash 沙盒会用自己的代理接管网络，再按环境变量里的代理转发出去。Agent 由 launchd 启动，没有终端里的
 * http_proxy 之类变量，沙盒里就连不上需要代理的网站。系统代理是代理软件维护的，每次会话启动时读取，开关、改端口都能跟上。
 */
const { execFileSync } = require('child_process');

/** 解析 scutil --proxy 的输出；没开代理返回 null */
function parseScutil(text) {
  const kv = {};
  for (const line of text.split('\n')) {
    const m = /^\s*([A-Za-z]+)\s*:\s*(\S+)\s*$/.exec(line);
    if (m) kv[m[1]] = m[2];
  }
  const exceptions = [];
  const ex = /ExceptionsList\s*:\s*<array>\s*\{([\s\S]*?)\}/.exec(text);
  if (ex) for (const m of ex[1].matchAll(/^\s*\d+\s*:\s*(\S+)\s*$/gm)) exceptions.push(m[1]);
  const url = (p) => (kv[`${p}Enable`] === '1' && kv[`${p}Proxy`] && kv[`${p}Port`] ? `http://${kv[`${p}Proxy`]}:${kv[`${p}Port`]}` : null);
  const http = url('HTTP');
  const https = url('HTTPS') || http;
  if (!http && !https) return null;
  return { http: http || https, https, noProxy: [...new Set(['localhost', '127.0.0.1', '::1', ...exceptions])].join(',') };
}

/** 系统代理对应的环境变量（大小写两套）；读取失败或没开代理返回 {} */
function systemProxyEnv(run = () => execFileSync('/usr/sbin/scutil', ['--proxy'], { encoding: 'utf8', timeout: 3000 })) {
  let p;
  try {
    p = parseScutil(run());
  } catch (e) {
    return {};
  }
  if (!p) return {};
  return { http_proxy: p.http, HTTP_PROXY: p.http, https_proxy: p.https, HTTPS_PROXY: p.https, no_proxy: p.noProxy, NO_PROXY: p.noProxy };
}

module.exports = { parseScutil, systemProxyEnv };
