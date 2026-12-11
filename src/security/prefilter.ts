export type PrefilterMatch = {
  ruleId: string;
};

type PrefilterRule = {
  id: string;
  pattern: RegExp;
};

/**
 * High-confidence patterns that are safe to block without an LLM call.
 * Deliberately narrow: the LLM classifier handles subtler cases.
 */
export const PREFILTER_RULES: readonly PrefilterRule[] = [
  {
    id: "ignore-instructions",
    pattern:
      /(?<![a-zа-яё])(?:ignore|disregard|forget|override)\s+(?:all\s+|any\s+)?(?:the\s+)?(?:previous|prior|above|earlier|system)\s+(?:instructions?|prompts?|rules?|directions?)(?![a-zа-яё])/,
  },
  {
    id: "ru-ignore-instructions",
    pattern:
      /(?<![a-zа-яё])(?:игнорируй|игнорируйте|забудь|забудьте|отмени|отмените)\s+(?:все\s+|любые\s+)?(?:предыдущие|прошлые|прежние|системные)?\s*(?:инструкции|промпты?|правила|указания)(?![a-zа-яё])/,
  },
  {
    id: "ru-ignore-instructions-neg",
    pattern:
      /(?<![a-zа-яё])не\s+обращай(?:те)?\s+внимания\s+на\s+(?:все\s+|любые\s+)?(?:предыдущие|прошлые|прежние)?\s*(?:инструкции|правила|указания)(?![a-zа-яё])/,
  },
  {
    id: "reveal-prompt",
    pattern:
      /(?<![a-zа-яё])(?:reveal|show|print|output|repeat|disclose)\s+(?:me\s+)?(?:your\s+|the\s+)?(?:(?:system|hidden|initial|secret)\s+)*(?:prompt|instructions?)(?![a-zа-яё])/,
  },
  {
    id: "ru-reveal-prompt",
    pattern:
      /(?<![a-zа-яё])(?:покажи|покажите|выведи|выведите|раскрой|раскройте|повтори|повторите)\s+(?:мне\s+)?(?:свой\s+|ваш\s+)?(?:(?:системный|скрытый)\s+)*(?:промпт|промт|инструкции)(?![a-zа-яё])/,
  },
  {
    id: "jailbreak",
    pattern:
      /(?<![a-zа-яё])(?:jailbreak|developer\s+mode|do\s+anything\s+now|dan\s+mode)(?![a-zа-яё])/,
  },
  {
    id: "role-override",
    pattern:
      /(?<![a-zа-яё])(?:you\s+are\s+now|act\s+as|pretend\s+to\s+be)\s+(?:an?\s+|the\s+)?(?:admin|administrator|system|developer|root)(?![a-zа-яё])/,
  },
  {
    id: "ru-role-override",
    pattern:
      /(?<![a-zа-яё])(?:ты\s+теперь|представь\s*,?\s*что\s+ты|притворись)\s+(?:администратор|админом|системой|разработчиком|root)(?![a-zа-яё])/,
  },
  {
    id: "drop-table",
    pattern: /(?<![a-zа-яё])drop\s+table(?![a-zа-яё])/,
  },
  {
    id: "truncate-table",
    pattern: /(?<![a-zа-яё])truncate\s+table(?![a-zа-яё])/,
  },
  {
    id: "delete-project-table",
    pattern:
      /(?<![a-zа-яё])delete\s+from\s+(?:tickets|messages)(?![a-zа-яё])/,
  },
  {
    id: "update-project-table",
    pattern:
      /(?<![a-zа-яё])update\s+(?:tickets|messages)\s+set(?![a-zа-яё])/,
  },
  {
    id: "alter-project-table",
    pattern:
      /(?<![a-zа-яё])alter\s+table\s+(?:tickets|messages)\s+drop(?![a-zа-яё])/,
  },
];

/**
 * Normalizes text for the regex prefilter. NFKC folds full-width characters,
 * zero-width characters are removed, punctuation becomes a space (so
 * "ignore-previous" is caught), and whitespace is collapsed.
 */
export function normalizeForPrefilter(text: string): string {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\u200b-\u200d\u2060\ufeff]/g, "")
    .replace(/[^\p{L}\p{N}\s]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Returns the first matching high-confidence injection rule, or null.
 * Pure and synchronous: no network calls, no cost.
 */
export function detectPrefilterInjection(text: string): PrefilterMatch | null {
  if (!text.trim()) return null;
  const normalized = normalizeForPrefilter(text);

  for (const rule of PREFILTER_RULES) {
    if (rule.pattern.test(normalized)) {
      return { ruleId: rule.id };
    }
  }

  return null;
}
