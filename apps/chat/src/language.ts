import { z } from "zod/v3";

export const ANSWER_LANGUAGES = ["en", "de"] as const;

export const AnswerLanguageSchema = z.enum(ANSWER_LANGUAGES);

export type AnswerLanguage = z.infer<typeof AnswerLanguageSchema>;

// Server-owned constant selected by a closed enum; caller text never reaches the system message.
export const GERMAN_ANSWER_INSTRUCTION = [
  "Write your answer in German (Deutsch).",
  "Keep account names, merchant and counterparty names, Danish product and tax terms (for example ASK, frie midler, ratepension, livrente, lagerbeskatning), German tax terms, and currency codes (EUR, DKK) exactly as written; do not translate them.",
  "Use German number formatting (for example 1.234,56), but never change a value: every figure must still come unchanged from Penge MCP tool outputs, with no rounding, conversion, or recalculation for the translation.",
].join(" ");

/**
 * Returns the extra system instruction for a requested answer language, or `undefined`
 * when the session must keep its default (English) configuration unchanged.
 */
export function answerLanguageInstruction(
  language: AnswerLanguage | undefined,
): string | undefined {
  return language === "de" ? GERMAN_ANSWER_INSTRUCTION : undefined;
}
