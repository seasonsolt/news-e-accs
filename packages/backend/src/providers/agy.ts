// The Antigravity CLI (agy) on the worker's machine (AGY_BIN), signed in with the owner's Google account:
// the official client run once per request, never a subscription turned into an API. It answers the text
// steps a site gives an agy model (site/models.ts, through providers/llm.ts); each run spends the account's
// quota and goes through receipts and the preset's service budget.
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { config } from "../config.ts";
import { cliFailureRetryable, runCli } from "./cli.ts";
import { ProviderRejectedError } from "./receipts.ts";

export interface AgyImageInput {
  data: Buffer;
  mimeType: "image/png" | "image/jpeg" | "image/webp";
}

const MIME_EXT: Record<AgyImageInput["mimeType"], string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
};

/**
 * Settings for text-only runs (never saved): every file, web, command and MCP action is denied, which takes
 * those tools away from the model. The articles it reads are untrusted, and with a file or shell tool the
 * agent could read this machine's files (its .env). Its web search is not governed by any permission, so an
 * answer that used any tool at all is refused (agyAnswer). Checked against agy 1.5.32.
 */
const LOCKDOWN = JSON.stringify({
  toolPermission: "strict",
  allowNonWorkspaceAccess: false,
  permissions: { deny: ["read_file(*)", "write_file(*)", "read_url(*)", "execute_url(*)", "command(*)", "mcp(*)"] },
});

/**
 * Minimal per-run workspace agent (agy 1.2.1+): `excludeDefaultComponents: true` drops agy's default
 * coding-agent prompt, built-in tools (including web search), skills, rules, and per-run workspace/
 * conversation metadata, keeping only `read_file` in vision mode or no built-in tools for text-only runs.
 * Putting the caller's system prompt here keeps the system prefix small, separated from untrusted user
 * content, and identical across calls so provider prefix caches (e.g. Claude) hit across processes.
 */
const AGENT_NAME = "plain";
const FALLBACK_SYSTEM = "Follow the user's instructions directly.";

function agentMarkdown(system: string, hasImages: boolean): string {
  return [
    "---",
    `name: ${AGENT_NAME}`,
    hasImages ? "description: Vision completion restricted to reading staged images." : "description: Text-only completion without tools.",
    ...(hasImages ? ["tools:", "  - read_file"] : ["tools: []"]),
    "excludeDefaultComponents: true",
    "mainAgent: true",
    "subagent: false",
    "---",
    "",
    system.trim() || FALLBACK_SYSTEM,
    "",
  ].join("\n");
}

/**
 * Settings for sandboxed vision runs: allow read_file ONLY on our staged temp image paths inside the
 * throwaway workspace, deny every write/network/command/MCP action, and auto-deny any other read in
 * headless request-review mode. Verified against agy 1.5.30.
 */
function visionSettings(stagedPaths: string[]): string {
  return JSON.stringify({
    agentMode: "",
    toolPermission: "request-review",
    allowNonWorkspaceAccess: false,
    permissions: {
      allow: stagedPaths.map((p) => `read_file(${p})`),
      deny: ["write_file(*)", "read_url(*)", "execute_url(*)", "download_url(*)", "command(*)", "mcp(*)"],
    },
  });
}

type AgyEvent = {
  event?: string;
  step_update?: {
    step_type?: string;
    tool_name?: string;
    state?: string;
    tool_info?: { name?: string; parameters?: Record<string, unknown> };
  };
  result?: { conversation_id?: string; status?: string; response?: string; error?: string; denied_actions?: unknown[]; usage?: Record<string, unknown> };
};

