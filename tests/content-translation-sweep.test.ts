// Scheduling and recovery use local evidence only; model/collector valves stay closed.
import { stub, tag } from './setup.ts';
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { config } from '@aihot/backend/config';
import { sql, closeDb } from '@aihot/backend/db';
import { upsertMaterial } from '@aihot/backend/content/materials';
import { publishArticle } from '@aihot/backend/publication/publish';
import { currentContent, exportContentBatch, saveTranslation, priorityContentEntries } from '@aihot/backend/publication/content-language';
import { paidRequest, completeReceipt } from '@aihot/backend/providers/receipts';
import { contentSource, type TranslationEntry } from '@aihot/backend/publication/content-source';
import { runContentTranslationSweep, runContentTranslationLanes, translateContentPending, translateContentEntry, contentTranslationPrompt, UNUSABLE_EDITION_LIMIT } from '@aihot/backend/editorial/content-translate';

// This file owns its test process; close its model valve even when CI leaves the global default
// enabled for other files' local model stubs. No environment/production config is changed.
config.modelCallsEnabled = false;

const entry = (id: string, title = '当前公开标题') => contentSource('item', id, { title });
function queue(rows: TranslationEntry[], completed: TranslationEntry[] = [], priority: TranslationEntry[] = []) {
  const hashes = new Map(completed.map(e => [`${e.kind}:${e.id}`, e.sourceHash]));
  const calls: string[] = [], cursors: string[] = [], sizes: number[] = [];
  return { hashes, calls, cursors, sizes, deps: {
    priority: async () => priority,
    scan: async (cursor: string, size: number) => {
      sizes.push(size);
      const page = rows.filter(e => `${e.kind}:${e.id}` > cursor).slice(0, size);
      return { scanned: page.length, nextCursor: page.at(-1) ? `${page.at(-1)!.kind}:${page.at(-1)!.id}` : null,
        entries: page.filter(e => hashes.get(`${e.kind}:${e.id}`) !== e.sourceHash) };
    },
    translate: async (e: TranslationEntry) => { calls.push(e.id); hashes.set(`${e.kind}:${e.id}`, e.sourceHash); },
    checkpoint: async (cursor: string) => { cursors.push(cursor); },
  } };
}

test('completed pages do not consume the translation limit; stopping mid-page never skips later pending entries', async () => {
  const rows = Array.from({ length: 2502 }, (_, i) => entry(String(i).padStart(5, '0')));
  const q = queue(rows, rows.slice(0, 2500));
  const first = await runContentTranslationSweep('', 1, q.deps);
  assert.equal(first.translated, 1); assert.equal(first.scanned, 2502);
  assert.deepEqual(q.sizes, [1000, 1000, 1000]); assert.deepEqual(q.calls, ['02500']);
  assert.equal(first.cursor, 'item:02500');
  const second = await runContentTranslationSweep(first.cursor, 1, q.deps);
  assert.equal(second.translated, 1); assert.deepEqual(q.calls, ['02500', '02501']);
});

test('the five-minute tick translates only the priority lane: no scan, no cursor move, the whole limit for headlines', async () => {
  const rows = [entry('a'), entry('b'), entry('c')];
  const q = queue(rows, [], [rows[2]!, rows[1]!, rows[0]!]);
  const result = await runContentTranslationSweep('item:a', 2, q.deps, false);
  assert.deepEqual(q.calls, ['c', 'b']); assert.equal(result.translated, 2); assert.equal(result.scanned, 0);
  assert.equal(result.cursor, 'item:a'); assert.deepEqual(q.sizes, []); assert.deepEqual(q.cursors, []);
  const daily = await runContentTranslationSweep('item:a', 2, { ...q.deps, priority: async () => [] });
  assert.deepEqual(q.calls, ['c', 'b', 'a'], 'the daily pass finds what no headline lane listed');
  assert.equal(daily.translated, 1);
});

test('a source edited before the saved cursor is found in the same tick, even when later rows are complete', async () => {
  const old = [entry('a'), entry('b'), entry('z')];
  const changed = entry('a', '修改后的公开标题');
  const q = queue([changed, ...old.slice(1)], old);
  const result = await runContentTranslationSweep('item:b', 5, q.deps);
  assert.deepEqual(q.calls, ['a']); assert.equal(result.cursor, ''); assert.equal(result.translated, 1);
  assert.equal(q.hashes.get('item:a'), changed.sourceHash);
});

