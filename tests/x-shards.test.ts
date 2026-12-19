// X accounts share searches: one request reads a shard of accounts, each post goes to
// the source whose handle wrote it, every account keeps its own fetch run and watermark, and a failed
// search moves no watermark. The account a source reads is its query's, whatever its name shows.
import { Reply, stub, tag } from "./setup.ts";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { config } from "@aihot/backend/config";
import { closeDb, sql } from "@aihot/backend/db";
import { stopBoss } from "@aihot/backend/jobs/queue";
import { upsertMaterial } from "@aihot/backend/content/materials";
import { adaptIntervals, collectSource, collectXShard, scheduleDueSources } from "@aihot/backend/sources/collect";
import { refreshSourceIcons } from "@aihot/backend/sources/icons";
import { planXShards, shardQuery, shardQueries, selfThreadHandle, fetchXSearch } from "@aihot/backend/sources/x";

const T = tag();
const HANDLES = [`sa${T}`, `sb${T}`, `sc${T}`];
const IDS = HANDLES.map((h) => `test-xs-${h}`);
const BASE = BigInt(Date.now()) * 1000n;
const WATERMARK = BASE + 100n;
// Newer than the watermark: three posts by the first account, one by the second, none by the third.
const POSTS: Array<{ id: bigint; handle: string; replyTo?: string }> = [
  { id: BASE + 104n, handle: HANDLES[0]! },
  { id: BASE + 103n, handle: HANDLES[1]! },
  { id: BASE + 102n, handle: HANDLES[0]! },
  { id: BASE + 101n, handle: HANDLES[0]! },
];
const tweet = (p: { id: bigint; handle: string; replyTo?: string }) => ({
  id_str: String(p.id), tweet_created_at: new Date().toISOString(), full_text: `Post ${p.id} ${T}`, lang: "en",
  ...(p.replyTo ? { in_reply_to_status_id_str: p.replyTo } : {}),
  user: { name: p.handle, screen_name: p.handle },
});

let failNext = false;
let failPage2 = 0;
const queries: string[] = [];
const socialdata = await stub((_hit, req) => {
  const q = new URL(req.url, "http://stub").searchParams.get("query") ?? "";
  queries.push(q);
  if (failNext) {
    failNext = false;
    return new Reply(500, { error: "down" });
  }
  const handles = new Set([...q.matchAll(/from:(\w+)/g)].map((m) => m[1]!.toLowerCase()));
  const since = BigInt(/since_id:(\d+)/.exec(q)?.[1] ?? "0");
  // Two posts a page; `cursor` is the page number.
  const page = Number(new URL(req.url, "http://stub").searchParams.get("cursor") ?? 0);
  if (page === 1 && failPage2 > 0) {
    failPage2 -= 1;
    return new Reply(500, { error: "slow" });
  }
  // Match X's search behavior since 2026-12-05: filter:self_threads suppresses top-level posts even if
  // -filter:replies is also present in an OR clause, so self-threads must run as their own query.
  const selfThreadsOnly = q.includes("filter:self_threads");
  const ids = POSTS.filter((p) => handles.has(p.handle.toLowerCase()) && p.id > since && (selfThreadsOnly ? !!p.replyTo : !p.replyTo));
  return { tweets: ids.slice(page * 2, page * 2 + 2).map(tweet), next_cursor: (page + 1) * 2 < ids.length ? String(page + 1) : null };
});
process.env.SOCIALDATA_BASE_URL = socialdata.url;
process.env.SOCIALDATA_API_KEY = "test-key";
config.allowPrivateNetworkFetch = true;

const cursorOf = async (id: string) => (await sql<{ cursor: { lastTweetId: string } }[]>`SELECT cursor FROM sources WHERE id = ${id}`)[0]!.cursor;

before(async () => {
  await sql`UPDATE budgets SET per_minute = 1000, per_hour = 10000, per_day = 100000 WHERE service = 'socialdata'`;
  for (const [i, id] of IDS.entries()) {
    await sql`INSERT INTO sources (id, name, kind, config, tier, participation_mode, cursor, next_fetch_at)
              VALUES (${id}, ${HANDLES[i]!}, 'x_search', ${sql.json({ query: `from:${HANDLES[i]!} -filter:replies`, searchType: "Latest" })}, 'T1', 'editorial',
                      ${sql.json({ initializedAt: new Date().toISOString(), lastTweetId: String(WATERMARK) })}, '2100-01-01')`;
  }
});
after(async () => {
  await socialdata.close();
  await stopBoss();
  await closeDb();
});

