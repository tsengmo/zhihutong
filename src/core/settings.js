/**
 * 機構設定（data/settings.json）：機構名稱、首次設定完成旗標、管理員密碼雜湊
 * 密碼只存加鹽 SHA-256 雜湊，不存明碼；未設定時沿用 .env 的 ADMIN_PASS。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from '../config.js';

const file = path.join(config.dataDir, 'settings.json');
fs.mkdirSync(config.dataDir, { recursive: true });

const DEFAULTS = { institutionName: '', setupDone: false, adminPassSalt: '', adminPassHash: '' };

export function loadSettings() {
  try { return { ...DEFAULTS, ...JSON.parse(fs.readFileSync(file, 'utf8')) }; }
  catch { return { ...DEFAULTS }; }
}

export function saveSettings(patch) {
  const next = { ...loadSettings(), ...patch };
  fs.writeFileSync(file, JSON.stringify(next, null, 2));
  return next;
}

function hashPassword(pass, salt) {
  return crypto.createHash('sha256').update(`${salt}:${pass}`).digest('hex');
}

export function setAdminPassword(pass) {
  const salt = crypto.randomBytes(8).toString('hex');
  return saveSettings({ adminPassSalt: salt, adminPassHash: hashPassword(pass, salt) });
}

/** 驗證管理員密碼：settings 有雜湊優先，否則比對 .env ADMIN_PASS */
export function checkAdminPassword(pass, envPass) {
  const s = loadSettings();
  if (s.adminPassHash) return hashPassword(String(pass || ''), s.adminPassSalt) === s.adminPassHash;
  return Boolean(envPass) && pass === envPass;
}

export function authEnabled(envPass) {
  return Boolean(loadSettings().adminPassHash || envPass);
}

/** 清空營運資料（訊息/報告/接入/匯出），保留 settings.json */
export function clearOperationalData() {
  let removed = 0;
  for (const sub of ['messages', 'reports', 'ingest', 'exports']) {
    const dir = path.join(config.dataDir, sub);
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir)) {
      fs.rmSync(path.join(dir, f), { recursive: true, force: true });
      removed++;
    }
  }
  return removed;
}