test('priority headlines count toward the same limit, deduplicate the sweep and reserve historical progress', async () => {
  const rows = [entry('a'), entry('b'), entry('z')];
  const q = queue(rows, [], [rows[2]!]);
  const result = await runContentTranslationSweep('', 2, q.deps);
  assert.deepEqual(q.calls, ['z', 'a']); assert.equal(result.cursor, 'item:a'); assert.equal(result.translated, 2);
  const retry = await runContentTranslationSweep(result.cursor, 2, { ...q.deps, priority: async () => [] });
  assert.equal(retry.translated, 1); assert.deepEqual(q.calls, ['z', 'a', 'b']);
});

test('a failed edition leaves the cursor unchanged while earlier stored editions are skipped on retry', async () => {
  const rows = [entry('a'), entry('b'), entry('c')], q = queue(rows);
  let fail = true;
  const deps = { ...q.deps, translate: async (e: TranslationEntry) => {
    if (e.id === 'b' && fail) { fail = false; throw new Error('provider/save failed'); }
    await q.deps.translate(e);
  } };
  await assert.rejects(runContentTranslationSweep('', 3, deps), /provider\/save failed/);
  assert.deepEqual(q.cursors, []); assert.deepEqual(q.calls, ['a']);
  const recovered = await runContentTranslationSweep('', 3, deps);
  assert.equal(recovered.translated, 2); assert.deepEqual(q.calls, ['a', 'b', 'c']);
});

test('recovery reuses the real receipt after a local provider answer, with every attempt budgeted', async () => {
  const T = tag(), provider = await stub(() => ({ translations: { title: 'Current public headline' } }));
  const e = entry(`receipt-${T}`), q = queue([e]);
  let failSave = true; const used: number[] = [];
  try {
    const deps = { ...q.deps, translate: async (source: TranslationEntry) => {
      const result = await paidRequest({ service: 'deepseek', model: 'local-test', purpose: 'translate_content',
        subject: `${source.kind}:${source.id}@${source.sourceHash}#0`, identity: { kind: source.kind, id: source.id, sourceHash: source.sourceHash, promptVersion: 'content-en-v1', segments: source.segments } },
        async () => ({ response: await (await fetch(provider.url, { method: 'POST', body: JSON.stringify(source.segments) })).json(), usage: { total_tokens: 1 } }));
      used.push(result.receiptId);
      if (failSave) { failSave = false; throw new Error('lost business commit'); }
      await q.deps.translate(source); await completeReceipt(sql, result.receiptId);
    } };
    await assert.rejects(runContentTranslationSweep('', 1, deps), /lost business commit/);
    assert.deepEqual(q.cursors, []);
    await runContentTranslationSweep('', 1, deps);
    assert.equal(provider.hits(), 1); assert.equal(used.length, 2); assert.equal(used[0], used[1]);
    const [attempts] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM receipt_attempts WHERE receipt_id=${used[0]!}`;
    assert.equal(attempts!.n, 1);
    const [receipt] = await sql`SELECT status FROM receipts WHERE id=${used[0]!}`;
    assert.equal(receipt!.status, 'completed');
  } finally { await provider.close(); }
});

test('the real public priority projection finds new and edited headlines but excludes completed and unreleased editions', async () => {
  const T = tag(), source = `test-continuous-${T}`, ids: string[] = [];
  await sql`INSERT INTO sources(id,name,kind,tier,participation_mode,site_fulltext,next_fetch_at) VALUES(${source},'Continuous fixture','rss','T1','editorial',false,'2100-01-01')`;
  for (let index = 0; index < 3; index++) {
    const material = await upsertMaterial({ sourceId: source, url: `https://example.com/continuous-${T}-${index}`, title: `Original ${index}`, language: 'en', bodyText: 'Summary only.', bodyStatus: 'none', via: 'fetch', discoveredAt: new Date(Date.now() + index * 1000) });
    ids.push(material.articleId);
    await sql`INSERT INTO analyses(article_id,input_revision,origin,relevance,category,editorial_language,title_zh,summary_zh,reason_zh,score,selected)
      VALUES(${material.articleId},1,'rule','pass','ai-products','zh',${`新公开标题${index}`},'中文摘要',null,65,false)`;
    await publishArticle(material.articleId, { releasedAt: new Date(Date.now() - 60_000) });
  }
  const complete = await currentContent('item', ids[0]!); assert.ok(complete);
  await saveTranslation({ ...complete, translations: Object.fromEntries(complete.segments.map(s => [s.key, 'Previously translated text'])) }, 'offline-agent', 'test-fixture', [], true);
  await sql`UPDATE publications SET selected=true,visible_after=now()+interval '1 hour' WHERE article_id=${ids[2]!}`;
  const first = await priorityContentEntries();
  assert.ok(first.some(e => e.id === ids[1])); assert.ok(!first.some(e => e.id === ids[0] || e.id === ids[2]));
  await sql`UPDATE publications SET title='编辑修订后的公开标题' WHERE article_id=${ids[0]!}`;
  const edited = (await priorityContentEntries()).find(e => e.id === ids[0]); assert.ok(edited);
  assert.notEqual(edited.sourceHash, complete.sourceHash);
  await sql`UPDATE publications SET visibility='withdrawn' WHERE article_id=${ids[1]!}`;
  assert.ok(!(await priorityContentEntries()).some(e => e.id === ids[1]));
});