test("shards keep to the query length and account limits, per participation mode", () => {
  const long = Array.from({ length: 60 }, (_, i) => ({
    id: `s${String(i).padStart(2, "0")}`, kind: "x_search" as const, participation_mode: (i % 2 ? "hot_signal" : "editorial") as "hot_signal" | "editorial",
    config: { query: `from:handle_${String(i).padStart(8, "0")} -filter:replies`, ...(i % 3 === 0 ? { publisherRole: "organization" } : {}) }, cursor: { lastTweetId: "1" },
  }));
  const own = { id: "s99", kind: "x_search" as const, participation_mode: "editorial" as const, config: { query: "from:elonmusk -filter:replies (Grok OR xAI)" }, cursor: { lastTweetId: "1" } };
  const fresh = { id: "s98", kind: "x_search" as const, participation_mode: "editorial" as const, config: { query: "from:newaccount -filter:replies" }, cursor: null };
  const shards = planXShards([...long, own, fresh]);
  assert.deepEqual(shards.flatMap((s) => s.sourceIds).sort(), long.map((s) => s.id).sort(), "a query of its own and a first fetch stay out");
  for (const s of shards) {
    const handles = s.sourceIds.map((id) => /handle_\d+/.exec(long.find((l) => l.id === id)!.config.query)![0]);
    const ownHandles = s.sourceIds.map((id) => selfThreadHandle(long.find((l) => l.id === id)!)).filter((h): h is string => h !== null);
    assert.ok(shardQueries(handles, ownHandles).every((q) => q.length <= 470), "room is left for the since_id watermark under 512 characters");
    assert.ok(s.sourceIds.length <= 24);
    assert.ok(s.sourceIds.every((id) => long.find((l) => l.id === id)!.participation_mode === s.mode), "modes are not mixed");
  }
  assert.deepEqual(planXShards([...long].reverse()).map((s) => s.key), shards.map((s) => s.key), "the same sources give the same shards");
});

test("daily adaptation keeps X shards hourly without resetting collection progress", async () => {
  const before = await sql`SELECT id, cursor, next_fetch_at FROM sources WHERE id IN ${sql(IDS)} ORDER BY id`;
  await adaptIntervals();
  const intervals = await sql<{ interval_minutes: number }[]>`SELECT interval_minutes FROM sources WHERE id IN ${sql(IDS)} ORDER BY id`;
  assert.deepEqual(intervals.map(r => r.interval_minutes), [60, 60, 60]);
  const after = await sql`SELECT id, cursor, next_fetch_at FROM sources WHERE id IN ${sql(IDS)} ORDER BY id`;
  assert.deepEqual([...after], [...before]);
});

test("one search reads a shard; each account gets its own posts, run and watermark", async () => {
  const before = queries.length;
  const res = await collectXShard(`editorial:test-${T}`, IDS);
  assert.equal(res.status, "ok");
  const asked = queries.slice(before);
  assert.equal(asked.length, 2, "one search for three accounts (two pages of posts)");
  for (const q of asked) assert.match(q, new RegExp(`^\\(from:${HANDLES[0]} OR from:${HANDLES[1]} OR from:${HANDLES[2]}\\) -filter:replies since_id:${WATERMARK}$`));
  const stored = await sql<{ source_id: string; n: number }[]>`SELECT source_id, count(*)::int AS n FROM articles WHERE source_id IN ${sql(IDS)} GROUP BY 1`;
  assert.deepEqual(Object.fromEntries(stored.map((r) => [r.source_id, r.n])), { [IDS[0]!]: 3, [IDS[1]!]: 1 });
  assert.deepEqual(await Promise.all(IDS.map(async (id) => (await cursorOf(id)).lastTweetId)), [String(BASE + 104n), String(BASE + 103n), String(WATERMARK)],
    "each account's watermark moves to its own newest post; a quiet account's stays");
  const runs = await sql<{ source_id: string; status: string; found_count: number; detail: { shard: string; accounts: number } }[]>`
    SELECT DISTINCT ON (source_id) source_id, status, found_count, detail FROM fetch_runs WHERE source_id IN ${sql(IDS)} ORDER BY source_id, id DESC`;
  assert.deepEqual(runs.map((r) => [r.status, r.found_count, r.detail.accounts]), [["ok", 3, 3], ["ok", 1, 3], ["ok", 0, 3]]);
  const [next] = await sql<{ minutes: number; interval: number }[]>`SELECT round(extract(epoch FROM next_fetch_at - now()) / 60)::int AS minutes, interval_minutes AS interval FROM sources WHERE id = ${IDS[2]!}`;
  assert.deepEqual([next!.minutes, next!.interval], [60, 60], "editorial shards are read hourly");
});

