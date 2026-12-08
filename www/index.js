// 内网快传聊天室 - 前端逻辑（基于 internal-chat 改造，MIT）
// 信令地址自动获取：和网页同源，无需任何配置
const wsUrl = (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host;

var users = [];
var me = new XChatUser();

// ---------- 设备预设绑定（按昵称持久化，重连/刷新后自动恢复）----------
const DEVICE_BIND_KEY = 'lanchat_bound_devices';
const selectedUserIds = new Set();
let boundNicknames = (() => {
  try {
    const saved = JSON.parse(localStorage.getItem(DEVICE_BIND_KEY) || '[]');
    return new Set(Array.isArray(saved) ? saved.filter(n => typeof n === 'string' && n) : []);
  } catch (e) {
    return new Set();
  }
})();

function saveBoundDevices() {
  try {
    localStorage.setItem(DEVICE_BIND_KEY, JSON.stringify(Array.from(boundNicknames)));
  } catch (e) { }
}

// 昵称等动态内容拼进 innerHTML 前必须转义，防止存储型 XSS
function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// 当前传输中的文件引用
let currentTransferUser = null;
let currentNickname = '';
let pendingFile = null;

// ---------- 临时资源管理（清空时自动释放）----------
// 只登记聊天内容里生成的 blob URL（图片/视频预览等）。
// 用户点“保存”后文件已写入本机磁盘，本逻辑不会删除磁盘文件。
const tempResourceMap = new Map(); // blob url -> { el, createdAt, savedAt }
let tempCleanupTimer = null;

function registerTempResource(url, el) {
  if (!url || typeof url !== 'string' || !url.startsWith('blob:')) return;
  const meta = tempResourceMap.get(url) || { el: null, createdAt: Date.now() };
  if (el) meta.el = el;
  tempResourceMap.set(url, meta);
}

function markTempResourceSaved(url) {
  const meta = tempResourceMap.get(url);
  if (meta) meta.savedAt = Date.now();
}

// 精准释放：只释放已经从聊天区移除、且不再被界面引用的临时 URL。
// 在途传输、用户刚点保存（10 秒内）的资源都会跳过，避免影响正常流程。
function releaseOrphanTempResources() {
  let count = 0;
  let deferred = false;
  tempResourceMap.forEach((meta, url) => {
    if (meta.el && meta.el.isConnected) return;
    if (meta.savedAt && Date.now() - meta.savedAt < 10000) {
      deferred = true;
      return;
    }
    try {
      if (meta.el) {
        meta.el.querySelectorAll('img, video').forEach(node => {
          node.removeAttribute('src');
          if (node.tagName === 'VIDEO' && typeof node.load === 'function') node.load();
        });
      }
      URL.revokeObjectURL(url);
      count++;
    } catch (e) {
      console.warn('释放临时资源失败:', e);
    }
    tempResourceMap.delete(url);
  });
  if (count > 0) console.log('[清理] 已释放临时资源数量:', count);
  // 用户刚保存过的资源延后一次再回收，既不断下载也不长期占用内存
  if (deferred) setTimeout(releaseOrphanTempResources, 10500);
  return count;
}

// 清空动作完成后异步执行，不阻塞用户操作
function scheduleTempResourceCleanup() {
  if (tempCleanupTimer) return;
  const run = () => {
    tempCleanupTimer = null;
    releaseOrphanTempResources();
  };
  if (typeof window.requestIdleCallback === 'function') {
    tempCleanupTimer = window.requestIdleCallback(run, { timeout: 2000 });
  } else {
    tempCleanupTimer = setTimeout(run, 0);
  }
}

const IMAGE_EXT = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg'];
const VIDEO_EXT = ['mp4', 'webm', 'mov', 'm4v', 'mkv', 'avi'];

function fileExt(name) {
  const i = name.lastIndexOf('.');
  return i >= 0 ? name.substring(i + 1).toLowerCase() : '';
}
function isImageFile(name) { return IMAGE_EXT.includes(fileExt(name)); }
function isVideoFile(name) { return VIDEO_EXT.includes(fileExt(name)); }

function formatSize(bytes) {
  if (bytes >= 1024 * 1024 * 1024) return (bytes / 1024 / 1024 / 1024).toFixed(2) + ' GB';
  if (bytes >= 1024 * 1024) return (bytes / 1024 / 1024).toFixed(1) + ' MB';
  if (bytes >= 1024) return (bytes / 1024).toFixed(1) + ' KB';
  return bytes + ' B';
}

// ---------- 轻提示 ----------
let toastTimer = null;
function showToast(text) {
  const el = document.getElementById('toast');
  el.textContent = text;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 3000);
}

// ---------- 聊天条目 ----------
function getDisplayName(uid) {
  const user = users.find(u => u.id === uid);
  return user?.nickname || uid;
}

// 清理已离线设备的选择，并按昵称恢复预设绑定
function pruneSelection() {
  const online = new Map(users.filter(u => !u.isMe).map(u => [u.id, u]));
  selectedUserIds.forEach(id => {
    if (!online.has(id)) selectedUserIds.delete(id);
  });
  online.forEach(u => {
    if (u.nickname && boundNicknames.has(u.nickname)) selectedUserIds.add(u.id);
  });
}

function toggleUserSelection(uid) {
  const user = users.find(u => u.id === uid);
  if (!user || user.isMe) return;
  if (selectedUserIds.has(uid)) {
    selectedUserIds.delete(uid);
    if (user.nickname) boundNicknames.delete(user.nickname);
  } else {
    selectedUserIds.add(uid);
    if (user.nickname) boundNicknames.add(user.nickname);
  }
  saveBoundDevices();
  refreshUsersHTML();
}

function selectAllUsers() {
  users.forEach(u => {
    if (u.isMe) return;
    selectedUserIds.add(u.id);
    if (u.nickname) boundNicknames.add(u.nickname);
  });
  saveBoundDevices();
  refreshUsersHTML();
}

function clearUserSelection() {
  selectedUserIds.clear();
  boundNicknames.clear();
  saveBoundDevices();
  refreshUsersHTML();
}

function updateSelectionUI() {
  const countEl = document.getElementById('usersCount');
  if (!countEl) return;
  const count = selectedUserIds.size;
  countEl.textContent = count > 0 ? `已绑定 ${count} 台` : '未绑定设备';
  countEl.classList.toggle('active', count > 0);
  const clearBtn = document.getElementById('clearSelectBtn');
  if (clearBtn) clearBtn.disabled = count === 0 && boundNicknames.size === 0;
}

// 当前绑定的在线接收设备
function selectedTargets() {
  return users.filter(u => !u.isMe && selectedUserIds.has(u.id));
}

// 聊天区空状态（HTML 里带空白节点，不能用 :empty 判断）
function refreshChatEmptyState() {
  const box = document.querySelector('.chat-wrapper');
  if (box) box.classList.toggle('is-empty', box.children.length === 0);
}

function buildChatItem(uid, displayName, mineOverride) {
  const chatBox = document.querySelector('.chat-wrapper');
  const chatItem = document.createElement('div');
  chatItem.className = 'chat-item';
  const mine = mineOverride !== undefined ? mineOverride : uid === me.id;
  const name = displayName || getDisplayName(uid);
  chatItem.innerHTML = `<div class="chat-item_user">${mine ? '（我）' : ''}${esc(name)} :</div>`;
  chatBox.appendChild(chatItem);
  chatBox.classList.remove('is-empty');
  chatBox.scrollTop = chatBox.scrollHeight;
  return { chatBox, chatItem, mine };
}

// 收到/发出的文件：显示为链接 + 图片/视频预览
function addFileItem(uid, file, blob, opts = {}) {
  const { chatBox, chatItem } = buildChatItem(uid, opts.displayName, opts.mine);
  const content = document.createElement('div');
  content.className = 'chat-item_content';

  const wrap = document.createElement('div');
  wrap.className = 'file-wrap';
  fillFileWrap(wrap, file);

  content.appendChild(wrap);
  chatItem.appendChild(content);
  chatBox.scrollTop = chatBox.scrollHeight;

  if (!opts.skipPersist) {
    persistFile(uid, file, blob || (file && file.blob) || null, opts.mine, opts.displayName);
  }
}

