# lanchat

面向局域网（HiNAS / 小型 Linux 服务器）的网页聊天与点对点文件互传工具。

打开浏览器即可使用，无需安装 App；文字、图片、视频和文件通过 WebRTC DataChannel 在设备间直传，服务端只负责页面托管与 WebRTC 信令，不保存聊天内容和文件。

## 功能

- 局域网设备自动发现，多设备在线列表
- 文字消息、链接识别、复制、全屏阅读
- 图片/视频预览，图片支持滚轮/双指/按钮缩放（10%~500%）
- 文件拖拽、粘贴、多选发送，分块传输、进度、取消与缺失块重传
- 设备批量勾选与预设绑定，后续发送无需重复选择
- 会话历史本地持久化（刷新保留，重新进入清空）
- 背景色预设/自定义，深浅主题自动适配
- 移动端适配：键盘视口稳定、回车提交不位移
- 多热点/双网段：mDNS 通用入口、辅助 IP、断线地址自动切换

## 技术架构

```
浏览器 A ── WebSocket 信令 ──> Node.js 服务端 <── WebSocket 信令 ── 浏览器 B
    └──────────────── WebRTC DataChannel（P2P 直传） ────────────────┘
```

- 服务端：Node.js + `ws`，单进程同时提供静态页面与信令
- 前端：原生 HTML / CSS / JavaScript，无构建步骤
- 传输：WebRTC DataChannel，服务端不中转文件
- 发现：mDNS（`hinas.local` / `lanchat.local`）

## 快速开始

要求 Node.js ≥ 14。

```bash
cd server
npm install
node index.js          # 默认 8080
node index.js 9000     # 指定端口
```

浏览器访问 `http://<服务器IP>:8080`，同一局域网的其它设备打开相同地址即可。

### HiNAS / Linux 小服务器部署

```bash
sudo bash deploy.sh
# 或指定端口
sudo PORT=9000 bash deploy.sh
```

脚本会安装到 `/opt/lanchat`、注册 systemd 服务并设置开机自启。

完整部署、双网段配置、升级回滚与排障请见：

- [HiNAS 部署说明](HiNAS部署说明.md)
- [开发文档](开发文档.md)
- [使用说明](使用说明.md)

## 目录结构

```
lanchat/
├─ server/          # HTTP 静态服务 + WebSocket 信令 + mDNS
├─ www/             # 前端页面与资源
├─ deploy.sh        # HiNAS 一键部署脚本
├─ 开发文档.md
├─ HiNAS部署说明.md
└─ 使用说明.md
```

## 已知限制

- 无 STUN/TURN，跨 NAT/公网无法直连
- 聊天记录仅保存在当前浏览器，换设备或换访问地址不互通
- 接收大文件占用浏览器内存
- Android 部分浏览器对 mDNS `.local` 支持不完整，可直接使用 IP 访问

## 开源出处与许可

本项目基于 [sunzsh/internal-chat](https://github.com/sunzsh/internal-chat)（MIT License）改造，感谢原作者。

修改后的代码同样以 [MIT License](LICENSE) 发布。
