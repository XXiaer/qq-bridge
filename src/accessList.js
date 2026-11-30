'use strict';
// 白名单的读写。给「在对话里加人」这个功能用。
//
// 单独拆出来是为了能单测 —— 它会改用户的 config.json，
// 改坏了整个桥接都起不来，所以这段逻辑值得单独验。
const fs = require('fs');

function normalize(list) {
  return (Array.isArray(list) ? list : [])
    .map((x) => String(x).trim())
    .filter(Boolean);
}

// QQ 号：5~12 位数字。别太严，有些人用的是老号段。
const QQ_RE = /^\d{5,12}$/;

function read(configPath) {
  const cfg = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  return {
    cfg,
    users: normalize(cfg.access?.allowUsers),
    groups: normalize(cfg.access?.allowGroups),
    owners: normalize(cfg.access?.owners),
  };
}

function write(configPath, cfg) {
  fs.writeFileSync(configPath, JSON.stringify(cfg, null, 2) + '\n', 'utf8');
}

// 判断谁有权管名单。
// 【fail-closed】owners 没配就谁都不能管 —— 否则任何白名单里的人都能把别人加进来。
function isOwner(configPath, qq) {
  try {
    const s = read(configPath);
    if (!s.owners.length) return false;
    return s.owners.includes(String(qq));
  } catch {
    return false;
  }
}

function addUser(configPath, qq) {
  const id = String(qq).trim();
  if (!QQ_RE.test(id)) return { ok: false, reason: 'QQ 号应该是一串 5~12 位数字。' };
  const s = read(configPath);
  if (s.users.includes(id)) return { ok: false, reason: '这个号已经在名单里了。', users: s.users };
  s.users.push(id);
  s.cfg.access = s.cfg.access || {};
  s.cfg.access.allowUsers = s.users;
  write(configPath, s.cfg);
  return { ok: true, users: s.users };
}

function removeUser(configPath, qq) {
  const id = String(qq).trim();
  const s = read(configPath);
  if (!s.users.includes(id)) return { ok: false, reason: '这个号不在名单里。', users: s.users };
  s.users = s.users.filter((x) => x !== id);
  s.cfg.access = s.cfg.access || {};
  s.cfg.access.allowUsers = s.users;
  write(configPath, s.cfg);
  return { ok: true, users: s.users };
}

module.exports = { read, write, isOwner, addUser, removeUser, normalize, QQ_RE };
