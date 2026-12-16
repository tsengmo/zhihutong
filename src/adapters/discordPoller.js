/**
 * Discord Bot REST API 頻道訊息同步模組
 * 需設定 DISCORD_BOT_TOKEN 與 DISCORD_CHANNEL_ID
 */
import { appendGroupMessage } from '../core/store.js';

let lastMessageId = null;

export async function pollDiscordMessages(profile) {
  const token = process.env.DISCORD_BOT_TOKEN;
  const channelId = process.env.DISCORD_CHANNEL_ID;
  if (!token || !channelId) {
    return { ok: false, reason: 'Discord Bot Token 或 Channel ID 未設定' };
  }

  const url = new URL(`https://discord.com/api/v10/channels/${channelId}/messages`);
  url.searchParams.set('limit', '50');
  if (lastMessageId) url.searchParams.set('after', lastMessageId);

  const res = await fetch(url, {
    headers: { Authorization: `Bot ${token}` }
  });
  if (!res.ok) {
    throw new Error(`Discord API HTTP ${res.status}`);
  }

  const messages = await res.json();
  if (!Array.isArray(messages) || messages.length === 0) {
    return { ok: true, count: 0 };
  }

  // Discord 回傳由新到舊，反轉為時間正序
  const ordered = [...messages].reverse();
  const saved = [];

  for (const m of ordered) {
    if (m.author?.bot || !m.content) continue;
    const rec = appendGroupMessage({
      source: 'Discord',
      sender: m.author?.username || 'DC',
      text: m.content
    }, profile);
    saved.push(rec);
    lastMessageId = m.id;
  }

  return { ok: true, count: saved.length, saved };
}
