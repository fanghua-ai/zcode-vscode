export type ModelAbbreviations = Record<string, string>;

export const MODEL_ABBREVIATION_DEFAULT_KEY = "*";
export const MAX_MODEL_ABBREVIATION_LENGTH = 32;
export const MAX_MODEL_ABBREVIATION_KEY_LENGTH = 256;
export const MAX_MODEL_ABBREVIATION_ENTRIES = 200;

const BLOCKED_ABBREVIATION_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function cleanSingleLine(value: string): string {
  return value.replace(/[\r\n\t]+/g, " ").replace(/[\u0000-\u001f\u007f]/g, "").trim();
}

export function sanitizeModelAbbreviationKey(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const key = cleanSingleLine(raw);
  if (!key || key.length > MAX_MODEL_ABBREVIATION_KEY_LENGTH || BLOCKED_ABBREVIATION_KEYS.has(key)) return "";
  return key;
}

export function sanitizeModelAbbreviationValue(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const cleaned = cleanSingleLine(raw);
  if (!cleaned) return "";
  return Array.from(cleaned).slice(0, MAX_MODEL_ABBREVIATION_LENGTH).join("").trim();
}

export function normalizeModelAbbreviations(raw: unknown): ModelAbbreviations {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const result: ModelAbbreviations = {};
  const lowerToKey = new Map<string, string>();
  for (const [rawKey, rawValue] of Object.entries(raw)) {
    const key = sanitizeModelAbbreviationKey(rawKey);
    const value = sanitizeModelAbbreviationValue(rawValue);
    if (!key || !value) continue;
    const lower = key.toLowerCase();
    const existing = lowerToKey.get(lower);
    if (existing !== undefined) {
      delete result[existing];
    } else if (lowerToKey.size >= MAX_MODEL_ABBREVIATION_ENTRIES) {
      continue;
    }
    result[key] = value;
    lowerToKey.set(lower, key);
  }
  return result;
}

export function defaultModelInitial(modelId: string): string {
  const first = Array.from(modelId.trim())[0];
  return first ? first.toUpperCase() : modelId;
}

export function expandModelAbbreviationTemplate(
  template: string,
  modelId: string,
  providerId?: string,
  abbr?: string,
): string {
  const initial = defaultModelInitial(modelId);
  const effectiveAbbr = abbr || initial;
  const provider = providerId?.trim() ?? "";
  const expanded = template.replace(/\{(initial|abbr|model|provider)\}/g, (_match, token: string) => {
    if (token === "initial") return initial;
    if (token === "abbr") return effectiveAbbr;
    if (token === "model") return modelId;
    return provider;
  });
  return sanitizeModelAbbreviationValue(expanded);
}

export function wildcardWrapsCustomAbbreviation(template: string): boolean {
  return template.includes("{abbr}");
}

function lookupAbbreviation(
  abbreviations: ModelAbbreviations | undefined,
  targetKey: string,
): { key: string; value: string } | undefined {
  if (!abbreviations || !targetKey) return undefined;
  if (Object.prototype.hasOwnProperty.call(abbreviations, targetKey)) {
    const value = sanitizeModelAbbreviationValue(abbreviations[targetKey]);
    if (value) return { key: targetKey, value };
  }
  const lower = targetKey.toLowerCase();
  for (const [key, rawValue] of Object.entries(abbreviations)) {
    if (key.toLowerCase() !== lower) continue;
    const value = sanitizeModelAbbreviationValue(rawValue);
    if (value) return { key, value };
  }
  return undefined;
}

/**
 * Returns the explicit per-model custom abbreviation entry (preferring `providerId/modelId`
 * over `modelId`), ignoring the wildcard `"*"` default template.
 */
export function getCustomModelAbbreviation(
  abbreviations: ModelAbbreviations | undefined,
  modelId: string,
  providerId?: string,
): { key: string; value: string } | undefined {
  const trimmedModel = modelId.trim();
  if (!trimmedModel) return undefined;
  const trimmedProvider = providerId?.trim();
  if (trimmedProvider) {
    const scoped = lookupAbbreviation(abbreviations, `${trimmedProvider}/${trimmedModel}`);
    if (scoped) return scoped;
  }
  return lookupAbbreviation(abbreviations, trimmedModel);
}

/**
 * Resolves the fallback abbreviated label when no per-model override is set:
 * applies the wildcard `"*"` format template if configured, else the uppercased first character.
 */
export function resolveDefaultModelAbbreviation(
  modelId: string,
  abbreviations?: ModelAbbreviations,
  providerId?: string,
): string {
  if (!modelId) return "";
  const wildcard = lookupAbbreviation(abbreviations, MODEL_ABBREVIATION_DEFAULT_KEY);
  if (wildcard) {
    const expanded = expandModelAbbreviationTemplate(wildcard.value, modelId, providerId);
    if (expanded) return expanded;
  }
  return defaultModelInitial(modelId);
}

/**
 * Composer model label. When abbreviation mode is enabled:
 * - Resolves per-model override (`providerId/modelId` > `modelId`, case-insensitive).
 * - If the wildcard `"*"` template contains `{abbr}`, wraps the resolved per-model
 *   abbreviation (or uppercased initial when unset) with `"*"` (e.g. `model: {abbr}`).
 * - Otherwise, a per-model override replaces `"*"`, and unconfigured models fall back
 *   to `"*"` (supporting `{initial}`, `{model}`, `{provider}`) then uppercased initial.
 */
export function modelChipLabel(
  modelId: string,
  initialsOnly: boolean,
  abbreviations?: ModelAbbreviations,
  providerId?: string,
): string {
  if (!initialsOnly || !modelId) return modelId;
  const custom = getCustomModelAbbreviation(abbreviations, modelId, providerId);
  const customExpanded = custom ? expandModelAbbreviationTemplate(custom.value, modelId, providerId) : "";
  const wildcard = lookupAbbreviation(abbreviations, MODEL_ABBREVIATION_DEFAULT_KEY);
  if (wildcard && wildcardWrapsCustomAbbreviation(wildcard.value)) {
    const wrapped = expandModelAbbreviationTemplate(wildcard.value, modelId, providerId, customExpanded || undefined);
    if (wrapped) return wrapped;
  }
  if (customExpanded) return customExpanded;
  return resolveDefaultModelAbbreviation(modelId, abbreviations, providerId);
}

export function isSingleCharAbbreviation(label: string): boolean {
  return Array.from(label.trim()).length <= 1;
}

export function setModelAbbreviationEntry(
  abbreviations: ModelAbbreviations | undefined,
  rawKey: string,
  rawValue: string,
): ModelAbbreviations {
  const next = normalizeModelAbbreviations(abbreviations);
  const key = sanitizeModelAbbreviationKey(rawKey);
  if (!key) return next;
  const lower = key.toLowerCase();
  for (const existingKey of Object.keys(next)) {
    if (existingKey.toLowerCase() === lower) delete next[existingKey];
  }
  const value = sanitizeModelAbbreviationValue(rawValue);
  if (value && Object.keys(next).length < MAX_MODEL_ABBREVIATION_ENTRIES) {
    next[key] = value;
  }
  return next;
}
