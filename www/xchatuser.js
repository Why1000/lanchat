const CONNECTION_STATES = {
  DISCONNECTED: 'disconnected',
  CONNECTING: 'connecting',
  CONNECTED: 'connected',
  FAILED: 'failed',
  CLOSED: 'closed'
};

const connOption =
{
  ordered: true,
  maxRetransmits: 10, // 最大重传次数
  bufferedAmountLowThreshold: 256 * 1024 // 设置缓冲区低阈值为 256KB
}

// 根据文件名推断 MIME：接收端重建 Blob 时必须带上正确类型，
// 否则 blob URL 会被浏览器当成 text/plain，点开图片只会看到原始字节。
const MIME_BY_EXT = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  svg: 'image/svg+xml',
  mp4: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  m4v: 'video/x-m4v',
  mkv: 'video/x-matroska',
  avi: 'video/x-msvideo',
  pdf: 'application/pdf',
  txt: 'text/plain;charset=utf-8',
  json: 'application/json',
  zip: 'application/zip'
};

function mimeByName(name) {
  const i = String(name || '').lastIndexOf('.');
  const ext = i >= 0 ? name.substring(i + 1).toLowerCase() : '';
  return MIME_BY_EXT[ext] || 'application/octet-stream';
}
class XChatUser {
  id = null;
  isMe = false;
  nickname = null;

  rtcConn = null;
  connAddressTarget = null;
  connAddressMe = null;
  chatChannel = null;
  candidateArr = [];

  onicecandidate = () => { };
  onmessage = () => { };
  onReviceFile = () => { };
  onReceivingFile = () => { };
  onReceiveProgress = () => { };
  onTransferCancelled = () => { };
  onTransferError = () => { };
  onConnectionStateChange = () => { };

  receivedSize = 0;
  receivedChunks = [];
  fileInfo = null;

  #isTransferCancelled = false;
  #transferTimeout = null;
  #expectedFileSize = 0;
  #chunkSize = 64 * 1024; // 64KB chunks（局域网直传更快）
  #maxRetries = 3;
  #missingChunks = new Set();
  #totalChunks = 0;
  #currentChunkInfo = null;
  #pendingFile = null;
  #receiving = false; // 是否正在接收文件（防止并发传输串包）

  async createConnection() {
    this.rtcConn = new RTCPeerConnection({ iceServers: [] });
    this.chatChannel = this.rtcConn.createDataChannel('chat',  connOption);
    this.dataChannel_initEvent()
    // this.dataChannel.onopen = () => console.log('DataChannel is open');
    // this.dataChannel.onclose = () => console.log('DataChannel is closed');
    const offer = this.rtcConn.createOffer()
    await this.rtcConn.setLocalDescription(offer)
    this.connAddressMe = this.rtcConn.localDescription;

    this.rtcConn.onicecandidate = event => {
      if (event.candidate) {
        this.candidateArr.push(event.candidate);
        this.onicecandidate(event.candidate, this.candidateArr);
      }
    };

    this.rtcConn.onconnectionstatechange = () => {
      console.log(`Connection state changed: ${this.rtcConn.connectionState}`);
      this.onConnectionStateChange(this.rtcConn.connectionState);
      if (this.rtcConn.connectionState === 'failed') {
        console.log('Connection failed, attempting to reconnect...');
        this.reconnect();
      }
    };

    return this;
  }

  closeConnection() {
    if (this.rtcConn) {
      this.rtcConn.onconnectionstatechange = null;
      this.rtcConn.close();
    }
    this.rtcConn = null;
    this.chatChannel = null;
    this.connAddressTarget = null;
    this.connAddressMe = null;
    this.onicecandidate = () => { };
    this.onConnectionStateChange(CONNECTION_STATES.CLOSED);
  }

