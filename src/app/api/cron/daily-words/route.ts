import crypto from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { GitHubVocabularyRepository } from "@/infrastructure/repositories/GitHubVocabularyRepository";
import { GetDailyVocabularyUseCase } from "@/application/use-cases/GetDailyVocabulary";
import {
  formatDailyVocabularyMessage,
  sendTelegramMessage,
} from "@/infrastructure/telegram/TelegramClient";

export const dynamic = "force-dynamic";

function isAuthorized(req: NextRequest): { ok: boolean; status?: number; error?: string } {
  const expectedSecret = process.env.CRON_SECRET?.trim();
  if (!expectedSecret) {
    return {
      ok: false,
      status: 500,
      error: "CRON_SECRET environment variable sozlanmagan.",
    };
  }

  const authHeader = req.headers.get("authorization") || "";
  const expectedHeader = `Bearer ${expectedSecret}`;

  const providedBuf = Buffer.from(authHeader, "utf8");
  const expectedBuf = Buffer.from(expectedHeader, "utf8");

  if (
    providedBuf.length !== expectedBuf.length ||
    !crypto.timingSafeEqual(providedBuf, expectedBuf)
  ) {
    return {
      ok: false,
      status: 401,
      error: "Unauthorized",
    };
  }

  return { ok: true };
}

export async function GET(req: NextRequest) {
  const auth = isAuthorized(req);
  if (!auth.ok) {
    return NextResponse.json(
      { success: false, error: auth.error },
      { status: auth.status || 401 }
    );
  }

  try {
    const searchParams = req.nextUrl.searchParams;
    const dryRun = searchParams.get("dryRun") === "1" || searchParams.get("dryRun") === "true";
    const dateOverride = searchParams.get("date") || undefined;

    const repository = new GitHubVocabularyRepository();
    const useCase = new GetDailyVocabularyUseCase(repository);

    const daily = await useCase.execute({
      count: Number(process.env.DAILY_WORDS_COUNT || 15),
      startDate: process.env.DAILY_START_DATE || "2026-12-22",
      timeZone: process.env.DAILY_TIMEZONE || "Asia/Tomsk",
      targetDate: dateOverride,
    });

    const message = formatDailyVocabularyMessage(daily);

    if (dryRun) {
      return NextResponse.json({
        success: true,
        dryRun: true,
        dayNumber: daily.dayNumber,
        dateIso: daily.dateIso,
        dateLabel: daily.dateLabel,
        timeZone: daily.timeZone,
        cycleNumber: daily.cycleNumber,
        totalDaysInCycle: daily.totalDaysInCycle,
        totalWordsInPool: daily.totalWordsInPool,
        levelCounts: daily.levelCounts,
        messageLength: message.length,
        preview: message,
      });
    }

    const botToken = process.env.TELEGRAM_BOT_TOKEN?.trim();
    const chatId = process.env.TELEGRAM_CHAT_ID?.trim();

    if (!botToken || !chatId) {
      return NextResponse.json(
        {
          success: false,
          error: "TELEGRAM_BOT_TOKEN yoki TELEGRAM_CHAT_ID environment variable sozlanmagan.",
        },
        { status: 500 }
      );
    }

    const sendResult = await sendTelegramMessage(botToken, chatId, message);

    return NextResponse.json({
      success: true,
      dayNumber: daily.dayNumber,
      dateIso: daily.dateIso,
      dateLabel: daily.dateLabel,
      timeZone: daily.timeZone,
      cycleNumber: daily.cycleNumber,
      totalDaysInCycle: daily.totalDaysInCycle,
      wordCount: daily.items.length,
      levelCounts: daily.levelCounts,
      sentMessages: sendResult.sentMessages,
      messageIds: sendResult.messageIds,
    });
  } catch (error) {
    console.error("Daily words cron failed:", error);
    return NextResponse.json(
      {
        success: false,
        error: error instanceof Error ? error.message : "Kunlik so'zlarni yuborishda xatolik",
      },
      { status: 500 }
    );
  }
}
