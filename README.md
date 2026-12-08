# lanchat

面向局域网（HiNAS / 小型 Linux 服务器）的网页聊天与点对点文件互传工具。

无需安装 App、无需注册账号，手机或电脑打开浏览器即可加入同一个聊天室；文字、图片、视频和文件通过 WebRTC DataChannel 在设备之间直传，服务端只负责页面托管与 WebRTC 信令，**不保存、不中转任何聊天内容和文件**。

适合家庭 NAS、小型办公室、宿舍等可信局域网环境。

![lanchat 界面预览](assets/screenshot.png)

---

## 目录

- [功能特性](#功能特性)
- [技术架构](#技术架构)
- [目录结构](#目录结构)
- [快速开始](#快速开始)
- [HiNAS 部署指南](#hinas-部署指南)
- [配置说明](#配置说明)
- [使用说明](#使用说明)
- [常见问题](#常见问题)
- [开发与文档](#开发与文档)
- [安全说明](#安全说明)
- [开源致谢与许可](#开源致谢与许可)

---

## 功能特性

| 模块 | 能力 |
| --- | --- |
| 设备发现 | WebSocket 房间广播、在线设备列表、连接状态显示 |
| 昵称 | 首次进入引导、设置页修改、Cookie 持久化、服务端清洗 |
| 文字消息 | 回车/按钮发送、链接自动识别、一键复制、全屏阅读 |
| 文件传输 | 拖拽、粘贴、多选、分块传输、进度、取消、缺失块重传 |
| 图片/视频 | 缩略图、视频内嵌播放、图片缩放预览（10%~500%） |
| 多设备 | 批量勾选、预设绑定、按绑定列表一键发送 |
| 会话历史 | IndexedDB 本地持久化，刷新保留、重新进入清空 |
| 主题 | 白色默认背景、6 种预设、自定义取色、深浅主题自动适配 |
| 网络适配 | mDNS 通用入口、多地址自动切换、双网段辅助 IP |
| 移动端 | 键盘视口稳定、回车提交不位移、横向滚动设备条 |

### 典型场景

- 手机与电脑之间互传照片、视频、安装包；
- NAS 上临时分享文件，不占用 NAS 存储；
- 家庭局域网内多设备文字沟通；
- 多 WiFi 热点环境下（如第二台路由器）仍能访问。

---

## 技术架构

```
                        ┌──────────────────────────────┐
                        │        HiNAS / Linux         │
                        │  lanchat (Node.js, :8080)    │
                        │  ├─ HTTP 静态页面 / www      │
                        │  ├─ WebSocket 信令           │
                        │  ├─ /api/net /api/ping       │
                        │  └─ mDNS 应答 (:5353)        │
                        └───────────┬──────────────────┘
                                    │ 局域网
              ┌─────────────────────┼─────────────────────┐
              │                     │                     │
        ┌─────┴─────┐         ┌─────┴─────┐         ┌─────┴─────┐
        │  电脑浏览器 │         │  手机浏览器 │         │  平板浏览器 │
        └─────┬─────┘         └─────┬─────┘         └─────┬─────┘
              └──────── WebRTC DataChannel（P2P 直传）──────┘
```

### 组成

| 组件 | 职责 |
| --- | --- |
| `server/index.js` | HTTP 静态服务、WebSocket 信令、心跳、`/api/net`、`/api/ping` |
| `server/data.js` | 房间划分、用户注册/注销、昵称清洗、ID 生成 |
| `server/netutil.js` | 局域网地址枚举、同网段判断 |
| `server/mdns.js` | 零依赖 mDNS 应答，提供 `hinas.local` / `lanchat.local` |
| `www/index.js` | 前端主逻辑：信令、消息、文件、主题、存储、移动端适配 |
| `www/xchatuser.js` | 单设备 WebRTC 连接与文件分块传输协议 |
| `www/style.css` | 主题变量、布局、组件与响应式样式 |

### 数据流

1. 浏览器连接同源 WebSocket，服务端下发用户 ID 与房间成员；
2. 设备之间通过信令交换 SDP / ICE，建立 WebRTC DataChannel；
3. 文字与文件全部走 DataChannel 点对点传输，不经过服务端；
4. 聊天记录仅写入当前浏览器的 IndexedDB，服务端不落盘；
5. 服务端负责静态页面、设备发现、昵称同步与地址协调。

### 技术栈

- 服务端：Node.js ≥ 14，`ws`，原生 `http`
- 前端：原生 HTML / CSS / JavaScript，无框架、无构建步骤
- 传输：WebRTC DataChannel，`iceServers: []`（局域网直连）
- 存储：IndexedDB、localStorage、Cookie
- 部署：systemd（`lanchat.service`）

---

## 目录结构

```
lanchat/
├─ server/
│  ├─ index.js          # HTTP + WebSocket 信令入口
│  ├─ data.js           # 房间与用户数据
│  ├─ netutil.js        # 网络地址工具
│  ├─ mdns.js           # mDNS 通用入口
│  └─ package.json
├─ www/
│  ├─ index.html        # 页面结构
│  ├─ index.js          # 前端主逻辑
│  ├─ xchatuser.js      # WebRTC 与文件传输
│  ├─ qrcode.js         # 二维码生成
│  └─ style.css         # 主题与响应式样式
├─ deploy.sh            # HiNAS 一键部署脚本
├─ 开发文档.md
├─ HiNAS部署说明.md
└─ 使用说明.md
```

---

## 快速开始

### 环境要求

| 项目 | 要求 |
| --- | --- |
| Node.js | ≥ 14（已验证 v18.19.0） |
| npm | 随 Node 附带 |
| 端口 | 8080/TCP（可修改） |
| 浏览器 | 支持 WebRTC、IndexedDB 的现代浏览器 |
| 网络 | 设备与服务器在同一局域网 |

### 本地运行

```bash
cd server
npm install
node index.js            # 默认 8080
node index.js 9000       # 指定端口
```

启动后访问：

- 本机：`http://localhost:8080`
- 局域网其它设备：`http://<服务器IP>:8080`

### 验证

```bash
curl -s -o /dev/null -w "%{http_code}\n" http://127.0.0.1:8080/   # 200
curl -s http://127.0.0.1:8080/api/net
```

用两台设备打开页面，确认双方出现在「在线设备」，即可互发文字与文件。

---

## HiNAS 部署指南

以下步骤已在玩客云 HiNAS（Ubuntu 20.04 armv7l，Node v18.19.0）验证。

### 1. 准备

```bash
# SSH 登录 NAS
ssh root@<NAS_IP>

# 检查环境
node -v                 # ≥ 14
ss -tlnp | grep 8080    # 应无输出
df -h /                 # 建议 ≥ 50 MB 可用
free -m
```

建议在主路由为 NAS 做 DHCP 地址保留（例如固定为 `192.168.3.15`），避免重启后地址变化。

### 2. 上传代码

在开发机项目上一级目录执行：

```bash
scp -r ./lanchat root@<NAS_IP>:/tmp/lanchat
```

或直接在 NAS 上：

```bash
git clone https://github.com/Why1000/lanchat.git /tmp/lanchat
```

### 3. 一键部署

```bash
cd /tmp/lanchat
sudo bash deploy.sh

# 自定义端口
sudo PORT=9000 bash deploy.sh
```

脚本会自动完成：

1. 检查 Node.js；
2. 停止旧服务、检查端口占用；
3. 复制 `server/`、`www/` 到 `/opt/lanchat`；
4. 缺失依赖时执行 `npm install`；
5. 注册 `lanchat.service` 并设置开机自启；
6. 本机验证并打印访问地址。

### 4. 手动部署（可选）

```bash
sudo mkdir -p /opt/lanchat
sudo cp -r server www /opt/lanchat/
cd /opt/lanchat/server
sudo npm install --omit=dev --no-audit --no-fund
```

```bash
sudo tee /etc/systemd/system/lanchat.service >/dev/null <<'EOF'
[Unit]
Description=LanChat - 局域网聊天与文件互传
After=network.target

[Service]
WorkingDirectory=/opt/lanchat/server
ExecStart=/usr/bin/node /opt/lanchat/server/index.js 8080
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
EOF

sudo systemctl daemon-reload
sudo systemctl enable --now lanchat
sudo systemctl status lanchat --no-pager
```

> `ExecStart` 中的 Node 路径需与实际一致，可用 `command -v node` 查询。

### 5. 双网段 / 多热点（可选）

当存在第二台路由器、其热点下发 `192.168.4.x/24` 时，为 NAS 增加辅助地址：

```bash
sudo ip addr replace 192.168.4.15/24 dev eth0
```

并注册开机自启：

```bash
sudo tee /etc/systemd/system/lanchat-secondary-ip.service >/dev/null <<'EOF'
[Unit]
Description=Add secondary LAN IP 192.168.4.15 for LanChat cross-hotspot access
After=network-online.target
Wants=network-online.target

[Service]
Type=oneshot
ExecStart=/sbin/ip addr replace 192.168.4.15/24 dev eth0
RemainAfterExit=yes

[Install]
WantedBy=multi-user.target
EOF

sudo systemctl daemon-reload
sudo systemctl enable --now lanchat-secondary-ip
```

访问方式：

- 主网段：`http://192.168.3.15:8080`
- 第二热点：`http://192.168.4.15:8080`
- 通用入口：`http://hinas.local:8080`（按设备网段自动返回可用地址）

### 6. 部署验证

```bash
systemctl is-active lanchat          # active
systemctl is-enabled lanchat         # enabled
ss -tlnp | grep 8080                 # 0.0.0.0:8080
curl -s -o /dev/null -w "%{http_code}\n" http://127.0.0.1:8080/
```

页面功能检查：

- [ ] 页面正常加载，默认白色背景
- [ ] 两台设备互相可见
- [ ] 文字、图片、文件发送正常
- [ ] 刷新后历史保留，重新打开后清空
- [ ] 背景色、设备绑定刷新后保持
- [ ] 重启 NAS 后服务自动恢复

### 7. 更新与回滚

```bash
# 备份
sudo tar czf /root/lanchat-backup-$(date +%F-%H%M).tar.gz \
  /opt/lanchat /etc/systemd/system/lanchat.service

# 更新：上传新代码后重新部署
cd /tmp/lanchat-new && sudo bash deploy.sh

# 回滚
sudo systemctl stop lanchat
sudo tar xzf /root/lanchat-backup-YYYY-MM-DD-HHMM.tar.gz -C /
sudo systemctl start lanchat
```

> 修改前端资源时请同步提升 `www/index.html` 中的 `?v=N`，避免浏览器缓存旧文件。

完整部署、排障与运维命令见 [HiNAS部署说明.md](HiNAS部署说明.md)。

---

## 配置说明

### 服务端

| 配置 | 方式 | 默认值 |
| --- | --- | --- |
| 端口 | `node index.js <port>` / `PORT=9000` | 8080 |
| 静态目录 | 固定为 `../www` | - |
| WebSocket 消息上限 | 固定 | 10 KB |
| 心跳 | 固定 | 30 秒 |
| mDNS 名称 | 固定 | `hinas.local`、`lanchat.local` |

### 浏览器端

| 键 | 存储 | 说明 |
| --- | --- | --- |
| `nickname` | Cookie | 昵称，有效期 1 年 |
| `lanchat_bg_color` | localStorage | 背景颜色 |
| `lanchat_bound_devices` | localStorage | 已绑定设备昵称 |
| `lanchat_db/messages` | IndexedDB | 本地聊天记录 |

---

## 使用说明

1. 打开页面，首次进入设置昵称（也可稍后在「设置」中修改）；
2. 其他设备打开同一地址后出现在「在线设备」；
3. 输入文字按回车发送，点击文字可全屏阅读；
4. 点击「发文件」、拖拽或 `Ctrl+V` 发送文件；
5. 勾选设备可绑定发送目标，后续发文件无需重复选择；
6. 工具栏「设置」可修改昵称与背景颜色。

---

## 常见问题

| 问题 | 排查方向 |
| --- | --- |
| 页面无法访问 | 服务是否运行、端口是否监听、设备是否同一局域网 |
| 手机连第二热点打不开 | 使用 `http://192.168.4.15:8080` 或 `hinas.local` |
| 设备在线但一直连接中 | AP 隔离、跨网段路由、浏览器 WebRTC 支持 |
| 文件发送失败 | 接收方网页需保持打开，同时只能接收一个文件 |
| 修改后页面没变化 | 提升 `?v=N` 并强制刷新 |
| mDNS 无法解析 | Android 浏览器支持不完整，改用 IP 访问 |

更多排查见 [HiNAS部署说明.md](HiNAS部署说明.md) 第 7 章。

---

## 开发与文档

- [开发文档](开发文档.md)：架构、信令协议、文件传输协议、前端模块、测试与已知限制
- [HiNAS 部署说明](HiNAS部署说明.md)：环境准备、分步部署、升级回滚、故障排查
- [使用说明](使用说明.md)：面向普通用户的操作说明

代码无构建步骤，修改 `www/` 后提升版本号并重新部署即可。

---

## 安全说明

- 所有用户输入在插入页面前转义，防存储型 XSS；
- 静态服务做目录穿越校验，WebSocket 消息限制大小；
- 项目无鉴权，仅建议在可信局域网使用，不要直接暴露到公网；
- 服务端不保存聊天内容与文件，数据仅存在于各浏览器本地。

---

## 开源致谢与许可

本项目基于 [sunzsh/internal-chat](https://github.com/sunzsh/internal-chat)（MIT License）改造，感谢原作者。

修改后的代码同样以 [MIT License](LICENSE) 发布。