test('a selected item released days after the time it sorts by is still translated first', async () => {
  const T = tag(), source = `test-late-${T}`;
  await sql`INSERT INTO sources(id,name,kind,tier,participation_mode,site_fulltext,next_fetch_at) VALUES(${source},'Late fixture','rss','T1','editorial',false,'2100-01-01')`;
  const material = await upsertMaterial({ sourceId: source, url: `https://example.com/late-${T}`, title: 'A blog post released late', language: 'en', bodyText: 'Summary only.', bodyStatus: 'none', via: 'fetch' });
  const id = material.articleId;
  await sql`INSERT INTO analyses(article_id,input_revision,origin,relevance,category,editorial_language,title_zh,summary_zh,reason_zh,score,selected)
    VALUES(${id},1,'rule','pass','ai-products','en','A blog post released late','An English summary',null,65,true)`;
  await publishArticle(id, { releasedAt: new Date(Date.now() - 60_000) });
  const days = (n: number) => new Date(Date.now() - n * 86_400_000);
  await sql`UPDATE publications SET selected=true,seat=true,visible_after=now()-interval '1 minute',editorial_language='en',sort_at=${days(3)},timeline_at=${days(3)} WHERE article_id=${id}`;
  // A full first page of newer reports pushes it off the pool's first page.
  for (let index = 0; index < 41; index++) {
    const newer = `late-newer-${T}-${index}`;
    await sql`INSERT INTO articles(id,source_id,identity_key,url,title,timeline_at,discovered_at) VALUES(${newer},${source},${newer},${`https://example.com/${newer}`},'更新的报道',now(),now())`;
    await sql`INSERT INTO publications(article_id,source_id,title,summary,url,timeline_at,discovered_at,sort_at,selected,eligible,visible_after,channel,category,editorial_language)
      VALUES(${newer},${source},'更新的报道','摘要',${`https://example.com/${newer}`},now(),now(),now(),false,true,now()-interval '1 minute','news','ai-products','zh')`;
  }
  assert.ok((await priorityContentEntries('zh')).some(e => e.kind === 'item' && e.id === id));
  const entry = await currentContent('item', id, 'zh'); assert.ok(entry);
  await saveTranslation({ ...entry, translations: Object.fromEntries(entry.segments.map(s => [s.key, '已翻译'])) }, 'offline-agent', 'test-fixture', [], true);
  assert.ok(!(await priorityContentEntries('zh')).some(e => e.kind === 'item' && e.id === id), 'a current edition is not translated again');
  await sql`DELETE FROM publications WHERE source_id=${source}`;
  await sql`DELETE FROM articles WHERE source_id=${source}`;
});