test("a page failing after the first keeps what was read and goes on from there next run", async () => {
  // Another watermark (still below every post): paid responses are reused only for the same search.
  await sql`UPDATE sources SET cursor = (cursor - 'lastOkAt') || ${sql.json({ lastTweetId: String(WATERMARK - 1n) })} WHERE id IN ${sql(IDS)}`;
  await sql`DELETE FROM articles WHERE source_id IN ${sql(IDS)}`;
  failPage2 = 2; // the page, and the same run's second try at it from the stretch kept
  const first = await collectXShard(`editorial:test-${T}`, IDS);
  assert.equal(first.status, "ok", "the accounts are not failed for a later page");
  assert.equal(first.found, 2, "the first page is kept");
  assert.equal((await cursorOf(IDS[0]!)).lastTweetId, String(BASE + 104n), "the watermark moves to the account's newest post read");
  const cursor = (await sql<{ cursor: { lastTweetId: string; xBacklog?: unknown[] } }[]>`SELECT cursor FROM sources WHERE id = ${IDS[2]!}`)[0]!.cursor;
  assert.equal(cursor.lastTweetId, String(WATERMARK - 1n), "a quiet account keeps its own");
  assert.equal(cursor.xBacklog, undefined, "the stretch is not copied onto every account");
  const holders = await sql<{ id: string; cursor: { xBacklog?: unknown[] } }[]>`
    SELECT id, cursor FROM sources WHERE id IN ${sql(IDS)} AND cursor ? 'xBacklog'`;
  assert.deepEqual(holders.map((h) => h.id), [IDS[0]], "one account of the shard keeps the rest to read");
  assert.equal(holders[0]!.cursor.xBacklog?.length, 1);
  const partial = await sql`SELECT status FROM receipts WHERE subject = ${`x-shard:editorial:test-${T}`}
    AND request->>'query' LIKE ${`%since_id:${WATERMARK - 1n}`} ORDER BY id`;
  assert.deepEqual(partial.map((r) => r.status), ["completed", "failed"], "only received pages complete; a failed page remains retryable");
  const second = await collectXShard(`editorial:test-${T}`, IDS);
  assert.equal(second.found, 2, "the next run reads the rest");
  const stored = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM articles WHERE source_id IN ${sql(IDS)}`;
  assert.equal(stored[0]!.n, 4, "no post between the old watermark and the newest is lost");
});

test("posts of an account regrouped elsewhere since a stretch was left over still reach it", async () => {
  await sql`DELETE FROM articles WHERE source_id IN ${sql(IDS)}`;
  const stretch = { query: `${shardQuery([HANDLES[0]!, HANDLES[1]!])} since_id:${WATERMARK - 2n}`, next: "0", at: new Date().toISOString() };
  await sql`UPDATE sources SET cursor = (cursor - 'lastOkAt') || ${sql.json({ lastTweetId: String(BASE + 104n), xBacklog: [stretch] })} WHERE id = ${IDS[0]!}`;
  await sql`UPDATE sources SET cursor = (cursor - 'lastOkAt' - 'xBacklog') || ${sql.json({ lastTweetId: String(BASE + 104n) })} WHERE id = ${IDS[1]!}`;
  assert.equal((await collectXShard(`editorial:regrouped-${T}`, [IDS[0]!])).status, "ok");
  const [moved] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM articles WHERE source_id = ${IDS[1]!}`;
  assert.equal(moved!.n, 1, "the post goes to its account, which holds no copy of the stretch");
  await sql`UPDATE sources SET cursor = (cursor - 'xBacklog') || ${sql.json({ lastTweetId: String(WATERMARK) })} WHERE id IN ${sql(IDS)}`;
  await sql`DELETE FROM articles WHERE source_id IN ${sql(IDS)}`;
});

