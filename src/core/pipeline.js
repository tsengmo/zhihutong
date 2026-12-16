/**
 * 彙總管線：分類 → 模型彙總（失敗退回規則版）→ 結構驗證 → AI 草稿待核稿
 * 產業差異全部來自 profile 設定檔，引擎本身不含產業邏輯。
 */
import { ollamaGenerate } from '../ai/ollama.js';

export function classifyMessage(text, profile) {
  for (const cat of profile.categories) {
    if (cat.keywords.some((k) => text.includes(k))) return { category: cat.name, severity: cat.severity };
  }
  return { category: '一般回報', severity: '一般' };
}

export function buildPrompt(messages, profile) {
  const lines = messages.map((m) => `[${m.timeStr}] ${m.senderLabel}：${m.anonymizedText}`).join('\n');
  return profile.promptTemplate.replace('{{messages}}', lines);
}

export function validateReport(obj, profile) {
  if (!obj || typeof obj !== 'object') return { ok: false, reason: '非 JSON 物件' };
  for (const sec of profile.reportSections) {
    if (typeof obj[sec.key] !== 'string' || obj[sec.key].trim().length < 4) {
      return { ok: false, reason: `欄位 ${sec.key} 缺失或過短` };
    }
  }
  obj.followUps = (Array.isArray(obj.followUps) ? obj.followUps : []).map((x) => typeof x === 'string' ? x : JSON.stringify(x));
  return { ok: true };
}

export function ruleBasedReport(messages, profile) {
  const byCat = new Map();
  for (const m of messages) {
    const c = classifyMessage(m.anonymizedText, profile);
    if (!byCat.has(c.category)) byCat.set(c.category, []);
    byCat.get(c.category).push(m);
  }
  const urgent = messages.filter((m) => classifyMessage(m.anonymizedText, profile).severity.startsWith('高'));
  const summary = [...byCat.entries()].map(([cat, list]) => `${cat} ${list.length} 則`).join('、');
  const detail = messages.map((m) => `${m.timeStr} ${m.anonymizedText}`).join('；');
  const sections = {};
  const keys = profile.reportSections.map((s) => s.key);
  sections[keys[0]] = urgent.length
    ? `今日共 ${messages.length} 則回報（${summary}）。優先事項：${urgent.map((m) => `${m.timeStr} ${m.anonymizedText}`).join('；')}`
    : `今日共 ${messages.length} 則回報（${summary}），無高優先事件。`;
  sections[keys[1]] = detail || '今日無回報。';
  sections[keys[2]] = urgent.length ? '有高優先事件須追蹤，請核稿人員確認後續處置。' : '整體狀況平穩，依例行流程追蹤。';
  sections[keys[3]] = urgent.length ? '下一班優先追蹤高優先事件，並確認處置結果回報。' : '維持例行照護／作業節奏，異常即時回報。';
  return { ...sections, followUps: urgent.map((m) => `追蹤 ${m.timeStr}：${m.anonymizedText}`) };
}

/**
 * 產出當日報告草稿。優先用本地模型；連不上/輸出不合格（重產一次後）退回規則版。
 * @returns {{report:object, engine:'ollama'|'rules', model?:string, note?:string}}
 */
export async function generateReport(messages, profile, { generate = ollamaGenerate } = {}) {
  const prompt = buildPrompt(messages, profile);
  let lastError = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const raw = await generate(attempt === 0 ? prompt : `${prompt}\n\n（上次輸出格式不合格，請務必只輸出符合格式的 JSON）`);
      const parsed = JSON.parse(raw);
      const v = validateReport(parsed, profile);
      if (v.ok) return { report: parsed, engine: 'ollama' };
      lastError = new Error(v.reason);
    } catch (err) {
      lastError = err;
      if (attempt === 0 && /fetch|ECONNREFUSED|abort|HTTP/i.test(String(err.message))) break; // 連不上就不重試
    }
  }
  return { report: ruleBasedReport(messages, profile), engine: 'rules', note: `模型不可用或輸出不合格（${lastError?.message || '未知'}），已退回規則版` };
}
