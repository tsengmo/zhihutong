import http from 'node:http';
import assert from 'node:assert';
import { loadProfile } from '../src/config.js';
import { anonymizeMessage } from '../src/core/anonymizer.js';
import { classifyMessage, validateReport, ruleBasedReport, generateReport } from '../src/core/pipeline.js';
import { DEMO } from '../scripts/demo-data.js';

let passed = 0;
const ok = (name) => { passed++; console.log('✓', name); };

const care = loadProfile('longterm-care');
const factory = loadProfile('factory');
ok('兩份產業設定檔載入');

const anon = anonymizeMessage('陳阿公電話 0912-345-678，A01 今天穩定', '小明');
assert.ok(!anon.anonymizedText.includes('0912'), '電話應遮蔽');
assert.ok(anon.anonymizedText.includes('Case_A01'), '個案代號標準化');
ok('去識別化：電話遮蔽＋代號標準化');

assert.equal(classifyMessage('Case_A03 剛剛吐了', care).category, '突發照顧事件');
assert.equal(classifyMessage('3號機台停機故障', factory).category, '設備異常');
ok('分類依 profile 關鍵字（長照／工廠）');

const toMsgs = (lines, profile) => lines.map((l) => {
  const a = anonymizeMessage(l.replace(/^\d{1,2}:\d{2}\s*/, ''), 'Staff_A');
  return { timeStr: l.slice(0, 5), senderLabel: 'Staff_A', anonymizedText: a.anonymizedText };
});
for (const [profile, lines] of [[care, DEMO['longterm-care']], [factory, DEMO.factory]]) {
  const r = ruleBasedReport(toMsgs(lines, profile), profile);
  assert.ok(validateReport(r, profile).ok, `${profile.id} 規則版報告應通過驗證`);
}
ok('規則版報告：長照 SBAR＋工廠異常單皆通過結構驗證');

// Mock Ollama：第一次回不合格 JSON，第二次回合格 → 驗證重產邏輯
let calls = 0;
const mock = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => body += c);
  req.on('end', () => {
    calls++;
    const payload = JSON.parse(body);
    assert.equal(payload.format, 'json');
    const response = calls === 1
      ? JSON.stringify({ situation: '缺欄位' })
      : JSON.stringify({ situation: '今日 Case_A03 嘔吐一次，體溫 37.8，已協助清潔觀察。', background: '上午照顧穩定，13:20 發生嘔吐，13:40 飲水後未再吐。', assessment: '需追蹤體溫與進食耐受度，非診斷。', recommendation: '下一班複測體溫，留意晚餐進食情形。', followUps: ['複測 Case_A03 體溫'] });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ response }));
  });
});
await new Promise((r) => mock.listen(0, '127.0.0.1', r));
process.env.OLLAMA_HOST = `http://127.0.0.1:${mock.address().port}`;
const { ollamaGenerate } = await import('../src/ai/ollama.js');
const gen = (prompt) => ollamaGenerate(prompt, { host: process.env.OLLAMA_HOST });
const result = await generateReport(toMsgs(DEMO['longterm-care'], care), care, { generate: gen });
assert.equal(result.engine, 'ollama');
assert.equal(calls, 2, '不合格應重產一次');
assert.ok(result.report.situation.includes('Case_A03'));
ok('Ollama mock：不合格重產→合格 SBAR 解析');
mock.close();

// 連不上模型 → 退回規則版
const fallback = await generateReport(toMsgs(DEMO.factory, factory), factory, {
  generate: (p) => ollamaGenerate(p, { host: 'http://127.0.0.1:9', timeoutMs: 1500 })
});
assert.equal(fallback.engine, 'rules');
assert.ok(fallback.note.includes('退回規則版'));
ok('模型連不上自動退回規則版');

console.log(`\n全部 ${passed} 項測試通過`);

// AI 共用服務：範本註冊表＋mock 驗證 SBAR/T1/T6 管線
const { listTemplates, generate: aiGenerate } = await import('../src/ai/service.js');
const templates = listTemplates();
assert.equal(templates.length, 10);
assert.equal(templates.filter((t) => t.status === 'implemented').length, 10);
ok('AI 範本註冊表：10 範本全實作');