test("a quiet account's old newest post does not drag the shard's search back: its last check does", async () => {
  const checked = Date.now() - 45 * 60_000;
  await sql`UPDATE sources SET cursor = cursor || ${sql.json({ lastTweetId: String(WATERMARK - 3n), lastOkAt: new Date(checked).toISOString() })} WHERE id IN ${sql(IDS)}`;
  await sql`UPDATE sources SET cursor = cursor || ${sql.json({ lastTweetId: "1000" })} WHERE id = ${IDS[2]!}`;
  const before = queries.length;
  await collectXShard(`editorial:test-${T}`, IDS);
  const since = BigInt(/since_id:(\d+)/.exec(queries[before]!)![1]!);
  const expected = (BigInt(checked - 10 * 60_000 - 1288834974657) << 22n);
  assert.equal(since, expected > WATERMARK - 3n ? expected : WATERMARK - 3n, "bounded by the last checks, not by the quiet account's post");
});

test("a post in the ten minutes before a check leaves the next search those ten minutes back", async () => {
  // A real post id from two minutes ago, by the first account only.
  const recent = { id: BigInt(Date.now() - 2 * 60_000 - 1288834974657) << 22n, handle: HANDLES[0]! };
  POSTS.unshift(recent);
  const pair = [IDS[0]!, IDS[2]!];
  const key = `editorial:late-${T}`;
  try {
    await sql`UPDATE sources SET cursor = (cursor - 'lastOkAt' - 'xBacklog') || ${sql.json({ lastTweetId: String(WATERMARK - 40n) })} WHERE id IN ${sql(pair)}`;
    assert.equal((await collectXShard(key, pair)).status, "ok");
    assert.equal((await cursorOf(IDS[0]!)).lastTweetId, String(recent.id), "the poster moves to its own newest post");
    const quiet = (await cursorOf(IDS[2]!)) as { lastTweetId: string; lastOkAt: string };
    assert.equal(quiet.lastTweetId, String(WATERMARK - 40n), "the quiet account keeps its watermark");
    const before = queries.length;
    await collectXShard(key, pair);
    const since = BigInt(/since_id:(\d+)/.exec(queries[before]!)![1]!);
    assert.equal(since, BigInt(Date.parse(quiet.lastOkAt) - 10 * 60_000 - 1288834974657) << 22n, "posts reaching the search late are still read");
  } finally {
    POSTS.splice(POSTS.indexOf(recent), 1);
  }
});

test("a failed search fails every account of the shard and moves no watermark", async () => {
  await sql`UPDATE sources SET cursor = (cursor - 'lastOkAt') || ${sql.json({ lastTweetId: String(WATERMARK - 2n) })} WHERE id IN ${sql(IDS)}`;
  const watermark = String(WATERMARK - 2n);
  failNext = true;
  const res = await collectXShard(`editorial:test-${T}`, IDS);
  assert.equal(res.status, "failed");
  for (const id of IDS) assert.equal((await cursorOf(id)).lastTweetId, watermark);
  const failed = await sql<{ n: number }[]>`
    SELECT count(*)::int AS n FROM (SELECT DISTINCT ON (source_id) status FROM fetch_runs WHERE source_id IN ${sql(IDS)} ORDER BY source_id, id DESC) r WHERE status = 'failed'`;
  assert.equal(failed[0]!.n, 3);
});

test("due accounts are scheduled by shard, not one by one", async () => {
  await sql`UPDATE sources SET next_fetch_at = now() - interval '1 minute' WHERE id = ${IDS[1]!}`;
  await scheduleDueSources();
  const jobs = await sql<{ name: string; data: { sourceId?: string; sourceIds?: string[] } }[]>`
    SELECT name, data FROM pgboss.job WHERE created_on > now() - interval '1 minute' AND (data->>'sourceId' IN ${sql(IDS)} OR data->'sourceIds' ?| ${IDS})`;
  assert.equal(jobs.filter((j) => j.name === "sources.fetch").length, 0, "no account of a shard is fetched on its own");
  const shard = jobs.find((j) => j.name === "sources.fetch-x");
  assert.ok(shard, "the shard with the due account is enqueued");
  assert.ok(IDS.every((id) => jobs.some((j) => j.data.sourceIds?.includes(id))), "all its accounts are read together");
});


