// One-off recovery: hand the October 2026 精选 candidates whose re-analysis or grouping failed for good back to
// their failed step, through the admin's own audited command (内容诊断 → 重新评估 / 重新归组). Models are called by
// the worker's jobs afterwards, with receipts and budgets as usual; this script calls none and releases no receipt.
// Read-only without --apply; with it, at most --limit articles are queued and the rest wait for the next run.
// An article that fails again is only listed; once its cause is fixed, --round 2 queues it as a new request.
// Run from the release root after the release is live:
//   node --env-file=<后端环境文件> deploy/releases/2026-12-16-grouping-stall.ts [--limit 14] [--round 1] [--apply]
import { parseArgs } from "node:util";
import { rerun } from "../../packages/backend/src/admin/content.ts";
import { closeDb, sql } from "../../packages/backend/src/db.ts";
import { stopBoss } from "../../packages/backend/src/jobs/queue.ts";
import { installModules } from "../../packages/backend/src/modules.ts";
import { waitingSelectedNews } from "../../packages/backend/src/operations/grouping.ts";
import { beijingMidnight } from "../../packages/contracts/src/time.ts";
import { SERVER_MODULES } from "../../site/modules/server.ts";

const { values } = parseArgs({ options: { apply: { type: "boolean", default: false }, limit: { type: "string", default: "14" }, round: { type: "string", default: "1" } } });
const limit = Number(values.limit);
const round = Number(values.round);
if (![limit, round].every((n) => Number.isInteger(n) && n >= 1)) throw new Error("--limit and --round must be positive whole numbers");
const REQUEST = `grouping-stall-2026-12-16${round > 1 ? `-${round}` : ""}`;

installModules(SERVER_MODULES);
try {
  const stuck = (await waitingSelectedNews()).filter((item) => item.recovery === "manual").map((item) => item.articleId);
  // An article this script already queued once and that failed again needs a person, not the same request.
  const rows = await sql<{ id: string; discovered_at: Date; step: "analyze" | "group"; title: string; requested: boolean }[]>`
    SELECT a.id, a.discovered_at, CASE WHEN a.processing_state = 'failed' THEN 'analyze' ELSE 'group' END AS step, p.title,
           EXISTS (SELECT 1 FROM audit_log l WHERE l.subject = 'content:' || a.id AND l.request_id = ${REQUEST}) AS requested
    FROM articles a JOIN publications p ON p.article_id = a.id
    WHERE a.id = ANY(${stuck}) AND a.discovered_at < ${beijingMidnight("2026-11-04")}
    ORDER BY a.discovered_at DESC, a.id`;
  const waiting = rows.filter((row) => !row.requested);
  for (const { id, step, title } of waiting.slice(0, limit)) {
    const jobId = values.apply ? (await rerun(id, step, REQUEST, "release"))?.jobId : undefined;
    console.log(JSON.stringify({ apply: values.apply, id, step, jobId, title }));
  }
  for (const { id, step, title } of rows.filter((row) => row.requested)) console.log(JSON.stringify({ failedAgain: true, id, step, title }));
  console.log(JSON.stringify({ apply: values.apply, batch: Math.min(limit, waiting.length), left: Math.max(0, waiting.length - limit), failedAgain: rows.length - waiting.length }));
} finally {
  await stopBoss();
  await closeDb();
}
