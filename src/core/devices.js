/**
 * 設備管理：18 模組在線狀態 + 感測設備 Wi-Fi 遠端指令佇列/紀錄
 * 在線判定依最後 ingest 時間：10 分鐘內=在線、1 小時內=待確認、更久/無=離線。
 * Wi-Fi 指令格式與 SleepCare 韌體一致：
 *   送出 CMD_SCAN_WIFI / CMD_SET_WIFI:<ssid>|<pass>
 *   回覆 WIFI_LIST:<清單> / WIFI_SWITCH_OK:<ssid> / WIFI_SWITCH_FAIL
 * 安全：指令紀錄不存 Wi-Fi 密碼（密碼只存在記憶體佇列，送出即丟棄）。
 * 未設定 MQTT broker 時指令狀態為 recorded（僅記錄，未送出），不假裝送出。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from '../config.js';
import { MODULES, findModule } from './modules.js';
import { getTodayDateStr } from './store.js';

export const ONLINE_WINDOW_MS = 10 * 60 * 1000;
export const PENDING_WINDOW_MS = 60 * 60 * 1000;
export const REPLY_TIMEOUT_MS = 30000;

export function onlineStatus(lastReceivedAt, now = new Date()) {
  if (!lastReceivedAt) return 'offline';
  const age = now.getTime() - new Date(lastReceivedAt).getTime();
  if (Number.isNaN(age) || age > PENDING_WINDOW_MS) return 'offline';
  if (age <= ONLINE_WINDOW_MS) return 'online';
  return 'pending';
}

export const STATUS_LABEL = { online: '在線', pending: '待確認', offline: '離線' };

/** 解析設備回覆；WIFI_LIST 清單格式容錯：逗號/分號/換行分隔，項目可為 ssid 或 ssid|rssi 或 ssid:rssi */
export function parseWifiReply(payload) {
  const text = String(payload || '').trim();
  if (text.startsWith('WIFI_LIST:')) {
    const raw = text.slice('WIFI_LIST:'.length).trim();
    const networks = raw.split(/[,;\n]/).map((item) => item.trim()).filter(Boolean).map((item) => {
      const m = item.match(/^(.*?)[|:](-?\d+)$/);
      return m ? { ssid: m[1].trim(), rssi: Number(m[2]) } : { ssid: item, rssi: null };
    }).filter((n) => n.ssid);
    return { kind: 'wifi-list', networks, raw: text };
  }
  if (text.startsWith('WIFI_SWITCH_OK')) {
    return { kind: 'wifi-switch-ok', ssid: text.split(':').slice(1).join(':').trim() || null, raw: text };
  }
  if (text.startsWith('WIFI_SWITCH_FAIL')) return { kind: 'wifi-switch-fail', raw: text };
  return { kind: 'unknown', raw: text };
}

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