test("verified publishers read top-level posts and self-thread continuations in separate queries", async () => {
  const threadReply = { id: BASE + 105n, handle: HANDLES[0]!, replyTo: String(BASE + 104n) };
  POSTS.unshift(threadReply);
  try {
    await sql`UPDATE sources SET config = config || '{"publisherRole":"organization"}'::jsonb,
      cursor = (cursor - 'lastOkAt') || ${sql.json({ lastTweetId: String(WATERMARK - 8n) })} WHERE id = ${IDS[0]!}`;
    const before = queries.length;
    const shardRes = await collectXShard(`editorial:self-threads-${T}`, IDS);
    const shardAsked = queries.slice(before);
    assert.equal(shardRes.found, POSTS.length, "both top-level posts and self-thread replies arrive");
    assert.ok(shardAsked.some((q) => q.startsWith(`(from:${HANDLES[0]} OR from:${HANDLES[1]} OR from:${HANDLES[2]}) -filter:replies since_id:`)), "top-level query stays free of filter:self_threads");
    assert.ok(shardAsked.some((q) => q.startsWith(`(from:${HANDLES[0]}) filter:self_threads since_id:`)), "only the verified publisher gets thread continuations");
    assert.ok(shardAsked.every((q) => !(q.includes("-filter:replies") && q.includes("filter:self_threads"))), "never combine -filter:replies and filter:self_threads in one query");
    const [source] = await sql`SELECT * FROM sources WHERE id = ${IDS[0]!}`;
    const singleBefore = queries.length;
    const singleRes = await fetchXSearch(source as Parameters<typeof fetchXSearch>[0], String(WATERMARK - 8n));
    const singleAsked = queries.slice(singleBefore);
    assert.equal(singleRes.candidates.length, 4, "single fetch gets 3 top-level posts plus 1 self-thread reply");
    assert.ok(singleAsked.some((q) => q.startsWith(`from:${HANDLES[0]} -filter:replies`)));
    assert.ok(singleAsked.some((q) => q.startsWith(`from:${HANDLES[0]} filter:self_threads`)));
    assert.ok(singleAsked.every((q) => !(q.includes("-filter:replies") && q.includes("filter:self_threads"))));
    assert.equal(selfThreadHandle({ config: { query: "from:official -filter:replies", publisherRole: "person" } }), "official");
    assert.equal(selfThreadHandle({ config: { query: "from:official -filter:replies (AI OR news)", publisherRole: "organization" } }), null, "custom query semantics stay explicit");
    assert.equal(selfThreadHandle({ config: { query: "from:media -filter:replies" } }), null);
  } finally {
    POSTS.splice(POSTS.indexOf(threadReply), 1);
  }
});

// Storage may fail after a paid page arrived and another member was stored. The shard must close
// every run, preserve all watermarks and replay the saved response instead of leaving phantom runs.
test("a shard storage failure closes all runs without advancing its coverage", async () => {
  const watermark = String(WATERMARK - 20n);
  await sql`UPDATE sources SET cursor = (cursor - 'lastOkAt' - 'xBacklog') || ${sql.json({ lastTweetId: watermark })} WHERE id IN ${sql(IDS)}`;
  await sql`DELETE FROM articles WHERE source_id IN ${sql(IDS)}`;
  await sql.unsafe(`CREATE FUNCTION fail_shard_storage() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
    IF NEW.source_id = '${IDS[1]}' THEN RAISE EXCEPTION 'injected storage failure'; END IF;
    RETURN NEW; END $$`);
  await sql`CREATE TRIGGER fail_shard_storage BEFORE INSERT ON articles FOR EACH ROW EXECUTE FUNCTION fail_shard_storage()`;
  let result;
  try { result = await collectXShard(`editorial:storage-${T}`, IDS); }
  finally { await sql`DROP TRIGGER fail_shard_storage ON articles`; await sql`DROP FUNCTION fail_shard_storage()`; }
  assert.equal(result.status, "failed");
  for (const id of IDS) assert.equal((await cursorOf(id)).lastTweetId, watermark);
  const runs = await sql`SELECT DISTINCT ON(source_id) status FROM fetch_runs WHERE source_id IN ${sql(IDS)} ORDER BY source_id,id DESC`;
  assert.ok(runs.every(r => r.status === "failed"), "no completed or permanently running member of the failed shard");
  const hits = socialdata.hits();
  assert.equal((await collectXShard(`editorial:storage-${T}`, IDS)).status, "ok");
  assert.equal(socialdata.hits(), hits, "retry reuses the received pages");
  assert.equal((await sql`SELECT id FROM articles WHERE source_id IN ${sql(IDS)}`).length, POSTS.length);
});