  async connectTarget(target) {
    if (!target) {
      throw new Error('connAddressTarget is null');
    }
    if (this.isMe || !this.id) {
      return this;
    }

    if (this.rtcConn) {
      this.closeConnection();
    }

    this.rtcConn = new RTCPeerConnection({ iceServers: [] });

    this.rtcConn.onicecandidate = event => {
      if (event.candidate) {
        this.candidateArr.push(event.candidate);
        this.onicecandidate(event.candidate, this.candidateArr);
      }
    };
    this.rtcConn.ondatachannel = (event) => {
      if (event.channel) {
        this.chatChannel = event.channel;
        this.dataChannel_initEvent();
      }
    };
    this.connAddressTarget = new RTCSessionDescription({ type: 'offer', sdp: target});
    await this.rtcConn.setRemoteDescription(this.connAddressTarget);
    
    this.connAddressMe = await this.rtcConn.createAnswer();
    this.rtcConn.setLocalDescription(this.connAddressMe);

    this.rtcConn.onconnectionstatechange = () => {
      console.log(`Connection state changed: ${this.rtcConn.connectionState}`);
      this.onConnectionStateChange(this.rtcConn.connectionState);
      if (this.rtcConn.connectionState === 'failed') {
        console.log('Connection failed, attempting to reconnect...');
        this.reconnect();
      }
    };

    return this;
  }

  addIceCandidate(candidate) {
    if (!this.rtcConn) {
      return;
    }
    this.rtcConn.addIceCandidate(new RTCIceCandidate(candidate))
  }

  async setRemoteSdp(target) {
    if (this.rtcConn.signalingState === 'have-local-offer' && !this.rtcConn.remoteDescription) {
      // console.log('setRemoteDescription', target);
      try {

        this.rtcConn.setRemoteDescription({ type: 'answer', sdp: target})
        .then(() => console.log('Remote SDP set as answer.'))
        .catch(err => console.error('Error handling answer SDP:', err));
      } catch (err) {
        console.error('Error handling answer SDP:', err);
      }
    } else {
      // console.error('Cannot set answer SDP: signaling state is', peerConnection.signalingState);
    }
  }

