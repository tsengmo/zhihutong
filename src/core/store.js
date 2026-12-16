import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';
import { anonymizeMessage } from './anonymizer.js';
import { classifyMessage } from './pipeline.js';
import { buildXlsxBuffer } from '../report/xlsxWriter.js';

const msgDir = path.join(config.dataDir, 'messages');
const reportDir = path.join(config.dataDir, 'reports');
export const EXPORT_DIR = path.join(config.dataDir, 'exports');
for (const d of [msgDir, reportDir, EXPORT_DIR]) fs.mkdirSync(d, { recursive: true });

export function getTodayDateStr(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

export function appendGroupMessage({ text, sender = 'Staff', source = 'manual', timestamp = Date.now() }, profile) {
  const anon = anonymizeMessage(text, sender);
  const d = new Date(timestamp);
  const dateStr = getTodayDateStr(d);
  const msg = {
    id: `${timestamp}-${Math.random().toString(36).slice(2, 8)}`,
    dateStr,
    timeStr: `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`,
    source,
    senderLabel: anon.anonymizedSender || sender,
    anonymizedText: anon.anonymizedText,
    detectedCases: anon.detectedCases || [],
    ...classifyMessage(anon.anonymizedText, profile)
  };
  const file = path.join(msgDir, `${dateStr}.json`);
  const list = readJson(file, []);
  list.push(msg);
  fs.writeFileSync(file, JSON.stringify(list, null, 2));
  return msg;
}

export function getMessagesByDate(dateStr) {
  return readJson(path.join(msgDir, `${dateStr}.json`), []);
}

export function saveDraftReport(dateStr, draft) {
  fs.writeFileSync(path.join(reportDir, `${dateStr}_report.json`), JSON.stringify(draft, null, 2));
  return draft;
}

export function loadDraftReport(dateStr) {
  return readJson(path.join(reportDir, `${dateStr}_report.json`), null);
}

export function exportReportToExcel(dateStr, draft, profile) {
  const rows = [['日期', dateStr], ['系統', profile.systemName], ['報告', profile.reportName], ['產出引擎', draft.engine], ['狀態', draft.status], ['免責', profile.disclaimer], []];
  for (const sec of profile.reportSections) rows.push([sec.label, draft.report[sec.key] || '']);
  rows.push([], ['待追蹤事項', ...(draft.report.followUps || [])]);
  const msgRows = [['時間', '來源', '回報者', '分類', '嚴重度', '內容（去識別化）'],
    ...draft.messages.map((m) => [m.timeStr, m.source, m.senderLabel, m.category, m.severity, m.anonymizedText])];
  const buf = buildXlsxBuffer([
    { name: profile.reportName.slice(0, 31), rows },
    { name: '當日回報明細', rows: msgRows }
  ]);
  const file = path.join(EXPORT_DIR, `${dateStr}_${profile.reportName}.xlsx`);
  fs.writeFileSync(file, buf);
  return file;
}
