// A signed-in official CLI on the worker's machine (providers/codex.ts, providers/agy.ts), run once per
// request: what it prints, or why it failed in a way the receipt can record.
import { spawn } from "node:child_process";
import { shutdownSignal } from "../lib/shutdown.ts";
import { ProviderRejectedError } from "./receipts.ts";

/** The CLI's own words when it fails, without the prompt it echoes first. */
const tail = (text: string) => text.trim().split("\n").slice(-6).join("\n").slice(-600);

/**
 * Transient CLI failures (rate limits, quota reset windows such as Codex's "You've hit your usage limit",
 * proxy geo blips, upstream 5xx, network drops) are outages: unbilled, eligible for failover to another
 * provider, and counted by the circuit breaker.
 * Three of agy's read like refusals but pass on their own: "authentication required" while its sign-in is briefly
 * unavailable, "not recognized as a known model" when the network is down and it cannot fetch its model list, and a
 * connection closed early ("EOF"). From 2026-11-17 to 2026-12-17 they stopped 151 requests of a working setup.
 * One that lasts (signed out, a wrong model name) keeps articles waiting, which the content.process alert reports.
 * Account verification, missing-binary, invalid-request and untrusted tool-use errors stay non-retryable refusals.
 */
export function cliFailureRetryable(output: string): boolean {
  return /\b(?:429|500|502|503|504)\b|RESOURCE_EXHAUSTED|FAILED_PRECONDITION|UNAVAILABLE|DEADLINE_EXCEEDED|ETIMEDOUT|ECONNRESET|ECONNREFUSED|EAI_AGAIN|rate.?limit|usage.?limit|quota.?(?:exhausted|reached|exceeded|limit)|too many requests|temporarily unavailable|overloaded|service unavailable|bad gateway|gateway timeout|socket hang up|authentication (?:required|failed)|not recognized as a known model|\bEOF\b/i.test(output);
}

/** An answer's events are kept whole up to this size (a long translation is well under it). */
const STDOUT_MAX = 4_000_000;

/** Runs `name`'s CLI at `bin`; resolves with its standard output. `input` is written to its standard input. */
export function runCli(name: string, bin: string, args: string[], cwd: string, opts: { timeoutMs: number; input?: string }): Promise<string> {
  return new Promise((resolve, reject) => {
    const signal = AbortSignal.any([shutdownSignal.signal, AbortSignal.timeout(opts.timeoutMs)]);
    const child = spawn(bin, args, { cwd, stdio: [opts.input === undefined ? "ignore" : "pipe", "pipe", "pipe"], signal, killSignal: "SIGTERM" });
    let stdout = "";
    let out = "";
    child.stdout!.on("data", (chunk) => {
      if (stdout.length < STDOUT_MAX) stdout += chunk;
      out = (out + chunk).slice(-20_000);
    });
    child.stderr!.on("data", (chunk) => { out = (out + chunk).slice(-20_000); });
    if (opts.input !== undefined) child.stdin!.end(opts.input);
    child.on("error", (error: NodeJS.ErrnoException) => {
      // Never started: nothing was asked of the account.
      if (error.code === "ENOENT" || error.code === "EACCES") reject(new ProviderRejectedError(`${name} 启动不了（${error.code}）：${bin}`, null, false));
      else reject(error);
    });
    child.on("close", (code) => {
      if (code === 0) resolve(stdout);
      // The CLI answered with a failure (signed out, refused, quota): the same request may be tried again.
      else if (code !== null) {
        const snippet = tail(out);
        reject(new ProviderRejectedError(`${name} 退出码 ${code}：${snippet}`, null, cliFailureRetryable(out)));
      }
    });
  });
}
