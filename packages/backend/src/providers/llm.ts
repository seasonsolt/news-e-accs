// Model calls, always through receipts: OpenAI-compatible chat APIs, or an official CLI signed in on the
// worker's machine for a site's CLI presets: Codex with ChatGPT (providers/codex.ts), agy with Google
// (providers/agy.ts). One model is enough: `default` is whatever the
// deployment names in LLM_BASE_URL / LLM_API_KEY / LLM_MODEL, and every capability uses it unless the
// site, an environment variable or the admin's model page picks one of the site's named presets
// (site/models.ts).
import type { z } from "zod";
import type { AgyPreset, ModelPreset, CodexPreset } from "@aihot/contracts/site-config";
import { PRESETS } from "@aihot/site/models";
import { config, credential } from "../config.ts";
import { sha256 } from "../lib/ids.ts";
import {
  assertAccepted, BudgetExceededError, failureKind, logicalKeyFor, ModelOutputError, ModelUnavailableError, paidRequest, ProviderRejectedError, receiptState, rejectReceivedResponse,
  type ReceiptRequest, type CallOutcome,
} from "./receipts.ts";
import { enterModelCircuit, recordModelHealth, type CircuitPermit } from "./circuit.ts";

export type ModelSpec = ModelPreset & { key: string };

export { ModelOutputError } from "./receipts.ts";
import { codexText } from "./codex.ts";
import { agyText, type AgyImageInput } from "./agy.ts";

function extraFromEnv(value: string | undefined): Record<string, unknown> | undefined {
  if (!value) return undefined;
  try {
    return JSON.parse(value) as Record<string, unknown>;
  } catch {
    throw new Error("LLM_EXTRA_JSON must be a JSON object, e.g. {\"enable_thinking\": false}");
  }
}

function reasoningTokensFromEnv(value: string | undefined): number | undefined {
  if (!value) return undefined;
  if (!/^\d+$/.test(value)) throw new Error("LLM_REASONING_TOKENS must be a non-negative integer, e.g. 4000");
  return Number(value);
}

export const MODELS: Record<string, ModelSpec> = {
  // Read from the environment at call time.
  default: {
    key: "default", service: "llm", baseUrlEnv: "LLM_BASE_URL", apiKeyEnv: "LLM_API_KEY",
    get model() { return process.env.LLM_MODEL ?? ""; },
    get extra() { return extraFromEnv(process.env.LLM_EXTRA_JSON); },
    get reasoningTokens() { return reasoningTokensFromEnv(process.env.LLM_REASONING_TOKENS); },
    get jsonMode() { return process.env.LLM_JSON_MODE !== "false"; },
    get vision() { return process.env.LLM_VISION === "true"; },
  },
  // The pack's named presets, each with its own address and key.
  ...Object.fromEntries(Object.entries(PRESETS).map(([key, preset]) => [key, { key, ...preset }])),
};

export type ContentPart = { type: "text"; text: string } | { type: "image_url"; image_url: { url: string } };

export interface ChatJsonOptions<S extends z.ZodType> {
  model: string;
  /** One independently operated, evaluated backup. Only availability failures switch providers. */
  fallbackModel?: string;
  purpose: string;
  subject: string;
  promptVersion: string;
  system: string;
  user: string | ContentPart[];
  schema: S;
  temperature?: number;
  maxTokens?: number;
  attemptTag?: string;
  timeoutMs?: number;
  /** false: the model answers in its own text format (no JSON mode); `parse` turns it into the schema's input. */
  json?: boolean;
  parse?: (content: string) => unknown;
}

export interface ChatJsonResult<T> {
  data: T;
  receiptId: number;
  reused: boolean;
  model: string;
  usage: Record<string, unknown> | null;
}

export function extractJson(text: string): unknown {
  let t = text.trim();
  const fence = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(t);
  if (fence) t = fence[1]!;
  const start = t.indexOf("{");
  const end = t.lastIndexOf("}");
  if (start === -1 || end === -1) throw new ModelOutputError("No JSON object in model output");
  const body = escapeControlCharsInStrings(t.slice(start, end + 1));
  try {
    return JSON.parse(body);
  } catch (error) {
    // Models sometimes close the object one brace too many ({"a":{}}}); the first complete object is the answer.
    const first = firstObject(body);
    if (first === null || first === body) throw error;
    return JSON.parse(first);
  }
}

/** The first balanced {...} in the text, ignoring braces inside strings, or null if it never closes. */
function firstObject(json: string): string | null {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = 0; i < json.length; i++) {
    const ch = json[i]!;
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
    } else if (ch === '"') inString = true;
    else if (ch === "{") depth++;
    else if (ch === "}" && --depth === 0) return json.slice(0, i + 1);
  }
  return null;
}

