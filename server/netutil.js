/**
 * 网络信息工具：列出局域网地址、判断客户端与某地址是否同网段。
 * 供 HTTP 接口（/api/net）和 mDNS 自动发现共用。
 */
const os = require('os');

// 容器、虚拟网卡不参与局域网访问与 mDNS 广播
const IGNORE_IFACE = /^(docker|br-|veth|virbr|vmnet|tun|tap|lxc|cni)/i;

function listLanAddresses() {
  const out = [];
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    if (IGNORE_IFACE.test(name)) continue;
    for (const net of nets[name] || []) {
      if (net.family !== 'IPv4' || net.internal) continue;
      if (net.address.startsWith('169.254.')) continue;
      out.push({ iface: name, address: net.address });
    }
  }
  return out;
}

function normalizeIp(ip) {
  if (!ip) return '';
  return String(ip).replace(/^::ffff:/, '');
}

// 按 /24 判断是否同网段，用于给客户端推荐同网段的服务地址
function sameSubnet(a, b) {
  const pa = String(a || '').split('.');
  const pb = String(b || '').split('.');
  return pa.length === 4 && pb.length === 4 &&
    pa[0] === pb[0] && pa[1] === pb[1] && pa[2] === pb[2];
}

module.exports = { listLanAddresses, normalizeIp, sameSubnet };
