# lanchat HiNAS 平台部署说明

> 适用平台：HiNAS（玩客云，Ubuntu 20.04 / armv7l）
> 部署对象：lanchat（Node.js + 静态页面 + WebSocket 信令）
> 文档目标：从零开始，按本文档可独立完成安装、验证、升级与回滚

---

## 1. 部署前准备

### 1.1 环境要求

| 项目 | 最低要求 | 已验证环境 |
| --- | --- | --- |
| 设备 | HiNAS / 玩客云（armv7） | 玩客云，Ubuntu 20.04 armv7l |
| CPU / 内存 | 单核 / 256 MB | 单核 / 990 MB（可用约 590 MB） |
| 磁盘 | 50 MB 可用 | 根分区剩余约 4 GB |
| Node.js | ≥ 14 | v18.19.0 |
| npm | 随 Node 附带 | 随 v18 附带 |
| 端口 | 8080/TCP（可改） | 8080 |
| 网络 | 与手机/电脑同一局域网 | `192.168.3.0/24` |
| 浏览器 | 支持 WebRTC / IndexedDB | Chrome、Edge、Android 浏览器 |

> 项目为纯 JavaScript，无原生模块，因此 armv7 架构无需编译，直接运行。

### 1.2 依赖检查

通过 SSH 登录 NAS（以下命令均在 NAS 上执行）：

```bash
# 系统与架构
uname -a
cat /etc/os-release

# Node / npm
node -v
npm -v

# 端口占用（8080 应无输出）
ss -tlnp | grep 8080

# 资源
free -m
df -h /
```

判断标准：

- `node -v` 输出 ≥ `v14`；
- `ss` 无 8080 监听；
- 根分区可用空间 ≥ 50 MB；
- 内存可用 ≥ 100 MB。

如果 Node 未安装或版本过低，见第 7 章「依赖安装失败」。

### 1.3 网络与系统准备

1. **固定 NAS 地址**：在主路由 DHCP 中为 NAS 做地址保留（当前为 `192.168.3.15`），避免重启后 IP 变化导致书签失效。
2. **记录访问地址**：后续统一用 `http://<NAS_IP>:<PORT>` 访问。
3. **确认 SSH 可用**：部署机可执行 `ssh root@<NAS_IP>`。
4. **关闭冲突进程**：若 8080 被旧版本占用，先停止：
   ```bash
   systemctl stop lanchat 2>/dev/null || true
   pkill -f '/opt/lanchat/server/index.js' 2>/dev/null || true
   ```
5. **时间同步**（可选但建议）：`timedatectl status`，避免 Cookie / 日志时间异常。

### 1.4 关于「平台创建应用」的对应关系

HiNAS 为 Linux 设备，没有云平台式的「创建应用」表单，应用以 **systemd 服务**的形式注册。概念对应如下：

| 通用平台概念 | HiNAS 实际落地 |
| --- | --- |
| 创建应用 | 注册 `/etc/systemd/system/lanchat.service` |
| 上传代码 | `scp` / `rsync` / `git` 到 NAS |
| 安装依赖 | 使用随包 `node_modules`，缺失时 `npm install` |
| 配置环境变量 | 部署脚本的 `PORT`，写入 systemd 启动参数 |
| 启动服务 | `systemctl start/restart lanchat` |
| 查看日志 | `journalctl -u lanchat` |
| 应用域名 | `http://<NAS_IP>:8080` 或 `http://hinas.local:8080` |

> 若你的 HiNAS 使用 Docker / 应用中心，也可将本项目作为 Node 应用容器运行；本文档以已验证的原生 systemd 方式为主。

### 1.5 配置文件准备

部署前确认以下文件存在且完整：

| 文件 | 作用 | 检查点 |
| --- | --- | --- |
| `server/index.js` | HTTP + WS 服务入口 | `node --check` 通过 |
| `server/data.js` | 房间与用户数据 | 无需修改 |
| `server/netutil.js` | 局域网地址枚举 | 无需修改 |
| `server/mdns.js` | mDNS 通用入口 | 可选，失败不影响主服务 |
| `server/package.json` | 依赖声明（`ws`） | 存在 `dependencies.ws` |
| `server/node_modules/ws/` | 随包依赖 | 存在可离线部署 |
| `www/index.html` | 页面入口 | 资源版本号 `?v=N` |
| `www/index.js` / `xchatuser.js` / `qrcode.js` / `style.css` | 前端资源 | 与 `index.html` 版本号一致 |
| `deploy.sh` | 一键部署脚本 | 可执行、LF 换行 |

