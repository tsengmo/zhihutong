/**
 * 極簡 MQTT 3.1.1 客戶端（零依賴，node:net / node:tls）
 * 只做智護通設備管理需要的：CONNECT、SUBSCRIBE（QoS0）、PUBLISH（QoS0）、PING。
 * broker 由環境變數 MQTT_BROKER_URL 設定（mqtt:// 或 mqtts://，可含帳密）；
 * 未設定時 configured=false，呼叫端必須明示「指令僅記錄」，不可假裝送出。
 */
import net from 'node:net';
import tls from 'node:tls';

function encodeRemainingLength(n) {
  const bytes = [];
  do { let b = n % 128; n = Math.floor(n / 128); if (n > 0) b |= 0x80; bytes.push(b); } while (n > 0);
  return Buffer.from(bytes);
}
function encodeString(s) {
  const b = Buffer.from(String(s), 'utf8');
  const len = Buffer.alloc(2); len.writeUInt16BE(b.length);
  return Buffer.concat([len, b]);
}
function packet(type, payload) {
  return Buffer.concat([Buffer.from([type]), encodeRemainingLength(payload.length), payload]);
}

export class MqttLink {
  constructor({ brokerUrl = '', username = '', password = '', clientId = 'zhihutong-host', onMessage = () => {}, onState = () => {} } = {}) {
    this.brokerUrl = brokerUrl;
    this.configured = Boolean(brokerUrl);
    this.connected = false;
    this.onMessage = onMessage;
    this.onState = onState;
    this.clientId = clientId;
    this.socket = null;
    this.buffer = Buffer.alloc(0);
    this.subscriptions = new Set();
    this.packetId = 1;
    this.reconnectTimer = null;
    this.pingTimer = null;
    this.closed = false;
    if (this.configured) {
      const u = new URL(brokerUrl);
      this.secure = u.protocol === 'mqtts:' || u.protocol === 'ssl:';
      this.host = u.hostname;
      this.port = Number(u.port || (this.secure ? 8883 : 1883));
      this.username = username || decodeURIComponent(u.username || '');
      this.password = password || decodeURIComponent(u.password || '');
    }
  }

  /** 對外顯示用（不含帳密） */
  describe() {
    if (!this.configured) return { configured: false, connected: false, broker: null };
    return { configured: true, connected: this.connected, broker: `${this.secure ? 'mqtts' : 'mqtt'}://${this.host}:${this.port}` };
  }

  start() {
    if (!this.configured || this.socket) return;
    this.closed = false;
    this._connect();
  }

  stop() {
    this.closed = true;
    clearTimeout(this.reconnectTimer); clearInterval(this.pingTimer);
    if (this.socket) { try { this.socket.write(packet(0xe0, Buffer.alloc(0))); } catch { /* ignore */ } this.socket.destroy(); this.socket = null; }
    this.connected = false;
  }

  subscribe(topic) {
    this.subscriptions.add(topic);
    if (this.connected) this._sendSubscribe(topic);
  }

  /** 回傳 true 表示已寫入連線；未連線回 false，呼叫端負責排隊或明示未送出 */
  publish(topic, payload) {
    if (!this.connected || !this.socket) return false;
    const body = Buffer.concat([encodeString(topic), Buffer.from(String(payload), 'utf8')]);
    this.socket.write(packet(0x30, body));
    return true;
  }

  _connect() {
    const sock = this.secure
      ? tls.connect({ host: this.host, port: this.port, servername: this.host })
      : net.connect({ host: this.host, port: this.port });
    this.socket = sock;
    sock.setTimeout(15000, () => sock.destroy(new Error('MQTT 連線逾時')));
    sock.on(this.secure ? 'secureConnect' : 'connect', () => {
      sock.setTimeout(0);
      let flags = 0x02; // clean session
      if (this.username) flags |= 0x80;
      if (this.password) flags |= 0x40;
      const variable = Buffer.concat([
        encodeString('MQTT'), Buffer.from([4, flags, 0, 60])
      ]);
      const payloadParts = [encodeString(this.clientId)];
      if (this.username) payloadParts.push(encodeString(this.username));
      if (this.password) payloadParts.push(encodeString(this.password));
      sock.write(packet(0x10, Buffer.concat([variable, ...payloadParts])));
    });
    sock.on('data', (chunk) => this._onData(chunk));
    sock.on('error', () => { /* close 事件統一處理重連 */ });
    sock.on('close', () => {
      const wasConnected = this.connected;
      this.connected = false;
      this.socket = null;
      clearInterval(this.pingTimer);
      this.onState(this.describe());
      if (!this.closed) {
        this.reconnectTimer = setTimeout(() => this._connect(), wasConnected ? 5000 : 15000);
        this.reconnectTimer.unref?.();
      }
    });
  }

  _sendSubscribe(topic) {
    const id = Buffer.alloc(2); id.writeUInt16BE(this.packetId = (this.packetId % 65535) + 1);
    const body = Buffer.concat([id, encodeString(topic), Buffer.from([0])]);
    this.socket.write(packet(0x82, body));
  }

  _onData(chunk) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    for (;;) {
      if (this.buffer.length < 2) return;
      let multiplier = 1, remaining = 0, idx = 1, digit;
      do {
        if (idx >= this.buffer.length) return;
        digit = this.buffer[idx++];
        remaining += (digit & 0x7f) * multiplier;
        multiplier *= 128;
      } while (digit & 0x80);
      if (this.buffer.length < idx + remaining) return;
      const header = this.buffer[0];
      const type = header & 0xf0;
      const body = this.buffer.subarray(idx, idx + remaining);
      this.buffer = this.buffer.subarray(idx + remaining);
      this._handlePacket(type, body, header);
    }
  }

  _handlePacket(type, body, header = 0) {
    if (type === 0x20) { // CONNACK
      const rc = body[1];
      if (rc === 0) {
        this.connected = true;
        for (const topic of this.subscriptions) this._sendSubscribe(topic);
        clearInterval(this.pingTimer);
        this.pingTimer = setInterval(() => { if (this.socket) this.socket.write(packet(0xc0, Buffer.alloc(0))); }, 30000);
        this.pingTimer.unref?.();
        this.onState(this.describe());
      } else if (this.socket) {
        this.socket.destroy(new Error(`MQTT CONNACK rc=${rc}`));
      }
    } else if (type === 0x30) { // PUBLISH
      const topicLen = body.readUInt16BE(0);
      const topic = body.subarray(2, 2 + topicLen).toString('utf8');
      const qos = (header >> 1) & 0x03;
      const payloadStart = 2 + topicLen + (qos > 0 ? 2 : 0); // QoS>0 多 2 bytes packet id
      const payload = body.subarray(payloadStart).toString('utf8');
      try { this.onMessage(topic, payload); } catch { /* 回覆處理錯誤不中斷連線 */ }
    }
  }
}