/** Models sometimes emit raw newlines or tabs inside JSON strings (multi-line posts); escape only those. */
export function escapeControlCharsInStrings(json: string): string {
  let out = "";
  let inString = false;
  let escaped = false;
  for (const ch of json) {
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      else if (ch < " ") {
        out += ch === "\n" ? "\\n" : ch === "\r" ? "\\r" : ch === "\t" ? "\\t" : `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`;
        continue;
      }
    } else if (ch === '"') inString = true;
    out += ch;
  }
  return out;
}

function isConnectFailure(error: unknown): boolean {
  const code = (error as { cause?: { code?: string } })?.cause?.code ?? (error as { code?: string })?.code;
  return ["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "UND_ERR_CONNECT_TIMEOUT", "CERT_HAS_EXPIRED"].includes(code ?? "");
}

function requestFor<S extends z.ZodType>(opts: ChatJsonOptions<S>, spec: ModelSpec) {
  const temperature = opts.temperature ?? 0.2;
  const maxTokens = Math.max(opts.maxTokens ?? 1500, 512) + (spec.transport === "codex" || spec.transport === "agy" ? 0 : spec.reasoningTokens ?? 0);
  const userText = typeof opts.user === "string" ? opts.user : JSON.stringify(opts.user);
  const request: ReceiptRequest = {
    service: spec.service, model: spec.model, purpose: opts.purpose, subject: opts.subject,
    identity: { model: spec.model, promptVersion: opts.promptVersion, system: sha256(opts.system), user: sha256(userText), temperature, maxTokens, extra: spec.transport === "codex" ? { reasoningEffort: spec.reasoningEffort ?? null } : spec.transport === "agy" ? null : spec.extra ?? null },
    requestSummary: { promptVersion: opts.promptVersion, systemHash: sha256(opts.system), userHash: sha256(userText), userChars: userText.length, temperature, maxTokens },
    attemptTag: opts.attemptTag,
  };
  return { request, temperature, maxTokens, userText };
}

/** A call without a backup waits this long for its answer. */
const TIMEOUT_MS = 120_000;
/**
 * A call with an evaluated backup gives up sooner: the backup takes over at once, and the primary's
 * receipt stays unknown (it may be billed as well). On the steps that have a backup, 6 of about 14,000
 * answers took longer than this (99.9% came within it, the slowest in 77 s), while in an outage every
 * call held its work for the full wait before failing.
 */
const FAILOVER_TIMEOUT_MS = 30_000;

/**
 * With a backup (fallbackModel: editorial/models.ts picks one at another provider), a primary whose
 * outcome is unknown, or that the provider turns away for now, is continued by the backup at once:
 * besides the one release in operations/recover.ts, the other place where an unknown outcome is
 * followed by a second paid request.
 */
export async function chatJson<S extends z.ZodType>(opts: ChatJsonOptions<S>): Promise<ChatJsonResult<z.infer<S>>> {
  if (!opts.fallbackModel) return chatOnce(opts);
  const backupOpts = { ...opts, model: opts.fallbackModel };
  const fallbackFor = logicalKeyFor(requestFor(opts, MODELS[opts.model]!).request);
  const saved = await receiptState(requestFor(backupOpts, MODELS[opts.fallbackModel]!).request);
  // Finish an existing backup attempt before choosing a provider again, even after recovery/restart.
  if (saved && saved !== "failed") return chatOnce(backupOpts, true, fallbackFor);
  try {
    return await chatOnce(opts, true);
  } catch (error) {
    const kind = failureKind(error);
    const budgetQuotaExhausted = error instanceof BudgetExceededError && (error.window === "hour" || error.window === "day");
    if (kind !== "unknown" && kind !== "outage" && !budgetQuotaExhausted) throw error;
    try {
      return await chatOnce(backupOpts, true, fallbackFor);
    } catch (backupError) {
      if (backupError instanceof ModelUnavailableError) throw error;
      throw backupError;
    }
  }
}

async function chatOnce<S extends z.ZodType>(opts: ChatJsonOptions<S>, circuit = false, fallbackFor?: string): Promise<ChatJsonResult<z.infer<S>>> {
  const spec = MODELS[opts.model];
  if (!spec) throw new Error(`Unknown model ${opts.model}`);
  if (!config.modelCallsEnabled) throw new ModelUnavailableError("Model calls are disabled (MODEL_CALLS_ENABLED=false)");
  const { request, temperature, maxTokens, userText } = requestFor(opts, spec);
  const cli = spec.transport === "codex" || spec.transport === "agy";
  const timeoutMs = opts.timeoutMs ?? (cli ? 180_000 : circuit ? FAILOVER_TIMEOUT_MS : TIMEOUT_MS);
  if (cli) {
    if (spec.transport === "codex" && !config.codexBin) throw new ModelUnavailableError(`Model ${opts.model} is not configured (CODEX_BIN)`);
    if (spec.transport === "agy" && !config.agyBin) throw new ModelUnavailableError(`Model ${opts.model} is not configured (AGY_BIN)`);
    const hasImages = Array.isArray(opts.user) && opts.user.some(part => part.type !== "text");
    if (hasImages && (spec.transport === "codex" || !spec.vision)) throw new Error(`Model ${opts.model} reads no images`);
  }
  let permit: CircuitPermit;
  const call = spec.transport === "codex" ? codexCall(spec, { ...opts, timeoutMs })
    : spec.transport === "agy" ? agyCall(spec, { ...opts, timeoutMs })
    : httpCall(spec, { ...opts, timeoutMs }, temperature, maxTokens, userText);
  const receipt = await paidRequest(
    { ...request, fallbackFor },
    async () => {
      try {
        const outcome = await call();
        if (circuit) await recordModelHealth(spec.service, permit!, false);
        return outcome;
      } catch (error) {
        if (circuit) await recordModelHealth(spec.service, permit!, failureKind(error) !== "refused");
        throw error;
      }
    },
    circuit ? async tx => { permit = await enterModelCircuit(tx, spec.service, timeoutMs); } : undefined,
  );

  const response = receipt.response as { choices?: Array<{ message?: { content?: string }; finish_reason?: string }>; usage?: Record<string, unknown> };
  const content = response.choices?.[0]?.message?.content ?? "";
  let parsed: z.infer<S>;
  try {
    parsed = opts.schema.parse(opts.parse ? opts.parse(content) : extractJson(content));
  } catch (error) {
    // Unusable output: record it and let a later attempt pay for a fresh answer. A reasoning model that
    // reasoned up to the output limit leaves an empty or cut-off answer; say so, and where to give it room.
    const detail = response.choices?.[0]?.finish_reason === "length"
      ? `output token limit reached (finish_reason=length): a reasoning model may have spent it reasoning; give it room with ${spec.key === "default" ? "LLM_REASONING_TOKENS" : `reasoningTokens on preset ${spec.key}`}. ${String(error)}`
      : String(error);
    await rejectReceivedResponse(receipt.receiptId, `unusable output: ${detail.slice(0, 500)}`);
    throw new ModelOutputError(`Model ${opts.model} returned unusable output for ${opts.subject}: ${detail.slice(0, 300)}`, receipt.receiptId);
  }
  return { data: parsed, receiptId: receipt.receiptId, reused: receipt.reused, model: spec.key, usage: response.usage ?? null };
}

function httpCall<S extends z.ZodType>(spec: Exclude<ModelPreset, CodexPreset | AgyPreset> & { key: string }, opts: ChatJsonOptions<S>, temperature: number, maxTokens: number, userText: string): () => Promise<CallOutcome> {
  const baseUrl = credential("models", spec.baseUrlEnv);
  const apiKey = credential("models", spec.apiKeyEnv);
  if (!baseUrl || !apiKey || !spec.model) throw new ModelUnavailableError(`Model ${opts.model} is not configured (${spec.baseUrlEnv}, ${spec.apiKeyEnv}${spec.key === "default" ? ", LLM_MODEL" : ""})`);
  const body: Record<string, unknown> = {
    model: spec.model,
    messages: [
      // A prompt given as one user message (the title/summary prompts) has no system message.
      ...(opts.system ? [{ role: "system", content: opts.system }] : []),
      // Multimodal parts go through as parts; plain objects are sent as JSON text.
      { role: "user", content: typeof opts.user === "string" || Array.isArray(opts.user) ? opts.user : userText },
    ],
    temperature,
    max_tokens: maxTokens,
    ...(spec.jsonMode && opts.json !== false ? { response_format: { type: "json_object" } } : {}),
    ...(spec.extra ?? {}),
  };
  return async () => {
    const started = Date.now();
    let res: Response;
    let text: string;
    try {
      res = await fetch(`${baseUrl.replace(/\/$/, "")}/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(opts.timeoutMs ?? 120_000),
      });
      text = await res.text();
    } catch (error) {
      if (isConnectFailure(error)) throw new ProviderRejectedError(`connect failed: ${String(error)}`, null, true);
      throw error;
    }
    assertAccepted(spec.service, res.status, text);
    let json: Record<string, unknown>;
    try {
      json = JSON.parse(text);
      if (!json || typeof json !== "object" || Array.isArray(json)) throw new Error("Expected a response object");
    } catch {
      json = { unparsable: text.slice(0, 20000) };
    }
    const usage = (json.usage as Record<string, unknown> | undefined) ?? null;
    return {
      response: { ...json, _latencyMs: Date.now() - started },
      requestId: (json.id as string | undefined) ?? res.headers.get("x-request-id"),
      usage,
      cost: null,
    };
  };
}

function cliUserText<S extends z.ZodType>(opts: ChatJsonOptions<S>): string {
  return typeof opts.user === "string" ? opts.user : opts.user.map((part) => (part.type === "text" ? part.text : "")).join("\n\n");
}

function jsonReminder<S extends z.ZodType>(spec: CodexPreset | AgyPreset, opts: ChatJsonOptions<S>): string {
  return spec.jsonMode && opts.json !== false ? "Reply with the JSON object only, nothing before or after it." : "";
}

/**
 * The Codex CLI answers one prompt: the system text first, then the input, then the JSON reminder. Its
 * answer is kept in the chat API's shape, and its usage under the same names, so parsing and the admin
 * statistics are shared.
 */
function cliPrompt<S extends z.ZodType>(spec: CodexPreset, opts: ChatJsonOptions<S>): string {
  return [opts.system, cliUserText(opts), jsonReminder(spec, opts)].filter(Boolean).join("\n\n");
}

function codexCall<S extends z.ZodType>(spec: CodexPreset & { key: string }, opts: ChatJsonOptions<S>): () => Promise<CallOutcome> {
  const prompt = cliPrompt(spec, opts);
  return async () => {
    const started = Date.now();
    const answer = await codexText({ model: spec.model, reasoningEffort: spec.reasoningEffort, prompt, timeoutMs: opts.timeoutMs ?? 180_000 });
    const raw = answer.usage ?? {};
    const usage = {
      ...raw,
      prompt_tokens: raw.input_tokens ?? null,
      completion_tokens: raw.output_tokens ?? null,
      prompt_tokens_details: { cached_tokens: raw.cached_input_tokens ?? null },
    };
    return {
      response: { choices: [{ message: { content: answer.text }, finish_reason: "stop" }], usage, threadId: answer.threadId, _latencyMs: Date.now() - started },
      requestId: answer.threadId,
      usage,
      cost: null,
    };
  };
}

const DATA_IMAGE_URL = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=\s]+)$/;

function extractAgyImages(user: string | ContentPart[]): AgyImageInput[] {
  if (!Array.isArray(user)) return [];
  const images: AgyImageInput[] = [];
  for (const part of user) {
    if (part.type !== "image_url") continue;
    const match = DATA_IMAGE_URL.exec(part.image_url.url);
    if (!match) throw new Error("agy vision only accepts raster base64 data URLs");
    images.push({ mimeType: match[1] as AgyImageInput["mimeType"], data: Buffer.from(match[2]!, "base64") });
  }
  return images;
}

function agyCall<S extends z.ZodType>(spec: AgyPreset & { key: string }, opts: ChatJsonOptions<S>): () => Promise<CallOutcome> {
  const system = [opts.system, jsonReminder(spec, opts)].filter(Boolean).join("\n\n");
  const prompt = cliUserText(opts);
  const images = extractAgyImages(opts.user);
  return async () => {
    const started = Date.now();
    const answer = await agyText({ model: spec.model, system, prompt, ...(images.length ? { images } : {}), timeoutMs: opts.timeoutMs ?? 180_000 });
    const raw = answer.usage ?? {};
    // agy reports input_tokens excluding cache_read_tokens; normalize prompt_tokens to the total
    // (OpenAI/admin convention, where fresh = prompt_tokens - cached_tokens).
    const input = typeof raw.input_tokens === "number" ? raw.input_tokens : null;
    const cached = typeof raw.cache_read_tokens === "number" ? raw.cache_read_tokens : null;
    const usage = {
      ...raw,
      prompt_tokens: input === null ? null : input + (cached ?? 0),
      completion_tokens: raw.output_tokens ?? null,
      prompt_tokens_details: { cached_tokens: cached },
    };
    return {
      response: { choices: [{ message: { content: answer.text }, finish_reason: "stop" }], usage, conversationId: answer.conversationId, _latencyMs: Date.now() - started },
      requestId: answer.conversationId,
      usage,
      cost: null,
    };
  };
}
