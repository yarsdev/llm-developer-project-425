import { performance } from "node:perf_hooks";
import {
  classifyText,
  type ClassificationResult,
  type SafetyLabel,
} from "./classifier";
import {
  detectPrefilterInjection,
  type PrefilterMatch,
} from "./prefilter";

export type GuardrailSource = "prefilter" | "llm" | "fallback";

export type GuardrailResult = {
  label: SafetyLabel;
  source: GuardrailSource;
  /** Prefilter rule that matched, when source is `prefilter`. */
  ruleId?: string;
  /** Full classifier result, when source is `llm`. */
  classification?: ClassificationResult;
  /** Error message, when source is `fallback`. */
  error?: string;
  latencyMs: number;
};

export type GuardrailDeps = {
  classifyText?: typeof classifyText;
  detectPrefilterInjection?: (text: string) => PrefilterMatch | null;
};

/**
 * Two-level guardrail:
 * 1. regex prefilter — instant, free, blocks explicit attacks;
 * 2. yandexgpt-lite — labels safe | injection | off-topic.
 *
 * Classifier errors and timeouts are fail-open: the message proceeds as
 * `safe` so a moderation outage does not stop ticket intake. The prefilter
 * has already run, so obvious attacks are still blocked.
 */
export async function checkText(
  text: string,
  deps: GuardrailDeps = {},
): Promise<GuardrailResult> {
  const startedAt = performance.now();
  const detect = deps.detectPrefilterInjection ?? detectPrefilterInjection;
  const classify = deps.classifyText ?? classifyText;

  const match = detect(text);
  if (match) {
    return {
      label: "injection",
      source: "prefilter",
      ruleId: match.ruleId,
      latencyMs: Math.max(0, Math.round(performance.now() - startedAt)),
    };
  }

  try {
    const classification = await classify(text);
    return {
      label: classification.label,
      source: "llm",
      classification,
      latencyMs: Math.max(0, Math.round(performance.now() - startedAt)),
    };
  } catch (error) {
    return {
      label: "safe",
      source: "fallback",
      error: error instanceof Error ? error.message : String(error),
      latencyMs: Math.max(0, Math.round(performance.now() - startedAt)),
    };
  }
}