  dataChannel_initEvent() {
    this.chatChannel.onmessage = async e => {
      const message = e.data;
      
      try {
        if (typeof message === 'string') {
          if (message.startsWith('##FILE_S##')) {
            // 并发保护：正在接收时拒绝新传输，防止两台设备同时发来的数据互相串包
            if (this.#receiving) {
              try { await this.sendMessage('##FILE_BUSY##'); } catch (e) { }
              return;
            }
            // 重置状态
            this.fileInfo = JSON.parse(message.substring(10));
            this.#expectedFileSize = this.fileInfo.size;
            this.#totalChunks = Math.ceil(this.#expectedFileSize / this.#chunkSize);
            this.receivedChunks = new Array(this.#totalChunks).fill(null);
            this.receivedSize = 0;
            this.#missingChunks.clear();
            this.#receiving = true;
            this.#setTransferTimeout();
            
            // 发送确认收到文件信息
            await this.sendMessage('##FILE_S_ACK##');
            // 通知界面开始接收
            this.onReceivingFile?.(this.fileInfo);
            
          } else if (message === '##FILE_CANCEL##') {
            // 对方取消了发送：清理接收状态并通知界面
            const cancelledInfo = this.fileInfo;
            this.#cleanupTransfer();
            if (cancelledInfo) {
              this.onTransferCancelled?.(cancelledInfo);
            }
          } else if (message === '##FILE_E##') {
            // 检查是否有缺失的块
            const missingChunks = this.receivedChunks
              .map((chunk, index) => chunk === null ? index : -1)
              .filter(index => index !== -1);

            if (missingChunks.length > 0) {
              console.log(`Missing chunks: ${missingChunks.length}, requesting retry...`);
              // 请求重传缺失的块
              await this.sendMessage(JSON.stringify({
                type: '##RETRY_REQUEST##',
                chunks: missingChunks
              }));
              return;
            }

            // 验证文件完整性
            if (this.receivedSize === this.#expectedFileSize) {
              try {
                const validChunks = this.receivedChunks.filter(chunk => chunk !== null);
                // 带上正确的 MIME，图片/视频才能被浏览器正常渲染与保存
                const mime = mimeByName(this.fileInfo.name);
                let blob = new Blob(validChunks, { type: mime });
                let url = URL.createObjectURL(blob);
                this.onReviceFile({ url, name: this.fileInfo.name, size: blob.size, blob });
                await this.sendMessage('##FILE_RECEIVED##');
              } catch (error) {
                console.error('Error creating blob:', error);
              }
            } else {
              console.error(`File size mismatch: expected ${this.#expectedFileSize}, got ${this.receivedSize}`);
              // 重新请求所有缺失的块
              const allMissingChunks = this.receivedChunks
                .map((chunk, index) => chunk === null ? index : -1)
                .filter(index => index !== -1);
              
              if (allMissingChunks.length > 0) {
                await this.sendMessage(JSON.stringify({
                  type: '##RETRY_REQUEST##',
                  chunks: allMissingChunks
                }));
                return;
              }
            }
            this.#cleanupTransfer();
            
          } else {
            try {
              const parsed = JSON.parse(message);
              if (parsed.type === '##CHUNK_INFO##') {
                // 处理chunk信息
                this.#currentChunkInfo = parsed.data;
              } else if (parsed.type === '##RETRY_REQUEST##') {
                // 处理重传请求
                console.log(`Received retry request for ${parsed.chunks.length} chunks`);
                for (const chunkIndex of parsed.chunks) {
                  await this.sendChunk(this.#pendingFile, chunkIndex);
                  // 添加小延迟避免网络拥塞
                  await new Promise(resolve => setTimeout(resolve, 50));
                }
                // 重新发送文件结束标记
                await this.sendMessage('##FILE_E##');
              } else {
                this.onmessage(message);
              }
            } catch {
              this.onmessage(message);
            }
          }
        } else if (this.receivedChunks && this.#currentChunkInfo) {
          // 重置超时计时器
          this.#setTransferTimeout();
          
          const { index, size } = this.#currentChunkInfo;
          
          if (message instanceof ArrayBuffer || message instanceof Uint8Array) {
            const buffer = message instanceof Uint8Array ? message.buffer : message;
            if (buffer.byteLength === size) {
              this.receivedChunks[index] = buffer;
              this.receivedSize += buffer.byteLength;
              this.#missingChunks.delete(index);

              // 更新接收进度（每5块刷新一次）
              if (index % 5 === 0 && this.fileInfo) {
                this.onReceiveProgress(this.fileInfo, this.receivedSize, this.#expectedFileSize);
              }

              // 每收到100个块发送一次进度确认
              if (index % 100 === 0) {
                await this.sendMessage(JSON.stringify({
                  type: '##PROGRESS_ACK##',
                  receivedSize: this.receivedSize,
                  lastIndex: index
                }));
              }
            } else {
              console.error(`Chunk size mismatch at index ${index}`);
              this.#missingChunks.add(index);
            }
          }
        }
      } catch (error) {
        console.error('Error processing message:', error);
      }
    };

    this.chatChannel.onopen = () => console.log('chatChannel is open');
    this.chatChannel.onclose = () => console.log('DataChannel is closed');
  }
  checkBufferedAmount() {
    const maxBufferedAmount = 1024 * 1024; // 最大缓冲区 1MB
    return new Promise(resolve => {
      if (this.chatChannel.bufferedAmount > maxBufferedAmount) {
        // 如果缓冲区超过阈值，等待 bufferedamountlow 事件
        const handleBufferedAmountLow = () => {
          this.chatChannel.removeEventListener('bufferedamountlow', handleBufferedAmountLow);
          resolve();
        };
        this.chatChannel.addEventListener('bufferedamountlow', handleBufferedAmountLow);
      } else {
        // 缓冲区未满，立即解析
        resolve();
      }
    });
  }
  async sendFileBytes(file, onProgress) {
    return new Promise((resolve, reject) => {
      this.#totalChunks = Math.ceil(file.size / this.#chunkSize);
      let currentChunk = 0;
      let totalSent = 0;
      let lastProgressUpdate = Date.now();
      let retryCount = 0;

      const fileReader = new FileReader();
      
      fileReader.onerror = () => {
        reject(new Error('File reading failed'));
      };

      const sendChunk = async (chunkIndex) => {
        try {
          const start = chunkIndex * this.#chunkSize;
          const end = Math.min(start + this.#chunkSize, file.size);
          const chunk = file.slice(start, end);
          
          // 读取chunk数据
          const buffer = await new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result);
            reader.onerror = reject;
            reader.readAsArrayBuffer(chunk);
          });

          // 创建包含元数据的消息
          const chunkInfo = {
            index: chunkIndex,
            total: this.#totalChunks,
            size: buffer.byteLength
          };
          
          // 发送chunk信息
          await this.sendMessage(JSON.stringify({
            type: '##CHUNK_INFO##',
            data: chunkInfo
          }));
          
          // 发送实际数据
          await this.checkBufferedAmount();
          this.chatChannel.send(buffer);
          
          totalSent += buffer.byteLength;

          // 更新进度
          const now = Date.now();
          if (now - lastProgressUpdate > 100) {
            if (onProgress) {
              onProgress(totalSent, file.size);
            }
            lastProgressUpdate = now;
          }

        } catch (e) {
          console.error(`Error sending chunk ${chunkIndex}:`, e);
          throw e;
        }
      };

      const processNextChunk = async () => {
        try {
          if (this.#isTransferCancelled) {
            // 用户已取消：立即结束，不再发后续数据
            resolve();
            return;
          }

          if (currentChunk < this.#totalChunks) {
            await sendChunk(currentChunk);
            currentChunk++;
            setTimeout(processNextChunk, 0);
          } else {
            if (onProgress) {
              onProgress(totalSent, file.size);
            }
            resolve();
          }
        } catch (e) {
          if (retryCount < this.#maxRetries) {
            retryCount++;
            console.log(`Retrying chunk ${currentChunk}, attempt ${retryCount}`);
            setTimeout(processNextChunk, 1000); // 1秒后重试
          } else {
            reject(e);
          }
        }
      };

      processNextChunk();
    });
  }

  async sendFile(fileInfo, file, onProgress) {
    try {
      this.#isTransferCancelled = false;
      this.#pendingFile = file;
      
      if (this.chatChannel.readyState !== 'open') {
        throw new Error('Connection not open');
      }

      // 发送文件信息并等待确认
      await this.sendMessage('##FILE_S##' + JSON.stringify(fileInfo));
      await new Promise((resolve, reject) => {
        // 超时后必须移除监听器，避免多次失败累积泄漏
        const timeout = setTimeout(() => {
          this.chatChannel.removeEventListener('message', handler);
          reject(new Error('File start confirmation timeout'));
        }, 5000);
        const handler = (e) => {
          if (e.data === '##FILE_BUSY##') {
            // 对方正在接收别的文件，明确报错而不是干等超时
            clearTimeout(timeout);
            this.chatChannel.removeEventListener('message', handler);
            reject(new Error('对方正在接收其他文件，请稍后再试'));
          } else if (e.data === '##FILE_S_ACK##') {
            clearTimeout(timeout);
            this.chatChannel.removeEventListener('message', handler);
            resolve();
          }
        };
        this.chatChannel.addEventListener('message', handler);
      });
      
      // 发送文件内容
      await this.sendFileBytes(file, onProgress);

      // 用户已取消：抛出专用标记，上层界面不弹错误提示
      if (this.#isTransferCancelled) {
        this.#pendingFile = null;
        throw new Error('CANCELLED');
      }

      if (!this.#isTransferCancelled) {
        // 发送结束标记并等待确认
        await this.sendMessage('##FILE_E##');

        return new Promise((resolve, reject) => {
          const timeout = setTimeout(() => {
            this.chatChannel.removeEventListener('message', confirmHandler);
            reject(new Error('File transfer confirmation timeout'));
          }, 60000); // 60秒超时，给重传留足时间

          const confirmHandler = (e) => {
            if (e.data === '##FILE_RECEIVED##') {
              clearTimeout(timeout);
              this.chatChannel.removeEventListener('message', confirmHandler);
              this.#pendingFile = null;
              resolve();
            }
          };

          this.chatChannel.addEventListener('message', confirmHandler);
        });
      }
    } catch (e) {
      console.error('Send file failed:', e);
      this.#pendingFile = null;
      throw e;
    }
  }
  
  async sendMessage(message) {
    if (!this.chatChannel) {
      console.log(this.id, '------chatChannel is null');
      return;
    }
    if (this.chatChannel.readyState === 'open') {
      await this.chatChannel.send(message);
    } else {
      throw new Error('DataChannel is not open');
    }
  }

  // 添加取消传输方法
  cancelTransfer() {
    this.#isTransferCancelled = true;
    if (this.chatChannel && this.chatChannel.readyState === 'open') {
      // 通知接收方取消（通道保持打开，链路不受影响）
      try {
        this.chatChannel.send('##FILE_CANCEL##');
      } catch (e) {
        console.error('发送取消通知失败:', e);
      }
    }
    this.#pendingFile = null;
  }

  // 添加重连方法
  async reconnect() {
    console.log('Attempting to reconnect...');
    if (this.connAddressTarget) {
      try {
        await this.connectTarget(this.connAddressTarget.sdp);
      } catch (error) {
        console.error('Reconnection failed:', error);
      }
    }
  }

  // 获取当前连接状态
  getConnectionState() {
    if (!this.rtcConn) {
      return CONNECTION_STATES.DISCONNECTED;
    }
    return this.rtcConn.connectionState;
  }

  // 检查是否已连接
  isConnected() {
    return this.rtcConn && this.rtcConn.connectionState === 'connected';
  }

  #setTransferTimeout() {
    this.#clearTransferTimeout();
    this.#transferTimeout = setTimeout(() => {
      console.error('File transfer timeout');
      const info = this.fileInfo;
      this.#cleanupTransfer();
      // 通知界面“接收中断”，不再静默卡死进度
      if (info) {
        this.onTransferError?.(info);
      }
    }, 60000); // 60秒收不到任何数据才算超时，弱网/重传不会被误杀
  }
  
  #clearTransferTimeout() {
    if (this.#transferTimeout) {
      clearTimeout(this.#transferTimeout);
      this.#transferTimeout = null;
    }
  }
  
  #cleanupTransfer() {
    this.#clearTransferTimeout();
    this.receivedChunks = null;
    this.receivedSize = 0;
    this.fileInfo = null;
    this.#expectedFileSize = 0;
    this.#currentChunkInfo = null; // 清理残留，防止影响下一次传输
    this.#receiving = false;
  }

  async sendChunk(file, chunkIndex) {
    if (!file) {
      throw new Error('No file to send chunk from');
    }
    
    const start = chunkIndex * this.#chunkSize;
    const end = Math.min(start + this.#chunkSize, file.size);
    const chunk = file.slice(start, end);
    
    // 读取chunk数据
    const buffer = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = reject;
      reader.readAsArrayBuffer(chunk);
    });

    // 创建包含元数据的消息
    const chunkInfo = {
      index: chunkIndex,
      total: this.#totalChunks,
      size: buffer.byteLength
    };
    
    // 发送chunk信息
    await this.sendMessage(JSON.stringify({
      type: '##CHUNK_INFO##',
      data: chunkInfo
    }));
    
    // 发送实际数据
    await this.checkBufferedAmount();
    this.chatChannel.send(buffer);
  }
}