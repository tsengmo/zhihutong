/**
 * 智護通群組回報彙總系統 — HTTP 伺服器
 * 產業由 PROFILE 環境變數決定（profiles/*.json），引擎不含產業邏輯。
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { config, loadProfile, listProfiles } from './config.js';
import { appendGroupMessage, getMessagesByDate, getTodayDateStr, saveDraftReport, loadDraftReport, exportReportToExcel } from './core/store.js';
import { generateReport } from './core/pipeline.js';
import { ollamaHealth } from './ai/ollama.js';
import { generate as aiGenerate, listTemplates } from './ai/service.js';
import { handleLineWebhook } from './adapters/lineWebhook.js';
import crypto from 'node:crypto';
import { DEMO } from '../scripts/demo-data.js';
import { ingestData, moduleOverview, ingestSummaryLines, findModule } from './core/modules.js';
import { pollDiscordMessages } from './adapters/discordPoller.js';
import { loadSettings, saveSettings, setAdminPassword, checkAdminPassword, authEnabled, clearOperationalData } from './core/settings.js';
import { MODULES } from './core/modules.js';
import { createDeviceManager } from './core/devices.js';
import { MqttLink } from './adapters/mqttLink.js';
const VERSION = JSON.parse(fs.readFileSync(path.join(config.root, 'package.json'), 'utf8')).version;
const STARTED_AT = new Date().toISOString();
const RECOMMENDED_MODEL = 'llama-3-taiwan-8b-instruct-128k（低規主機可用 llama-3.2-taiwan-3b-instruct）';

let profile = loadProfile();

// 設備管理：MQTT 未設定時 Wi-Fi 指令僅記錄、不送出（UI 明示）
let deviceManager;
const mqttLink = new MqttLink({
  brokerUrl: config.mqttBrokerUrl, username: config.mqttUsername, password: config.mqttPassword,
  clientId: config.mqttClientId,
  onMessage: (topic, payload) => deviceManager?.handleMqttMessage(topic, payload),
  onState: (state) => { if (state.connected) deviceManager?.flushQueue(); }
});
deviceManager = createDeviceManager({ mqtt: mqttLink });
if (mqttLink.configured) {
  for (const mod of MODULES.filter((m) => m.type === 'sensor')) mqttLink.subscribe(deviceManager.replyTopic(mod));
  mqttLink.start();
}
const ADMIN_USER = process.env.ADMIN_USER || 'admin';
const ADMIN_PASS = process.env.ADMIN_PASS || '';
const sessions = new Set();
function isAuthed(req) {
  if (!authEnabled(ADMIN_PASS)) return true; // 未設密碼＝本機展示模式
  const cookie = req.headers.cookie || '';
  const m = cookie.match(/zht_session=([a-f0-9]+)/);
  return Boolean(m && sessions.has(m[1]));
}
const PUBLIC_DIR = path.join(config.root, 'public');

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}
function sendJson(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

async function buildDraft(dateStr) {
  const chatMessages = getMessagesByDate(dateStr);
  // 合併日報：群組 SBAR 素材＋感測異常＋遊戲復健成績＋報告模組摘要
  const ingestLines = ingestSummaryLines(dateStr);
  const messages = [...chatMessages, ...ingestLines.map((line) => ({ timeStr: '', senderLabel: '系統接入', anonymizedText: line }))];
  const { report, engine, note } = await generateReport(messages, profile);
  const draft = {
    dateStr, profileId: profile.id, systemName: profile.systemName, reportName: profile.reportName,
    engine, note: note || null, status: 'AI 草稿（待人工核稿）',
    disclaimer: profile.disclaimer, report, messages: chatMessages, ingestLines, modules: moduleOverview(dateStr), generatedAt: new Date().toISOString()
  };
  return saveDraftReport(dateStr, draft);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  try {
    const openPath = url.pathname === '/api/login' || url.pathname === '/api/health' || url.pathname === '/webhook/line' || url.pathname.startsWith('/api/ingest/');
    if (!openPath && !isAuthed(req)) {
      if (url.pathname === '/' ) { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); return res.end(LOGIN_HTML); }
      return sendJson(res, 401, { error: '請先登入' });
    }
    if (req.method === 'POST' && url.pathname === '/api/login') {
      const body = JSON.parse(await readBody(req) || '{}');
      if (body.user === ADMIN_USER && checkAdminPassword(body.pass, ADMIN_PASS)) {
        const token = crypto.randomBytes(16).toString('hex');
        sessions.add(token);
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Set-Cookie': `zht_session=${token}; HttpOnly; Path=/; SameSite=Lax` });
        return res.end(JSON.stringify({ ok: true }));
      }
      return sendJson(res, 401, { error: '帳號或密碼錯誤' });
    }
    if (req.method === 'POST' && url.pathname === '/api/logout') {
      const m = (req.headers.cookie || '').match(/zht_session=([a-f0-9]+)/);
      if (m) sessions.delete(m[1]);
      return sendJson(res, 200, { ok: true });
    }
    if (req.method === 'GET' && url.pathname === '/api/health') {
      const health = await ollamaHealth();
      const s = loadSettings();
      return sendJson(res, 200, { ok: true, system: profile.systemName, version: VERSION, institutionName: s.institutionName || null, setupDone: s.setupDone, startedAt: STARTED_AT, model: { host: config.ollamaHost, name: config.ollamaModel, connected: health.ok, installed: health.models, recommended: RECOMMENDED_MODEL }, modules: MODULES.length, mqtt: deviceManager.mqttInfo(), dailyReportTime: config.dailyReportTime });
    }
    if (req.method === 'GET' && url.pathname === '/api/setup') {
      const health = await ollamaHealth();
      const s = loadSettings();
      return sendJson(res, 200, { setupDone: s.setupDone, institutionName: s.institutionName, authEnabled: authEnabled(ADMIN_PASS), model: { host: config.ollamaHost, name: config.ollamaModel, connected: health.ok, installed: health.models, recommended: RECOMMENDED_MODEL } });
    }
    if (req.method === 'POST' && url.pathname === '/api/setup/complete') {
      const body = JSON.parse(await readBody(req) || '{}');
      if (body.newPassword) {
        if (String(body.newPassword).length < 6) return sendJson(res, 400, { error: '新密碼至少 6 個字元' });
        setAdminPassword(String(body.newPassword));
      }
      if (body.dataMode === 'clear') clearOperationalData();
      saveSettings({ institutionName: String(body.institutionName || '').trim(), setupDone: true });
      let seeded = false;
      if (body.dataMode === 'demo') {
        const lines = DEMO[profile.id] || DEMO['longterm-care'];
        for (const line of lines) appendGroupMessage({ text: line.replace(/^\d{1,2}:\d{2}\s*/, ''), sender: 'Staff_A', source: 'demo' }, profile);
        ingestData('t9', { caseId: 'Case_A03', event: '跌倒警示', location: '浴室', alert: true });
        ingestData('t7', { caseId: 'Case_A02', intakeMl: 150, dailyTotalMl: 900 });
        ingestData('t11', { caseId: 'Case_A01', steps: 120, score: 860, durationSec: 300 });
        await buildDraft(getTodayDateStr());
        seeded = true;
      }
      return sendJson(res, 200, { ok: true, seeded, institutionName: loadSettings().institutionName });
    }
    if (req.method === 'POST' && url.pathname === '/api/settings/institution') {
      const body = JSON.parse(await readBody(req) || '{}');
      const s = saveSettings({ institutionName: String(body.institutionName || '').trim() });
      return sendJson(res, 200, { ok: true, institutionName: s.institutionName });
    }
    if (req.method === 'POST' && url.pathname === '/api/settings/password') {
      const body = JSON.parse(await readBody(req) || '{}');
      if (!checkAdminPassword(body.currentPassword, ADMIN_PASS) && authEnabled(ADMIN_PASS)) return sendJson(res, 401, { error: '目前密碼不正確' });
      if (!body.newPassword || String(body.newPassword).length < 6) return sendJson(res, 400, { error: '新密碼至少 6 個字元' });
      setAdminPassword(String(body.newPassword));
      return sendJson(res, 200, { ok: true });
    }
    if (req.method === 'GET' && url.pathname === '/api/reports') {
      const dir = path.join(config.dataDir, 'reports');
      const list = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('_report.json')).sort().reverse().map((f) => {
        const d = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
        return { dateStr: d.dateStr, reportName: d.reportName, engine: d.engine, status: d.status, generatedAt: d.generatedAt };
      }) : [];
      return sendJson(res, 200, { reports: list });
    }
    if (req.method === 'GET' && url.pathname === '/api/settings') {
      return sendJson(res, 200, { profile: { id: profile.id, systemName: profile.systemName }, profiles: listProfiles(), ollama: { host: config.ollamaHost, model: config.ollamaModel }, dailyReportTime: config.dailyReportTime, authEnabled: authEnabled(ADMIN_PASS), institutionName: loadSettings().institutionName, version: VERSION });
    }
    if (req.method === 'POST' && url.pathname === '/api/settings/profile') {
      const body = JSON.parse(await readBody(req) || '{}');
      try { profile = loadProfile(body.profileId); return sendJson(res, 200, { ok: true, profile: { id: profile.id, systemName: profile.systemName, reportName: profile.reportName } }); }
      catch (e) { return sendJson(res, 400, { error: String(e.message) }); }
    }
    if (req.method === 'POST' && url.pathname === '/api/demo/seed') {
      const lines = DEMO[profile.id] || DEMO['longterm-care'];
      for (const line of lines) appendGroupMessage({ text: line.replace(/^\d{1,2}:\d{2}\s*/, ''), sender: 'Staff_A', source: 'demo' }, profile);
      // 感測＋遊戲示範數據
      ingestData('t9', { caseId: 'Case_A03', event: '跌倒警示', location: '浴室', alert: true });
      ingestData('t7', { caseId: 'Case_A02', intakeMl: 150, dailyTotalMl: 900 });
      ingestData('t11', { caseId: 'Case_A01', steps: 120, score: 860, durationSec: 300 });
      ingestData('group-c', { caseId: 'Case_A01', steps: 120, score: 860, progress: '較上週進步 15%' });
      const draft = await buildDraft(getTodayDateStr());
      return sendJson(res, 200, { ok: true, draft });
    }
    if (req.method === 'GET' && url.pathname === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(fs.readFileSync(path.join(PUBLIC_DIR, 'index.html'), 'utf8'));
    }
    if (req.method === 'GET' && url.pathname === '/api/status') {
      const health = await ollamaHealth();
      return sendJson(res, 200, { institutionName: loadSettings().institutionName, version: VERSION, profile: { id: profile.id, systemName: profile.systemName, reportName: profile.reportName, reporterLabel: profile.reporterLabel }, profiles: listProfiles(), ollama: { host: config.ollamaHost, model: config.ollamaModel, ...health }, today: getTodayDateStr() });
    }
    if (req.method === 'GET' && url.pathname === '/api/messages') {
      return sendJson(res, 200, { messages: getMessagesByDate(url.searchParams.get('date') || getTodayDateStr()) });
    }
    if (req.method === 'POST' && url.pathname === '/api/messages') {
      const body = JSON.parse(await readBody(req) || '{}');
      if (!body.text) return sendJson(res, 400, { error: '缺少 text' });
      return sendJson(res, 201, { message: appendGroupMessage({ text: body.text, sender: body.sender || 'Staff', source: body.source || 'manual' }, profile) });
    }
    if (req.method === 'POST' && url.pathname === '/api/import') {
      // 手動匯入：LINE 匯出 txt 或逐行貼上，每行一則（可帶 HH:MM 前綴）
      const body = JSON.parse(await readBody(req) || '{}');
      const lines = String(body.text || '').split('\n').map((l) => l.trim()).filter(Boolean);
      const saved = lines.map((line) => appendGroupMessage({ text: line.replace(/^\d{1,2}:\d{2}\s*/, ''), sender: body.sender || 'Staff', source: 'import' }, profile));
      return sendJson(res, 201, { count: saved.length });
    }
    if (req.method === 'POST' && url.pathname === '/api/report/generate') {
      const body = JSON.parse(await readBody(req) || '{}');
      return sendJson(res, 200, { draft: await buildDraft(body.date || getTodayDateStr()) });
    }
    if (req.method === 'GET' && url.pathname === '/api/report') {
      const draft = loadDraftReport(url.searchParams.get('date') || getTodayDateStr());
      return draft ? sendJson(res, 200, { draft }) : sendJson(res, 404, { error: '尚未產出報告' });
    }
    if (req.method === 'POST' && url.pathname === '/api/report/approve') {
      const body = JSON.parse(await readBody(req) || '{}');
      const dateStr = body.date || getTodayDateStr();
      const draft = loadDraftReport(dateStr);
      if (!draft) return sendJson(res, 404, { error: '尚未產出報告' });
      if (body.report) draft.report = { ...draft.report, ...body.report };
      draft.status = `已核稿（${body.approver || '核稿人員'}）`;
      draft.approvedAt = new Date().toISOString();
      return sendJson(res, 200, { draft: saveDraftReport(dateStr, draft) });
    }
    if (req.method === 'GET' && url.pathname === '/api/report/excel') {
      const dateStr = url.searchParams.get('date') || getTodayDateStr();
      const draft = loadDraftReport(dateStr) || await buildDraft(dateStr);
      const file = exportReportToExcel(dateStr, draft, profile);
      res.writeHead(200, { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': `attachment; filename="${encodeURIComponent(path.basename(file))}"` });
      return res.end(fs.readFileSync(file));
    }
    if (req.method === 'GET' && url.pathname === '/api/modules') {
      return sendJson(res, 200, { modules: moduleOverview(url.searchParams.get('date') || getTodayDateStr()) });
    }
    if (req.method === 'GET' && url.pathname === '/api/devices') {
      const devices = deviceManager.deviceOverview();
      return sendJson(res, 200, {
        mqtt: deviceManager.mqttInfo(), devices,
        summary: {
          online: devices.filter((d) => d.status === 'online').length,
          pending: devices.filter((d) => d.status === 'pending').length,
          offline: devices.filter((d) => d.status === 'offline').length
        },
        commands: deviceManager.recentCommands(20)
      });
    }
    if (req.method === 'POST' && /^\/api\/devices\/[^/]+\/wifi-(scan|set)$/.test(url.pathname)) {
      const [, moduleId, action] = url.pathname.match(/^\/api\/devices\/([^/]+)\/wifi-(scan|set)$/);
      const body = JSON.parse(await readBody(req) || '{}');
      try {
        const command = deviceManager.createWifiCommand(decodeURIComponent(moduleId), action, { ssid: body.ssid, password: body.password });
        return sendJson(res, 201, { command, mqtt: deviceManager.mqttInfo() });
      } catch (e) { return sendJson(res, 400, { error: String(e.message) }); }
    }
    if (req.method === 'POST' && url.pathname.startsWith('/api/ingest/')) {
      const moduleId = decodeURIComponent(url.pathname.slice('/api/ingest/'.length));
      if (!findModule(moduleId)) return sendJson(res, 404, { error: `未註冊的模組：${moduleId}` });
      const body = JSON.parse(await readBody(req) || '{}');
      return sendJson(res, 201, { record: ingestData(moduleId, body) });
    }
    if (req.method === 'GET' && url.pathname === '/api/ai/templates') {
      return sendJson(res, 200, { templates: listTemplates() });
    }
    if (req.method === 'POST' && url.pathname.startsWith('/api/ai/')) {
      const name = decodeURIComponent(url.pathname.slice('/api/ai/'.length));
      const body = JSON.parse(await readBody(req) || '{}');
      try { return sendJson(res, 200, await aiGenerate(name, body)); }
      catch (e) { return sendJson(res, 404, { error: String(e.message) }); }
    }
    if (req.method === 'POST' && url.pathname === '/webhook/line') {
      const raw = await readBody(req);
      const result = await handleLineWebhook(raw, req.headers['x-line-signature'], profile);
      return sendJson(res, result.status, result);
    }
    if (req.method === 'POST' && url.pathname === '/api/discord/sync') {
      return sendJson(res, 200, await pollDiscordMessages(profile));
    }
    return sendJson(res, 404, { error: 'Not found' });
  } catch (err) {
    return sendJson(res, 500, { error: String(err.message || err) });
  }
});

