import { DailyVocabularyResult } from "@/application/use-cases/GetDailyVocabulary";

const TELEGRAM_MAX_MESSAGE_LENGTH = 4096;

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Escapes HTML and highlights the target English word inside an example sentence.
 * Splitting around the raw match avoids corrupting HTML entities.
 */
function highlightWordInSentence(sentence: string, targetWord: string): string {
  const cleanedWord = targetWord.trim();
  if (!cleanedWord) {
    return escapeHtml(sentence);
  }

  const pattern = new RegExp(`(^|[^A-Za-z0-9'])((?:${escapeRegExp(cleanedWord)}))(?=$|[^A-Za-z0-9'])`, "gi");
  let result = "";
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = pattern.exec(sentence)) !== null) {
    const prefix = match[1];
    const wordMatch = match[2];
    const start = match.index;
    result += escapeHtml(sentence.slice(lastIndex, start + prefix.length));
    result += `<b>${escapeHtml(wordMatch)}</b>`;
    lastIndex = start + prefix.length + wordMatch.length;
  }

  result += escapeHtml(sentence.slice(lastIndex));
  return result;
}

export function formatDailyVocabularyMessage(data: DailyVocabularyResult): string {
  const { dayNumber, dateLabel, items, totalDaysInCycle, cycleNumber } = data;
  const lines: string[] = [];

  lines.push(`📚 <b>English Lab — Kun #${dayNumber}</b> (${escapeHtml(dateLabel)})`);
  lines.push(`🔀 A1–C2 aralash · ${items.length} ta so'z + ${items.length} ta gap`);
  lines.push("");

  lines.push(`<b>📖 Bugungi so'zlar (${items.length}):</b>`);
  items.forEach(({ word }, index) => {
    const levelTag = word.level.toUpperCase();
    const typeLabel = word.type && word.type !== "other" ? ` <i>(${escapeHtml(word.type)})</i>` : "";
    lines.push(
      `${index + 1}. <b>${escapeHtml(word.en)}</b>${typeLabel} — ${escapeHtml(word.uz)} <code>[${levelTag}]</code>`
    );
  });

  lines.push("");
  lines.push(`<b>💬 Gaplarda ishlatilishi (${items.length}):</b>`);
  items.forEach(({ word, exampleEn, exampleUz }, index) => {
    const highlighted = highlightWordInSentence(exampleEn, word.en);
    lines.push(`${index + 1}. ${highlighted}`);
    if (exampleUz) {
      lines.push(`    <i>↳ ${escapeHtml(exampleUz)}</i>`);
    }
  });

  lines.push("");
  const cycleDay = ((dayNumber - 1) % totalDaysInCycle) + 1;
  lines.push(`✨ Sikl #${cycleNumber} · ${cycleDay}/${totalDaysInCycle}-kun (har kuni 10:00, Tomsk)`);

  return lines.join("\n");
}

function splitMessageByLimit(text: string, maxLength = TELEGRAM_MAX_MESSAGE_LENGTH): string[] {
  if (text.length <= maxLength) {
    return [text];
  }

  const chunks: string[] = [];
  const lines = text.split("\n");
  let current = "";

  for (const line of lines) {
    const candidate = current ? `${current}\n${line}` : line;
    if (candidate.length <= maxLength) {
      current = candidate;
      continue;
    }

    if (current) {
      chunks.push(current);
      current = "";
    }

    if (line.length <= maxLength) {
      current = line;
    } else {
      for (let i = 0; i < line.length; i += maxLength) {
        chunks.push(line.slice(i, i + maxLength));
      }
    }
  }

  if (current) {
    chunks.push(current);
  }

  return chunks;
}

export interface SendTelegramResult {
  sentMessages: number;
  messageIds: number[];
}

export async function sendTelegramMessage(
  botToken: string,
  chatId: string,
  htmlText: string
): Promise<SendTelegramResult> {
  const chunks = splitMessageByLimit(htmlText);
  const endpoint = `https://api.telegram.org/bot${botToken}/sendMessage`;
  const messageIds: number[] = [];

  for (const chunk of chunks) {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        chat_id: chatId,
        text: chunk,
        parse_mode: "HTML",
        disable_web_page_preview: true,
      }),
    });

    const payload = await response.json().catch(() => null);
    if (!response.ok || !payload?.ok) {
      const description = payload?.description || `HTTP ${response.status}`;
      throw new Error(`Telegram sendMessage xatosi: ${description}`);
    }

    if (typeof payload.result?.message_id === "number") {
      messageIds.push(payload.result.message_id);
    }
  }

  return {
    sentMessages: chunks.length,
    messageIds,
  };
}