test('provider editions complete receipts atomically; stale sources, dry runs and rollbacks leave answers received', async () => {
  const T = tag(), sourceId = `test-receipt-save-${T}`;
  const provider = await stub(() => ({ translations: { title: 'The public headline', summary: 'The public summary' } }));
  try {
    await sql`INSERT INTO sources(id,name,kind,tier,participation_mode,site_fulltext,next_fetch_at) VALUES(${sourceId},'Receipt fixture','rss','T1','editorial',false,'2100-01-01')`;
    const material = await upsertMaterial({ sourceId, url: `https://example.com/receipt-save-${T}`, title: 'Original headline', language: 'en', bodyText: 'Summary only.', bodyStatus: 'none', via: 'fetch' });
    const id = material.articleId;
    await sql`INSERT INTO analyses(article_id,input_revision,origin,relevance,category,editorial_language,title_zh,summary_zh,score,selected)
      VALUES(${id},1,'rule','pass','ai-products','zh','公开标题','公开摘要',65,false)`;
    await publishArticle(id, { releasedAt: new Date(Date.now() - 60_000) });
    const source = await currentContent('item', id); assert.ok(source);
    const answer = await paidRequest({ service: 'deepseek', model: 'local-test', purpose: 'translate_content',
      subject: `item:${id}@${source.sourceHash}#0`, identity: { id, sourceHash: source.sourceHash, segments: source.segments } },
      async () => ({ response: await (await fetch(provider.url, { method: 'POST', body: JSON.stringify(source.segments) })).json(), usage: { total_tokens: 1 } }));
    const edition = { ...source, translations: (answer.response as { translations: Record<string, string> }).translations };
    const status = async () => (await sql`SELECT status FROM receipts WHERE id=${answer.receiptId}`)[0]!.status;
    const count = async () => (await sql`SELECT 1 FROM content_translations WHERE kind='item' AND content_id=${id}`).length;
    assert.equal(await status(), 'received');
    await saveTranslation(edition, 'provider', 'local-test', [answer.receiptId], false);
    assert.equal(await status(), 'received'); assert.equal(await count(), 0);

    await sql`UPDATE publications SET title='修改后的公开标题' WHERE article_id=${id}`;
    await assert.rejects(saveTranslation(edition, 'provider', 'local-test', [answer.receiptId], true), /stale source/);
    assert.equal(await status(), 'received'); assert.equal(await count(), 0);
    await sql`UPDATE publications SET title='公开标题' WHERE article_id=${id}`;

    await assert.rejects(sql.begin(async tx => {
      await saveTranslation(edition, 'provider', 'local-test', [answer.receiptId], true, tx);
      const [inside] = await tx`SELECT status FROM receipts WHERE id=${answer.receiptId}`;
      assert.equal(inside!.status, 'completed');
      throw new Error('rollback business transaction');
    }), /rollback business transaction/);
    assert.equal(await status(), 'received'); assert.equal(await count(), 0);

    await saveTranslation(edition, 'provider', 'local-test', [answer.receiptId], true);
    assert.equal(await status(), 'completed'); assert.equal(await count(), 1);
    const [saved] = await sql`SELECT provenance,receipt_ids FROM content_translations WHERE kind='item' AND content_id=${id}`;
    assert.equal(saved!.provenance, 'provider'); assert.deepEqual(saved!.receipt_ids, [answer.receiptId]);
    assert.equal(provider.hits(), 1);
    const [beforeOffline] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM receipts`;
    await assert.rejects(saveTranslation(edition, 'offline-agent', 'gpt-6-luna', [answer.receiptId], true), /offline imports/);
    await saveTranslation(edition, 'offline-agent', 'gpt-6-luna', [], true);
    const [afterOffline] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM receipts`;
    assert.equal(afterOffline!.n, beforeOffline!.n);
    const [offline] = await sql`SELECT provenance,receipt_ids FROM content_translations WHERE kind='item' AND content_id=${id}`;
    assert.equal(offline!.provenance, 'offline-agent'); assert.deepEqual(offline!.receipt_ids, []);
  } finally { await provider.close(); }
});