// 把文件内容渲染进指定容器（实时收发与历史恢复共用）
function fillFileWrap(wrap, file, linkText) {
  const hasUrl = !!file.url;
  // 登记预览用的 blob URL，清空聊天时按归属精准释放
  if (hasUrl) registerTempResource(file.url, wrap);
  if (hasUrl) {
    const link = document.createElement('a');
    link.className = 'file';
    link.href = file.url;
    link.download = file.name;
    link.textContent = linkText || `[文件] ${file.name}（${formatSize(file.size || 0)}）`;
    wrap.appendChild(link);
  } else {
    // 历史记录里只保留了元数据（文件过大未缓存内容）
    const note = document.createElement('div');
    note.className = 'recv-progress';
    note.textContent = `[文件] ${file.name}（${formatSize(file.size || 0)}，历史记录未缓存内容）`;
    wrap.appendChild(note);
  }

  if (hasUrl && isImageFile(file.name)) {
    const img = document.createElement('img');
    img.className = 'file-preview';
    img.src = file.url;
    img.alt = file.name;
    // 用页面内预览层展示，避免手机端打开 blob 链接出现原始代码
    img.onclick = (e) => {
      e.stopPropagation();
      openImagePreview(file.url, file.name);
    };
    wrap.appendChild(img);
  } else if (hasUrl && isVideoFile(file.name)) {
    const video = document.createElement('video');
    video.className = 'file-preview';
    video.src = file.url;
    video.controls = true;
    video.preload = 'metadata';
    wrap.appendChild(video);
  }
}

// 接收中的占位条目（显示进度），完成后由 addRecvFile 更新
function addReceivingItem(uid, fileInfo) {
  const { chatBox, chatItem } = buildChatItem(uid);
  const content = document.createElement('div');
  content.className = 'chat-item_content';
  const wrap = document.createElement('div');
  wrap.className = 'file-wrap';
  const progressEl = document.createElement('div');
  progressEl.className = 'recv-progress';
  progressEl.textContent = `正在接收：${fileInfo.name}（${formatSize(fileInfo.size || 0)}）0%`;
  wrap.appendChild(progressEl);
  content.appendChild(wrap);
  chatItem.appendChild(content);
  chatBox.scrollTop = chatBox.scrollHeight;
  return progressEl;
}

function addChatItem(uid, message, opts = {}) {
  // 系统控制消息（##开头）不显示、也不入库
  if (isControlMessage(message)) {
    return;
  }

  const { chatBox, chatItem, mine } = buildChatItem(uid, opts.displayName, opts.mine);
  let msg = message.replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const copyText = message;
  // 自动识别链接
  if (/(http|https):\/\/[a-zA-Z0-9\.\-\/\?=\:_]+/g.test(msg)) {
    msg = msg.replace(/(http|https):\/\/[a-zA-Z0-9\.\-\/\?=\:_]+/g, (url) => {
      return `<a href="${url}" target="_blank">${url}</a>`;
    });
  }

  const copyButton = document.createElement('button');
  copyButton.className = 'copy-btn';
  copyButton.title = '复制';
  copyButton.innerHTML = '<svg viewBox="0 0 24 24" width="20" height="20"><path d="M16 1H4c-1.1 0-2 .9-2 2v14h2V3h12V1zm3 4H8c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h11c1.1 0 2-.9 2-2V7c0-1.1-.9-2-2-2zm0 16H8V7h11v14z" fill="currentColor"></path></svg>';
  copyButton.onclick = function (e) { copy(e, copyText); };
  if (mine) copyButton.style.display = 'none';

  chatItem.innerHTML += `
    <div class="chat-item_content">
      <pre>${msg}</pre>
    </div>
  `;
  chatItem.querySelector('.chat-item_content').appendChild(copyButton);
  const preEl = chatItem.querySelector('.chat-item_content pre');
  if (preEl) preEl.title = '点击全屏阅读';
  chatBox.scrollTop = chatBox.scrollHeight;

  if (!opts.skipPersist) {
    persistText(uid, message, opts.mine !== undefined ? opts.mine : mine, opts.displayName);
  }
}

// 系统控制消息判断（## 开头，或 JSON 且 type 以 ## 开头）
function isControlMessage(message) {
  try {
    if (typeof message !== 'string') return false;
    if (message.startsWith('##')) return true;
    const parsed = JSON.parse(message);
    return !!(parsed && typeof parsed.type === 'string' && parsed.type.startsWith('##'));
  } catch (e) {
    return false;
  }
}

async function copy(e, msg) {
  const currentTarget = e.currentTarget;
  function copySuccess() {
    currentTarget.innerHTML = `
      <svg viewBox="0 0 1024 1024" width="20" height="21"><path d="M912 190h-69.9c-9.8 0-19.1 4.5-25.1 12.2L404.7 724.5L207 474a32 32 0 0 0-25.1-12.2H112c-6.7 0-10.4 7.7-6.3 12.9l273.9 347c12.8 16.2 37.4 16.2 50.3 0l488.4-618.9c4.1-5.1.4-12.8-6.3-12.8z" fill="currentColor"></path></svg>
    `;
    const timer = setTimeout(() => {
      currentTarget.innerHTML = `
        <svg viewBox="0 0 24 24" width="20" height="20"><path d="M16 1H4c-1.1 0-2 .9-2 2v14h2V3h12V1zm3 4H8c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h11c1.1 0 2-.9 2-2V7c0-1.1-.9-2-2-2zm0 16H8V7h11v14z" fill="currentColor"></path></svg>
      `;
      clearTimeout(timer);
    }, 1000);
  }
  function fallbackCopy() {
    const textarea = document.createElement('textarea');
    textarea.value = msg;
    document.body.appendChild(textarea);
    textarea.select();
    document.execCommand('copy');
    document.body.removeChild(textarea);
    copySuccess();
  }
  try {
    await navigator.clipboard.writeText(msg);
    copySuccess();
  } catch (error) {
    fallbackCopy();
  }
}

function sendMessage(msg) {
  const message = msg ?? messageInput.value;
  if (!message || !message.trim()) return;
  // 尚未完成注册时禁止发送，避免消息凭空丢失
  if (!me.id) {
    showToast('还没连接上服务，请稍候再发');
    return;
  }
  const hasPreset = selectedUserIds.size > 0;
  const targets = selectedTargets();
  if (hasPreset && targets.length === 0) {
    showToast('已绑定的设备当前都不在线，请重新勾选');
    return;
  }
  addChatItem(me.id, message, { displayName: currentNickname || '我', mine: true });
  // 已绑定设备时只发给绑定设备；未绑定时保持原来的全员发送
  (hasPreset ? targets : users.filter(u => !u.isMe)).forEach(u => {
    // 单个设备通道未就绪不应影响其他设备收信（sendMessage 为异步，需单独捕获）
    try {
      const pending = u.sendMessage(message);
      if (pending && typeof pending.catch === 'function') {
        pending.catch(e => console.error('发送到设备失败:', u.id, e));
      }
    } catch (e) {
      console.error('发送到设备失败:', u.id, e);
    }
  });
  messageInput.value = '';
}

// ---------- 发送文件 ----------
// 统一发送流程：展示进度并从 targets 逐个发送
async function performFileSend(targets, file) {
  const modal = document.getElementById('userSelectModal');
  const listEl = document.getElementById('userSelectList');
  const footer = modal.querySelector('.modal-footer');
  const sendButton = footer.querySelector('button:last-child');
  const progressContainer = modal.querySelector('.progress-container');
  const progressBar = modal.querySelector('.progress-bar-inner');
  const progressText = modal.querySelector('.progress-text');

  const total = targets.length;
  const startTime = Date.now();
  const failed = [];
  let cancelled = false;

  modal.style.display = 'block';
  listEl.style.display = 'none';
  footer.style.display = 'block';
  sendButton.style.display = 'none';
  progressContainer.style.display = 'block';
  progressBar.style.width = '0%';

  try {
    for (let i = 0; i < total; i++) {
      const user = targets[i];
      currentTransferUser = user;
      progressText.textContent = `正在发送给 ${getDisplayName(user.id)}... (${i + 1}/${total})`;

      const onProgress = (sent, bytes) => {
        const userProgress = bytes > 0 ? (sent / bytes) * 100 : 0;
        const totalProgress = ((i * 100) + userProgress) / total;
        progressBar.style.width = totalProgress + '%';
        const speed = sent / Math.max(1, Date.now() - startTime) * 1000;
        const speedText = speed > 1024 * 1024
          ? `${(speed / (1024 * 1024)).toFixed(2)} MB/s`
          : `${(speed / 1024).toFixed(2)} KB/s`;
        progressText.textContent = `正在发送给 ${getDisplayName(user.id)}... (${i + 1}/${total}) ${speedText}`;
      };

      try {
        await user.sendFile({ name: file.name, size: file.size }, file, onProgress);
      } catch (error) {
        if (error && error.message === 'CANCELLED') {
          cancelled = true;
          break;
        }
        failed.push(getDisplayName(user.id));
      }
    }

    if (cancelled) throw new Error('CANCELLED');
    if (failed.length === total) throw new Error('全部发送失败');

    // 发送完成：给自己也显示预览
    addFileItem(me.id, { name: file.name, size: file.size, url: URL.createObjectURL(file) }, file);
    if (failed.length > 0) showToast(`已发送，但这些设备失败：${failed.join('、')}`);
  } catch (error) {
    console.error('发送文件失败:', error);
    if (!(error && error.message === 'CANCELLED')) {
      if (error && error.message === '对方正在接收其他文件，请稍后再试') {
        showToast(error.message);
      } else {
        showToast('发送文件失败，请确认对方网页还开着，然后重试');
      }
    }
  } finally {
    modal.style.display = 'none';
    listEl.style.display = 'block';
    footer.style.display = 'block';
    sendButton.style.display = 'inline-block';
    sendButton.disabled = false;
    sendButton.textContent = '发送';
    progressContainer.style.display = 'none';
    progressBar.style.width = '0%';
    currentTransferUser = null;
    pendingFile = null;
  }
}

