'use strict';
// 通用 Cloudflare Quick Tunnel 启动器：对 provisioning 429 做有限次退避重试。
// 只依赖 Node 内置模块 + cloudflared，可直接复制到任意项目使用，无需 npm 依赖。
// 429 是 Cloudflare 官方已知的间歇性限流，连续猛重试会更容易撞限流，所以按递增间隔来。
// 用法：npm run tunnel       （5 次退避重试，覆盖常见短窗口）
//       npm run tunnel:wait  （挂机等待模式，持续重试直到成功或 TUNNEL_WAIT_MINUTES 超时）
// 环境变量：TUNNEL_URL(完整源站地址，默认 http://localhost:<TUNNEL_PORT>)、
//           TUNNEL_PORT(默认 10000)、TUNNEL_PROTOCOL(可选 http2/quic)、
//           TUNNEL_MAX_RETRY(默认 5；--wait 模式下默认 10000)、TUNNEL_WAIT_MINUTES(--wait 总时长上限，默认 120)、
//           TUNNEL_METRICS_PORT(默认 20242)、
//           TUNNEL_ALLOWED_MAIL(可选)、CLOUDFLARED(指定 cloudflared 可执行文件)
const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.env.TUNNEL_PORT) || 10000;
const ORIGIN = process.env.TUNNEL_URL || ('http://localhost:' + PORT);
const PROTOCOL = process.env.TUNNEL_PROTOCOL || '';
const CHECK_ONLY = process.argv.indexOf('--check') >= 0;
const WAIT_MODE = process.argv.indexOf('--wait') >= 0;
const WAIT_MINUTES = Number(process.env.TUNNEL_WAIT_MINUTES) || 120;
const MAX_RETRY = Number(process.env.TUNNEL_MAX_RETRY) || (WAIT_MODE ? 10000 : 5);
const DEADLINE = WAIT_MODE ? Date.now() + WAIT_MINUTES * 60000 : 0;
const METRICS_PORT = Number(process.env.TUNNEL_METRICS_PORT) || 20242;
// 参考 cf-tunnel 的成熟退避：10-20s / 20-30s / 40-50s / 80-90s
// 默认 MAX_RETRY=5 时实际用到前 4 项（第 5 次失败即退出）；调大 MAX_RETRY 时后续间隔取末项
const BACKOFF = [15000, 25000, 45000, 85000, 120000];

function findCloudflared() {
  if (process.env.CLOUDFLARED) return process.env.CLOUDFLARED;
  const candidates = [
    path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'cloudflared', 'cloudflared.exe'),
    path.join(process.env.ProgramFiles || 'C:\\Program Files', 'cloudflared', 'cloudflared.exe'),
    '/usr/local/bin/cloudflared',
    '/usr/bin/cloudflared'
  ];
  for (let i = 0; i < candidates.length; i++) {
    try { if (fs.statSync(candidates[i]).isFile()) return candidates[i]; } catch (e) {}
  }
  return 'cloudflared'; // 交给 PATH 解析
}

function getHostname(cb) {
  const req = http.get('http://127.0.0.1:' + METRICS_PORT + '/quicktunnel', function (res) {
    let body = '';
    res.on('data', function (d) { body += d; });
    res.on('end', function () {
      try { cb(JSON.parse(body).hostname || ''); } catch (e) { cb(''); }
    });
  });
  req.on('error', function () { cb(''); });
  req.setTimeout(1500, function () { req.destroy(); cb(''); });
}

const bin = findCloudflared();
if (CHECK_ONLY) {
  const p = spawn(bin, ['--version'], { stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  p.stdout.on('data', function (d) { out += d; });
  p.stderr.on('data', function (d) { out += d; });
  p.on('error', function (e) { console.error('找不到 cloudflared: ' + e.message); process.exit(1); });
  p.on('close', function () {
    console.log('cloudflared: ' + bin);
    console.log('version: ' + out.trim().split('\n')[0]);
    console.log('config: origin=' + ORIGIN + ' maxRetry=' + MAX_RETRY + ' metrics=' + METRICS_PORT
      + (PROTOCOL ? ' protocol=' + PROTOCOL : '')
      + (WAIT_MODE ? ' waitMode=' + WAIT_MINUTES + 'min' : ''));
  });
  return;
}

let attempt = 0, child = null, settled = false;
const startedAt = Date.now();

function args() {
  const a = ['tunnel', '--no-autoupdate', '--metrics', '127.0.0.1:' + METRICS_PORT,
    '--url', ORIGIN];
  if (PROTOCOL) a.push('--protocol', PROTOCOL);
  if (process.env.TUNNEL_ALLOWED_MAIL) a.push('--allowed-mail', process.env.TUNNEL_ALLOWED_MAIL);
  return a;
}

function run() {
  attempt++;
  settled = false;
  console.log('[' + attempt + '/' + MAX_RETRY + '] 申请 Quick Tunnel ...');
  child = spawn(bin, args(), { stdio: ['ignore', 'pipe', 'pipe'] });
  let buf = '';
  function onData(d) {
    buf += d.toString();
    process.stdout.write(d);
    if (/status 429|429 Too Many Requests/i.test(buf)) {
      console.log('\n检测到 provisioning 429（Cloudflare 间歇性限流）');
      retry('429 限流');
    }
  }
  child.stdout.on('data', onData);
  child.stderr.on('data', onData);
  child.on('error', function (e) { retry('无法启动 cloudflared: ' + e.message); });
  child.on('close', function () { if (!settled) retry('cloudflared 提前退出'); });

  // 轮询 metrics 拿 hostname（比抓日志稳定）
  const poll = setInterval(function () {
    if (settled) return clearInterval(poll);
    getHostname(function (host) {
      if (settled || !host) return;
      settled = true;
      clearInterval(poll);
      console.log('\n============================================');
      console.log('公网地址: https://' + host);
      console.log('耗时 ' + Math.round((Date.now() - startedAt) / 1000) + 's，第 ' + attempt + ' 次尝试成功');
      console.log('手机直接打开；Ctrl+C 结束隧道');
      console.log('============================================\n');
    });
  }, 1000);
}

function retry(reason) {
  if (settled) return;
  settled = true;
  try { if (child) child.kill(); } catch (e) {}
  if (DEADLINE && Date.now() >= DEADLINE) {
    console.error('\n挂机等待已达 ' + WAIT_MINUTES + ' 分钟上限仍失败（' + reason + '）。稍后再运行 npm run tunnel:wait。');
    process.exit(1);
  }
  if (attempt >= MAX_RETRY) {
    console.error('\n已尝试 ' + attempt + ' 次仍失败（' + reason + '）。Cloudflare 限流可能持续数十分钟到数小时，'
      + '稍后运行 npm run tunnel，或挂机等待 npm run tunnel:wait。');
    process.exit(1);
  }
  const wait = BACKOFF[Math.min(attempt - 1, BACKOFF.length - 1)];
  console.log('失败原因: ' + reason + '；' + Math.round(wait / 1000) + 's 后重试（429 需拉开间隔，连续重试更易被限流）');
  setTimeout(run, wait);
}

process.on('SIGINT', function () {
  try { if (child) child.kill(); } catch (e) {}
  process.exit(0);
});

run();