test('the opt-in defaults to closed', async () => {
  const previous = process.env.CONTENT_TRANSLATION_ENABLED;
  delete process.env.CONTENT_TRANSLATION_ENABLED;
  try { assert.deepEqual(await translateContentPending(), { disabled: true, translated: 0 }); }
  finally { if (previous !== undefined) process.env.CONTENT_TRANSLATION_ENABLED = previous; }
});

test('the deployed entry point remains disabled with the model valve closed', async () => {
  const previous = process.env.CONTENT_TRANSLATION_ENABLED;
  process.env.CONTENT_TRANSLATION_ENABLED = 'true';
  try { assert.deepEqual(await translateContentPending(), { disabled: true, translated: 0 }); }
  finally { if (previous === undefined) delete process.env.CONTENT_TRANSLATION_ENABLED; else process.env.CONTENT_TRANSLATION_ENABLED = previous; }
});
after(closeDb);


test('failed language sweeps keep their cursor and receipts while the other lane proceeds and rotation persists', async () => {
  const cursor = { en: '', zh: 'body:old' }, calls: string[] = [], rotations: string[] = [];
  let next: 'en' | 'zh' = 'zh';
  const deps = {
    rotate: async (language: 'en' | 'zh') => { next = language; rotations.push(language); },
    run: async (language: 'en' | 'zh', allowance: number) => runContentTranslationSweep(cursor[language], allowance, {
      priority: async () => [],
      scan: async () => ({ entries: [contentSource('item', `${language}-pending`, { title: 'Pending headline', editorialLanguage: language === 'en' ? 'zh' : 'en' }, language)], scanned: 1, nextCursor: null }),
      translate: async () => { calls.push(language); if (language === 'zh') throw new Error('body translation lost protected links/code/media'); },
      checkpoint: async value => { cursor[language] = value; },
    }),
  };
  const first = await runContentTranslationLanes(next, 5, deps);
  assert.match(first.errors!.zh!, /body translation lost/); assert.equal(first.translated, 1);
  assert.deepEqual(calls, ['zh', 'en']); assert.equal(cursor.zh, 'body:old'); assert.equal(next, 'en');
  await runContentTranslationLanes(next, 5, deps);
  assert.deepEqual(calls.slice(2), ['en', 'zh']); assert.deepEqual(rotations, ['en', 'zh']);
  const unknown = await runContentTranslationLanes('zh', 5, { ...deps, run: async (language, allowance) => {
    if (language === 'zh') throw new Error('receipt outcome unknown'); return deps.run(language, allowance);
  } });
  assert.equal(unknown.translated, 1); assert.match(unknown.errors!.zh!, /receipt outcome unknown/); assert.equal(cursor.zh, 'body:old');
  assert.equal(config.modelCallsEnabled, false);
});


test('a failed partially completed lane reserves its allowance without exceeding the combined budget', async () => {
  const allowances: number[] = [];
  const result = await runContentTranslationLanes('zh',5,{rotate:async()=>{},run:async(language,allowance)=>{
    allowances.push(allowance);
    if(language === 'zh') throw new Error('failure after partial progress');
    return {translated:allowance,scanned:allowance};
  }});
  assert.deepEqual(allowances,[3,2]); assert.equal(result.translated,2);
  const starts: string[] = []; let next: 'en'|'zh' = 'zh';
  const deps = {rotate:async(language:'en'|'zh')=>{next=language;},run:async(language:'en'|'zh')=>{
    starts.push(language); if(language === 'zh') throw new Error('still failed'); return {translated:1,scanned:1};
  }};
  await runContentTranslationLanes(next,1,deps); await runContentTranslationLanes(next,1,deps);
  assert.deepEqual(starts,['zh','en'],'a one-entry tick rotates rather than overspending or starving');
});