const mockGen = async (prompt) => {
  if (prompt.includes('三方草稿')) return JSON.stringify({ careLog: 'Case_A03 13:20 嘔吐，已協助清潔。', nursingNote: '體溫 37.8，持續觀察。', handover: '下一班追蹤進食情形。', familyMessage: '您好，今日有嘔吐情形，團隊密切留意中。', needsFollowUp: true });
  if (prompt.includes('母語')) return JSON.stringify({ translated: 'Case_A01 早餐吃完，喝水 200cc。', summary: '進食飲水正常。', uncertainTerms: [] });
  return JSON.stringify({ situation: '今日平穩。', background: '例行照顧。', assessment: '無異常。', recommendation: '維持例行。', followUps: [] });
};
const t1 = await aiGenerate('t1-three-way', { event: 'Case_A03 吐了', caseId: 'Case_A03' }, { generateFn: mockGen });
assert.equal(t1.engine, 'ollama'); assert.ok(t1.result.careLog.includes('Case_A03'));
const t6 = await aiGenerate('t6-translate', { language: '印尼語', text: 'sudah makan' }, { generateFn: mockGen });
assert.equal(t6.engine, 'ollama'); assert.ok(t6.note.includes('人工審閱'));
const fb = await aiGenerate('sbar', { messages: 'x' }, { generateFn: async () => { throw new Error('fetch failed'); } });
assert.equal(fb.fallback, true);
ok('AI 服務 mock：T1 三方＋T6 轉譯（含人工審閱註記）＋失敗退回');
console.log('（含 AI 服務共', passed, '項）');

// 設備管理：在線判定＋回覆解析＋未設定 MQTT 僅記錄（不假裝送出、不存密碼）
const fs = await import('node:fs');
const os = await import('node:os');
const pathMod = await import('node:path');
const { onlineStatus, parseWifiReply, createDeviceManager } = await import('../src/core/devices.js');
const now = new Date('2026-12-17T12:00:00');
assert.equal(onlineStatus('2026-12-17T11:55:00', now), 'online');
assert.equal(onlineStatus('2026-12-17T11:30:00', now), 'pending');
assert.equal(onlineStatus('2026-12-17T10:00:00', now), 'offline');
assert.equal(onlineStatus(null, now), 'offline');
assert.deepEqual(parseWifiReply('WIFI_LIST:HomeWiFi|-45,Office|-70').networks,
  [{ ssid: 'HomeWiFi', rssi: -45 }, { ssid: 'Office', rssi: -70 }]);
assert.equal(parseWifiReply('WIFI_SWITCH_OK:HomeWiFi').kind, 'wifi-switch-ok');
assert.equal(parseWifiReply('WIFI_SWITCH_FAIL').kind, 'wifi-switch-fail');
const tmpData = fs.mkdtempSync(pathMod.join(os.tmpdir(), 'zht-devices-'));
fs.mkdirSync(pathMod.join(tmpData, 'ingest'), { recursive: true });
fs.writeFileSync(pathMod.join(tmpData, 'ingest', '2026-12-17.json'), JSON.stringify([
  { moduleId: 't9', receivedAt: new Date().toISOString(), alert: true, data: {} }
]));
const dm = createDeviceManager({ dataDir: tmpData, mqtt: null });
const devices = dm.deviceOverview();
assert.equal(devices.length, 18);
assert.equal(devices.find((d) => d.id === 't9').status, 'online');
assert.equal(devices.find((d) => d.id === 't9').alerts, 1);
assert.equal(devices.find((d) => d.id === 't7').status, 'offline');
const cmd = dm.createWifiCommand('t9', 'set', { ssid: 'HomeWiFi', password: 'secret-pass' });
assert.equal(cmd.status, 'recorded');
assert.ok(cmd.note.includes('未設定 MQTT'));
assert.ok(!JSON.stringify(dm.recentCommands()).includes('secret-pass'), '指令紀錄不可存密碼');
assert.throws(() => dm.createWifiCommand('t1', 'scan'), /不是感測類/);
fs.rmSync(tmpData, { recursive: true, force: true });
ok('設備管理：在線判定＋回覆解析＋未設定 MQTT 僅記錄');
console.log('（含設備管理共', passed, '項）');
