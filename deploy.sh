#!/bin/bash
# ============================================================
# 内网快传聊天室 - 一键部署脚本
# 用法：在 HiNAS 终端里进入本目录，执行
#       sudo bash deploy.sh
# 可选：换端口执行  sudo PORT=9000 bash deploy.sh
# ============================================================
set -e

APP_NAME="lanchat"
PORT="${PORT:-8080}"
SRC_DIR="$(cd "$(dirname "$0")" && pwd)"
INSTALL_DIR="/opt/lanchat"

# ---------- 若非 root 则用 sudo 重跑 ----------
SUDO=""
if [ "$(id -u)" -ne 0 ]; then
  if command -v sudo >/dev/null 2>&1; then
    SUDO="sudo"
    echo ">> 当前不是 root，将使用 sudo 执行"
  else
    echo "!! 请用 root 用户执行本脚本（或安装 sudo）"
    exit 1
  fi
fi

echo "=============================================="
echo "  内网快传聊天室 一键部署"
echo "=============================================="

# ---------- 第 1 步：检查 Node.js ----------
NODE_BIN=""
if command -v node >/dev/null 2>&1; then
  NODE_BIN="$(command -v node)"
else
  # HiNAS 常见的几个安装位置
  for p in /usr/local/bin/node /usr/bin/node /opt/bin/node; do
    if [ -x "$p" ]; then NODE_BIN="$p"; break; fi
  done
fi

if [ -z "$NODE_BIN" ]; then
  echo ">> 未找到 Node.js，尝试用 apt 自动安装（需要能联网）..."
  if command -v apt-get >/dev/null 2>&1; then
    $SUDO apt-get update -y || true
    $SUDO apt-get install -y nodejs || {
      echo "!! 自动安装失败。请先手动安装 Node.js（14 以上版本）后重新运行本脚本。"
      exit 1
    }
    NODE_BIN="$(command -v node)"
  else
    echo "!! 系统没有 apt-get，无法自动安装 Node.js。请手动安装后重试。"
    exit 1
  fi
fi

NODE_MAJOR="$($NODE_BIN -e 'console.log(process.versions.node.split(".")[0])' 2>/dev/null || echo 0)"
if [ "$NODE_MAJOR" -lt 14 ]; then
  echo "!! Node.js 版本过低（$($NODE_BIN -v)），本程序需要 14 以上版本，请升级后重试。"
  exit 1
fi
echo ">> Node.js 检查通过：$NODE_BIN $($NODE_BIN -v)"

# ---------- 第 2 步：停掉旧服务（支持原地升级），再检查端口 ----------
if command -v systemctl >/dev/null 2>&1 && systemctl list-unit-files 2>/dev/null | grep -q "^${APP_NAME}.service"; then
  $SUDO systemctl stop ${APP_NAME}.service 2>/dev/null || true
fi
$SUDO pkill -f "${INSTALL_DIR}/server/index.js" 2>/dev/null || true
sleep 1

if command -v ss >/dev/null 2>&1; then
  if ss -tln | awk '{print $4}' | grep -qE "[:.]$PORT$"; then
    echo "!! 端口 $PORT 已被占用。可换个端口执行，例如：sudo PORT=9000 bash deploy.sh"
    exit 1
  fi
fi

# ---------- 第 3 步：安装程序文件 ----------
echo ">> 安装程序到 $INSTALL_DIR ..."
$SUDO mkdir -p "$INSTALL_DIR"
$SUDO cp -r "$SRC_DIR/server" "$SRC_DIR/www" "$INSTALL_DIR/"
$SUDO chmod +x "$INSTALL_DIR/server/index.js"

# 依赖已随包附带（node_modules），只有缺失时才联网补装
if [ ! -d "$INSTALL_DIR/server/node_modules/ws" ]; then
  echo ">> 补装依赖 ws ..."
  (cd "$INSTALL_DIR/server" && npm install --omit=dev --no-audit --no-fund) || {
    echo "!! 依赖安装失败，请检查网络后重试"
    exit 1
  }
fi

# ---------- 第 4 步：注册开机自启服务 ----------
SERVICE_OK=0
if command -v systemctl >/dev/null 2>&1 && [ -d /run/systemd/system ]; then
  echo ">> 注册 systemd 服务（开机自启）..."
  $SUDO tee /etc/systemd/system/${APP_NAME}.service >/dev/null <<EOF
[Unit]
Description=LanChat - 局域网聊天与文件互传
After=network.target

[Service]
WorkingDirectory=${INSTALL_DIR}/server
ExecStart=${NODE_BIN} ${INSTALL_DIR}/server/index.js ${PORT}
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
EOF
  $SUDO systemctl daemon-reload
  $SUDO systemctl enable ${APP_NAME}.service >/dev/null 2>&1 || true
  $SUDO systemctl restart ${APP_NAME}.service
  SERVICE_OK=1
  echo ">> 服务已启动并设为开机自启"
else
  echo ">> 未检测到 systemd，改用后台方式启动..."
  $SUDO sh -c "pkill -f 'lanchat/server/index.js' 2>/dev/null; sleep 1; nohup $NODE_BIN $INSTALL_DIR/server/index.js $PORT >/var/log/lanchat.log 2>&1 &"
  SERVICE_OK=0
  echo ">> 已后台启动（日志：/var/log/lanchat.log）。注意：此方式重启设备后需重新执行本脚本。"
fi

sleep 2

# ---------- 第 5 步：验证并打印访问地址 ----------
if command -v curl >/dev/null 2>&1; then
  if curl -s -o /dev/null -w "%{http_code}" "http://127.0.0.1:$PORT/" | grep -q 200; then
    echo ">> 服务验证通过"
  else
    echo "!! 服务似乎没有响应，请查看日志：journalctl -u ${APP_NAME} -n 50（或 /var/log/lanchat.log）"
  fi
fi

# 获取局域网 IP（用 awk 解析，兼容没有 grep -P 的精简系统）
IPS=$(ip -4 addr show scope global 2>/dev/null | awk '/inet /{split($2,a,"/"); print a[1]}' | sort -u)
[ -z "$IPS" ] && IPS=$(hostname -I 2>/dev/null | tr ' ' '\n' | grep -v '^$')

echo ""
echo "=============================================="
echo "  部署完成！其他设备这样用："
echo "  1. 手机 / 电脑 / iPad 连接同一个 Wi-Fi"
echo "  2. 打开浏览器，访问下面任意一个地址："
echo "$IPS" | while read -r ip; do
  [ -n "$ip" ] && echo "     http://${ip}:${PORT}"
done
echo "  3. 首次打开给自己起个名字就能聊天传文件了"
echo ""
echo "  常用命令："
if [ "$SERVICE_OK" = "1" ]; then
  echo "    查看状态: systemctl status ${APP_NAME}"
  echo "    重启服务: sudo systemctl restart ${APP_NAME}"
  echo "    停止服务: sudo systemctl stop ${APP_NAME}"
  echo "    卸载服务: sudo systemctl disable --now ${APP_NAME} && sudo rm -rf $INSTALL_DIR /etc/systemd/system/${APP_NAME}.service"
else
  echo "    停止服务: sudo pkill -f 'lanchat/server/index.js'"
fi
echo "=============================================="