test("paid search receipts and coverage commit together for single sources and shards", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  for (const [i, kind] of ["single", "shard"].entries()) {
    const watermark = String(WATERMARK - 30n - BigInt(i));
    const key = `editorial:commit-${T}`;
    const subject = kind === "single" ? `source:${IDS[0]}` : `x-shard:${key}`;
    const ids = kind === "single" ? [IDS[0]!] : IDS;
    const collect = () => kind === "single" ? collectSource(IDS[0]!, { force: true }) : collectXShard(key, IDS);
    await sql`UPDATE sources SET cursor = (cursor - 'lastOkAt' - 'xBacklog') || ${sql.json({ lastTweetId: watermark })} WHERE id IN ${sql(ids)}`;
    await sql.unsafe(`CREATE FUNCTION fail_coverage_commit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      IF NEW.status = 'ok' THEN RAISE EXCEPTION 'injected coverage failure'; END IF;
      RETURN NEW; END $$`);
    await sql`CREATE TRIGGER fail_coverage_commit BEFORE UPDATE ON fetch_runs FOR EACH ROW EXECUTE FUNCTION fail_coverage_commit()`;
    try { assert.equal((await collect()).status, "failed"); }
    finally { await sql`DROP TRIGGER fail_coverage_commit ON fetch_runs`; await sql`DROP FUNCTION fail_coverage_commit()`; }
    const pending = await sql`SELECT status, completed_at FROM receipts WHERE subject = ${subject} AND request->>'query' LIKE ${`%since_id:${watermark}`}`;
    assert.equal(pending.length, 3, "two top-level pages plus one self-thread page");
    assert.ok(pending.every((r) => r.status === "received" && r.completed_at === null));
    for (const id of ids) assert.equal((await cursorOf(id)).lastTweetId, watermark, `${kind} rolls back its coverage`);
    const hits = socialdata.hits();
    assert.equal((await collect()).status, "ok");
    assert.equal(socialdata.hits(), hits, `${kind} reuses the saved pages after a database failure`);
    const completed = await sql`SELECT status, completed_at FROM receipts WHERE subject = ${subject} AND request->>'query' LIKE ${`%since_id:${watermark}`}`;
    assert.ok(completed.every((r) => r.status === "completed" && r.completed_at !== null));
  }
});

// Names show the account in many ways ("X：某人（@handle）" ends in a full-width bracket), so an account
// found by its name's last "(@handle)" never took its posts' avatar.
test("an account takes the avatar on its own latest post, whatever its name shows", async () => {
  const handle = `sd${T}`;
  const id = `test-xs-${handle}`;
  await sql`INSERT INTO sources (id, name, kind, config, next_fetch_at)
            VALUES (${id}, ${`X：某人（@${handle}）`}, 'x_search', ${sql.json({ query: `from:${handle} -filter:replies` })}, '2100-01-01')`;
  const post = (n: bigint, author: string, avatarUrl: string, minutesAgo: number) => upsertMaterial({
    sourceId: id, url: `https://x.com/${author}/status/${BASE + n}`, title: `Post ${n}`, via: "fetch", discoveredAt: new Date(Date.now() - minutesAgo * 60_000),
    xPost: { tweetId: String(BASE + n), authorName: author, handle: author, avatarUrl, text: `Post ${n} ${T}` },
  });
  await post(901n, handle.toUpperCase(), "https://pbs.twimg.com/profile_images/1/own.jpg", 2);
  await post(902n, `other${T}`, "https://pbs.twimg.com/profile_images/2/someone-else.jpg", 1);
  await refreshSourceIcons();
  const [source] = await sql<{ icon_url: string | null }[]>`SELECT icon_url FROM sources WHERE id = ${id}`;
  assert.equal(source!.icon_url, "https://pbs.twimg.com/profile_images/1/own.jpg", "its own post's avatar, not a later post by someone else");
});

