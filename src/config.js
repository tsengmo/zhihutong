import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const config = {
  port: Number(process.env.PORT || 3080),
  dailyReportTime: process.env.DAILY_REPORT_TIME || '17:00',
  profileId: process.env.PROFILE || 'longterm-care',
  ollamaHost: (process.env.OLLAMA_HOST || 'http://127.0.0.1:11434').replace(/\/$/, ''),
  ollamaModel: process.env.OLLAMA_MODEL || 'llama-3-taiwan-8b-instruct-128k',
  ollamaTimeoutMs: Number(process.env.OLLAMA_TIMEOUT_MS || 120000),
  dataDir: path.resolve(root, process.env.DATA_DIR || 'data'),
  // 設備管理 MQTT（選填）：未設定 MQTT_BROKER_URL 時 Wi-Fi 指令僅記錄、不送出
  mqttBrokerUrl: process.env.MQTT_BROKER_URL || '',
  mqttUsername: process.env.MQTT_USERNAME || '',
  mqttPassword: process.env.MQTT_PASSWORD || '',
  mqttClientId: process.env.MQTT_CLIENT_ID || 'zhihutong-host',
  mqttCmdTopicTemplate: process.env.MQTT_CMD_TOPIC_TEMPLATE || 'zhihutong/{module}/cmd',
  mqttReplyTopicTemplate: process.env.MQTT_REPLY_TOPIC_TEMPLATE || 'zhihutong/{module}/reply',
  root
};

export function loadProfile(id = config.profileId) {
  const file = path.join(root, 'profiles', `${id}.json`);
  if (!fs.existsSync(file)) throw new Error(`找不到產業設定檔 profiles/${id}.json`);
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

export function listProfiles() {
  return fs.readdirSync(path.join(root, 'profiles'))
    .filter((f) => f.endsWith('.json'))
    .map((f) => { const p = JSON.parse(fs.readFileSync(path.join(root, 'profiles', f), 'utf8')); return { id: p.id, systemName: p.systemName, reportName: p.reportName }; });
}