async function sendFile(file) {
  const otherUsers = users.filter(u => !u.isMe);
  if (otherUsers.length === 0) {
    showToast('当前没有其他设备在线，等对方打开网页后再试');
    return;
  }
  pendingFile = file;

  // 已有预设绑定：直接发送给绑定设备，不再弹出选择框
  if (selectedUserIds.size > 0) {
    const targets = selectedTargets();
    if (targets.length === 0) {
      pendingFile = null;
      showToast('已绑定的设备当前都不在线，请重新勾选');
      return;
    }
    await performFileSend(targets, file);
    return;
  }

  if (otherUsers.length === 1) {
    await performFileSend(otherUsers, file);
    return;
  }

  showUserSelectModal();
}

// 多文件 / 粘贴 / 拖拽统一入口
async function sendFiles(fileList) {
  const files = Array.from(fileList || []);
  if (files.length === 0) return;
  // 在途守卫：上一个文件还在发送时不允许叠加新请求
  if (pendingFile || currentTransferUser) {
    showToast('上一个文件还在发送中，请稍候');
    return;
  }
  if (users.filter(u => !u.isMe).length === 0) {
    showToast('当前没有其他设备在线，等对方打开网页后再试');
    return;
  }
  for (const f of files) {
    await sendFile(f);
  }
}

// ---------- WebRTC 信令 ----------
function connectAllOther() {
  if (users.length <= 1) {
    return;
  }
  const targets = users.filter(u => u.id !== me.id);
  for (const target of targets) {
    target.onicecandidate = (candidate) => {
      signalingServer.send(JSON.stringify({ uid: me.id, targetId: target.id, type: '9001', data: { candidate } }));
    };
    target.createConnection().then(() => {
      signalingServer.send(JSON.stringify({ uid: me.id, targetId: target.id, type: '9002', data: { targetAddr: target.connAddressMe } }));
    });
  }
}

function refreshUsers(data) {
  const resUsers = data.map(
    u => {
      let uOld = users.find(uOld => uOld.id === u.id);
      if (uOld) {
        u.nickname = u.nickname || uOld.nickname;
        return uOld;
      }
      let xchatUser = new XChatUser();
      xchatUser.id = u.id;
      xchatUser.isMe = u.id === me.id;
      xchatUser.nickname = u.nickname;

      xchatUser.onConnectionStateChange = (state) => {
        refreshUsersHTML();
      };

      return xchatUser;
    }
  );

  // 找出离开的用户
  const delUsers = users.filter(u => !resUsers.find(u2 => u2.id === u.id));
  delUsers.forEach(u => {
    u.closeConnection();
  });

  users = resUsers;
  // 离线设备自动移出绑定列表，重新上线的预设设备自动恢复勾选
  pruneSelection();
  for (const u of users) {
    u.onmessage = (msg) => {
      addChatItem(u.id, msg);
    };
    u.onReceivingFile = (info) => {
      u._recvEl = addReceivingItem(u.id, info);
    };
    u.onReceiveProgress = (info, size, total) => {
      if (u._recvEl && total > 0) {
        u._recvEl.textContent = `正在接收：${info.name}（${formatSize(info.size || 0)}）${Math.min(100, Math.round(size / total * 100))}%`;
      }
    };
    u.onReviceFile = (file) => {
      if (u._recvEl) {
        renderRecvFile(u._recvEl, file, u.id);
        u._recvEl = null;
      } else {
        addFileItem(u.id, file);
      }
    };
    u.onTransferCancelled = () => {
      if (u._recvEl) {
        u._recvEl.textContent = '对方取消了发送';
        u._recvEl = null;
      }
    };
    u.onTransferError = () => {
      if (u._recvEl) {
        u._recvEl.textContent = '接收中断或超时，可让对方重发';
        u._recvEl = null;
      }
    };
  }
  refreshUsersHTML();
}

// 把接收完成的文件渲染进占位条目
function renderRecvFile(progressEl, file, uid) {
  const wrap = progressEl.parentElement;
  // 清空动作已经发生：该占位条目已被移除，不再渲染、不入库，直接释放临时文件
  if (!wrap || !wrap.isConnected) {
    if (file && file.url) {
      try { URL.revokeObjectURL(file.url); } catch (e) { }
    }
    return;
  }
  wrap.innerHTML = '';
  fillFileWrap(wrap, file, `[文件] ${file.name}（点击保存到本机）`);
  document.querySelector('.chat-wrapper').scrollTop = 999999;
  if (uid) {
    persistFile(uid, file, file.blob || null, false, getDisplayName(uid));
  }
}

function joinedRoom() {
  connectAllOther();
}

function addCandidate(data) {
  const user = users.find(u => u.id === data.targetId);
  if (user) user.addIceCandidate(data.candidate);
}
async function joinConnection(data) {
  const user = users.find(u => u.id === data.targetId);
  if (!user) {
    return;
  }
  user.onicecandidate = (candidate) => {
    signalingServer.send(JSON.stringify({ uid: me.id, targetId: user.id, type: '9001', data: { candidate } }));
  };
  await user.connectTarget(data.offer.sdp);
  signalingServer.send(JSON.stringify({ uid: me.id, targetId: user.id, type: '9003', data: { targetAddr: user.connAddressMe } }));
}

async function joinedConnection(data) {
  const target = users.find(u => u.id === data.targetId);
  if (!target) {
    return;
  }
  await target.setRemoteSdp(data.answer.sdp);
  refreshUsersHTML();
}

const STATE_TEXT = {
  connected: '已连接',
  connecting: '连接中',
  disconnected: '未连接',
  failed: '连接失败',
  closed: '已断开',
  new: '连接中',
};

function refreshUsersHTML() {
  document.querySelector('#users').innerHTML = users.map(u => {
    const isConnected = u.isMe || u.isConnected();
    const stateKey = u.isMe ? 'connected' : (u.getConnectionState() || 'disconnected');
    const statusClass = isConnected ? 'connected' : 'disconnected';
    const statusIcon = isConnected
      ? `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm0 18c-4.41 0-8-3.59-8-8s3.59-8 8-8 8 3.59 8 8-3.59 8-8 8z"/></svg>`
      : `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M17 7h-4v1.9h4c1.71 0 3.1 1.39 3.1 3.1 0 1.43-.98 2.63-2.31 2.98l1.46 1.46C20.88 15.61 22 13.95 22 12c0-2.76-2.24-5-5-5zm-1 4h-2.19l2 2H16zM2 4.27l3.11 3.11C3.29 8.12 2 9.91 2 12c0 2.76 2.24 5 5 5h4v-1.9H7c-1.71 0-3.1-1.39-3.1-3.1 0-1.59 1.21-2.9 2.76-3.07L8.73 11H8v2h2.73L13 15.27V17h1.73l4.01 4L20 19.74 3.27 3 2 4.27z"/></svg>`;

    const displayName = esc(u.nickname || u.id);
    const selectable = !u.isMe;
    const selected = selectable && selectedUserIds.has(u.id);

    return `
      <li data-uid="${esc(u.id)}" data-me="${u.isMe ? '1' : '0'}"
          class="${selectable ? 'selectable' : ''}${selected ? ' selected' : ''}"
          ${selectable ? `role="checkbox" aria-checked="${selected}"` : ''}
          tabindex="${selectable ? '0' : '-1'}">
        ${selectable ? '<span class="user-check" aria-hidden="true">✓</span>' : '<span class="user-check" style="visibility:hidden" aria-hidden="true">✓</span>'}
        <span class="connection-status ${statusClass}">
          ${statusIcon}
        </span>
        <span class="user-name">${displayName}${u.isMe ? '（我）' : ''}</span>
        ${u.isMe ? '' : `<span class="user-state">${STATE_TEXT[stateKey] || ''}</span>`}
      </li>
    `;
  }).join('');

  // 空房间提示
  const alone = users.filter(u => !u.isMe).length === 0;
  document.getElementById('roomTip').style.display = alone ? 'block' : 'none';
  updateSelectionUI();
}

