/**
 * AI 共用服務：各模組用不同提示詞範本呼叫同一本地模型（Ollama 台灣 3B）。
 * generate(templateName, variables) → 結構化 JSON，schema 驗證，
 * 不合格重產一次，仍失敗或模型連不上 → 回傳 {engine:'rules', fallback:true} 由呼叫端規則版接手。
 */
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';
import { ollamaGenerate } from './ollama.js';

const templateDir = path.join(config.root, 'profiles', 'templates');

export function listTemplates() {
  return fs.readdirSync(templateDir).filter((f) => f.endsWith('.json'))
    .map((f) => { const t = loadTemplate(f.replace('.json', '')); return { name: t.name, module: t.module, title: t.title, status: t.status }; });
}

export function loadTemplate(name) {
  const file = path.join(templateDir, `${name}.json`);
  if (!fs.existsSync(file)) throw new Error(`找不到 AI 範本：${name}`);
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

export function renderPrompt(template, variables = {}) {
  return template.prompt.replace(/\{\{(\w+)\}\}/g, (_, k) => String(variables[k] ?? ''));
}

export function validateSchema(obj, schema) {
  if (!obj || typeof obj !== 'object') return { ok: false, reason: '非 JSON 物件' };
  for (const [key, type] of Object.entries(schema)) {
    const v = obj[key];
    if (type === 'string' && (typeof v !== 'string' || v.trim().length < 2)) return { ok: false, reason: `欄位 ${key} 缺失或過短` };
    if (type === 'string[]') obj[key] = (Array.isArray(v) ? v : v ? [v] : []).map((x) => typeof x === 'string' ? x : JSON.stringify(x));
    if (type === 'boolean' && typeof v !== 'boolean') obj[key] = Boolean(v);
  }
  return { ok: true };
}

export async function generate(templateName, variables = {}, { generateFn = ollamaGenerate } = {}) {
  const template = loadTemplate(templateName);
  const prompt = renderPrompt(template, variables);
  let lastError = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const raw = await generateFn(attempt === 0 ? prompt : `${prompt}\n\n（上次輸出格式不合格，請務必只輸出符合 schema 的 JSON）`);
      const parsed = JSON.parse(raw);
      const v = validateSchema(parsed, template.schema);
      if (v.ok) return { result: parsed, engine: 'ollama', template: templateName, status: 'AI 草稿（待人工審閱）', note: template.note || null };
      lastError = new Error(v.reason);
    } catch (err) {
      lastError = err;
      if (attempt === 0 && /fetch|ECONNREFUSED|abort|HTTP/i.test(String(err.message))) break;
    }
  }
  // 規則退回：依 schema 產出占位草稿（帶入輸入摘要），確保流程不中斷、待人工補寫
  const inputSummary = Object.values(variables).filter(Boolean).join('；').slice(0, 300);
  const result = {};
  for (const [key, type] of Object.entries(template.schema)) {
    result[key] = type === 'string[]' ? [] : type === 'boolean' ? false
      : `（規則版草稿，模型不可用，請人工補寫）輸入摘要：${inputSummary}`;
  }
  return { result, engine: 'rules', fallback: true, template: templateName, status: 'AI 草稿（待人工審閱）', note: `模型不可用或輸出不合格（${lastError?.message || '未知'}），已退回規則版` };
}
