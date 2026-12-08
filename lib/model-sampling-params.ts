import { isRecord } from "./is-record";
/**
 * Client/server helpers for a models.json model's `samplingParams` (request
 * body fields such as `temperature`, merged into every request) and
 * `samplingParamsByThinkingLevel` (the same, per pi thinking level, merged
 * over them). Both are edited as JSON text. pi's schema wants an object (and
 * an object per level) and drops the whole models.json on anything else, so
 * text that is not one stays a string in the draft and Save refuses it.
 */

export const SAMPLING_PARAMS_FIELDS = ["samplingParams", "samplingParamsByThinkingLevel"] as const;
export type SamplingParamsField = typeof SAMPLING_PARAMS_FIELDS[number];

/** The APIs pi sends sampling params on; others ignore them. */
export const SAMPLING_PARAMS_APIS: ReadonlySet<string> = new Set([
  "openai-completions",
  "openai-responses",
  "azure-openai-responses",
]);

/**
 * Whether a model on this API (its own `api`, else its provider entry's) may
 * get sampling params. Unset means pi takes the API from the built-in provider
 * of the same id (OpenRouter, Groq, DeepSeek: `openai-completions`), which the
 * panel cannot see, so the field shows.
 */
export function samplingParamsApply(api: string | undefined): boolean {
  return !api || SAMPLING_PARAMS_APIS.has(api);
}

const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

/** The field's text: blank when unset, a draft string as typed, an object indented. */
export function samplingParamsText(value: unknown): string {
  if (value === undefined) return "";
  if (typeof value === "string") return value;
  return JSON.stringify(value, null, 2);
}

/** Blank removes the key; an object is stored; anything else stays the typed text. */
export function parseSamplingParamsText(text: string): unknown {
  if (!text.trim()) return undefined;
  try {
    const value: unknown = JSON.parse(text);
    return isRecord(value) ? value : text;
  } catch {
    return text;
  }
}

/**
 * The text to show once the stored value changes: the typed text while it
 * still reads as that value (so typing is never reformatted), else the value
 * itself (Clear, an undo, another model).
 */
export function syncSamplingParamsText(text: string, value: unknown): string {
  return samplingParamsText(parseSamplingParamsText(text)) === samplingParamsText(value) ? text : samplingParamsText(value);
}

/** Whether pi's schema accepts the value (unset counts). */
export function validSamplingParams(field: SamplingParamsField, value: unknown): boolean {
  if (value === undefined) return true;
  if (!isRecord(value)) return false;
  if (field === "samplingParams") return true;
  return THINKING_LEVELS.every((level) => value[level] === undefined || isRecord(value[level]));
}

/** `model` is the entry's `provider/id`, so a refused save can name the field. */
export class SamplingParamsError extends Error {
  readonly model: string;
  readonly field: SamplingParamsField;

  constructor(model: string, field: SamplingParamsField) {
    super(field === "samplingParams"
      ? `samplingParams of ${model} must be a JSON object`
      : `samplingParamsByThinkingLevel of ${model} must be a JSON object of objects per thinking level`);
    this.name = "SamplingParamsError";
    this.model = model;
    this.field = field;
  }
}

/** Throws for the first custom model whose sampling params pi would refuse. */
export function checkSamplingParams(config: { providers?: unknown }): void {
  if (!isRecord(config.providers)) return;
  for (const [providerId, provider] of Object.entries(config.providers)) {
    if (!isRecord(provider) || !Array.isArray(provider.models)) continue;
    for (const model of provider.models) {
      // The store drops models with a blank id before writing.
      if (!isRecord(model) || (typeof model.id === "string" && !model.id.trim())) continue;
      for (const field of SAMPLING_PARAMS_FIELDS) {
        if (!validSamplingParams(field, model[field])) {
          throw new SamplingParamsError(`${providerId}/${typeof model.id === "string" ? model.id : "?"}`, field);
        }
      }
    }
  }
}