无需 `.env` 文件；服务端唯一可配置项是端口。

---

## 2. 部署方式一：一键脚本（推荐）

### 2.1 Windows 开发机打包上传

在项目根目录（`lanchat` 的上一级）执行：

```powershell
# 上传整个项目目录到 NAS 临时目录
scp -r ".\lanchat" root@192.168.3.15:/tmp/lanchat
```

说明：

- `lanchat` 目录内已包含 `server/node_modules`，可离线部署；
- 路径含空格或中文时务必加引号；
- 若使用 Git，也可在 NAS 上 `git clone` 后进入目录执行脚本。

### 2.2 在 NAS 上执行部署

```bash
ssh root@192.168.3.15
cd /tmp/lanchat
sudo bash deploy.sh

# 如需自定义端口
sudo PORT=9000 bash deploy.sh
```

脚本自动完成：

1. 检查 Node.js（缺失时尝试 `apt-get install nodejs`）；
2. 停止旧服务并检查端口占用；
3. 复制 `server/`、`www/` 到 `/opt/lanchat`；
4. 缺失依赖时执行 `npm install --omit=dev`；
5. 注册并启动 `lanchat.service`，设置开机自启；
6. 本机 `curl` 验证并打印所有访问地址。

看到 `>> 服务验证通过` 与地址列表即部署成功。

### 2.3 修改端口

```bash
sudo PORT=9000 bash deploy.sh
```

脚本会将端口写入 systemd 的 `ExecStart`，无需手工编辑。部署后验证：

```bash
ss -tlnp | grep 9000
curl -s -o /dev/null -w "%{http_code}\n" http://127.0.0.1:9000/
```

---

## 3. 部署方式二：手动分步部署

适合需要自定义安装目录、或 `deploy.sh` 无法执行的环境。

### 3.1 步骤 1：上传并校验代码

```bash
mkdir -p /tmp/lanchat
# 从开发机上传后，在 NAS 上：
cd /tmp/lanchat
node --check server/index.js
node --check www/index.js
node --check www/xchatuser.js
```

### 3.2 步骤 2：安装程序文件

```bash
sudo mkdir -p /opt/lanchat
sudo cp -r server www /opt/lanchat/
sudo chmod +x /opt/lanchat/server/index.js
```

确认目录：

```bash
ls /opt/lanchat
# server  www
ls /opt/lanchat/server/node_modules/ws
```

若依赖缺失：

```bash
cd /opt/lanchat/server
sudo npm install --omit=dev --no-audit --no-fund
```

### 3.3 步骤 3：创建应用（systemd 服务）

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
```

注意：

- `ExecStart` 的 Node 路径必须与实际一致：`command -v node`；
- 端口写在脚本参数中，修改端口时同步修改此处；
- 若 Node 在 `/usr/local/bin/node`，替换第一段路径。

### 3.4 步骤 4：配置环境变量（可选）

项目仅识别端口，推荐直接使用启动参数（见上）。如需以环境变量管理：

```bash
sudo mkdir -p /etc/lanchat
echo 'PORT=8080' | sudo tee /etc/lanchat/lanchat.env
```

```ini
# 在 [Service] 段增加
EnvironmentFile=/etc/lanchat/lanchat.env
ExecStart=/usr/bin/node /opt/lanchat/server/index.js ${PORT}
```

> systemd 的 `EnvironmentFile` 中变量会在 `ExecStart` 展开（需 systemd ≥ 236）。若不确定，直接写死端口更稳妥。

### 3.5 步骤 5：启动服务

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now lanchat
sudo systemctl status lanchat --no-pager
```

期望状态：`active (running)`。

### 3.6 步骤 6：查看日志

```bash
sudo journalctl -u lanchat -n 100 --no-pager
```

正常日志应包含：

```
内网快传聊天室 服务已启动
  本机访问:   http://localhost:8080
  局域网访问: http://192.168.3.15:8080
  通用入口:   http://hinas.local:8080  (mDNS，自动选择可用地址)
```

### 3.7 双网段辅助地址（可选）