// 每日定時彙整
setInterval(async () => {
  const now = new Date();
  const hhmm = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  if (hhmm === config.dailyReportTime) {
    try { await buildDraft(getTodayDateStr()); console.log(`[${hhmm}] 每日彙整完成`); } catch (e) { console.error('每日彙整失敗', e); }
  }
}, 30000);

server.listen(config.port, () => {
  console.log(`${profile.systemName}（profile=${profile.id}）啟動：http://127.0.0.1:${config.port}`);
  console.log(`模型：${config.ollamaModel} @ ${config.ollamaHost}（連不上自動退回規則版）`);
  console.log(mqttLink.configured ? `設備管理 MQTT：${mqttLink.describe().broker}` : '設備管理 MQTT：未設定（Wi-Fi 指令僅記錄）');
});

const LOGIN_HTML = `<!DOCTYPE html><html lang="zh-Hant-TW"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>智護通登入</title>
<style>body{font-family:"Noto Sans TC",system-ui,sans-serif;background:#f4f6f8;display:grid;place-items:center;min-height:100vh;margin:0}
.card{background:#fff;border:1px solid #e2e8f0;border-radius:14px;padding:28px;width:min(340px,90vw)}h1{font-size:19px;margin:0 0 16px}
input{width:100%;box-sizing:border-box;border:1px solid #e2e8f0;border-radius:10px;padding:10px;margin-bottom:10px;font:inherit}
button{width:100%;background:#0e7c86;color:#fff;border:0;border-radius:10px;padding:11px;font:inherit;cursor:pointer}#err{color:#b91c1c;font-size:13px}</style></head>
<body><div class="card"><h1>智護通 AI 長照照護系統</h1>
<input id="u" placeholder="帳號" autocomplete="username"><input id="p" type="password" placeholder="密碼" autocomplete="current-password">
<button onclick="login()">登入</button><p id="err"></p></div>
<script>async function login(){const r=await fetch('/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({user:u.value,pass:p.value})});
if(r.ok)location.reload();else err.textContent='帳號或密碼錯誤';}</script></body></html>`;
