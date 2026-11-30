/*
 * 公网发布：用 Cloudflare 临时隧道把本机 http://localhost:5173 暴露成一个 https 公网地址
 *  - 无需账号；地址每次启动都会变；关闭本窗口即失效
 *  - 生成的地址写入 data/public-url.txt，登记端「多端连接」和启动窗口会显示它
 */
'use strict';
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = __dirname;
const EXE = path.join(ROOT, 'cloudflared', 'cloudflared.exe');
const PORT = process.env.PORT || '5173';
const URL_FILE = path.join(ROOT, 'data', 'public-url.txt');

if (!fs.existsSync(EXE)) {
  console.log('');
  console.log(`  未找到 ${EXE}`);
  console.log('  请先下载：https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe');
  console.log('  放到本程序目录下的 cloudflared\\ 文件夹里（与 tunnel.js 同级），再运行本脚本。');
  console.log('');
  process.exit(1);
}
try { if (fs.existsSync(URL_FILE)) fs.unlinkSync(URL_FILE); } catch (e) {}

console.log('');
console.log('  🌐 正在连接 Cloudflare，生成公网地址（约 5–15 秒）…');
console.log('  关闭此窗口 = 公网地址立即失效。');
console.log('');

const child = spawn(EXE, ['tunnel', '--no-autoupdate', '--protocol', 'http2', '--edge-ip-version', '4', '--url', `http://localhost:${PORT}`], { windowsHide: true });
let buf = '';
let got = false;

function announce(u) {
  got = true;
  try { fs.writeFileSync(URL_FILE, u); } catch (e) {}
  console.log('  ═════════════════════════════════════════════');
  console.log('  🌐 公网地址已生成（发给主办方 / 现场手机，任何网络都能打开）');
  console.log('');
  console.log(`  登记（需要入场码）：  ${u}`);
  console.log(`  现场大屏（只读）：    ${u}/screen`);
  console.log('');
  console.log('  注意：地址每次重新打开本窗口都会变；发给主办方后不要再关本窗口。');
  console.log('  ═════════════════════════════════════════════');
  console.log('');
}

child.stdout.on('data', d => {
  const s = d.toString();
  buf += s;
  if (!got) {
    const m = buf.match(/https:\/\/[\w.-]+\.trycloudflare\.com/);
    if (m) announce(m[0]);
    else process.stdout.write(s.replace(/\r?\n/g, '\n  ').slice(0, 400));
  }
});
child.stderr.on('data', d => {
  buf += d.toString();
  if (!got) {
    const m = buf.match(/https:\/\/[\w.-]+\.trycloudflare\.com/);
    if (m) announce(m[0]);
  }
});
child.on('exit', code => {
  try { if (fs.existsSync(URL_FILE)) fs.unlinkSync(URL_FILE); } catch (e) {}
  console.log('');
  console.log(`  公网隧道已停止（退出码 ${code}）。请按「启动系统.bat」窗口里的说明重新发布。`);
  console.log('');
  if (code !== 0) { console.log('  常见原因：本机网络无法连接 Cloudflare（校园网/公司网限制），可换手机热点再试。'); console.log(''); }
});