export function createDeviceManager({ dataDir = config.dataDir, mqtt = null, cmdTopicTemplate = config.mqttCmdTopicTemplate, replyTopicTemplate = config.mqttReplyTopicTemplate } = {}) {
  const ingestDir = path.join(dataDir, 'ingest');
  const commandFile = path.join(dataDir, 'device-commands.json');
  fs.mkdirSync(dataDir, { recursive: true });
  // 記憶體佇列：id -> {topic, payload}（含密碼，不落地）
  const pendingPayloads = new Map();
  const replyTimers = new Map();

  const topicFor = (template, mod) => template.replaceAll('{module}', mod.id).replaceAll('{slug}', mod.slug);
  const cmdTopic = (mod) => mod.cmdTopic || topicFor(cmdTopicTemplate, mod);
  const replyTopic = (mod) => mod.replyTopic || topicFor(replyTopicTemplate, mod);

  function loadCommands() { return readJson(commandFile, []); }
  function saveCommands(list) { fs.writeFileSync(commandFile, JSON.stringify(list.slice(-200), null, 2)); }
  function updateCommand(id, patch) {
    const list = loadCommands();
    const cmd = list.find((c) => c.id === id);
    if (!cmd) return null;
    Object.assign(cmd, patch);
    saveCommands(list);
    return cmd;
  }

  /** 18 模組設備清單：狀態、最後回報、今日筆數、異常數 */
  function deviceOverview(now = new Date()) {
    const today = getTodayDateStr(now);
    const todayRecords = readJson(path.join(ingestDir, `${today}.json`), []);
    // 最後回報跨日找：由新到舊掃 ingest 檔，找到全部模組或掃滿 30 天份為止
    const lastByModule = new Map();
    let files = [];
    try { files = fs.readdirSync(ingestDir).filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort().reverse().slice(0, 30); } catch { files = []; }
    for (const file of files) {
      for (const r of readJson(path.join(ingestDir, file), [])) {
        if (!r.receivedAt) continue;
        const prev = lastByModule.get(r.moduleId);
        if (!prev || r.receivedAt > prev) lastByModule.set(r.moduleId, r.receivedAt);
      }
      if (lastByModule.size >= MODULES.length) break;
    }
    return MODULES.map((mod) => {
      const mine = todayRecords.filter((r) => r.moduleId === mod.id);
      const lastReceivedAt = lastByModule.get(mod.id) || null;
      const status = onlineStatus(lastReceivedAt, now);
      return {
        id: mod.id, slug: mod.slug, name: mod.name, type: mod.type, ingest: mod.ingest,
        wifiManageable: mod.type === 'sensor',
        status, statusLabel: STATUS_LABEL[status],
        lastReceivedAt,
        lastAt: lastReceivedAt ? new Date(lastReceivedAt).toLocaleString('zh-TW', { hour12: false }) : null,
        todayCount: mine.length,
        alerts: mine.filter((r) => r.alert).length
      };
    });
  }

  function trySend(cmd) {
    const pending = pendingPayloads.get(cmd.id);
    if (!pending || !mqtt) return false;
    if (!mqtt.publish(pending.topic, pending.payload)) return false;
    pendingPayloads.delete(cmd.id);
    updateCommand(cmd.id, { status: 'sent', sentAt: new Date().toISOString(), note: '已送出，等待設備回覆' });
    clearTimeout(replyTimers.get(cmd.id));
    const timer = setTimeout(() => {
      const current = loadCommands().find((c) => c.id === cmd.id);
      if (current && current.status === 'sent') {
        updateCommand(cmd.id, { status: 'timeout', note: '30 秒內未收到設備回覆（設備可能離線或 topic 不符）' });
      }
    }, REPLY_TIMEOUT_MS);
    timer.unref?.();
    replyTimers.set(cmd.id, timer);
    return true;
  }

  /** MQTT 連上時把佇列中的指令送出 */
  function flushQueue() {
    for (const cmd of loadCommands().filter((c) => c.status === 'queued')) trySend(cmd);
  }

  /**
   * 建立 Wi-Fi 指令。type: 'scan' | 'set'
   * 回傳指令紀錄（不含密碼）。未設定 MQTT → status=recorded 明示未送出。
   */
  function createWifiCommand(moduleId, type, { ssid = '', password = '' } = {}) {
    const mod = findModule(moduleId);
    if (!mod) throw new Error(`未註冊的模組：${moduleId}`);
    if (mod.type !== 'sensor') throw new Error(`${mod.name} 不是感測類模組，不支援 Wi-Fi 遠端管理`);
    if (type === 'set' && !String(ssid).trim()) throw new Error('缺少 SSID');
    const payload = type === 'scan' ? 'CMD_SCAN_WIFI' : `CMD_SET_WIFI:${String(ssid).trim()}|${password}`;
    const cmd = {
      id: crypto.randomBytes(6).toString('hex'),
      moduleId: mod.id, moduleName: mod.name, type,
      ssid: type === 'set' ? String(ssid).trim() : null,
      topic: cmdTopic(mod), replyTopic: replyTopic(mod),
      status: 'queued', note: '', reply: null, networks: null,
      createdAt: new Date().toISOString(), sentAt: null, repliedAt: null
    };
    const list = loadCommands();
    list.push(cmd);
    saveCommands(list);
    if (!mqtt || !mqtt.configured) {
      return updateCommand(cmd.id, { status: 'recorded', note: '未設定 MQTT，指令僅記錄，未送出' });
    }
    pendingPayloads.set(cmd.id, { topic: cmd.topic, payload });
    if (!trySend(cmd)) {
      updateCommand(cmd.id, { note: 'MQTT 已設定但尚未連線，指令排隊等待送出' });
    }
    return loadCommands().find((c) => c.id === cmd.id);
  }

  /** 收到 MQTT 訊息時比對回覆 topic 與等待中的指令 */
  function handleMqttMessage(topic, payload) {
    const parsed = parseWifiReply(payload);
    if (parsed.kind === 'unknown') return null;
    const list = loadCommands();
    const cmd = [...list].reverse().find((c) => c.replyTopic === topic && (c.status === 'sent' || c.status === 'queued'));
    if (!cmd) return null;
    clearTimeout(replyTimers.get(cmd.id));
    const patch = { status: 'replied', reply: parsed.raw, repliedAt: new Date().toISOString() };
    if (parsed.kind === 'wifi-list') { patch.networks = parsed.networks; patch.note = `掃描完成，共 ${parsed.networks.length} 個網路`; }
    if (parsed.kind === 'wifi-switch-ok') patch.note = `設備已切換至 ${parsed.ssid || cmd.ssid || '新網路'}`;
    if (parsed.kind === 'wifi-switch-fail') { patch.status = 'failed'; patch.note = '設備切換失敗，已退回原 Wi-Fi'; }
    return updateCommand(cmd.id, patch);
  }

  function recentCommands(limit = 20) {
    return loadCommands().slice(-limit).reverse();
  }

  function mqttInfo() {
    return mqtt ? mqtt.describe() : { configured: false, connected: false, broker: null };
  }

  return { deviceOverview, createWifiCommand, handleMqttMessage, recentCommands, flushQueue, mqttInfo, cmdTopic, replyTopic };
}