/** The CLI's stream-json events of one run: the answer, the usage and the conversation, or why it is refused. */
export function agyAnswer(
  stdout: string,
  vision?: { cwd: string; allowedPaths: ReadonlySet<string> },
): { text: string; usage: Record<string, unknown> | null; conversationId: string | null } {
  let result: AgyEvent["result"] | null = null;
  const disallowedTools = new Set<string>();
  const readPaths = new Set<string>();
  for (const line of stdout.split("\n")) {
    if (!line.startsWith("{")) continue;
    let event: AgyEvent;
    try { event = JSON.parse(line); } catch { continue; }
    if (event.event === "step_update" && event.step_update?.step_type === "tool") {
      const toolName = event.step_update.tool_name ?? event.step_update.tool_info?.name ?? "tool";
      if (vision && vision.allowedPaths.size > 0 && toolName === "read_file") {
        const params = event.step_update.tool_info?.parameters;
        const rawPath = typeof params?.Path === "string" ? params.Path : typeof params?.path === "string" ? params.path : "";
        const resolved = rawPath ? path.resolve(vision.cwd, rawPath) : "";
        if (resolved && vision.allowedPaths.has(resolved)) {
          readPaths.add(resolved);
          continue;
        }
        disallowedTools.add(`read_file(${rawPath || "?"})`);
        continue;
      }
      disallowedTools.add(toolName);
    } else if (event.event === "result") {
      result = event.result ?? null;
    }
  }
  // Each refusal leaves the request free to be asked again, like a failed API call.
  if (!result) throw new ProviderRejectedError("agy 跑完了，但没有结果", null, false);
  if (result.status !== "SUCCESS") {
    const detail = String(result.error ?? result.status).slice(0, 500);
    throw new ProviderRejectedError(`agy 没有回答：${detail}`, null, cliFailureRetryable(detail));
  }
  if (disallowedTools.size || result.denied_actions?.length) {
    throw new ProviderRejectedError(`agy 用了工具（${[...disallowedTools].join("、") || "被拒的操作"}），回答不可信`, null, false);
  }
  if (vision && vision.allowedPaths.size > 0 && readPaths.size === 0) {
    throw new ProviderRejectedError("agy 没有读取附图，回答不可信", null, false);
  }
  if (!result.response?.trim()) throw new ProviderRejectedError("agy 跑完了，但回答是空的", null, false);
  return { text: result.response, usage: result.usage ?? null, conversationId: result.conversation_id ?? null };
}

/** One answer to `prompt` under `system` from `model`, in a scratch directory, with default components and non-staged tools excluded. */
export async function agyText(opts: { model: string; system?: string; prompt: string; images?: AgyImageInput[]; timeoutMs: number }) {
  const bin = config.agyBin;
  if (!bin) throw new Error("AGY_BIN is not configured");
  const hasImages = !!opts.images?.length;
  const work = await mkdtemp(path.join(tmpdir(), hasImages ? "agy-vision-" : "agy-text-"));
  try {
    const realWork = hasImages ? await realpath(work) : work;
    const agentsDir = path.join(realWork, ".agents", "agents");
    await mkdir(agentsDir, { recursive: true });
    await writeFile(path.join(agentsDir, `${AGENT_NAME}.md`), agentMarkdown(opts.system ?? "", hasImages));
    const stagedPaths: string[] = [];
    if (hasImages) {
      for (const [i, img] of opts.images!.entries()) {
        const filePath = path.join(realWork, `image-${i + 1}.${MIME_EXT[img.mimeType]}`);
        await writeFile(filePath, img.data);
        stagedPaths.push(filePath);
      }
    }
    const settings = hasImages ? visionSettings(stagedPaths) : LOCKDOWN;
    const content = hasImages
      ? `Use read_file to inspect ONLY these staged local image file(s) before answering (do not call any other tool or read any other file):\n${stagedPaths.map((p) => `- ${p}`).join("\n")}\n\n${opts.prompt}`
      : opts.prompt;
    const args = [
      "--input-format", "stream-json", "--output-format", "stream-json", "--model", opts.model, "--agent", AGENT_NAME,
      "--disable-slash-commands", "--sandbox", "--settings", settings, `--print-timeout=${Math.ceil(opts.timeoutMs / 1000)}s`, "-p=",
    ];
    // The user prompt goes in on standard input, never on the command line; the system prompt lives in the agent file.
    const input = `${JSON.stringify({ event: "user", message: { role: "user", content } })}\n`;
    return agyAnswer(
      await runCli("agy", bin, args, realWork, { timeoutMs: opts.timeoutMs + 30_000, input }),
      hasImages ? { cwd: realWork, allowedPaths: new Set(stagedPaths) } : undefined,
    );
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}
