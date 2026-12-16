/**
 * 模組接入層：18 模組註冊表 + 通用數據接入 + 合併日報素材
 * 感測（sensor）/遊戲（game）/報告（report）/群組（chat）數據統一走 ingest。
 */
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';
import { getTodayDateStr } from './store.js';

const registry = JSON.parse(fs.readFileSync(path.join(config.root, 'modules.json'), 'utf8'));
export const MODULES = registry.modules;
const ingestDir = path.join(config.dataDir, 'ingest');
fs.mkdirSync(ingestDir, { recursive: true });

export function findModule(id) {
  return MODULES.find((m) => m.id === id || m.slug === id) || null;
}

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

export function ingestData(moduleId, payload = {}) {
  const mod = findModule(moduleId);
  if (!mod) throw new Error(`未註冊的模組：${moduleId}`);
  const now = new Date();
  const record = {
    moduleId: mod.id, type: mod.type, dateStr: getTodayDateStr(now),
    timeStr: `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`,
    receivedAt: now.toISOString(),
    alert: Boolean(payload.alert || payload.severity === 'high' || payload.severity === '高'),
    data: payload
  };
  const file = path.join(ingestDir, `${record.dateStr}.json`);
  const list = readJson(file, []);
  list.push(record);
  fs.writeFileSync(file, JSON.stringify(list, null, 2));
  return record;
}

export function getIngestByDate(dateStr) {
  return readJson(path.join(ingestDir, `${dateStr}.json`), []);
}

export function moduleOverview(dateStr = getTodayDateStr()) {
  const records = getIngestByDate(dateStr);
  return MODULES.map((mod) => {
    const mine = records.filter((r) => r.moduleId === mod.id);
    const last = mine[mine.length - 1] || null;
    return {
      ...mod, count: mine.length,
      alerts: mine.filter((r) => r.alert).length,
      lastAt: last ? last.timeStr : null,
      lastData: last ? last.data : null,
      status: mine.length === 0 ? '今日無數據' : mine.some((r) => r.alert) ? '有異常' : '正常'
    };
  });
}

/** 合併日報素材：感測異常＋遊戲成績＋報告模組摘要，轉成給模型/規則版的文字行 */
export function ingestSummaryLines(dateStr = getTodayDateStr()) {
  const records = getIngestByDate(dateStr);
  const lines = [];
  for (const r of records) {
    const mod = findModule(r.moduleId);
    const d = r.data;
    if (r.type === 'sensor') {
      lines.push(`[感測/${mod.name}] ${r.timeStr} ${d.caseId || ''} ${d.event || d.activity || d.metric || ''} ${d.value ?? d.intakeMl ?? ''}${r.alert ? '（異常警示）' : ''}`.trim());
    } else if (r.type === 'game') {
      lines.push(`[復健/${mod.name}] ${r.timeStr} ${d.caseId || ''} 踏階 ${d.steps ?? '-'} 次、得分 ${d.score ?? '-'}${d.progress ? `、${d.progress}` : ''}`);
    } else {
      lines.push(`[報告/${mod.name}] ${r.timeStr} ${d.summary || d.situation || ''}`);
    }
  }
  return lines;
}
