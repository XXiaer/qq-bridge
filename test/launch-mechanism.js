'use strict';
// 验证「开一个新窗口去跑启动脚本」这个机制能不能用。
//
// 为什么需要单独验：NapCat 的启动脚本要提权、而且首次登录的二维码是打在它那个窗口里的，
// 所以必须开新窗口，不能藏起来跑。而这个机制没法靠读代码确认，只能真跑一次。
//
// 跑法：node test/launch-mechanism.js
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');

const DIR = path.join(__dirname, 'fake-napcat');
const MARK = path.join(DIR, 'launched.txt');

fs.mkdirSync(DIR, { recursive: true });
if (fs.existsSync(MARK)) fs.writeFileSync(MARK, '', 'utf8'); // 清空上一次的结果

// 假装这是 NapCat 的启动脚本
fs.writeFileSync(
  path.join(DIR, 'fake-launcher.bat'),
  '@echo off\r\n' +
    'echo launched-ok > "%~dp0launched.txt"\r\n' +
    'echo cwd=%cd% >> "%~dp0launched.txt"\r\n' +
    'echo arg1=%1 >> "%~dp0launched.txt"\r\n',
  'utf8'
);

console.log('正在用新窗口方式拉起启动脚本…');
console.log('目录：' + DIR);

// 跟 scripts/start-all.js 里用的是同一个写法
const cmdline = `start "NapCat" /D "${DIR}" cmd /c fake-launcher.bat -q 999`;
const child = spawn(cmdline, { shell: true, detached: true, stdio: 'ignore', windowsHide: false });
child.unref();

setTimeout(() => {
  const got = fs.existsSync(MARK) ? fs.readFileSync(MARK, 'utf8').trim() : '';
  console.log('');
  if (got) {
    console.log('通过：启动脚本真的被执行了，输出：');
    for (const line of got.split('\n')) console.log('   ' + line);
    console.log('');
    console.log('（cwd 应该是 NapCat 目录，arg1 应该是 -q，说明工作目录和参数都传对了）');
  } else {
    console.log('不通过：新窗口没把启动脚本跑起来。');
    console.log('那就只能手动启动 NapCat，或者改 start-all.js 里的 launchNapcat()。');
    process.exitCode = 1;
  }
}, 4000);
