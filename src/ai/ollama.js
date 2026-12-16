/**
 * Ollama client（機構主機本地模型）
 * - POST {OLLAMA_HOST}/api/generate，format: json 強制 JSON 輸出
 * - 逾時控制；失敗拋錯，由 pipeline 退回規則邏輯
 */
import { config } from '../config.js';

export async function ollamaGenerate(prompt, { host = config.ollamaHost, model = config.ollamaModel, timeoutMs = config.ollamaTimeoutMs, fetchImpl = fetch } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetchImpl(`${host}/api/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, prompt, stream: false, format: 'json', options: { temperature: 0.2 } }),
      signal: ctrl.signal
    });
    if (!res.ok) throw new Error(`Ollama HTTP ${res.status}`);
    const data = await res.json();
    if (!data.response) throw new Error('Ollama 回應缺少 response 欄位');
    return data.response;
  } finally {
    clearTimeout(timer);
  }
}

export async function ollamaHealth({ host = config.ollamaHost, fetchImpl = fetch } = {}) {
  try {
    const res = await fetchImpl(`${host}/api/tags`, { signal: AbortSignal.timeout(3000) });
    if (!res.ok) return { ok: false, models: [] };
    const data = await res.json();
    return { ok: true, models: (data.models || []).map((m) => m.name) };
  } catch {
    return { ok: false, models: [] };
  }
}