// 复位部分浏览器为“露出输入框”而产生的页面级平移
function stabilizePagePosition() {
  if (window.scrollX !== 0 || window.scrollY !== 0) {
    window.scrollTo(0, 0);
  }
}

function enterTxt(event) {
  // 输入法组合中（拼音候选未上屏）的回车只用于确认候选词，不发送
  if (event.isComposing || event.keyCode === 229) {
    return;
  }
  if (event.key !== 'Enter' && event.keyCode !== 13) {
    return;
  }
  // Shift/Ctrl+Enter 保留换行
  if (event.ctrlKey || event.shiftKey || event.altKey || event.metaKey) {
    return;
  }
  event.preventDefault();
  sendMessage();
  // 提交后保持输入框焦点（键盘不收起），并清除可能残留的页面位移
  requestAnimationFrame(stabilizePagePosition);
  setTimeout(stabilizePagePosition, 60);
}

// ---------- 图片预览层（滚轮 / 双指捏合 / 按钮缩放 + 拖拽平移）----------
const IV_MIN_SCALE = 0.1; // 原始尺寸的 10%
const IV_MAX_SCALE = 5;   // 原始尺寸的 500%

let ivStageEl = null;
let ivImgEl = null;
let ivLabelEl = null;

// 缓存的容器尺寸与中心点：pointermove 热路径里不再调用 getBoundingClientRect（强制重排）
let ivStageW = 0;
let ivStageH = 0;
let ivStageCX = 0;
let ivStageCY = 0;

let ivScale = 1;
let ivTx = 0;
let ivTy = 0;
let ivNatW = 0;
let ivNatH = 0;
let ivFit = 1;
let ivMin = IV_MIN_SCALE;
let ivMax = IV_MAX_SCALE;

let ivPointers = new Map();
let ivPinchIds = null;
let ivPanStart = null;
let ivPinchStart = null;
let ivDownOnImage = false;
let ivMoved = false;
let ivRaf = null;
let ivUseTransition = false;
let ivLastPct = -1;
let ivTransitionTimer = null;

function ivIsOpen() {
  const modal = document.getElementById('imageViewer');
  return !!(modal && modal.classList.contains('show'));
}

function ivClampScale(s) {
  return Math.min(ivMax, Math.max(ivMin, s));
}

// 只在过渡状态真正变化时才写 transition，避免每帧重复设置样式
function ivSetTransition(on) {
  if (!ivImgEl || ivUseTransition === on) return;
  ivUseTransition = on;
  ivImgEl.style.transition = on ? 'transform 0.18s cubic-bezier(0.22, 0.61, 0.36, 1)' : 'none';
}

function ivApply(animate) {
  if (!ivImgEl) return;
  if (animate) {
    ivSetTransition(true);
    clearTimeout(ivTransitionTimer);
    ivTransitionTimer = setTimeout(() => ivSetTransition(false), 230);
  } else {
    ivSetTransition(false);
  }
  // translate3d 直接走 GPU 合成层，避免触发布局/重绘
  ivImgEl.style.transform = `translate3d(${ivTx}px, ${ivTy}px, 0) scale(${ivScale})`;
  // 仅在整数百分比变化时才更新文本，减少热路径上的 DOM 写入
  const pct = Math.round(ivScale * 100);
  if (pct !== ivLastPct) {
    ivLastPct = pct;
    if (ivLabelEl) ivLabelEl.textContent = pct + '%';
  }
}

// 用 rAF 合并高频事件，保证跟手且不卡顿
function ivSchedule() {
  if (ivRaf) return;
  ivRaf = requestAnimationFrame(() => {
    ivRaf = null;
    ivApply(false);
  });
}

// 用缓存的容器尺寸做边界钳制，避免每帧强制布局
function ivClampPan() {
  const drawW = ivNatW * ivScale;
  const drawH = ivNatH * ivScale;
  const maxX = (drawW - ivStageW) / 2;
  const maxY = (drawH - ivStageH) / 2;
  if (maxX > 0) {
    if (ivTx > maxX) ivTx = maxX;
    else if (ivTx < -maxX) ivTx = -maxX;
  } else {
    ivTx = 0;
  }
  if (maxY > 0) {
    if (ivTy > maxY) ivTy = maxY;
    else if (ivTy < -maxY) ivTy = -maxY;
  } else {
    ivTy = 0;
  }
}

// 以指定屏幕坐标为锚点缩放（滚轮 / 双指）；热路径零布局读取
function ivZoomTo(target, clientX, clientY) {
  const next = ivClampScale(target);
  const prev = ivScale;
  if (next === prev) return;
  const ratio = next / prev;
  const cx = clientX - ivStageCX;
  const cy = clientY - ivStageCY;
  ivTx = cx - (cx - ivTx) * ratio;
  ivTy = cy - (cy - ivTy) * ratio;
  ivScale = next;
  ivClampPan();
  ivSchedule();
}

// 以容器中心为锚点按倍数缩放（按钮）
function ivZoomBy(factor) {
  const next = ivClampScale(ivScale * factor);
  const ratio = next / ivScale;
  if (Math.abs(ratio - 1) < 1e-4) return;
  ivTx = ivTx * ratio;
  ivTy = ivTy * ratio;
  ivScale = next;
  ivClampPan();
  ivApply(true);
}

function ivResetZoom() {
  ivScale = ivFit;
  ivTx = 0;
  ivTy = 0;
  ivApply(true);
}

// 缓存容器尺寸与中心点（仅在打开 / 尺寸变化时调用，不在手势热路径）
function ivCacheStage() {
  if (!ivStageEl) return;
  const rect = ivStageEl.getBoundingClientRect();
  ivStageW = rect.width;
  ivStageH = rect.height;
  ivStageCX = rect.left + rect.width / 2;
  ivStageCY = rect.top + rect.height / 2;
}

// 计算适配容器的缩放，并据此初始化状态
function ivFitToStage(animate) {
  if (!ivStageEl || !ivImgEl) return;
  ivCacheStage();
  ivNatW = ivImgEl.naturalWidth || 1;
  ivNatH = ivImgEl.naturalHeight || 1;
  ivImgEl.style.marginLeft = (-ivNatW / 2) + 'px';
  ivImgEl.style.marginTop = (-ivNatH / 2) + 'px';

  const fit = Math.min(ivStageW / ivNatW, ivStageH / ivNatH, 1);
  ivFit = fit > 0 ? fit : 1;
  ivMin = Math.min(IV_MIN_SCALE, ivFit);
  ivMax = Math.max(IV_MAX_SCALE, ivFit);
  ivScale = ivFit;
  ivTx = 0;
  ivTy = 0;
  ivApply(animate);
}

function ivResetPointers() {
  ivPointers.clear();
  ivPinchIds = null;
  ivPanStart = null;
  ivPinchStart = null;
  ivDownOnImage = false;
  ivMoved = false;
  if (ivStageEl) ivStageEl.classList.remove('dragging');
}

function openImagePreview(url, name) {
  const modal = document.getElementById('imageViewer');
  if (!modal || !url) return;

  ivStageEl = document.getElementById('imageViewerStage');
  ivImgEl = document.getElementById('imageViewerImg');
  ivLabelEl = document.getElementById('zoomLabel');
  if (!ivStageEl || !ivImgEl) return;

  ivImgEl.style.transition = 'none';
  ivImgEl.style.transform = '';
  ivImgEl.src = url;

  document.getElementById('imageViewerName').textContent = name || '图片预览';
  const save = document.getElementById('imageViewerSave');
  save.href = url;
  save.setAttribute('download', name || 'image');
  // 用户主动保存：标记后清理逻辑会避让，确保下载不被打断
  save.onclick = () => markTempResourceSaved(url);

  modal.classList.add('show');
  document.body.style.overflow = 'hidden';
  ivResetPointers();

  const init = () => {
    if (!ivIsOpen()) return;
    ivFitToStage(false);
  };
  if (ivImgEl.complete && ivImgEl.naturalWidth) {
    requestAnimationFrame(init);
  } else {
    ivImgEl.onload = () => requestAnimationFrame(init);
  }
}