存在第二台路由器、其热点下发 `192.168.4.x/24` 时，为 NAS 增加辅助地址：

```bash
sudo ip addr replace 192.168.4.15/24 dev eth0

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

验证：

```bash
ip -4 addr show eth0 | grep 192.168.4.15
curl -s -o /dev/null -w "%{http_code}\n" http://192.168.4.15:8080/
```

---

## 4. 部署后验证

### 4.1 服务端检查

```bash
systemctl is-active lanchat            # active
systemctl is-enabled lanchat           # enabled
ss -tlnp | grep 8080                   # 0.0.0.0:8080
curl -s -o /dev/null -w "%{http_code}\n" http://127.0.0.1:8080/   # 200
curl -s http://127.0.0.1:8080/api/net
curl -s http://127.0.0.1:8080/api/ping
```

`/api/net` 应返回 `addresses`、`client`、`preferred`、`mdns` 等字段。

### 4.2 局域网检查

在开发机执行：

```bash
curl -s -o /dev/null -w "%{http_code}\n" http://192.168.3.15:8080/
ping -c 3 192.168.3.15
```

### 4.3 页面功能检查

用两台设备（手机 + 电脑）打开 `http://<NAS_IP>:8080`，依次确认：

1. 页面正常加载，默认白色背景；
2. 首次进入可设置昵称，刷新后昵称保留；
3. 双方设备出现在「在线设备」；
4. 发送文字，双方实时收到；
5. 发送图片，可预览、缩放（10%~500%）、保存；
6. 发送文件，进度正常，接收后可下载；
7. 勾选设备后发送文件，不再弹出选择框；
8. 刷新页面，聊天记录仍在；关闭后重新打开，历史清空；
9. 设置中切换背景色，刷新后保持；
10. 点击长文字进入全屏阅读，Esc 可退出。

### 4.4 开机自启验证（建议）

```bash
sudo reboot
# 重启后
systemctl is-active lanchat
curl -s -o /dev/null -w "%{http_code}\n" http://127.0.0.1:8080/
```

### 4.5 多热点检查（如适用）

- 主网段设备访问 `http://192.168.3.15:8080`；
- 第二热点设备访问 `http://192.168.4.15:8080` 或 `http://hinas.local:8080`；
- 确认 4.x 设备能进入同一在线列表并互传。

---

## 5. 更新迭代

### 5.1 更新前备份

```bash
sudo tar czf /root/lanchat-backup-$(date +%F-%H%M).tar.gz \
  /opt/lanchat \
  /etc/systemd/system/lanchat.service \
  /etc/systemd/system/lanchat-secondary-ip.service 2>/dev/null || true
```

> 服务端无业务数据，备份程序与服务配置即可。聊天记录保存在各浏览器 IndexedDB，不受部署影响。

### 5.2 更新步骤

1. 本地修改代码并自测；
2. **修改前端资源时，必须提升 `www/index.html` 中的 `?v=N`**（如 `v=35` → `v=36`），否则浏览器可能继续使用旧缓存；
3. 上传新代码：
   ```bash
   scp -r ".\lanchat" root@192.168.3.15:/tmp/lanchat-new
   ```
4. 重新部署（脚本会停旧服务、覆盖文件、重启）：
   ```bash
   ssh root@192.168.3.15
   cd /tmp/lanchat-new
   sudo bash deploy.sh
   ```
5. 验证：
   ```bash
   systemctl status lanchat --no-pager
   curl -s http://127.0.0.1:8080/ | grep -o 'v=[0-9]*' | head
   ```
   浏览器强制刷新（Ctrl+F5 / 清缓存）后确认页面版本号已更新。

### 5.3 仅更新前端（不改服务端）

```bash
scp -r ".\lanchat\www" root@192.168.3.15:/tmp/www-new
ssh root@192.168.3.15
sudo cp -r /tmp/www-new/* /opt/lanchat/www/
sudo systemctl restart lanchat
```

> 仍需提升 `?v=N`，否则缓存可能导致「改了但没生效」。

### 5.4 仅更新服务端

```bash
scp ".\lanchat\server\index.js" root@192.168.3.15:/tmp/
ssh root@192.168.3.15
sudo cp /tmp/index.js /opt/lanchat/server/index.js
sudo systemctl restart lanchat
sudo journalctl -u lanchat -n 50 --no-pager
```

