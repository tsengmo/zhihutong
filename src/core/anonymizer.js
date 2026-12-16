/**
 * 去識別化與長照倫理過濾模組
 * 依據規範書「原則 4：去識別化與最小蒐集」設計：
 * - 禁止真實姓名、身分證字號、電話號碼進入公開生成式 AI 或報表
 * - 保留標準個案代號（如 Case_A01、A01）與職稱代稱（Staff_A）
 */

const ELDER_CODE_REGEX = /\b(?:Case_)?([A-Z]\d{2,3})\b/gi;
const TAIWAN_ID_REGEX = /\b[A-Z][12]\d{8}\b/g;
const PHONE_REGEX = /\b09\d{2}[-\s]?\d{3}[-\s]?\d{3}\b/g;

// 常見未去識別化稱呼模式（例如：陳阿公、王奶奶、某位長輩/哪位老人）
const UNNAMED_ELDER_HINTS = [
  /([一-龥]{1,2})(阿公|阿嬤|爺爺|奶奶|伯伯|婆婆)/g,
  /(哪位老人|某位長輩|那位長輩|某阿公|某阿嬤)/g
];

// 工作人員單字母或簡稱（例如：「a今天睡過頭」、「b照顧的」）
const STAFF_PREFIX_REGEX = /(?:^|[\s，,、])([a-zA-Z])(?=今天|剛剛|稍早|照顧|請假|遲到|回報)/g;

/**
 * 將原始群組訊息進行去識別化處理
 * @param {string} rawText 原始訊息
 * @param {string} senderRaw 發送者名稱
 * @returns {{ anonymizedText: string, anonymizedSender: string, detectedCases: string[], needsCaseClarification: boolean, flags: string[] }}
 */
export function anonymizeMessage(rawText = '', senderRaw = 'Staff') {
  const flags = [];
  const detectedCases = new Set();
  let text = String(rawText).trim();

  // 1. 移除台灣身分證字號與手機號碼
  if (TAIWAN_ID_REGEX.test(text)) {
    text = text.replace(TAIWAN_ID_REGEX, '[ID_REDACTED]');
    flags.push('已遮蔽身分證字號');
  }
  if (PHONE_REGEX.test(text)) {
    text = text.replace(PHONE_REGEX, '[PHONE_REDACTED]');
    flags.push('已遮蔽電話號碼');
  }

  // 2. 標準化長輩代號為 Case_XXX
  text = text.replace(ELDER_CODE_REGEX, (_, code) => {
    const normalized = `Case_${code.toUpperCase()}`;
    detectedCases.add(normalized);
    return normalized;
  });

  // 3. 偵測未指名代號或帶姓氏的長輩稱呼
  let needsCaseClarification = false;
  for (const pattern of UNNAMED_ELDER_HINTS) {
    if (pattern.test(text)) {
      needsCaseClarification = true;
      text = text.replace(pattern, (match) => {
        if (match.includes('哪位') || match.includes('某')) {
          return '[待確認個案代號]';
        }
        return '[去識別化長輩]';
      });
      flags.push('含未標準化長輩稱呼，已標記待核對代號');
    }
  }

  // 4. 標準化工作人員代稱（例如 a -> Staff_A）
  text = text.replace(STAFF_PREFIX_REGEX, (full, letter) => {
    return full.replace(letter, `Staff_${letter.toUpperCase()}`);
  });

  // 5. 發送者名稱去識別化
  const anonymizedSender = /^Staff_/i.test(senderRaw)
    ? senderRaw
    : `Staff_${String(senderRaw).slice(0, 2).toUpperCase()}`;

  return {
    anonymizedText: text,
    anonymizedSender,
    detectedCases: Array.from(detectedCases),
    needsCaseClarification,
    flags
  };
}
