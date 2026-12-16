/**
 * LINE Messaging API Webhook 接收與 HMAC-SHA256 簽章驗證
 */
import crypto from 'node:crypto';
import { appendGroupMessage } from '../core/store.js';

export function verifyLineSignature(rawBody, signature, channelSecret) {
  if (!channelSecret) return true; // 未設定 Secret 時僅供本機開發測試
  const hash = crypto
    .createHmac('sha256', channelSecret)
    .update(rawBody)
    .digest('base64');
  return hash === signature;
}

export async function handleLineWebhook(rawBody, signature, profile) {
  const secret = process.env.LINE_CHANNEL_SECRET || '';
  if (!verifyLineSignature(rawBody, signature, secret)) {
    return { ok: false, status: 401, error: 'Invalid LINE signature' };
  }

  const payload = JSON.parse(rawBody);
  const events = Array.isArray(payload.events) ? payload.events : [];
  const saved = [];

  for (const ev of events) {
    if (ev.type === 'message' && ev.message?.type === 'text') {
      const senderId = ev.source?.userId ? ev.source.userId.slice(-4) : 'LINE';
      const rec = appendGroupMessage({
        source: 'LINE',
        sender: `Staff_${senderId}`,
        text: ev.message.text
      }, profile);
      saved.push(rec);
    }
  }

  return { ok: true, status: 200, count: saved.length, saved };
}