function closeImagePreview() {
  const modal = document.getElementById('imageViewer');
  if (!modal) return;
  modal.classList.remove('show');
  document.body.style.overflow = '';
  ivResetPointers();
  if (ivImgEl) {
    ivImgEl.style.transition = 'none';
    ivImgEl.style.transform = '';
    ivImgEl.removeAttribute('src');
  }
}

// ---------- 会话持久化（IndexedDB）----------
// 临时断线 / 自动重连刷新都保留历史；只有用户重新进入页面或点“清空”才清理
const CHAT_DB_NAME = 'lanchat_db';
const CHAT_DB_STORE = 'messages';
const CHAT_BLOB_LIMIT = 25 * 1024 * 1024; // 单文件超过 25MB 只记录元数据，避免撑爆存储
let chatDbPromise = null;

function openChatDb() {
  if (chatDbPromise) return chatDbPromise;
  chatDbPromise = new Promise((resolve, reject) => {
    if (!window.indexedDB) {
      reject(new Error('IndexedDB 不可用'));
      return;
    }
    const req = indexedDB.open(CHAT_DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(CHAT_DB_STORE)) {
        const store = db.createObjectStore(CHAT_DB_STORE, { keyPath: 'id', autoIncrement: true });
        store.createIndex('ts', 'ts', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return chatDbPromise;
}

function dbAddRecord(record) {
  openChatDb().then(db => new Promise((resolve, reject) => {
    const tx = db.transaction(CHAT_DB_STORE, 'readwrite');
    tx.objectStore(CHAT_DB_STORE).add(record);
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  })).catch(e => console.warn('保存会话记录失败:', e));
}

function dbGetAllRecords() {
  return openChatDb().then(db => new Promise((resolve, reject) => {
    const tx = db.transaction(CHAT_DB_STORE, 'readonly');
    const req = tx.objectStore(CHAT_DB_STORE).getAll();
    req.onsuccess = () => resolve((req.result || []).sort((a, b) => (a.ts || 0) - (b.ts || 0)));
    req.onerror = () => reject(req.error);
  }));
}

function dbClearRecords() {
  return openChatDb().then(db => new Promise((resolve, reject) => {
    const tx = db.transaction(CHAT_DB_STORE, 'readwrite');
    tx.objectStore(CHAT_DB_STORE).clear();
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
  })).catch(e => console.warn('清理会话记录失败:', e));
}

function persistText(uid, text, mine, nickname) {
  if (isControlMessage(text)) return;
  dbAddRecord({
    ts: Date.now(),
    uid: uid,
    nickname: nickname || getDisplayName(uid),
    mine: !!mine,
    kind: 'text',
    text: text
  });
}

function persistFile(uid, file, blob, mine, nickname) {
  const record = {
    ts: Date.now(),
    uid: uid,
    nickname: nickname || getDisplayName(uid),
    mine: !!mine,
    kind: 'file',
    fileName: file.name,
    fileSize: file.size || (blob ? blob.size : 0) || 0,
    mime: (blob && blob.type) || mimeByName(file.name)
  };
  if (blob && blob.size <= CHAT_BLOB_LIMIT) {
    record.blob = blob;
  }
  dbAddRecord(record);
}

// 本次进入页面的方式：reload / back_forward 视为同一会话，保留历史
function navType() {
  try {
    const entries = performance.getEntriesByType && performance.getEntriesByType('navigation');
    if (entries && entries.length) return entries[0].type;
    if (performance.navigation) {
      return performance.navigation.type === 1 ? 'reload' : 'navigate';
    }
  } catch (e) { }
  return 'navigate';
}

function renderStoredRecord(r) {
  if (r.kind === 'file') {
    const url = r.blob ? URL.createObjectURL(r.blob) : '';
    addFileItem(r.uid, { name: r.fileName, size: r.fileSize, url: url }, null, {
      displayName: r.nickname, mine: r.mine, skipPersist: true
    });
  } else if (r.kind === 'text') {
    addChatItem(r.uid, r.text, { displayName: r.nickname, mine: r.mine, skipPersist: true });
  }
}

async function restoreChatHistory() {
  try {
    // 用户主动退出后重新进入（全新打开）：按规则清理上一次会话
    if (navType() === 'navigate') {
      await dbClearRecords();
      refreshChatEmptyState();
      return;
    }
    const records = await dbGetAllRecords();
    records.forEach(renderStoredRecord);
  } catch (e) {
    console.warn('恢复历史会话失败:', e);
  }
  refreshChatEmptyState();
}

async function clearChatHistory(tip) {
  const chatBox = document.querySelector('.chat-wrapper');
  // 先断开界面引用：清空后这些 blob URL 才可安全释放
  if (chatBox) {
    chatBox.innerHTML = '';
    chatBox.classList.add('is-empty');
  }
  if (ivIsOpen()) closeImagePreview();
  pendingFile = null;

  await dbClearRecords();
  // 清空完成后再异步回收临时资源，不阻塞后续操作
  scheduleTempResourceCleanup();

  if (tip !== false) showToast('聊天记录已清空');
}

// ---------- 文字全屏阅读 ----------
function isReaderOpen() {
  const el = document.getElementById('readerViewer');
  return !!el && el.classList.contains('show');
}

function openReader(text, title) {
  const modal = document.getElementById('readerViewer');
  const content = document.getElementById('readerContent');
  const nameEl = document.getElementById('readerName');
  const stage = document.getElementById('readerStage');
  if (!modal || !content) return;
  content.textContent = text || '';
  if (nameEl) nameEl.textContent = title ? `${title} 的文字消息` : '文字消息';
  if (stage) stage.scrollTop = 0;
  modal.classList.add('show');
  document.documentElement.classList.add('reader-open');
  document.body.classList.add('reader-open');
}

function closeReader() {
  const modal = document.getElementById('readerViewer');
  const content = document.getElementById('readerContent');
  if (!modal) return;
  modal.classList.remove('show');
  document.documentElement.classList.remove('reader-open');
  document.body.classList.remove('reader-open');
  if (content) content.textContent = '';
}

(function initReaderViewer() {
  const modal = document.getElementById('readerViewer');
  const stage = document.getElementById('readerStage');
  const closeBtn = document.getElementById('readerClose');
  const chatBox = document.getElementById('chatWrapper');
  if (!modal) return;

  if (closeBtn) closeBtn.addEventListener('click', closeReader);
  modal.addEventListener('click', (e) => {
    if (e.target === modal) closeReader();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && isReaderOpen()) closeReader();
  });

  // 点击任意文字条目进入全屏阅读（链接、复制按钮、正在选中的文字除外）
  if (chatBox) {
    chatBox.addEventListener('click', (e) => {
      if (e.target.closest('a, button')) return;
      const pre = e.target.closest('.chat-item_content pre');
      if (!pre) return;
      const selection = window.getSelection();
      if (selection && String(selection).trim()) return;
      const item = pre.closest('.chat-item');
      const userEl = item ? item.querySelector('.chat-item_user') : null;
      const who = userEl ? userEl.textContent.replace(/[:：]\s*$/, '').trim() : '';
      openReader(pre.textContent, who);
    });
  }

  // 桌面端支持鼠标拖动滚动；触屏使用原生滑动与惯性滚动
  if (stage) {
    let dragging = false;
    let startY = 0;
    let startTop = 0;
    stage.addEventListener('pointerdown', (e) => {
      if (e.pointerType !== 'mouse' || e.button !== 0) return;
      dragging = true;
      startY = e.clientY;
      startTop = stage.scrollTop;
      stage.classList.add('dragging');
    });
    stage.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      stage.scrollTop = startTop - (e.clientY - startY);
    });
    const stopDrag = () => {
      dragging = false;
      stage.classList.remove('dragging');
    };
    stage.addEventListener('pointerup', stopDrag);
    stage.addEventListener('pointercancel', stopDrag);
    stage.addEventListener('pointerleave', stopDrag);
  }
})();

// ---------- 自动协调：地址清单 + 线路自动切换 ----------
let netInfo = { port: location.port || 8080, hostname: '', mdns: [], addresses: [], client: '', preferred: '' };
let failoverBusy = false;
const FAILOVER_TIMEOUT = 1500;

// 在扫码区下方展示通用入口 / 其他热点的可访问地址
function updateEndpointHint() {
  const el = document.getElementById('qrAlt');
  if (!el) return;
  const port = netInfo.port || location.port || 8080;
  const lines = [];
  const mdnsName = (netInfo.mdns || [])[0];
  if (mdnsName && location.hostname !== mdnsName) {
    lines.push(`通用入口：http://${mdnsName}:${port}`);
  }
  (netInfo.addresses || []).forEach(ip => {
    if (ip !== location.hostname) lines.push(`跨热点入口：http://${ip}:${port}`);
  });
  el.innerHTML = lines.map(t => `<div>${esc(t)}</div>`).join('');
}

// 从服务端取本机所有可用地址与当前客户端所在网段
function fetchNetInfo() {
  return fetch('./api/net', { cache: 'no-store' })
    .then(res => (res.ok ? res.json() : null))
    .then(info => {
      if (!info || !info.addresses) return;
      netInfo = Object.assign(netInfo, info);
      updateEndpointHint();
    })
    .catch(() => { });
}

// 探测某个地址的 HTTP 端口是否可达（no-cors 只关心能否建立连接）
function probeEndpoint(host, port) {
  return new Promise(resolve => {
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = setTimeout(() => {
      if (ctrl) ctrl.abort();
      resolve(false);
    }, FAILOVER_TIMEOUT);
    fetch(`http://${host}:${port}/api/ping?ts=${Date.now()}`, {
      mode: 'no-cors',
      cache: 'no-store',
      signal: ctrl ? ctrl.signal : undefined
    }).then(() => {
      clearTimeout(timer);
      resolve(true);
    }).catch(() => {
      clearTimeout(timer);
      resolve(false);
    });
  });
}

// 当前地址不可达时，自动探测其他已知地址并切换过去（同网段优先）
async function autoSwitchEndpoint() {
  if (failoverBusy) return false;
  failoverBusy = true;
  const port = netInfo.port || location.port || 8080;
  const current = location.hostname;
  const candidates = [];
  const push = (host) => {
    if (host && host !== current && !candidates.includes(host)) candidates.push(host);
  };
  push(netInfo.preferred);
  (netInfo.addresses || []).forEach(push);
  (netInfo.mdns || []).forEach(push);

  for (const host of candidates) {
    if (await probeEndpoint(host, port)) {
      showToast('已自动切换到可用地址：' + host);
      setTimeout(() => {
        location.replace(`http://${host}:${port}${location.pathname}${location.hash}`);
      }, 600);
      return true;
    }
  }
  failoverBusy = false;
  return false;
}

// ---------- 连接信令服务器 ----------
const signalingServer = new WebSocket(wsUrl);
// 断线自愈：信令服务重启后自动刷新页面重连，退避时间递增，最长15秒
let wsRetryCount = 0;
signalingServer.onclose = () => {
  wsRetryCount++;
  const delay = Math.min(3000 * wsRetryCount, 15000);
  showToast('连接已断开，正在自动选择可用线路...');
  autoSwitchEndpoint().then(switched => {
    if (switched) return;
    showToast(`连接已断开，${Math.round(delay / 1000)} 秒后自动重连...`);
    setTimeout(() => location.reload(), delay);
  });
};
signalingServer.onopen = () => {
  console.log('Connected to signaling server');

  // 读取保存的昵称
  const match = document.cookie.match(/nickname=([^;]+)/);
  if (match) {
    currentNickname = decodeURIComponent(match[1]);
  }

  setInterval(() => {
    signalingServer.send(JSON.stringify({ type: '9999' }));
  }, 1000 * 10);
};
signalingServer.onmessage = ({ data: responseStr }) => {
  const response = JSON.parse(responseStr);
  const { type, data } = response;

  if (type === '1001') {
    me.id = data.id;
    // 有保存的昵称就自动上报；没有则弹出起名窗口
    if (currentNickname) {
      signalingServer.send(JSON.stringify({
        uid: me.id,
        targetId: me.id,
        type: '9004',
        data: { nickname: currentNickname }
      }));
    } else {
      showNicknameModal(true);
    }
    return;
  }
  if (type === '1002') {
    refreshUsers(data);
    return;
  }
  if (type === '1003') {
    joinedRoom();
    return;
  }
  if (type === '1004') {
    addCandidate(data);
    return;
  }
  if (type === '1005') {
    joinConnection(data);
    return;
  }
  if (type === '1006') {
    joinedConnection(data);
    return;
  }
  if (type === '1007') {
    const user = users.find(u => u.id === data.id);
    if (user) {
      user.nickname = data.nickname;
      pruneSelection();
      refreshUsersHTML();
    }
    return;
  }
};

// ---------- 选择接收设备弹窗 ----------
function showUserSelectModal() {
  const modal = document.getElementById('userSelectModal');
  const userList = document.getElementById('userSelectList');

  userList.innerHTML = '';

  users.forEach(user => {
    if (!user.isMe) {
      const item = document.createElement('div');
      item.className = 'user-select-item';
      item.innerHTML = `
        <label>
          <input type="checkbox" value="${esc(user.id)}" checked>
          <span>${esc(user.nickname || user.id)}</span>
        </label>
      `;

      item.addEventListener('click', (e) => {
        const checkbox = item.querySelector('input[type="checkbox"]');
        if (e.target === checkbox) return;
        checkbox.checked = !checkbox.checked;
        e.preventDefault();
      });

      userList.appendChild(item);
    }
  });

  modal.style.display = 'block';
}

function cancelSendFile() {
  if (currentTransferUser) {
    currentTransferUser.cancelTransfer();
  }
  const modal = document.getElementById('userSelectModal');
  modal.style.display = 'none';
  pendingFile = null;
  currentTransferUser = null;
}

async function confirmSendFile() {
  const modal = document.getElementById('userSelectModal');
  const selectedUsers = Array.from(document.querySelectorAll('#userSelectList input[type="checkbox"]:checked'))
    .map(checkbox => users.find(u => u.id === checkbox.value))
    .filter(Boolean);

  if (selectedUsers.length > 0 && pendingFile) {
    await performFileSend(selectedUsers, pendingFile);
    return;
  }

  modal.style.display = 'none';
  pendingFile = null;
}

// ---------- 拖拽 / 选择文件 / 粘贴 ----------
let droptarget = document.body;

async function handleEvent(event) {
  event.preventDefault();
  if (event.type === 'drop') {
    droptarget.classList.remove('dragover');
    if (event.dataTransfer.files.length > 0) {
      await sendFiles(event.dataTransfer.files);
    }
  } else if (event.type === 'dragleave') {
    droptarget.classList.remove('dragover');
  } else {
    droptarget.classList.add('dragover');
  }
}

droptarget.addEventListener("dragenter", handleEvent);
droptarget.addEventListener("dragover", handleEvent);
droptarget.addEventListener("drop", handleEvent);
droptarget.addEventListener("dragleave", handleEvent);

document.querySelector('.file-btn').addEventListener('click', () => {
  const input = document.createElement('input');
  input.type = 'file';
  input.multiple = true; // 支持一次选择多个文件
  input.onchange = async (e) => {
    if (e.target.files.length > 0) {
      await sendFiles(e.target.files);
    }
  };
  input.click();
});

document.querySelector('.send-btn').addEventListener('click', () => {
  if (messageInput.value.trim()) {
    sendMessage();
  }
});

// Ctrl+V 直接粘贴图片/文件发送
document.addEventListener('paste', async (e) => {
  const files = e.clipboardData?.files;
  if (files && files.length > 0) {
    e.preventDefault();
    await sendFiles(files);
  }
});

// ---------- 昵称 ----------
function randomName() {
  const animals = ['熊猫', '老虎', '兔子', '考拉', '海豚', '小鹿', '狐狸', '松鼠', '猫头鹰', '小鲸鱼'];
  return animals[Math.floor(Math.random() * animals.length)] + Math.floor(100 + Math.random() * 900);
}

function showNicknameModal(isFirst = false) {
  const modal = document.getElementById('nicknameModal');
  const input = document.getElementById('nicknameInput');
  input.value = currentNickname || randomName();
  document.getElementById('nicknameTitle').textContent = isFirst ? '欢迎！先给自己起个名字' : '修改昵称';
  modal.style.display = 'block';
  setTimeout(() => input.focus(), 0);
  input.onkeydown = (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      saveNickname();
    }
  };
}

