import { IVocabularyRepository } from "@/application/ports/IVocabularyRepository";
import { CEFRLevel, Word } from "@/core/entities/Word";

export interface DailyVocabularyConfig {
  /** Number of words (with matching example sentences) per day */
  count?: number;
  /** Start date in YYYY-MM-DD format (in `timeZone`) representing Day #1 */
  startDate?: string;
  /** IANA timezone identifier, e.g. "Asia/Tomsk" (UTC+7) */
  timeZone?: string;
  /** Optional explicit YYYY-MM-DD date override (for preview/testing) */
  targetDate?: string;
  /** Optional seed for deterministic cross-level shuffle */
  seed?: number;
  /** Prefer complete sentences ending in punctuation (default: true) */
  fullSentencesOnly?: boolean;
}

export interface DailyWordItem {
  word: Word;
  exampleEn: string;
  exampleUz: string;
}

export interface DailyVocabularyResult {
  dayNumber: number;
  dateLabel: string;
  dateIso: string;
  timeZone: string;
  cycleNumber: number;
  totalDaysInCycle: number;
  totalWordsInPool: number;
  levelCounts: Record<CEFRLevel, number>;
  items: DailyWordItem[];
}

const DEFAULT_COUNT = 15;
const DEFAULT_START_DATE = "2026-12-22";
const DEFAULT_TIME_ZONE = "Asia/Tomsk";
const DEFAULT_SEED = 20261222;
const ALL_LEVELS: CEFRLevel[] = ["a1", "a2", "b1", "b2", "c1", "c2"];

/** Deterministic PRNG (Mulberry32) so every serverless invocation sees the exact same order. */
function createSeededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function deterministicShuffle<T>(items: T[], seed: number): T[] {
  const result = items.slice();
  const rand = createSeededRandom(seed);
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

function isValidIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }
  const [y, m, d] = value.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function getTodayIsoInTimeZone(timeZone: string): string {
  // "en-CA" produces YYYY-MM-DD in Node/ICU.
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

function isoDateToUtcDayNumber(isoDate: string): number {
  const [y, m, d] = isoDate.split("-").map(Number);
  return Math.floor(Date.UTC(y, m - 1, d) / 86_400_000);
}

function formatDisplayDate(isoDate: string): string {
  const [y, m, d] = isoDate.split("-");
  return `${d}.${m}.${y}`;
}

function isCompleteSentence(text: string): boolean {
  const trimmed = text.trim();
  return trimmed.length >= 18 && /[.!?]['"’”)]*$/.test(trimmed);
}

export class GetDailyVocabularyUseCase {
  constructor(private readonly repository: IVocabularyRepository) {}

  async execute(config: DailyVocabularyConfig = {}): Promise<DailyVocabularyResult> {
    const rawCount = Number(config.count ?? DEFAULT_COUNT);
    const count = Number.isFinite(rawCount)
      ? Math.min(30, Math.max(1, Math.floor(rawCount)))
      : DEFAULT_COUNT;

    const timeZone = config.timeZone?.trim() || DEFAULT_TIME_ZONE;
    const startDate =
      config.startDate && isValidIsoDate(config.startDate.trim())
        ? config.startDate.trim()
        : DEFAULT_START_DATE;

    const dateIso =
      config.targetDate && isValidIsoDate(config.targetDate.trim())
        ? config.targetDate.trim()
        : getTodayIsoInTimeZone(timeZone);

    const seed =
      typeof config.seed === "number" && Number.isFinite(config.seed)
        ? Math.floor(config.seed)
        : DEFAULT_SEED;

    const fullSentencesOnly = config.fullSentencesOnly !== false;

    const allWords = await this.repository.getAllWords();

    // Only keep words that have a real non-empty English example sentence.
    // Sort by id first so input ordering changes don't scramble the seeded sequence unpredictably.
    const eligibleWords: DailyWordItem[] = [];
    for (const word of allWords) {
      if (!ALL_LEVELS.includes(word.level)) continue;
      const example = word.examples?.find((ex) => {
        if (!ex || typeof ex.en !== "string") return false;
        const text = ex.en.trim();
        if (!text) return false;
        return fullSentencesOnly ? isCompleteSentence(text) : true;
      });
      if (!example) continue;
      eligibleWords.push({
        word,
        exampleEn: example.en.trim(),
        exampleUz: (example.uz || "").trim(),
      });
    }

    eligibleWords.sort((a, b) => a.word.id.localeCompare(b.word.id));

    if (eligibleWords.length === 0) {
      throw new Error("Misol gapli so'zlar topilmadi (data/words.json bo'sh yoki noto'g'ri).");
    }

    const shuffled = deterministicShuffle(eligibleWords, seed);
    const totalWordsInPool = shuffled.length;
    const totalDaysInCycle = Math.ceil(totalWordsInPool / count);

    const rawDayDiff = isoDateToUtcDayNumber(dateIso) - isoDateToUtcDayNumber(startDate);
    const nonNegativeDayIndex = ((rawDayDiff % totalDaysInCycle) + totalDaysInCycle) % totalDaysInCycle;
    const cycleNumber = rawDayDiff >= 0 ? Math.floor(rawDayDiff / totalDaysInCycle) + 1 : 1;
    const dayNumber = rawDayDiff >= 0 ? rawDayDiff + 1 : 1;

    // Pick `count` consecutive items from the shuffled pool, wrapping cleanly at the end.
    const batchSize = Math.min(count, totalWordsInPool);
    const startOffset = (rawDayDiff >= 0 ? rawDayDiff * batchSize : nonNegativeDayIndex * batchSize) % totalWordsInPool;

    const items: DailyWordItem[] = [];
    const levelCounts: Record<CEFRLevel, number> = {
      a1: 0,
      a2: 0,
      b1: 0,
      b2: 0,
      c1: 0,
      c2: 0,
    };

    for (let i = 0; i < batchSize; i++) {
      const entry = shuffled[(startOffset + i) % totalWordsInPool];
      items.push(entry);
      levelCounts[entry.word.level]++;
    }

    return {
      dayNumber,
      dateLabel: formatDisplayDate(dateIso),
      dateIso,
      timeZone,
      cycleNumber,
      totalDaysInCycle,
      totalWordsInPool,
      levelCounts,
      items,
    };
  }
}