test("when /twitter/search returns 500, editorial shards fall back to /twitter/user/{id}/tweets with user caching, minute-cap resume, and automatic search recovery", async () => {
  const fbHandles = [`f1${T}`, `f2${T}`, `f3${T}`];
  const fbIds = fbHandles.map((h) => `test-fb-${h}`);
  const fbUids = Object.fromEntries(fbHandles.map((h, i) => [h.toLowerCase(), String(900001 + i)]));
  const uidToHandle = Object.fromEntries(Object.entries(fbUids).map(([h, u]) => [u, h]));
  const hotId = `test-fb-hot-${T}`;
  const hotHandle = `fh${T}`;
  const xSnowflake = (ms: number) => (BigInt(Math.max(0, ms - 1288834974657)) << 22n);
  const fbWatermark = xSnowflake(Date.now() - 4 * 3600_000);
  const recentPost = xSnowflake(Date.now() - 30 * 60_000);
  let searchDown = true;
  let profileHits = 0;
  let timelineHits: string[] = [];
  let searchHits = 0;

  const fbStub = await stub((_hit, req) => {
    const url = new URL(req.url, "http://stub");
    if (url.pathname === "/twitter/search") {
      searchHits += 1;
      if (searchDown) return new Reply(500, { status: "error", message: "Failed to fetch data from Twitter" });
      return { tweets: [], next_cursor: null };
    }
    const profileMatch = /^\/twitter\/user\/([^/]+)$/.exec(url.pathname);
    if (profileMatch) {
      profileHits += 1;
      const h = decodeURIComponent(profileMatch[1]!).toLowerCase();
      const uid = fbUids[h];
      return uid ? { id_str: uid, screen_name: h } : new Reply(404, { status: "error" });
    }
    const tlMatch = /^\/twitter\/user\/(\d+)\/tweets$/.exec(url.pathname);
    if (tlMatch) {
      const uid = tlMatch[1]!;
      const h = uidToHandle[uid]!;
      timelineHits.push(h);
      const baseTweet = (id: bigint, extra: Record<string, unknown> = {}) => ({
        id_str: String(id), tweet_created_at: new Date().toISOString(), full_text: `TL ${h} ${id} ${T}`, lang: "en",
        user: { id_str: uid, name: h, screen_name: h }, ...extra,
      });
      if (h === fbHandles[0]!.toLowerCase()) {
        return {
          tweets: [
            baseTweet(fbWatermark - 50n), // pinned old tweet (must be ignored)
            baseTweet(recentPost + 10n), // new original post
            baseTweet(recentPost + 11n, { in_reply_to_status_id_str: String(recentPost + 10n), in_reply_to_screen_name: h }), // self-thread (kept for organization)
            baseTweet(recentPost + 12n, { in_reply_to_status_id_str: "1", in_reply_to_screen_name: "someone_else" }), // reply to other (dropped)
            baseTweet(recentPost + 13n, { retweeted_status: baseTweet(recentPost + 1n) }), // retweet (dropped)
          ],
          next_cursor: null,
        };
      }
      if (h === fbHandles[1]!.toLowerCase()) {
        return {
          tweets: [
            baseTweet(recentPost + 20n), // new original post
            baseTweet(recentPost + 21n, { in_reply_to_status_id_str: String(recentPost + 20n), in_reply_to_screen_name: h }), // non-verified self-reply (dropped)
          ],
          next_cursor: null,
        };
      }
      return { tweets: [baseTweet(recentPost + 30n)], next_cursor: null };
    }
    return new Reply(404, { error: "unexpected" });
  });

  const prevBase = process.env.SOCIALDATA_BASE_URL;
  process.env.SOCIALDATA_BASE_URL = fbStub.url;
  try {
    for (const [i, id] of fbIds.entries()) {
      await sql`INSERT INTO sources (id, name, kind, config, tier, participation_mode, cursor, next_fetch_at)
                VALUES (${id}, ${fbHandles[i]!}, 'x_search',
                  ${sql.json({ query: `from:${fbHandles[i]!} -filter:replies`, searchType: "Latest", ...(i === 0 ? { publisherRole: "organization" } : {}) })},
                  'T1_5', 'editorial',
                  ${sql.json({ initializedAt: new Date().toISOString(), lastTweetId: String(fbWatermark), lastOkAt: new Date(Date.now() - (3 - i) * 3600_000).toISOString() })},
                  '2100-01-01')`;
    }
    await sql`INSERT INTO sources (id, name, kind, config, tier, participation_mode, cursor, next_fetch_at)
              VALUES (${hotId}, ${hotHandle}, 'x_search', ${sql.json({ query: `from:${hotHandle} -filter:replies`, searchType: "Latest" })},
                'T2', 'hot_signal', ${sql.json({ initializedAt: new Date().toISOString(), lastTweetId: String(fbWatermark) })}, '2100-01-01')`;

    // 1. hot_signal shard must NOT burn per-account user timeline calls during /twitter/search 500.
    const hotRes = await collectXShard(`hot_signal:fb-${T}`, [hotId]);
    assert.equal(hotRes.status, "failed");
    assert.equal(profileHits, 0);
    assert.equal(timelineHits.length, 0);

    // 2. Cap socialdata per_minute tightly so editorial shard completes first 2 accounts and throttles 3rd:
    //    1 failed search + 2*(profile+timeline) = 5 attempts; set per_minute = current + 5.
    const [recentSd] = await sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM receipt_attempts WHERE service = 'socialdata' AND origin = 'live' AND started_at > now() - interval '1 minute'`;
    await sql`UPDATE budgets SET per_minute = ${(recentSd?.n ?? 0) + 5} WHERE service = 'socialdata'`;

    const first = await collectXShard(`editorial:fb-${T}`, fbIds);
    assert.equal(first.status, "ok");
    assert.equal(first.found, 3, "account 0 keeps original + self-thread (2), account 1 keeps original (1)");
    assert.equal(profileHits, 2);
    assert.deepEqual(timelineHits, [fbHandles[0]!.toLowerCase(), fbHandles[1]!.toLowerCase()]);

    const c0 = (await sql<{ cursor: { lastTweetId: string; xUser?: { id: string; handle: string }; lastFallbackAt?: string } }[]>`SELECT cursor FROM sources WHERE id = ${fbIds[0]!}`)[0]!.cursor;
    assert.equal(c0.lastTweetId, String(recentPost + 11n));
    assert.deepEqual(c0.xUser, { id: fbUids[fbHandles[0]!.toLowerCase()], handle: fbHandles[0]! });
    assert.ok(c0.lastFallbackAt);
    const [next0] = await sql<{ mins: number }[]>`SELECT round(extract(epoch FROM next_fetch_at - now()) / 60)::int AS mins FROM sources WHERE id = ${fbIds[0]!}`;
    assert.ok(next0!.mins >= 175 && next0!.mins <= 185, `expected ~180m fallback cooldown, got ${next0!.mins}`);

    const [s2] = await sql<{ fail_count: number; cursor: { lastTweetId: string } }[]>`SELECT fail_count, cursor FROM sources WHERE id = ${fbIds[2]!}`;
    assert.equal(s2!.fail_count, 0, "minute-throttled leftover account is not marked degraded");
    assert.equal(s2!.cursor.lastTweetId, String(fbWatermark));

    // 3. Follow-up pass after minute budget frees: fresh accounts 0 & 1 are skipped (0 calls), only account 2 runs!
    await sql`UPDATE budgets SET per_minute = 1000 WHERE service = 'socialdata'`;
    timelineHits = [];
    const second = await collectXShard(`editorial:fb-${T}`, fbIds);
    assert.equal(second.status, "ok");
    assert.equal(second.found, 1);
    assert.equal(profileHits, 3, "only the 3rd account looked up its profile");
    assert.deepEqual(timelineHits, [fbHandles[2]!.toLowerCase()], "fresh accounts 0 & 1 were not re-fetched");

    // 4. Once /twitter/search heals, shard automatically switches back to cheap sharded search and clears lastFallbackAt.
    searchDown = false;
    timelineHits = [];
    const beforeSearch = searchHits;
    const recovered = await collectXShard(`editorial:fb-${T}`, fbIds);
    assert.equal(recovered.status, "ok");
    assert.ok(searchHits > beforeSearch);
    assert.equal(timelineHits.length, 0, "no timeline calls once search recovers");
    const c0After = (await sql<{ cursor: { lastFallbackAt?: string; xUser?: { id: string } } }[]>`SELECT cursor FROM sources WHERE id = ${fbIds[0]!}`)[0]!.cursor;
    assert.equal(c0After.lastFallbackAt, undefined);
    assert.equal(c0After.xUser?.id, fbUids[fbHandles[0]!.toLowerCase()], "cached xUser id stays persisted");
  } finally {
    process.env.SOCIALDATA_BASE_URL = prevBase;
    await sql`UPDATE budgets SET per_minute = 1000 WHERE service = 'socialdata'`;
    await fbStub.close();
  }
});
