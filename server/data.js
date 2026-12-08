/**
 * 内网快传聊天室 - 信令数据模块
 * 基于开源项目 internal-chat 改造（MIT License）
 * 修复：用户 ID 用 crypto 生成并按房间真实查重（原版碰撞检测失效、高概率重复）；
 *      昵称从 WebSocket 升级请求的 Cookie 头读取（原版在 ws v8 下永远读不到）；
 *      注销时删除所有同 ID 记录（原版只删第一个，会残留幽灵用户）。
 */
const crypto = require('crypto');

function getCookieValue(cookieHeader) {
  try {
    if (!cookieHeader || typeof cookieHeader !== 'string') return null;
    const match = cookieHeader.match(/(?:^|;\s*)nickname=([^;]+)/);
    return match ? decodeURIComponent(match[1]) : null;
  } catch (e) {
    return null;
  }
}

const data = {

}

/*
  A类地址：10.0.0.0–10.255.255.255
  B类地址：172.16.0.0–172.31.255.255
  C类地址：192.168.0.0–192.168.255.255
*/
function internalNet(ip) {
  if (!ip) return true;
  // IPv6（含 ::1 回环）：剥离 ::ffff: 前缀后仍含冒号即视为局域网内，避免每个 IPv6 用户被隔离进独立房间
  if (ip.includes(':')) return true;
  if (ip.startsWith('10.')) {
    return true;
  }
  if (ip.startsWith('172.')) {
    const second = parseInt(ip.split('.')[1]);
    if (second >= 16 && second <= 31) {
      return true;
    }
  }
  if (ip.startsWith('192.168.')) {
    return true;
  }
  return false;
}

function getKey(ip) {
  const isInternalNet = internalNet(ip);
  return isInternalNet ? 'internal' : ip;
}

function generateId(room) {
  // 8 位十六进制（32bit 随机），并在当前房间内真实查重
  let id = crypto.randomBytes(4).toString('hex');
  while (room.some(u => u.id === id)) {
    id = crypto.randomBytes(4).toString('hex');
  }
  return id;
}

function registerUser(ip, socket, cookieHeader) {
  const key = getKey(ip);
  if (!data[key]) {
    data[key] = [];
  }
  const room = data[key];
  const id = generateId(room);
  const nickname = getCookieValue(cookieHeader);
  room.push({ id, socket, targets: {}, nickname });
  return id;
}

function unregisterUser(ip, id) {
  const key = getKey(ip);
  const room = data[key];
  if (room) {
    const before = room.length;
    data[key] = room.filter(u => u.id !== id);
    return data[key].length !== before;
  }
  return false;
}

function getUserList(ip) {
  const key = getKey(ip);
  const room = data[key]
  return room ?? []
}

function getUser(ip, uid) {
  const key = getKey(ip);
  const room = data[key]
  return room.find(user => user.id === uid)
}

function updateNickname(ip, id, nickname) {
  const key = getKey(ip);
  const room = data[key];
  if (room) {
    const user = room.find(user => user.id === id);
    if (user) {
      // 服务端兜底清洗：去控制字符、限长20，防止异常昵称
      if (typeof nickname !== 'string') return false;
      nickname = nickname.replace(/[\u0000-\u001f\u007f]/g, '').trim().substring(0, 20);
      if (!nickname) return false;
      user.nickname = nickname;
      return true;
    }
  }
  return false;
}

module.exports = { registerUser, unregisterUser, getUserList, getUser, updateNickname }
