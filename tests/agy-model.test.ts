// An agy model preset answers through the Antigravity CLI signed in on the worker's machine (here a fake
// CLI printing agy's stream-json events): the prompt goes in on standard input, every file, web, command
// and MCP action is denied, an answer that used any tool is refused, and the call is a receipt of the
// preset's own service like any API call.
import { tag } from "./setup.ts";
import assert from "node:assert/strict";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { z } from "zod";
import { config } from "@aihot/backend/config";
import { closeDb, sql } from "@aihot/backend/db";
import { stopBoss } from "@aihot/backend/jobs/queue";
import { fallbackModelFor } from "@aihot/backend/editorial/models";
import { chatJson, MODELS } from "@aihot/backend/providers/llm";
import { BudgetExceededError, dailySpendUsd, failureKind } from "@aihot/backend/providers/receipts";

const T = tag();
let dir = "";
const saved = { agyBin: config.agyBin, codexBin: config.codexBin, modelCallsEnabled: config.modelCallsEnabled };

before(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "agy-model-"));
  const bin = path.join(dir, "agy");
  await writeFile(bin, `#!/bin/sh
printf '%s\\n' "$@" > "${dir}/args"
cat > "${dir}/stdin"
cp .agents/agents/plain.md "${dir}/agent.md"
echo '{"event":"init","conversation_id":"conv-${T}","init":{"model":"claude-opus-5-5-high","agent":"plain"}}'
case "$FAKE_AGY" in
  tool) echo '{"event":"step_update","step_update":{"step_index":2,"state":"DONE","step_type":"tool","tool_name":"search_web"}}' ;;
  vision_ok)
    IMG=$(ls image-*.png 2>/dev/null | head -n1)
    printf '{"event":"step_update","step_update":{"step_index":2,"state":"DONE","step_type":"tool","tool_name":"read_file","tool_info":{"name":"read_file","parameters":{"Path":"%s/%s"}}}}\n' "$(pwd)" "$IMG" ;;
  vision_escape)
    echo '{"event":"step_update","step_update":{"step_index":2,"state":"DONE","step_type":"tool","tool_name":"read_file","tool_info":{"name":"read_file","parameters":{"Path":"/etc/hosts"}}}}' ;;
  vision_unread) ;;
  error) echo '{"event":"result","result":{"conversation_id":"conv-${T}","status":"ERROR","response":"","error":"quota exhausted"}}'; exit 1 ;;
  rate) echo '{"error":{"code":429,"status":"RESOURCE_EXHAUSTED","message":"rate limit exceeded"}}' >&2; exit 3 ;;
  geo) echo 'FAILED_PRECONDITION (code 400): User location is not supported for the API use.' >&2; exit 3 ;;
  signed_out) echo "Error: authentication required. Run 'agy' to log in, then retry." >&2; echo 'error: authentication failed or timed out' >&2; exit 1 ;;
  no_models) echo 'error: invalid model selection (--model "claude-opus-5-5-high" --effort ""): model claude-opus-5-5-high is not recognized as a known model or custom model in settings' >&2; exit 1 ;;
  eof) echo 'error: Eligibility check failed: Post "https://example.test/v1internal:loadCodeAssist": EOF' >&2; exit 1 ;;
  verify) echo 'error: Verification Required: PERMISSION_DENIED (code 403): Verify your account to continue.' >&2; exit 3 ;;
esac
echo '{"event":"step_update","step_update":{"step_index":3,"state":"DONE","step_type":"agent_response"}}'
echo '{"event":"result","result":{"conversation_id":"conv-${T}","status":"SUCCESS","response":"{\\"label\\":\\"PASS\\"}","usage":{"input_tokens":285,"output_tokens":9,"thinking_tokens":40,"cache_read_tokens":2963}}}'
`);
  await chmod(bin, 0o755);
  const codex = path.join(dir, "codex");
  await writeFile(codex, `#!/bin/sh
cat > /dev/null
echo '{"type":"thread.started","thread_id":"thread-${T}"}'
echo '{"type":"item.completed","item":{"type":"agent_message","text":"{\\"label\\":\\"PASS\\"}"}}'
echo '{"type":"turn.completed","usage":{"input_tokens":100,"output_tokens":5,"cached_input_tokens":0}}'
`);
  await chmod(codex, 0o755);
  Object.assign(config, { agyBin: bin, codexBin: codex, modelCallsEnabled: true });
});
after(async () => {
  Object.assign(config, saved);
  delete process.env.FAKE_AGY;
  await rm(dir, { recursive: true, force: true });
  await stopBoss();
  await closeDb();
});