---

## 6. 回滚

### 6.1 整包回滚（推荐）

```bash
ls -lh /root/lanchat-backup-*.tar.gz
sudo systemctl stop lanchat
sudo tar xzf /root/lanchat-backup-2026-01-01-1200.tar.gz -C /
sudo systemctl daemon-reload
sudo systemctl start lanchat
sudo systemctl status lanchat --no-pager
```

注意：备份包内路径为绝对路径（`/opt/...`、`/etc/...`），解压到 `/` 即可覆盖。

### 6.2 仅回滚前端

```bash
# 假设备份包中保留了旧版 www
sudo cp -r /root/lanchat-old/www/* /opt/lanchat/www/
sudo systemctl restart lanchat
```

回滚后同样需要提升 `?v=N`（或让用户强制刷新），避免旧资源继续命中缓存。

### 6.3 回滚服务配置

```bash
sudo cp /root/lanchat.service.bak /etc/systemd/system/lanchat.service
sudo systemctl daemon-reload
sudo systemctl restart lanchat
```

### 6.4 紧急停服

```bash
sudo systemctl stop lanchat
sudo systemctl disable lanchat     # 不再开机自启
```

排查完成后重新 `enable --now` 即可。

---

## 7. 常见问题排查

### 7.1 端口被占用

现象：脚本提示 `端口 8080 已被占用`，或服务启动后立即退出。

```bash
ss -tlnp | grep 8080
# 根据 PID 判断进程
ps -p <PID> -o pid,cmd
```

处理：

- 旧版 lanchat：`sudo systemctl stop lanchat; sudo pkill -f '/opt/lanchat/server/index.js'`
- 其它程序：停止该程序，或换端口重新部署：
  ```bash
  sudo PORT=9000 bash deploy.sh
  ```

### 7.2 Node.js 未安装 / 版本过低

现象：`本程序需要 14 以上版本` 或 `node: command not found`。

```bash
node -v
command -v node
```

处理：

- 优先使用系统包：`sudo apt-get update && sudo apt-get install -y nodejs npm`；
- 若系统源版本过低，从 NodeSource 安装 armhf 版本（需网络）：
  ```bash
  curl -fsSL https://deb.nodesource.com/setup_18.x | sudo -E bash -
  sudo apt-get install -y nodejs
  ```
- 若 Node 安装在非标准路径，修改 systemd 的 `ExecStart` 为绝对路径。

### 7.3 依赖安装失败

现象：`npm install` 报网络错误，或服务启动报 `Cannot find module 'ws'`。

处理：

1. 确认随包依赖存在：`ls /opt/lanchat/server/node_modules/ws`；
2. 缺失时切换国内镜像再装：
   ```bash
   cd /opt/lanchat/server
   sudo npm config set registry https://registry.npmmirror.com
   sudo npm install --omit=dev --no-audit --no-fund
   ```
3. 完全离线时，从开发机拷贝 `server/node_modules` 到 NAS 相同目录。

### 7.4 服务启动异常

```bash
sudo systemctl status lanchat --no-pager
sudo journalctl -u lanchat -n 200 --no-pager
```

常见原因与处理：

| 日志/现象 | 原因 | 处理 |
| --- | --- | --- |
| `status=203/EXEC` | ExecStart 路径错误 | `command -v node` 后修正 unit |
| `Cannot find module` | 依赖缺失/工作目录错误 | 检查 `WorkingDirectory` 与 `node_modules` |
| `EADDRINUSE` | 端口占用 | 见 7.1 |
| `EACCES` | 权限不足 | 使用 root 运行或修正目录权限 |
| 启动后立即 `inactive (dead)` | 脚本语法错误 | `node --check /opt/lanchat/server/index.js` |
| 修改 unit 后不生效 | 未 daemon-reload | `sudo systemctl daemon-reload` |

### 7.5 页面无法访问

按层排查：

1. 本机：`curl -I http://127.0.0.1:8080/` 是否为 200；
2. 服务：`systemctl is-active lanchat`；
3. 端口：`ss -tlnp | grep 8080` 是否为 `0.0.0.0:8080`；
4. 网络：手机与 NAS 是否同一局域网，能否 `ping` 通；
5. 第二路由器：4.x 设备需访问 `http://192.168.4.15:8080`（见 3.7）；
6. 路由器 AP 隔离：关闭「客户端隔离」；
7. 防火墙：确认未拦截 8080。

