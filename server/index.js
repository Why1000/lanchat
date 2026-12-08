/**
 * 内网快传聊天室 - 服务端
 * 基于 open source 项目 internal-chat 改造（MIT License）
 * 改造内容：网页静态服务 + WebSocket 信令合并为单进程，一个端口搞定，无需 nginx
 *
 * 信令协议与原版完全一致：
 *  下行 1001 分配id / 1002 房间成员 / 1003 进房通知 / 1004 candidate / 1005 offer / 1006 answer / 1007 昵称更新
 *  上行 9001 candidate / 9002 offer / 9003 answer / 9004 更新昵称 / 9999 心跳
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const WebSocket = require('ws');
const service = require('./data');
const { listLanAddresses, normalizeIp, sameSubnet } = require('./netutil');
const mdns = require('./mdns');

const originalLog = console.log;
console.log = function () {
  const date = new Date();
  const pad = (num) => String(num).padStart(2, '0');
  const ms = String(date.getMilliseconds()).padStart(3, '0');
  const timestamp = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${ms}`;
  originalLog.apply(console, [`[${timestamp}]`, ...arguments]);
};

// 端口：命令行参数 > 环境变量 > 默认 8080
const PORT = parseInt(process.argv[2] || process.env.PORT || 8080, 10);
const WWW_ROOT = path.join(__dirname, '..', 'www');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
};

// ---------- 静态网页服务 ----------
const httpServer = http.createServer((req, res) => {
  let urlPath;
  try {
    // 畸形编码（如 /%）会抛 URIError，必须兜住
    urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
  } catch (e) {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('Bad Request');
  }

  // ---------- 自动协调接口：供前端选择/切换可达地址 ----------
  if (urlPath === '/api/net' || urlPath === '/api/ping') {
    if (urlPath === '/api/ping') {
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'Access-Control-Allow-Origin': '*'
      });
      return res.end(JSON.stringify({ ok: true, ts: Date.now() }));
    }
    const addresses = listLanAddresses().map(item => item.address);
    const client = normalizeIp(req.socket.remoteAddress);
    const preferred = addresses.find(ip => sameSubnet(ip, client)) || '';
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'Access-Control-Allow-Origin': '*'
    });
    return res.end(JSON.stringify({
      port: PORT,
      hostname: os.hostname(),
      mdns: mdns.isRunning() ? mdns.names : [],
      addresses,
      client,
      preferred
    }));
  }

  if (urlPath === '/') urlPath = '/index.html';

  // 防目录穿越：必须落在网页目录内部（含分隔符判断，防止 wwwx 同级目录绕过）
  const filePath = path.normalize(path.join(WWW_ROOT, urlPath));
  if (filePath !== WWW_ROOT && !filePath.startsWith(WWW_ROOT + path.sep)) {
    res.writeHead(403);
    return res.end('Forbidden');
  }

  fs.readFile(filePath, (err, buf) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('404 Not Found');
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    res.end(buf);
  });
});

// ---------- WebSocket 信令服务 ----------
const wss = new WebSocket.Server({ server: httpServer });

// 进程级兜底：任何未捕获异常只记录日志，绝不让服务退出
process.on('uncaughtException', (err) => {
  console.error('未捕获异常（服务保持运行）:', err);
});
process.on('unhandledRejection', (err) => {
  console.error('未处理的Promise rejection（服务保持运行）:', err);
});

const SEND_TYPE_REG = '1001'; // 注册后发送用户id
const SEND_TYPE_ROOM_INFO = '1002'; // 发送房间信息
const SEND_TYPE_JOINED_ROOM = '1003'; // 加入房间后的通知，比如对于新进用户，Ta需要开始连接其他人
const SEND_TYPE_NEW_CANDIDATE = '1004'; // candidate
const SEND_TYPE_NEW_CONNECTION = '1005'; // new connection
const SEND_TYPE_CONNECTED = '1006'; // connected
const SEND_TYPE_NICKNAME_UPDATED = '1007'; // 昵称更新通知

const RECEIVE_TYPE_NEW_CANDIDATE = '9001'; // candidate
const RECEIVE_TYPE_NEW_CONNECTION = '9002'; // new connection
const RECEIVE_TYPE_CONNECTED = '9003'; // connected
const RECEIVE_TYPE_KEEPALIVE = '9999'; // keep-alive
const RECEIVE_TYPE_UPDATE_NICKNAME = '9004'; // 更新昵称请求

httpServer.listen(PORT, '0.0.0.0', () => {
  const ips = listLanAddresses().map(item => item.address);
  const mdnsNames = mdns.start();
  console.log('==============================================');
  console.log('  内网快传聊天室 服务已启动');
  console.log(`  本机访问:   http://localhost:${PORT}`);
  ips.forEach(ip => console.log(`  局域网访问: http://${ip}:${PORT}`));
  if (mdnsNames.length) {
    console.log(`  通用入口:   http://${mdnsNames[0]}:${PORT}  (mDNS，自动选择可用地址)`);
  }
  console.log('  其他设备用浏览器打开上面的局域网地址即可');
  console.log('==============================================');
});

wss.on('connection', (socket, request) => {
  // 直连场景不信任任何可伪造的请求头，只用 TCP 层真实地址
  var ip = socket._socket.remoteAddress.split("::ffff:").join("") || 'unknown';
  const currentId = service.registerUser(ip, socket, request.headers.cookie);
  // 心跳探活初始状态
  socket.isAlive = true;
  socket.on('pong', heartbeat);
  // 向客户端发送自己的id
  socketSend_UserId(socket, currentId);

  console.log(`${currentId}@${ip} connected`);

  service.getUserList(ip).forEach(user => {
    socketSend_RoomInfo(user.socket, ip);
  });

  socketSend_JoinedRoom(socket, currentId);

  socket.on('message', (msg, isBinary) => {
    // 整段消息处理兜底：任何客户端异常输入都不允许影响服务
    try {
      handleMessage(socket, ip, msg);
    } catch (e) {
      console.error('处理消息出错:', e.message);
    }
  });

  socket.on('close', () => {
    service.unregisterUser(ip, currentId);
    service.getUserList(ip).forEach(user => {
      socketSend_RoomInfo(user.socket, ip);
    });
    console.log(`${currentId}@${ip} disconnected`);
  });

  socket.on('error', () => {
    service.unregisterUser(ip, currentId);
    service.getUserList(ip).forEach(user => {
      socketSend_RoomInfo(user.socket, ip);
    });
    console.log(`${currentId}@${ip} disconnected`);
  });
});

// 心跳探活：30 秒一轮 ping/pong，浏览器异常崩溃的连接会被主动剔除
function heartbeat() {
  this.isAlive = true;
}
setInterval(() => {
  wss.clients.forEach(socket => {
    if (socket.isAlive === false) {
      socket.terminate();
      return;
    }
    socket.isAlive = false;
    socket.ping();
  });
}, 30000);

function handleMessage(socket, ip, msg) {
  const msgStr = msg.toString();
  if (!msgStr || msgStr.length > 1024 * 10) {
    return;
  }
  let message = null;
  try {
    message = JSON.parse(msgStr);
  } catch (e) {
    console.error('Invalid JSON', msgStr);
    message = null;
  }
  if (!message) return;

  const { uid, targetId, type, data } = message;
  if (!type || !uid || !targetId) {
    return null;
  }
  // 中继类消息必须携带 data，防止下游取属性时抛异常
  const RELAY_TYPES = [RECEIVE_TYPE_NEW_CANDIDATE, RECEIVE_TYPE_NEW_CONNECTION, RECEIVE_TYPE_CONNECTED];
  if (RELAY_TYPES.includes(type) && (data == null || typeof data !== 'object')) {
    return;
  }
  const me = service.getUser(ip, uid);
  const target = service.getUser(ip, targetId);
  if (!me || !target) {
    return;
  }

  if (type === RECEIVE_TYPE_NEW_CANDIDATE) {
    socketSend_Candidate(target.socket, { targetId: uid, candidate: data.candidate });
    return;
  }
  if (type === RECEIVE_TYPE_NEW_CONNECTION) {
    socketSend_ConnectInvite(target.socket, { targetId: uid, offer: data.targetAddr });
    return;
  }
  if (type === RECEIVE_TYPE_CONNECTED) {
    socketSend_Connected(target.socket, { targetId: uid, answer: data.targetAddr });
    return;
  }
  if (type === RECEIVE_TYPE_KEEPALIVE) {
    return;
  }
  if (type === RECEIVE_TYPE_UPDATE_NICKNAME) {
    const success = service.updateNickname(ip, uid, data && data.nickname);
    if (success) {
      // 通知所有用户昵称更新
      service.getUserList(ip).forEach(user => {
        socketSend_NicknameUpdated(user.socket, { id: uid, nickname: data.nickname });
      });
    }
    return;
  }
}

function send(socket, type, data) {
  socket.send(JSON.stringify({ type, data }));
}

function socketSend_UserId(socket, id) {
  send(socket, SEND_TYPE_REG, { id });
}
function socketSend_RoomInfo(socket, ip, currentId) {
  const result = service.getUserList(ip).map(user => ({
    id: user.id,
    nickname: user.nickname
  }));
  send(socket, SEND_TYPE_ROOM_INFO, result);
}
function socketSend_JoinedRoom(socket, id) {
  send(socket, SEND_TYPE_JOINED_ROOM, { id });
}

function socketSend_Candidate(socket, data) {
  send(socket, SEND_TYPE_NEW_CANDIDATE, data);
}

function socketSend_ConnectInvite(socket, data) {
  send(socket, SEND_TYPE_NEW_CONNECTION, data);
}

function socketSend_Connected(socket, data) {
  send(socket, SEND_TYPE_CONNECTED, data);
}

function socketSend_NicknameUpdated(socket, data) {
  send(socket, SEND_TYPE_NICKNAME_UPDATED, data);
}