function closeNicknameModal() {
  const modal = document.getElementById('nicknameModal');
  const input = document.getElementById('nicknameInput');
  modal.style.display = 'none';
  input.onkeydown = null;
}

function applyNickname(nickname) {
  currentNickname = nickname;
  document.cookie = `nickname=${encodeURIComponent(nickname)}; path=/; max-age=31536000`;

  const user = users.find(u => u.id === me.id);
  if (user) {
    user.nickname = nickname;
    refreshUsersHTML();
  }

  if (signalingServer.readyState === WebSocket.OPEN) {
    signalingServer.send(JSON.stringify({
      uid: me.id,
      targetId: me.id,
      type: '9004',
      data: { nickname }
    }));
  }

  const settingsInput = document.getElementById('settingsNicknameInput');
  if (settingsInput) settingsInput.value = nickname;
  showToast('昵称已保存：' + nickname);
}

function saveNickname() {
  const input = document.getElementById('nicknameInput');
  const nickname = input.value.trim();
  if (nickname) {
    applyNickname(nickname);
  }
  closeNicknameModal();
}

function saveSettingsNickname() {
  const input = document.getElementById('settingsNicknameInput');
  if (!input) return;
  const nickname = input.value.trim();
  if (!nickname) {
    showToast('昵称不能为空');
    input.focus();
    return;
  }
  applyNickname(nickname);
}

