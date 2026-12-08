/**
 * 极简 mDNS 应答器（零依赖）
 * 让设备用一个固定名字访问本服务，并能按设备所在网段自动拿到可用地址：
 *   hinas.local / lanchat.local  ->  同时返回 192.168.3.15 与 192.168.4.15
 * 同一二层内，手机连哪个热点都能解析到对应网段地址，浏览器会自动使用可连通的那个。
 *
 * 只应答 A 记录查询，不参与任何其他 mDNS 服务。
 */
const dgram = require('dgram');
const { listLanAddresses, sameSubnet } = require('./netutil');

const MDNS_ADDR = '224.0.0.251';
const MDNS_PORT = 5353;
const TTL = 120;
const NAMES = ['hinas.local', 'lanchat.local'];

let socket = null;
let announceTimer = null;

function encodeName(name) {
  const parts = String(name).split('.').filter(Boolean);
  const chunks = [];
  for (const part of parts) {
    const buf = Buffer.from(part, 'utf8');
    chunks.push(Buffer.from([buf.length]), buf);
  }
  chunks.push(Buffer.from([0]));
  return Buffer.concat(chunks);
}

// 解析查询中的第一个问题（名字 + 类型 + 问题结束位置）
function parseQuestion(msg) {
  if (msg.length < 12) return null;
  const flags = msg.readUInt16BE(2);
  if (flags & 0x8000) return null; // 是应答不是查询
  if (msg.readUInt16BE(4) < 1) return null;
  let offset = 12;
  const labels = [];
  while (offset < msg.length) {
    const len = msg[offset];
    if (len === 0) { offset += 1; break; }
    if ((len & 0xc0) === 0xc0) { offset += 2; break; }
    labels.push(msg.slice(offset + 1, offset + 1 + len).toString('utf8'));
    offset += 1 + len;
  }
  if (offset + 4 > msg.length) return null;
  const qtype = msg.readUInt16BE(offset);
  return { name: labels.join('.').toLowerCase(), qtype, questionEnd: offset + 4 };
}

function buildResponse(query, ips) {
  if (!query || !ips.length) return null;
  const parsed = parseQuestion(query);
  if (!parsed) return null;
  const questionEnd = parsed.questionEnd;
  const question = query.slice(12, questionEnd);

  const header = Buffer.alloc(12);
  header.writeUInt16BE(0, 0);
  header.writeUInt16BE(0x8400, 2); // 应答 + 权威
  header.writeUInt16BE(1, 4);      // QDCOUNT：回显问题，兼容性最好
  header.writeUInt16BE(ips.length, 6);
  header.writeUInt16BE(0, 8);
  header.writeUInt16BE(0, 10);

  const records = ips.map(ip => {
    const rec = Buffer.alloc(16);
    rec.writeUInt16BE(0xc00c, 0); // 名字指针：指向偏移 12 处的问题名
    rec.writeUInt16BE(1, 2);      // TYPE A
    rec.writeUInt16BE(0x8001, 4); // CLASS IN + cache-flush
    rec.writeUInt32BE(TTL, 6);
    rec.writeUInt16BE(4, 10);
    ip.split('.').forEach((v, i) => { rec[12 + i] = parseInt(v, 10) || 0; });
    return rec;
  });

  return Buffer.concat([header, question, ...records]);
}

// 同网段地址排前面：设备在 192.168.4.x 时优先拿到 192.168.4.15
function orderForClient(ips, clientIp) {
  if (!clientIp) return ips;
  const near = ips.filter(ip => sameSubnet(ip, clientIp));
  const far = ips.filter(ip => !sameSubnet(ip, clientIp));
  return near.concat(far);
}

function currentIps() {
  const seen = new Set();
  const list = [];
  for (const item of listLanAddresses()) {
    if (seen.has(item.address)) continue;
    seen.add(item.address);
    list.push(item.address);
  }
  return list;
}

function multicast(buf) {
  if (!socket || !buf) return;
  try {
    socket.send(buf, 0, buf.length, MDNS_PORT, MDNS_ADDR);
  } catch (e) { /* 网络抖动不影响主服务 */ }
}

// 主动广播：让设备尽快建立缓存（同时携带两个地址）
function announce() {
  const ips = currentIps();
  for (const name of NAMES) {
    const fakeQuery = Buffer.concat([
      Buffer.from([0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0]),
      encodeName(name),
      Buffer.from([0, 1, 0, 1])
    ]);
    const resp = buildResponse(fakeQuery, ips);
    if (resp) multicast(resp);
  }
}

function start() {
  if (socket) return NAMES;
  if (!currentIps().length) return [];
  socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  socket.on('error', (err) => {
    console.error('mDNS 服务异常（主服务不受影响）:', err.message);
  });
  socket.on('message', (msg, rinfo) => {
    try {
      const q = parseQuestion(msg);
      if (!q || !NAMES.includes(q.name)) return;
      if (q.qtype !== 1 && q.qtype !== 255) return;
      const ips = orderForClient(currentIps(), rinfo.address);
      const resp = buildResponse(msg, ips);
      if (!resp) return;
      multicast(resp);
      // 老式单播查询（源端口不是 5353）需要单播回复
      if (rinfo.port !== MDNS_PORT) {
        socket.send(resp, 0, resp.length, rinfo.port, rinfo.address);
      }
    } catch (e) { /* 忽略畸形报文 */ }
  });
  socket.bind(MDNS_PORT, () => {
    try {
      socket.setMulticastTTL(1);
      socket.addMembership(MDNS_ADDR);
    } catch (e) {
      console.error('mDNS 加入组播失败:', e.message);
    }
    announce();
    announceTimer = setInterval(announce, 60000);
    if (announceTimer.unref) announceTimer.unref();
    console.log('mDNS 已启动:', NAMES.join(' / '));
  });
  return NAMES;
}

function isRunning() {
  return !!socket;
}

module.exports = { start, isRunning, names: NAMES };