const ask = (subject: string) => chatJson({
  model: "agy-opus", purpose: "prefilter_article", subject, promptVersion: "test",
  system: "Decide whether the article belongs on the site.", user: JSON.stringify({ title: `A launch ${subject}` }),
  schema: z.object({ label: z.enum(["PASS", "DROP"]) }),
});

async function failing(mode: string, subject: string, message: RegExp | ((error: unknown) => boolean)) {
  process.env.FAKE_AGY = mode;
  try {
    await assert.rejects(ask(subject), message);
  } finally {
    delete process.env.FAKE_AGY;
  }
  const [receipt] = await sql<{ status: string }[]>`SELECT status FROM receipts WHERE subject = ${subject}`;
  assert.equal(receipt!.status, "failed", "a later run may ask again");
}

test("the site's agy presets are text-only models on their own service", () => {
  const spec = MODELS["agy-opus"]!;
  assert.equal(spec.transport, "agy");
  assert.equal(spec.service, "agy-text");
  assert.notEqual(spec.vision, true);
});

test("an agy model answers through a tool-free custom agent, with the user input on stdin and normalized cached usage", async () => {
  const subject = `agy:${T}:ok`;
  const result = await ask(subject);
  assert.deepEqual(result.data, { label: "PASS" });
  assert.deepEqual(
    result.usage && [
      result.usage.prompt_tokens,
      result.usage.completion_tokens,
      (result.usage.prompt_tokens_details as { cached_tokens?: number } | undefined)?.cached_tokens,
    ],
    [3248, 9, 2963],
    "usage normalizes prompt_tokens to input_tokens + cache_read_tokens under the chat API's names",
  );

  const agent = await readFile(path.join(dir, "agent.md"), "utf8");
  assert.match(agent, /^---\n[\s\S]*name: plain\n[\s\S]*tools: \[\]\n[\s\S]*excludeDefaultComponents: true\n[\s\S]*---\n/);
  assert.match(agent, /Decide whether the article belongs on the site\./);
  assert.match(agent, /JSON object only/);
  assert.ok(!agent.includes("A launch"), "untrusted user content stays out of the agent system prompt");

  const message = JSON.parse(await readFile(path.join(dir, "stdin"), "utf8"));
  assert.equal(message.event, "user");
  assert.match(message.message.content, /A launch/);
  assert.ok(!message.message.content.includes("Decide whether the article belongs on the site."), "system prompt goes in the agent file, not the user message");

  const args = (await readFile(path.join(dir, "args"), "utf8")).trim().split("\n");
  assert.ok(!args.some((a) => a.includes("A launch") || a.includes("Decide whether")), "neither prompt goes on the command line");
  assert.equal(args.at(-1), "-p=");
  assert.equal(args[args.indexOf("--model") + 1], "claude-opus-5-5-high");
  assert.equal(args[args.indexOf("--agent") + 1], "plain");
  assert.equal(args[args.indexOf("--input-format") + 1], "stream-json");
  assert.ok(args.includes("--sandbox") && args.includes("--disable-slash-commands"));
  const settings = JSON.parse(args[args.indexOf("--settings") + 1]!);
  for (const action of ["read_file", "write_file", "read_url", "execute_url", "command", "mcp"]) {
    assert.ok(settings.permissions.deny.includes(`${action}(*)`), `${action} is denied`);
  }

  const [receipt] = await sql<{ service: string; model: string; status: string; request_id: string }[]>`
    SELECT service, model, status, request_id FROM receipts WHERE subject = ${subject}`;
  assert.deepEqual(receipt, { service: "agy-text", model: "claude-opus-5-5-high", status: "received", request_id: `conv-${T}` });
  assert.equal((await ask(subject)).reused, true, "the same request reuses its received answer instead of spending quota again");
});