// ---------- 设置：背景颜色 ----------
const BG_STORAGE_KEY = 'lanchat_bg_color';
const BG_DEFAULT = '#ffffff';
const BG_PRESETS = [
  { name: '白色', value: '#ffffff' },
  { name: '浅灰', value: '#eceff3' },
  { name: '米色', value: '#f6efe2' },
  { name: '浅蓝', value: '#e8f1fb' },
  { name: '深灰', value: '#2b2d31' },
  { name: '黑色', value: '#121417' }
];

function normalizeHexColor(value) {
  let s = String(value || '').trim();
  if (/^#[0-9a-f]{3}$/i.test(s)) {
    s = '#' + s[1] + s[1] + s[2] + s[2] + s[3] + s[3];
  }
  return /^#[0-9a-f]{6}$/i.test(s) ? s.toLowerCase() : '';
}

function hexLuminance(hex) {
  const n = parseInt(hex.slice(1), 16);
  const ch = (v) => {
    v /= 255;
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * ch((n >> 16) & 255) + 0.7152 * ch((n >> 8) & 255) + 0.0722 * ch(n & 255);
}

function storedBgColor() {
  try {
    return normalizeHexColor(localStorage.getItem(BG_STORAGE_KEY)) || BG_DEFAULT;
  } catch (e) {
    return BG_DEFAULT;
  }
}

function syncSwatchState(color) {
  document.querySelectorAll('.bg-swatch').forEach(el => {
    el.classList.toggle('is-active', el.dataset.color === color);
  });
}

// 背景亮度决定前景主题，保证任意背景色下文字与控件的对比度
function applyBgColor(value, persist) {
  const color = normalizeHexColor(value) || BG_DEFAULT;
  const dark = hexLuminance(color) <= 0.45;
  document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
  document.documentElement.style.setProperty('--bg', color);
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', color);
  if (persist !== false) {
    try { localStorage.setItem(BG_STORAGE_KEY, color); } catch (e) { }
  }
  syncSwatchState(color);
  const picker = document.getElementById('bgColorInput');
  if (picker) picker.value = color;
}

function buildBackgroundSwatches() {
  const box = document.getElementById('bgSwatches');
  if (!box || box.childElementCount) return;
  BG_PRESETS.forEach(p => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'bg-swatch';
    btn.dataset.color = p.value;
    btn.setAttribute('aria-label', p.name);
    const checkColor = hexLuminance(p.value) > 0.45 ? '#1b2027' : '#ffffff';
    btn.innerHTML = `<span class="swatch-color" style="background:${p.value}"><span class="swatch-check" style="color:${checkColor}">✓</span></span><span class="swatch-name">${p.name}</span>`;
    btn.addEventListener('click', () => applyBgColor(p.value, true));
    box.appendChild(btn);
  });
}

function openSettings() {
  const modal = document.getElementById('settingsModal');
  if (!modal) return;
  buildBackgroundSwatches();
  const color = storedBgColor();
  syncSwatchState(color);
  const picker = document.getElementById('bgColorInput');
  if (picker) picker.value = color;
  const nickInput = document.getElementById('settingsNicknameInput');
  if (nickInput) nickInput.value = currentNickname || '';
  modal.style.display = 'block';
}

function closeSettings() {
  const modal = document.getElementById('settingsModal');
  if (modal) modal.style.display = 'none';
}

(function initBackgroundSettings() {
  buildBackgroundSwatches();
  applyBgColor(storedBgColor(), false);

  const settingsBtn = document.querySelector('.settings-btn');
  if (settingsBtn) {
    // 长按 0.6 秒显示“扫码加入”二维码（入口默认隐藏）；短按仍是设置
    let pressTimer = null;
    let longPressFired = false;
    const cancelPress = () => {
      if (pressTimer) {
        clearTimeout(pressTimer);
        pressTimer = null;
      }
    };
    settingsBtn.addEventListener('pointerdown', (e) => {
      if (e.button !== undefined && e.button !== 0) return;
      longPressFired = false;
      cancelPress();
      pressTimer = setTimeout(() => {
        pressTimer = null;
        longPressFired = true;
        if (navigator.vibrate) {
          try { navigator.vibrate(12); } catch (err) { }
        }
        openQrShare();
      }, 600);
    });
    ['pointerup', 'pointercancel', 'pointerleave'].forEach((ev) => {
      settingsBtn.addEventListener(ev, cancelPress);
    });
    settingsBtn.addEventListener('contextmenu', (e) => e.preventDefault());
    settingsBtn.addEventListener('click', (e) => {
      if (longPressFired) {
        longPressFired = false;
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      openSettings();
    });
  }
  const closeBtn = document.getElementById('settingsCloseBtn');
  if (closeBtn) closeBtn.addEventListener('click', closeSettings);
  const picker = document.getElementById('bgColorInput');
  if (picker) {
    picker.addEventListener('input', () => applyBgColor(picker.value, false));
    picker.addEventListener('change', () => applyBgColor(picker.value, true));
  }

  const nickSaveBtn = document.getElementById('settingsSaveNicknameBtn');
  if (nickSaveBtn) nickSaveBtn.addEventListener('click', saveSettingsNickname);
  const nickInput = document.getElementById('settingsNicknameInput');
  if (nickInput) {
    nickInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        saveSettingsNickname();
      }
    });
  }
})();

// ---------- 二维码 ----------
(function initQrcode() {
  try {
    const url = location.href;
    const qr = qrcode(0, 'M');
    qr.addData(url);
    qr.make();
    document.getElementById('qrcode').innerHTML = qr.createSvgTag({ cellSize: 3, margin: 0 });
    document.getElementById('qrUrl').textContent = url;
  } catch (e) {
    console.error('二维码生成失败', e);
  }
})();

// ---------- 扫码加入卡片 ----------
// 入口默认隐藏：长按底部“设置”按钮 0.6 秒显示当前聊天室二维码，供其他手机 / iPad 扫码加入。
// 二维码内容与网页端右侧二维码一致：当前页面地址。
function renderQrShareCode() {
  const holder = document.getElementById('qrShareCode');
  if (!holder) return;
  const url = location.href;
  try {
    const qr = qrcode(0, 'M');
    qr.addData(url);
    qr.make();
    holder.innerHTML = qr.createSvgTag({ cellSize: 6, margin: 0 });
    const label = document.getElementById('qrShareUrl');
    if (label) label.textContent = url;
  } catch (e) {
    console.error('二维码生成失败', e);
  }
}

function openQrShare() {
  const root = document.getElementById('qrShare');
  if (!root) return;
  renderQrShareCode();
  root.classList.add('show');
  root.setAttribute('aria-hidden', 'false');
  document.documentElement.classList.add('qr-share-open');
}

function closeQrShare() {
  const root = document.getElementById('qrShare');
  if (!root) return;
  root.classList.remove('show');
  root.setAttribute('aria-hidden', 'true');
  document.documentElement.classList.remove('qr-share-open');
}

function copyTextFallback(text) {
  return new Promise((resolve, reject) => {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.top = '-1000px';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      ta.setSelectionRange(0, ta.value.length);
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      ok ? resolve() : reject(new Error('copy failed'));
    } catch (e) {
      reject(e);
    }
  });
}

function shareQrEntry() {
  const url = location.href;
  const data = { title: document.title, text: '扫码加入内网快传聊天室', url: url };
  const fallback = () => {
    const copy = (navigator.clipboard && navigator.clipboard.writeText)
      ? navigator.clipboard.writeText(url)
      : copyTextFallback(url);
    copy.then(() => showToast('链接已复制，可分享给其他设备'))
      .catch(() => showToast('无法自动复制，请手动复制地址'));
  };
  if (navigator.share) {
    navigator.share(data).catch((err) => {
      if (err && err.name === 'AbortError') return;
      fallback();
    });
    return;
  }
  fallback();
}