### 7.6 页面空白 / 样式错乱 / 改动未生效

- 确认 `/opt/lanchat/www` 下文件完整；
- 提升 `?v=N` 后强制刷新；
- 检查浏览器控制台是否有 404；
- 确认 `index.html` 引用的 JS/CSS 名称与实际一致。

### 7.7 WebSocket 连接失败

- 必须通过 `http://` 访问（当前未启用 HTTPS/WSS）；
- 若经反向代理，需允许 `Upgrade: websocket`；
- 查看浏览器控制台 `ws://<host>:8080` 是否 101；
- 服务端日志是否出现客户端 IP 连接记录。

### 7.8 手机能打开页面但看不到其他设备

- 是否同一房间（内网地址默认同一房间）；
- 路由器是否开启 AP 隔离；
- 双方刷新页面重试；
- 跨网段时确认 P2P 路由可达。

### 7.9 设备一直「连接中」或文件发送失败

- 接收方网页需保持打开；
- 接收方同时只能接收一个文件，会提示「正在接收其他文件」；
- 60 秒无数据判定超时；
- 关闭双方页面重新打开后再试；
- 大文件注意手机内存限制。

### 7.10 mDNS 无法解析

- Android 部分浏览器不支持 `.local`；
- 确认 NAS 的 5353/UDP 未被占用；
- 直接使用对应网段 IP 作为保底。

### 7.11 辅助 IP 重启后丢失

```bash
systemctl status lanchat-secondary-ip
sudo systemctl enable lanchat-secondary-ip
sudo systemctl restart lanchat-secondary-ip
ip -4 addr show eth0 | grep 192.168.4.15
```

### 7.12 脚本无法执行 / 换行符错误

现象：`bash: $'\r': command not found`。

```bash
sed -i 's/\r$//' deploy.sh
chmod +x deploy.sh
```

### 7.13 磁盘或内存不足

```bash
df -h /
free -m
du -sh /opt/lanchat
journalctl --disk-usage
```

处理：清理日志（`journalctl --vacuum-size=50M`）、删除旧备份包；服务端不存储聊天文件，通常占用很小。

---

## 8. 卸载

```bash
sudo systemctl disable --now lanchat
sudo rm -f /etc/systemd/system/lanchat.service
sudo rm -rf /opt/lanchat
sudo systemctl daemon-reload

# 如配置了辅助 IP
sudo systemctl disable --now lanchat-secondary-ip
sudo rm -f /etc/systemd/system/lanchat-secondary-ip.service
sudo systemctl daemon-reload
```

---

## 9. 部署检查清单

部署前：

- [ ] NAS 已固定 IP，SSH 可登录
- [ ] Node ≥ 14，`node -v` 正常
- [ ] 8080 端口空闲
- [ ] 磁盘可用 ≥ 50 MB
- [ ] `server/node_modules/ws` 存在

部署后：

- [ ] `systemctl is-active lanchat` = active
- [ ] `systemctl is-enabled lanchat` = enabled
- [ ] `curl 127.0.0.1:8080` = 200
- [ ] 局域网设备可打开页面
- [ ] 两台设备可互发文字/文件
- [ ] 刷新保留历史，重开清空
- [ ] 背景色、设备绑定持久化
- [ ] 重启 NAS 后服务自动恢复
- [ ] 4.x 热点设备可通过 `192.168.4.15` 访问（如适用）

---

## 10. 附：快速命令卡

```bash
# 部署 / 升级
cd /tmp/lanchat && sudo bash deploy.sh
sudo PORT=9000 bash deploy.sh

# 状态
systemctl status lanchat
journalctl -u lanchat -f

# 重启 / 停止
sudo systemctl restart lanchat
sudo systemctl stop lanchat

# 验证
curl -s -o /dev/null -w "%{http_code}\n" http://127.0.0.1:8080/
curl -s http://127.0.0.1:8080/api/net

# 备份 / 回滚
sudo tar czf /root/lanchat-backup-$(date +%F-%H%M).tar.gz /opt/lanchat /etc/systemd/system/lanchat.service
sudo tar xzf /root/lanchat-backup-YYYY-MM-DD-HHMM.tar.gz -C /
sudo systemctl restart lanchat
```
