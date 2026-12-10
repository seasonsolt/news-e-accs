// WeChat Channels (视频号) adapter for the `PublishChannel` contract.
// Publishing delegates to the battle-tested CLI `scripts/wechat-video-publish.ts` in a child process (its quality gate,
// WECHAT_VIDEO_AUTOPUBLISH_ENABLED safety valve and login/CAPTCHA stop rules stay the single source of truth), then reads
// back the `publish-status.json` it wrote. Analytics delegates to the read-only `scripts/wechat-video-analytics.ts`.
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { collectChannelsAnalytics } from "../wechat-video-analytics.ts";
import { EXIT_AUTH_REQUIRED, type PublishStatusRecord } from "../wechat-video-publish.ts";
import type {
  AnalyticsSnapshot,
  AspectRatio,
  FetchAnalyticsOptions,
  PublishChannel,
  PublishOutcome,
  PublishRequest,
  PublishResult,
} from "./types.ts";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const PUBLISH_CLI = path.join(REPO_ROOT, "scripts/wechat-video-publish.ts");
const DEFAULT_TIMEOUT_MS = 12 * 60_000;

const expand = (p: string) => path.resolve(p.replace(/^~(?=\/|$)/, homedir()));

interface ChildRun {
  code: number | null;
  tail: string;
}

function runPublishCli(args: string[], timeoutMs: number): Promise<ChildRun> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ["--env-file-if-exists=.env", PUBLISH_CLI, ...args], {
      cwd: REPO_ROOT,
      env: process.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let tail = "";
    const keep = (chunk: Buffer, sink: NodeJS.WriteStream) => {
      sink.write(chunk);
      tail = (tail + chunk.toString("utf8")).slice(-2000);
    };
    child.stdout.on("data", (d: Buffer) => keep(d, process.stdout));
    child.stderr.on("data", (d: Buffer) => keep(d, process.stderr));
    const timer = setTimeout(() => {
      tail += `\n发布进程超时（${Math.round(timeoutMs / 1000)}s），已终止。`;
      child.kill("SIGTERM");
    }, timeoutMs);
    child.on("error", (err) => {
      clearTimeout(timer);
      resolve({ code: null, tail: `${tail}\n${err.message}` });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, tail });
    });
  });
}

async function readFreshStatus(dir: string, startedAt: number): Promise<PublishStatusRecord | null> {
  const raw = await readFile(path.join(dir, "publish-status.json"), "utf8").catch(() => "");
  if (!raw) return null;
  try {
    const record = JSON.parse(raw) as PublishStatusRecord;
    const updated = Date.parse(record.updatedAt);
    // A status left over from an earlier run says nothing about this one.
    return Number.isFinite(updated) && updated >= startedAt - 2000 ? record : null;
  } catch {
    return null;
  }
}

function lastLine(text: string): string {
  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
  return lines.at(-1)?.slice(0, 300) ?? "";
}

export class WeChatChannelsPublisher implements PublishChannel {
  readonly id = "wechat-channels";
  readonly label = "微信视频号";
  readonly supportedAspects: AspectRatio[] = ["9:16", "16:9"];

  async publish(req: PublishRequest): Promise<PublishResult> {
    const dir = expand(req.dir);
    const args = ["--dir", dir, "--mode", req.mode];
    if (req.scheduleTime) args.push("--schedule-time", req.scheduleTime);
    if (req.telegramLiveLogin) args.push("--telegram-live-login");
    if (req.humanApproved) args.push("--human-approved");
    if (req.headed) args.push("--headed");

    const startedAt = Date.now();
    const run = await runPublishCli(args, req.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    const record = await readFreshStatus(dir, startedAt);

    const status: PublishOutcome = run.code === EXIT_AUTH_REQUIRED ? "auth_required" : (record?.status ?? "failed");

    const ok = run.code === 0 && status !== "failed" && status !== "auth_required";
    return {
      channel: this.id,
      ok,
      status,
      effectiveAction: record?.effectiveAction ?? null,
      detail: record?.detail || lastLine(run.tail) || `publisher exited ${run.code ?? "abnormally"}`,
      gateReasons: record?.gateReasons ?? [],
      shortTitle: record?.shortTitle ?? null,
      screenshotPath: record?.screenshotPath ?? null,
      exitCode: run.code,
    };
  }

  fetchAnalytics(opts: FetchAnalyticsOptions = {}): Promise<AnalyticsSnapshot> {
    return collectChannelsAnalytics(opts);
  }
}