(function initQrShare() {
  const root = document.getElementById('qrShare');
  if (!root) return;
  const closeBtn = document.getElementById('qrShareClose');
  if (closeBtn) closeBtn.addEventListener('click', closeQrShare);
  const shareBtn = document.getElementById('qrShareBtn');
  if (shareBtn) shareBtn.addEventListener('click', shareQrEntry);
  // 点击遮罩空白处关闭
  root.addEventListener('click', (e) => {
    if (e.target === root) closeQrShare();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && root.classList.contains('show')) closeQrShare();
  });
})();

// ---------- 启动：恢复历史会话 + 绑定清空按钮 / 图片预览层 ----------
(function initDeviceSelection() {
  const list = document.getElementById('users');
  if (list) {
    list.addEventListener('click', (e) => {
      const li = e.target.closest('li[data-uid]');
      if (!li || li.dataset.me === '1') return;
      toggleUserSelection(li.dataset.uid);
    });
    list.addEventListener('keydown', (e) => {
      if (e.key !== ' ' && e.key !== 'Enter') return;
      const li = e.target.closest('li[data-uid]');
      if (!li || li.dataset.me === '1') return;
      e.preventDefault();
      toggleUserSelection(li.dataset.uid);
    });
  }
  const allBtn = document.getElementById('selectAllBtn');
  if (allBtn) allBtn.addEventListener('click', selectAllUsers);
  const clearBtn = document.getElementById('clearSelectBtn');
  if (clearBtn) clearBtn.addEventListener('click', clearUserSelection);
})();

// ---------- 移动端键盘/视口稳定 ----------
// 让应用高度跟随可视视口：键盘弹出时整体收缩，而不是由浏览器平移页面来露出输入框
(function initViewportStability() {
  const vv = window.visualViewport;
  const root = document.documentElement;
  let raf = 0;

  const applyHeight = () => {
    raf = 0;
    if (!vv) return;
    // 双指缩放时不跟随，避免整页被压缩
    if (vv.scale && Math.abs(vv.scale - 1) > 0.01) return;
    root.style.setProperty('--app-height', Math.round(vv.height) + 'px');
  };

  const schedule = () => {
    if (raf) return;
    raf = requestAnimationFrame(applyHeight);
  };

  if (vv) vv.addEventListener('resize', schedule);
  window.addEventListener('resize', schedule);
  window.addEventListener('orientationchange', schedule);
  applyHeight();

  const input = document.getElementById('messageInput');
  if (input) {
    // 键盘动画结束后再复位，避免与浏览器的自动滚动互相抢位置
    input.addEventListener('focus', () => setTimeout(stabilizePagePosition, 350));
    input.addEventListener('blur', () => {
      setTimeout(() => {
        applyHeight();
        stabilizePagePosition();
      }, 350);
    });
  }
})();

restoreChatHistory();
refreshChatEmptyState();
fetchNetInfo();

(function initSessionUI() {
  const clearBtn = document.querySelector('.clear-btn');
  if (clearBtn) {
    clearBtn.addEventListener('click', () => {
      if (window.confirm('确定清空本机保存的聊天记录吗？')) {
        clearChatHistory(true);
      }
    });
  }

  ivStageEl = document.getElementById('imageViewerStage');
  ivImgEl = document.getElementById('imageViewerImg');
  ivLabelEl = document.getElementById('zoomLabel');

  // 缩放 / 重置按钮
  const zin = document.getElementById('zoomInBtn');
  const zout = document.getElementById('zoomOutBtn');
  const zreset = document.getElementById('zoomResetBtn');
  if (zin) zin.addEventListener('click', () => ivZoomBy(1.25));
  if (zout) zout.addEventListener('click', () => ivZoomBy(1 / 1.25));
  if (zreset) zreset.addEventListener('click', () => ivResetZoom());

  if (ivStageEl) {
    const stage = ivStageEl;

    // 鼠标滚轮缩放（桌面端）
    stage.addEventListener('wheel', (e) => {
      if (!ivIsOpen()) return;
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
      ivZoomTo(ivScale * factor, e.clientX, e.clientY);
    }, { passive: false });

    // 指针事件统一处理：单指/鼠标拖拽平移，双指捏合缩放
    // 全部使用 passive 监听，避免阻塞主线程的滚动/手势合成
    stage.addEventListener('pointerdown', (e) => {
      if (!ivIsOpen()) return;
      try { stage.setPointerCapture(e.pointerId); } catch (err) { }
      ivPointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      ivDownOnImage = !!(e.target && e.target.tagName === 'IMG');

      if (ivPointers.size === 1) {
        ivPanStart = { x: e.clientX, y: e.clientY, tx: ivTx, ty: ivTy };
        ivPinchStart = null;
        ivPinchIds = null;
        ivMoved = false;
        stage.classList.add('dragging');
      } else if (ivPointers.size === 2) {
        const ids = [];
        ivPointers.forEach((p, id) => ids.push(id));
        ivPinchIds = ids;
        const a = ivPointers.get(ids[0]);
        const b = ivPointers.get(ids[1]);
        const dx = a.x - b.x;
        const dy = a.y - b.y;
        ivPinchStart = { dist: Math.sqrt(dx * dx + dy * dy), scale: ivScale };
        ivPanStart = null;
      }
    }, { passive: true });

    stage.addEventListener('pointermove', (e) => {
      // 直接复用已存对象，避免每次 move 都新建对象触发 GC
      const p = ivPointers.get(e.pointerId);
      if (!p) return;
      p.x = e.clientX;
      p.y = e.clientY;

      // 双指捏合：按两指距离比例缩放，锚点为两指中点
      if (ivPinchStart && ivPinchIds && ivPointers.size >= 2) {
        const a = ivPointers.get(ivPinchIds[0]);
        const b = ivPointers.get(ivPinchIds[1]);
        if (a && b && ivPinchStart.dist > 4) {
          const dx = a.x - b.x;
          const dy = a.y - b.y;
          // sqrt 比 hypot 更快，且不产生额外调用开销
          const dist = Math.sqrt(dx * dx + dy * dy);
          ivZoomTo(
            ivPinchStart.scale * (dist / ivPinchStart.dist),
            (a.x + b.x) * 0.5,
            (a.y + b.y) * 0.5
          );
        }
        ivMoved = true;
        return;
      }

      // 单指/鼠标拖拽平移
      if (ivPanStart) {
        const dx = e.clientX - ivPanStart.x;
        const dy = e.clientY - ivPanStart.y;
        if (!ivMoved && (dx * dx + dy * dy) > 25) ivMoved = true;
        ivTx = ivPanStart.tx + dx;
        ivTy = ivPanStart.ty + dy;
        ivClampPan();
        ivSchedule();
      }
    }, { passive: true });

    const endPointer = (e) => {
      if (!ivPointers.has(e.pointerId)) return;
      ivPointers.delete(e.pointerId);
      if (ivPointers.size === 0) {
        ivPanStart = null;
        ivPinchStart = null;
        ivPinchIds = null;
        stage.classList.remove('dragging');
      } else if (ivPointers.size === 1) {
        // 双指变单指：以剩下那根手指继续平移
        const remain = ivPointers.values().next().value;
        ivPanStart = { x: remain.x, y: remain.y, tx: ivTx, ty: ivTy };
        ivPinchStart = null;
        ivPinchIds = null;
      }
    };
    stage.addEventListener('pointerup', endPointer, { passive: true });
    stage.addEventListener('pointercancel', endPointer, { passive: true });

    // 点空白区域关闭；拖动过或点在图片上不关闭
    stage.addEventListener('click', (e) => {
      if (!ivIsOpen()) return;
      if (ivDownOnImage) return;
      if (ivMoved) { ivMoved = false; return; }
      if (e.target === stage) closeImagePreview();
    });
  }

  // 窗口尺寸变化时重算适配与平移边界（用缓存尺寸，避免频繁布局）
  window.addEventListener('resize', () => {
    if (!ivIsOpen() || !ivStageEl || !ivNatW) return;
    const prevFit = ivFit;
    ivCacheStage();
    const fit = Math.min(ivStageW / ivNatW, ivStageH / ivNatH, 1);
    ivFit = fit > 0 ? fit : 1;
    ivMin = Math.min(IV_MIN_SCALE, ivFit);
    ivMax = Math.max(IV_MAX_SCALE, ivFit);
    if (Math.abs(ivScale - prevFit) < 1e-4) ivScale = ivFit;
    ivClampPan();
    ivApply(false);
  }, { passive: true });

  // iOS Safari 网页级双指缩放兜底拦截，避免与图片缩放手势冲突
  document.addEventListener('gesturestart', (e) => {
    if (ivIsOpen()) e.preventDefault();
  }, { passive: false });
})();