test('an edition the model keeps answering unusably stops costing calls and leaves the allowance to others', async () => {
  const T = tag(), e = { ...entry(`unusable-${T}`), targetLanguage: 'zh' as const, sourceLanguage: 'en' };
  const subject = `${contentTranslationPrompt(e).subject}#0`;
  await sql`INSERT INTO receipts(logical_key,service,model,purpose,subject,status,error,attempts)
    VALUES (${`unusable-${T}`},'deepseek','local-test','translate_content',${subject},'failed','unusable edition: translation prose must use zh',${UNUSABLE_EDITION_LIMIT - 1})`;
  // Below the limit the model is asked again (its valve is closed in this file, so the call fails).
  await assert.rejects(translateContentEntry(e));
  await sql`UPDATE receipts SET attempts=${UNUSABLE_EDITION_LIMIT} WHERE logical_key=${`unusable-${T}`}`;
  assert.equal(await translateContentEntry(e), false, 'no model call at the limit');
  const rows = [entry('a'), entry('b'), entry('c')], q = queue(rows);
  const skip = { ...q.deps, translate: async (x: TranslationEntry) => (x.id === 'a' ? false : q.deps.translate(x)) };
  const result = await runContentTranslationSweep('', 2, skip);
  assert.equal(result.translated, 2); assert.deepEqual(q.calls, ['b', 'c']);
});

test('a historical sweep stops cleanly when its time budget is reached and checkpoints its cursor', async () => {
  const rows = [entry('a'), entry('b'), entry('c')];
  const q = queue(rows);
  let calls = 0;
  const slow = {
    ...q.deps,
    translate: async (e: TranslationEntry) => {
      calls++;
      await new Promise((resolve) => setTimeout(resolve, 25));
      await q.deps.translate(e);
    },
  };
  const first = await runContentTranslationSweep('', 3, slow, true, 15);
  assert.equal(first.translated, 1);
  assert.equal(first.cursor, 'item:a');
  assert.deepEqual(q.cursors, ['item:a']);
  assert.equal(calls, 1);
  const second = await runContentTranslationSweep(first.cursor, 3, q.deps, true, 60_000);
  assert.equal(second.translated, 2);
  assert.deepEqual(q.calls, ['a', 'b', 'c']);
});

test('batched exportContentBatch matches currentContent across item and body editions', async () => {
  const T = tag(), source = `test-batch-${T}`;
  await sql`INSERT INTO sources(id,name,kind,tier,participation_mode,site_fulltext,next_fetch_at) VALUES(${source},'Batch fixture','rss','T1','editorial',true,'2100-01-01')`;
  const mat = await upsertMaterial({
    sourceId: source, url: `https://example.com/batch-${T}`, title: 'Batch Original', language: 'en',
    bodyText: 'First English paragraph for batched translation scan.', bodyHtml: '<p>First English paragraph for batched translation scan.</p>',
    bodyStatus: 'ok', via: 'fetch',
  });
  await sql`INSERT INTO analyses(article_id,input_revision,origin,relevance,category,editorial_language,title_zh,summary_zh,score,selected)
    VALUES(${mat.articleId},1,'rule','pass','ai-products','en','Batch English Headline','Batch English summary.',75,true)`;
  await publishArticle(mat.articleId, { releasedAt: new Date(Date.now() - 60_000) });
  const expectedItem = await currentContent('item', mat.articleId, 'zh');
  const expectedBody = await currentContent('body', mat.articleId, 'zh');
  assert.ok(expectedItem && expectedBody);
  const bodyBatch = await exportContentBatch(`body:${mat.articleId.slice(0, -1)}`, 50, 'zh');
  const itemBatch = await exportContentBatch(`item:${mat.articleId.slice(0, -1)}`, 50, 'zh');
  assert.deepEqual(bodyBatch.entries.find((e) => e.kind === 'body' && e.id === mat.articleId)?.sourceHash, expectedBody.sourceHash);
  assert.deepEqual(itemBatch.entries.find((e) => e.kind === 'item' && e.id === mat.articleId)?.sourceHash, expectedItem.sourceHash);
  await saveTranslation({ ...expectedItem, translations: Object.fromEntries(expectedItem.segments.map((s) => [s.key, '批量中文标题'])) }, 'offline-agent', 'test-fixture', [], true);
  const afterSave = await exportContentBatch(`item:${mat.articleId.slice(0, -1)}`, 50, 'zh');
  assert.equal(afterSave.entries.some((e) => e.kind === 'item' && e.id === mat.articleId), false);
  assert.ok(afterSave.alreadyComplete >= 1);
  await sql`DELETE FROM publications WHERE source_id=${source}`;
  await sql`DELETE FROM articles WHERE source_id=${source}`;
});