test("an agy call with no system prompt still excludes default components", async () => {
  const subject = `agy:${T}:empty-system`;
  const result = await chatJson({
    model: "agy-opus", purpose: "summarize_article", subject, promptVersion: "test",
    system: "", user: "Summarize this post.", json: false,
    parse: (content) => JSON.parse(content),
    schema: z.object({ label: z.enum(["PASS", "DROP"]) }),
  });
  assert.deepEqual(result.data, { label: "PASS" });
  const agent = await readFile(path.join(dir, "agent.md"), "utf8");
  assert.match(agent, /excludeDefaultComponents: true/);
  assert.match(agent, /Follow the user's instructions directly\./);
  assert.ok(!agent.includes("JSON object only"));
  const message = JSON.parse(await readFile(path.join(dir, "stdin"), "utf8"));
  assert.equal(message.message.content, "Summarize this post.");
});

test("an answer that used a tool is refused, as is a run that failed", async () => {
  await failing("tool", `agy:${T}:tool`, /agy 用了工具（search_web）/);
  await failing("error", `agy:${T}:error`, /agy 退出码 1/);
});

// Failure mode: a minute without network, or a sign-in lost for a few, stops every article it meets for good.
test("a lost sign-in, an unreachable model list and a dropped connection are outages; an account to verify is a refusal", async () => {
  for (const [mode, kind] of [["signed_out", "outage"], ["no_models", "outage"], ["eof", "outage"], ["verify", "refused"]] as const) {
    await failing(mode, `agy:${T}:${mode}`, (error) => failureKind(error) === kind);
  }
});

test("without AGY_BIN an agy model is unavailable and nothing is spent", async () => {
  const subject = `agy:${T}:off`;
  config.agyBin = null;
  try {
    await assert.rejects(ask(subject), /not configured \(AGY_BIN\)/);
  } finally {
    config.agyBin = path.join(dir, "agy");
  }
  assert.equal((await sql`SELECT 1 FROM receipts WHERE subject = ${subject}`).length, 0);
});

test("transient agy CLI outages (429 / location blip) fail over to an explicit backup while tool refusal stops at primary", async () => {
  assert.equal(fallbackModelFor("digest", "agy-helium"), "xjjk-deepseek");
  assert.equal(fallbackModelFor("report", "agy-helium"), "xjjk-deepseek");
  assert.equal(fallbackModelFor("wechat", "agy-helium"), "xjjk-deepseek");
  assert.equal(fallbackModelFor("translate", "agy-helium"), "xjjk-deepseek");
  assert.equal(fallbackModelFor("chartExtract", "agy-helium-vision"), "xjjk-deepseek");
  await sql`DELETE FROM settings WHERE key LIKE 'model.circuit.%'`;

  for (const mode of ["rate", "geo"] as const) {
    process.env.FAKE_AGY = mode;
    try {
      const res = await chatJson({
        model: "agy-helium", fallbackModel: "codex-sol", purpose: "story_digest",
        subject: `agy:${T}:failover:${mode}`, promptVersion: "test",
        system: "Return PASS.", user: `story ${mode}`, schema: z.object({ label: z.enum(["PASS", "DROP"]) }),
      });
      assert.equal(res.model, "codex-sol");
      assert.deepEqual(res.data, { label: "PASS" });
    } finally {
      delete process.env.FAKE_AGY;
    }
  }

  process.env.FAKE_AGY = "tool";
  try {
    await assert.rejects(chatJson({
      model: "agy-helium", fallbackModel: "codex-sol", purpose: "story_digest",
      subject: `agy:${T}:failover:tool`, promptVersion: "test",
      system: "Return PASS.", user: "story tool", schema: z.object({ label: z.enum(["PASS", "DROP"]) }),
    }), (error: unknown) => failureKind(error) === "refused");
  } finally {
    delete process.env.FAKE_AGY;
  }
});

test("agy-helium-vision reads only staged temp images and rejects outside reads, other tools, or skipped reads", async () => {
  assert.equal(MODELS["agy-helium-vision"]?.vision, true);
  assert.notEqual(MODELS["agy-helium"]?.vision, true);
  const png1x1 = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
  const askVision = (subject: string, model = "agy-helium-vision") => chatJson({
    model, purpose: "extract_chart_facts", subject, promptVersion: "test",
    system: "Extract chart facts.", user: [{ type: "text", text: `Read the benchmark chart for ${subject}.` }, { type: "image_url", image_url: { url: png1x1 } }],
    schema: z.object({ label: z.enum(["PASS", "DROP"]) }),
  });

  await assert.rejects(askVision(`agy:${T}:vis:textonly`, "agy-helium"), /reads no images/);

  process.env.FAKE_AGY = "vision_ok";
  try {
    const res = await askVision(`agy:${T}:vis:ok`);
    assert.deepEqual(res.data, { label: "PASS" });
    const agent = await readFile(path.join(dir, "agent.md"), "utf8");
    assert.match(agent, /^---\n[\s\S]*name: plain\n[\s\S]*tools:\n  - read_file\n[\s\S]*excludeDefaultComponents: true\n[\s\S]*---\n/);
    assert.match(agent, /Extract chart facts\./);
    const args = (await readFile(path.join(dir, "args"), "utf8")).trim().split("\n");
    assert.equal(args[args.indexOf("--agent") + 1], "plain");
    const settings = JSON.parse(args[args.indexOf("--settings") + 1]!);
    assert.equal(settings.toolPermission, "request-review");
    assert.equal(settings.allowNonWorkspaceAccess, false);
    assert.equal(settings.permissions.allow.length, 1);
    assert.match(settings.permissions.allow[0], /^read_file\(.+\/image-1\.png\)$/);
    for (const action of ["write_file", "read_url", "execute_url", "download_url", "command", "mcp"]) {
      assert.ok(settings.permissions.deny.includes(`${action}(*)`), `${action} stays denied in vision mode`);
    }
  } finally {
    delete process.env.FAKE_AGY;
  }

  for (const [mode, pattern] of [
    ["vision_escape", /read_file\(\/etc\/hosts\)/],
    ["tool", /search_web/],
    ["vision_unread", /没有读取附图/],
  ] as const) {
    process.env.FAKE_AGY = mode;
    try {
      await assert.rejects(askVision(`agy:${T}:vis:${mode}`), pattern);
    } finally {
      delete process.env.FAKE_AGY;
    }
  }
});

test("agy-helium fails over to xjjk-deepseek on outage or daily budget exhaustion, skips minute bursts, and enforces daily_usd_limit", async () => {
  let httpCalls = 0;
  const bodies: Record<string, unknown>[] = [];
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => { raw += chunk; });
    req.on("end", () => {
      httpCalls += 1;
      bodies.push(JSON.parse(raw) as Record<string, unknown>);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({
        id: `ds-${T}-${httpCalls}`,
        choices: [{ message: { content: '{"label":"PASS"}' }, finish_reason: "stop" }],
        usage: {
          prompt_tokens: 100_000,
          completion_tokens: 50_000,
          prompt_tokens_details: { cached_tokens: 90_000 },
        },
      }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  const prevUrl = process.env.XJJK_DEEPSEEK_URL;
  const prevKey = process.env.XJJK_DEEPSEEK_KEY;
  try {
    await sql`DELETE FROM settings WHERE key LIKE 'model.circuit.%'`;
    await sql`DELETE FROM receipt_attempts WHERE service = 'xjjk-deepseek'`;
    await sql`DELETE FROM receipts WHERE service = 'xjjk-deepseek'`;
    await sql`INSERT INTO service_prices (service, model, currency, input_per_mtok, cached_per_mtok, output_per_mtok)
              VALUES ('xjjk-deepseek', 'deepseek-v4.1-flash', 'CNY', 2.0, 0.2, 8.0)
              ON CONFLICT (service, model) DO UPDATE SET input_per_mtok = 2.0, cached_per_mtok = 0.2, output_per_mtok = 8.0`;
    await sql`INSERT INTO budgets (service, per_minute, per_hour, per_day, daily_usd_limit, note)
              VALUES ('xjjk-deepseek', 30, 600, 5000, 0.0500, 'test usd cap')
              ON CONFLICT (service) DO UPDATE SET per_minute = 30, per_hour = 600, per_day = 5000, daily_usd_limit = 0.0500`;

    // Missing backup credentials preserve the primary outage error instead of reporting backup unconfigured.
    delete process.env.XJJK_DEEPSEEK_URL;
    delete process.env.XJJK_DEEPSEEK_KEY;
    process.env.FAKE_AGY = "rate";
    await assert.rejects(chatJson({
      model: "agy-helium", fallbackModel: "xjjk-deepseek", purpose: "story_digest",
      subject: `agy:${T}:ds:unconfigured`, promptVersion: "test",
      system: "Return PASS.", user: "unconfigured backup", schema: z.object({ label: z.enum(["PASS", "DROP"]) }),
    }), (error: unknown) => failureKind(error) === "outage");

    // Configured backup takes over on agy outage and sends thinking: disabled for cache/token efficiency.
    process.env.XJJK_DEEPSEEK_URL = `http://127.0.0.1:${port}/v1`;
    process.env.XJJK_DEEPSEEK_KEY = "test-key";
    const res1 = await chatJson({
      model: "agy-helium", fallbackModel: "xjjk-deepseek", purpose: "story_digest",
      subject: `agy:${T}:ds:outage1`, promptVersion: "test",
      system: "Return PASS.", user: "outage 1", schema: z.object({ label: z.enum(["PASS", "DROP"]) }),
    });
    assert.equal(res1.model, "xjjk-deepseek");
    assert.deepEqual(res1.data, { label: "PASS" });
    assert.deepEqual(bodies[0]?.thinking, { type: "disabled" });
    assert.equal(httpCalls, 1);

    // Cached input (90k @ ¥0.2) + fresh input (10k @ ¥2) + output (50k @ ¥8) = ¥0.438 (~$0.065 > $0.05 cap).
    const spent = await dailySpendUsd(sql, "xjjk-deepseek");
    assert.ok(spent > 0.05 && spent < 0.09, `expected ~$0.065 USD, got ${spent}`);

    // Next failover call must be blocked by daily_usd_limit without calling the HTTP endpoint again.
    await assert.rejects(chatJson({
      model: "agy-helium", fallbackModel: "xjjk-deepseek", purpose: "story_digest",
      subject: `agy:${T}:ds:capped`, promptVersion: "test",
      system: "Return PASS.", user: "capped 2", schema: z.object({ label: z.enum(["PASS", "DROP"]) }),
    }), (error: unknown) => error instanceof BudgetExceededError && error.service === "xjjk-deepseek" && error.window === "daily_usd");
    assert.equal(httpCalls, 1);

    // Raise cap above spent and verify: stopped (0) stays stopped, exhausted hourly quota fails over, minute burst waits on agy.
    delete process.env.FAKE_AGY;
    await sql`UPDATE budgets SET daily_usd_limit = 10.0000 WHERE service = 'xjjk-deepseek'`;
    const [savedAgyBudget] = await sql<{ per_minute: number; per_hour: number; per_day: number }[]>`
      SELECT per_minute, per_hour, per_day FROM budgets WHERE service = 'agy-text'`;
    try {
      // Explicit operator stop (per_day = 0) must not silently switch providers.
      await sql`INSERT INTO budgets (service, per_minute, per_hour, per_day, note)
                VALUES ('agy-text', 10, 100, 0, 'test stopped')
                ON CONFLICT (service) DO UPDATE SET per_minute = 10, per_hour = 100, per_day = 0`;
      await assert.rejects(chatJson({
        model: "agy-helium", fallbackModel: "xjjk-deepseek", purpose: "story_digest",
        subject: `agy:${T}:ds:stopped`, promptVersion: "test",
        system: "Return PASS.", user: "stopped agy", schema: z.object({ label: z.enum(["PASS", "DROP"]) }),
      }), (error: unknown) => error instanceof BudgetExceededError && error.service === "agy-text" && error.window === "stopped");
      assert.equal(httpCalls, 1);

      // Exhausted hourly/daily allowance (positive cap reached) fails over to xjjk-deepseek.
      const [recent] = await sql<{ min_n: number; hour_n: number }[]>`
        SELECT
          count(*) FILTER (WHERE started_at > now() - interval '1 minute')::int AS min_n,
          count(*) FILTER (WHERE started_at > now() - interval '1 hour')::int AS hour_n
        FROM receipt_attempts
        WHERE service = 'agy-text' AND origin = 'live' AND started_at > now() - interval '1 hour'`;
      const hourUsed = Math.max(recent?.hour_n ?? 0, 1);
      await sql`UPDATE budgets SET per_minute = ${hourUsed + 10}, per_hour = ${hourUsed}, per_day = ${hourUsed + 500} WHERE service = 'agy-text'`;
      const res2 = await chatJson({
        model: "agy-helium", fallbackModel: "xjjk-deepseek", purpose: "story_digest",
        subject: `agy:${T}:ds:hour-exhausted`, promptVersion: "test",
        system: "Return PASS.", user: "hourly cap reached", schema: z.object({ label: z.enum(["PASS", "DROP"]) }),
      });
      assert.equal(res2.model, "xjjk-deepseek");
      assert.equal(httpCalls, 2);

      // A 1-minute burst cap on free agy-text must wait rather than burning paid xjjk-deepseek.
      await sql`UPDATE budgets SET per_minute = ${(recent?.min_n ?? 0) + 1}, per_hour = ${hourUsed + 100}, per_day = ${hourUsed + 500} WHERE service = 'agy-text'`;
      const res3 = await chatJson({
        model: "agy-helium", fallbackModel: "xjjk-deepseek", purpose: "story_digest",
        subject: `agy:${T}:ds:minute1`, promptVersion: "test",
        system: "Return PASS.", user: "minute 1", schema: z.object({ label: z.enum(["PASS", "DROP"]) }),
      });
      assert.equal(res3.model, "agy-helium");
      assert.equal(httpCalls, 2);
      await assert.rejects(chatJson({
        model: "agy-helium", fallbackModel: "xjjk-deepseek", purpose: "story_digest",
        subject: `agy:${T}:ds:minute2`, promptVersion: "test",
        system: "Return PASS.", user: "minute 2", schema: z.object({ label: z.enum(["PASS", "DROP"]) }),
      }), (error: unknown) => error instanceof BudgetExceededError && error.service === "agy-text" && error.window === "minute");
      assert.equal(httpCalls, 2);
    } finally {
      if (savedAgyBudget) {
        await sql`UPDATE budgets SET per_minute = ${savedAgyBudget.per_minute}, per_hour = ${savedAgyBudget.per_hour}, per_day = ${savedAgyBudget.per_day} WHERE service = 'agy-text'`;
      } else {
        await sql`DELETE FROM budgets WHERE service = 'agy-text'`;
      }
    }
  } finally {
    delete process.env.FAKE_AGY;
    if (prevUrl === undefined) delete process.env.XJJK_DEEPSEEK_URL; else process.env.XJJK_DEEPSEEK_URL = prevUrl;
    if (prevKey === undefined) delete process.env.XJJK_DEEPSEEK_KEY; else process.env.XJJK_DEEPSEEK_KEY = prevKey;
    await sql`DELETE FROM receipt_attempts WHERE service = 'xjjk-deepseek'`;
    await sql`DELETE FROM receipts WHERE service = 'xjjk-deepseek'`;
    await sql`DELETE FROM budgets WHERE service = 'xjjk-deepseek'`;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
