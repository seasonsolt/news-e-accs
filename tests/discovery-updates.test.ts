// Discovery failure modes, specified before the implementation:
// - news activity invents lastmod dates for static pages, while corrections keep an old report date;
// - existing stories, translations, report corrections, withdrawals and merges are never notified;
// - unreleased selections or non-editorial sources leak into search discovery;
// - more than 10,000 changes at one timestamp are skipped or permanently starve later URLs;
// - dry runs, HTTP failures or module read failures acknowledge URLs that were never submitted;
// - the sitemap's display limits are mistaken for a removal from the full discovery inventory;
// - a thin story (too few sources, or no digest), noindex everywhere since 2026-11-19, still spends engines' fetches and Baidu's few daily pushes.
import './setup.ts';
import assert from 'node:assert/strict';
import { after, afterEach, test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { sql, closeDb } from '@aihot/backend/db';
import { config } from '@aihot/backend/config';
import { installModules, type SitemapEntry } from '@aihot/backend/modules';
import { loadDiscoveryEntries, packSitemap } from '@aihot/backend/publication/sitemap';
import { currentContent, saveTranslation } from '@aihot/backend/publication/content-language';
import { siteUrl } from '@aihot/backend/publication/links';
import { loadStoryDetail } from '@aihot/backend/publication/stories';
import { submitIndexNow } from '@aihot/backend/operations/indexnow';
import { FEATURES } from '@aihot/industry/features';

const originalFetch = globalThis.fetch;
const originalEnabled = config.indexNowSubmitEnabled;
const originalKey = config.indexNowKey;
after(closeDb);
afterEach(async () => {
  globalThis.fetch = originalFetch;
  config.indexNowSubmitEnabled = originalEnabled;
  config.indexNowKey = originalKey;
  installModules([]);
  await sql`DELETE FROM settings WHERE key = 'indexnow.watermark'`;
});

function capture(status = 200) {
  const batches: string[][] = [];
  config.indexNowSubmitEnabled = true;
  config.indexNowKey = '0123456789abcdef0123456789abcdef';
  globalThis.fetch = async (url, init) => {
    assert.equal(String(url), 'https://api.indexnow.org/indexnow');
    batches.push(JSON.parse(String(init?.body)).urlList);
    return new Response('', { status });
  };
  return batches;
}

async function material(id: string, options: { source?: string; future?: boolean } = {}) {
  const source = options.source ?? 'discovery-editorial';
  await sql`INSERT INTO sources (id,name,kind,tier,participation_mode) VALUES (${source},${source},'rss','T1',${source === 'discovery-signal' ? 'hot_signal' : 'editorial'}) ON CONFLICT DO NOTHING`;
  await sql`INSERT INTO articles (id,source_id,identity_key,url,title,published_at,timeline_at,discovered_at,updated_at)
    VALUES (${id},${source},${id},${`https://example.org/${id}`},'公开报道','2026-10-01','2026-10-01','2026-10-01','2026-10-01')`;
  await sql`INSERT INTO publications (article_id,source_id,title,summary,url,timeline_at,discovered_at,sort_at,selected,eligible,indexable,visible_after,updated_at,channel,category)
    VALUES (${id},${source},'公开报道','公开摘要',${`https://example.org/${id}`},'2026-10-01','2026-10-01','2026-10-01',true,true,true,
      ${options.future ? '2100-01-01' : '2026-10-01'},'2026-10-01','news','ai-models')`;
}

test('discovery dates follow page content and publication scope', async () => {
  await material('dates-visible');
  await material('dates-companion', { source: 'discovery-editorial-b' });
  await material('dates-third', { source: 'discovery-editorial-c' });
  await material('dates-fourth', { source: 'discovery-editorial-d' });
  await material('dates-future', { future: true });
  await material('dates-signal', { source: 'discovery-signal' });
  await sql`INSERT INTO reports (kind,key,window_start,window_end,content,generated_at,updated_at)
    VALUES ('daily','2026-10-01','2026-09-30','2026-10-01','{}','2026-10-01T00:00:00Z','2026-10-04T00:00:00Z'),
           ('weekly','2026-W40','2026-09-28','2026-10-04','{}','2026-10-04T00:00:00Z','2026-10-06T00:00:00Z')`;
  await sql`UPDATE publications SET visible_after='2026-10-02T03:00:00Z',seo_indexed_at='2026-10-03T00:00:00Z' WHERE article_id='dates-visible'`;
  await sql`INSERT INTO translations (article_id,revision,body_text,created_at) VALUES ('dates-visible',1,'译文','2026-10-08')`;
  const publicId = randomUUID();
  const [story] = await sql<{ id: number }[]>`INSERT INTO stories (public_id,title,created_at,updated_at,digest,digest_updated_at)
    VALUES (${publicId},'事件','2026-10-02','2026-10-08','摘要','2026-10-05T06:00:00Z') RETURNING id`;
  const [fact] = await sql<{ id: number }[]>`INSERT INTO facts (public_id,story_id,title) VALUES (${randomUUID()},${story!.id},'事实') RETURNING id`;
  // A thin story is noindex (STORY_INDEX_MIN_SOURCES): this one has a digest and four sources.
  for (const id of ['dates-visible', 'dates-companion', 'dates-third', 'dates-fourth']) await sql`INSERT INTO fact_articles (fact_id,article_id,role) VALUES (${fact!.id},${id},'primary')`;
  const entries = await loadDiscoveryEntries(new Date('2026-10-09'));
  // New pages are dated so search engines can find them; a translation or bookkeeping update is not a date.
  assert.equal(entries.find(e => e.loc === '/items/dates-visible')?.lastmod?.toISOString(), '2026-10-03T00:00:00.000Z');
  assert.equal(entries.find(e => e.loc === `/story/${publicId}`)?.lastmod?.toISOString(), '2026-10-05T06:00:00.000Z');
  for (const loc of ['/', '/all', '/hot', '/agent', '/changelog']) {
    assert.equal(entries.find(e => e.loc === loc)?.lastmod, undefined, `${loc} must not borrow the news clock`);
  }
  assert.equal(entries.find(e => e.loc === '/weekly/2026-W40')?.lastmod?.toISOString(), '2026-10-06T00:00:00.000Z');
  // Dated dailies carry googlebot noindex: omitted from the XML sitemap (limits), included in full discovery notifications.
  assert.ok(entries.some(e => e.loc === '/daily/2026-10-01'), 'dated dailies stay in full discovery for non-Google engines');
  const sitemapEntries = await loadDiscoveryEntries(new Date('2026-10-09'), { stories: 500, urls: 100 });
  assert.ok(!sitemapEntries.some(e => /^\/daily\/\d/.test(e.loc)), 'dated dailies stay out of the XML sitemap');
  assert.ok(entries.some(e => e.loc === '/daily') && entries.some(e => e.loc === '/daily/archive'));
  assert.ok(entries.some(e => e.loc === '/items/dates-visible'));
  assert.ok(!entries.some(e => e.loc === '/items/dates-future'));
  assert.ok(!entries.some(e => e.loc === '/items/dates-signal'));
});

test('the Chinese edition is discovered only where the web always offers it as an alternate', async () => {
  const locs = new Set((await loadDiscoveryEntries(new Date('2026-10-09'))).map(e => e.loc));
  for (const loc of ['/zh', '/zh/all', '/zh/hot', '/zh/topics', '/zh/about', '/zh/daily', '/zh/daily/archive', ...(FEATURES.eaccConcepts ? ['/zh/what-is-eacc'] : [])]) assert.ok(locs.has(loc), loc);
  assert.ok(!locs.has('/zh/'), '/zh/ is not a valid mirror path');
  for (const loc of ['/terms', '/privacy']) assert.ok(!locs.has(loc) && locs.has(`/zh${loc}`), `${loc} is written in Chinese only, so its Chinese page is the one discovered`);
  assert.ok(![...locs].some(loc => loc.startsWith('/zh/items/')), 'item editions are not emitted');
  assert.ok(locs.has('/zh/weekly/2026-W40') && locs.has('/zh/daily/2026-10-01'), 'native Chinese reports have ready Chinese editions');
  assert.ok(![...locs].some(loc => loc.startsWith('/zh/story/')), 'stories with unverified provenance wait for a verified Chinese edition');
});

test('reports and indexable stories emit /zh/ entries only when their Chinese edition is ready and preserve pairs under limits.urls', async () => {
  const at = new Date('2026-10-09');
  const enDailyKey = '2026-10-08';
  const enWeeklyKey = '2026-W41';
  const enMonthlyKey = '2026-10';
  const zhMonthlyKey = '2026-09';
  const reportContent = (headline: string) => ({
    title: headline,
    lead: { title: headline, leadParagraph: `${headline} paragraph.` },
    sections: [{ label: 'Models', items: [] }],
    flashes: [],
    highlights: [],
    metrics: {},
  });
  await sql`INSERT INTO reports (kind, key, editorial_language, window_start, window_end, content, generated_at, updated_at)
    VALUES ('daily', ${enDailyKey}, 'en', '2026-10-07', '2026-10-08', ${sql.json(reportContent('English Daily'))}, '2026-10-08T00:00:00Z', '2026-10-08T00:00:00Z'),
           ('weekly', ${enWeeklyKey}, 'en', '2026-10-05', '2026-10-11', ${sql.json(reportContent('English Weekly'))}, '2026-10-08T00:00:00Z', '2026-10-08T00:00:00Z'),
           ('monthly', ${enMonthlyKey}, 'en', '2026-10-01', '2026-10-31', ${sql.json(reportContent('English Monthly'))}, '2026-10-08T00:00:00Z', '2026-10-08T00:00:00Z'),
           ('monthly', ${zhMonthlyKey}, 'zh', '2026-09-01', '2026-09-30', ${sql.json(reportContent('九月月报'))}, '2026-09-30T00:00:00Z', '2026-09-30T00:00:00Z')`;

  const makeAnalyzedArticle = async (id: string, source: string, language: 'en' | 'zh') => {
    await sql`INSERT INTO sources (id, name, kind, tier, participation_mode) VALUES (${source}, ${source}, 'rss', 'T1', 'editorial') ON CONFLICT DO NOTHING`;
    await sql`INSERT INTO articles (id, source_id, identity_key, url, title, language, published_at, timeline_at, discovered_at, updated_at)
      VALUES (${id}, ${source}, ${id}, ${`https://example.org/${id}`}, ${language === 'en' ? 'English article' : '中文文章'}, ${language}, '2026-10-08', '2026-10-08', '2026-10-08', '2026-10-08')`;
    const [an] = await sql<{ id: number }[]>`INSERT INTO analyses (article_id, input_revision, origin, editorial_language, relevance, category, title, title_zh, summary, summary_zh, score, selected)
      VALUES (${id}, 1, 'rule', ${language}, 'pass', 'ai-models', ${language === 'en' ? 'English headline' : null}, ${language === 'zh' ? '中文标题' : null}, ${language === 'en' ? 'English summary' : null}, ${language === 'zh' ? '中文摘要' : null}, 90, true) RETURNING id`;
    await sql`INSERT INTO publications (article_id, analysis_id, source_id, editorial_language, title, summary, url, timeline_at, discovered_at, sort_at, selected, eligible, indexable, visible_after, updated_at, channel, category)
      VALUES (${id}, ${an!.id}, ${source}, ${language}, ${language === 'en' ? 'English headline' : '中文标题'}, ${language === 'en' ? 'English summary' : '中文摘要'}, ${`https://example.org/${id}`}, '2026-10-08', '2026-10-08', '2026-10-08', true, true, true, '2026-10-08', '2026-10-08', 'news', 'ai-models')`;
  };
  const makeStory = async (prefix: string, language: 'en' | 'zh') => {
    const publicId = randomUUID();
    const [st] = await sql<{ id: number }[]>`INSERT INTO stories (public_id, editorial_language, title, digest, latest_at, created_at, updated_at, digest_updated_at)
      VALUES (${publicId}, ${language}, ${language === 'en' ? 'Fresh English Story' : '原生中文事件'}, ${language === 'en' ? 'English digest.' : '中文综述。'}, '2026-10-08T12:00:00Z', '2026-10-08T12:00:00Z', '2026-10-08T12:00:00Z', '2026-10-08T12:00:00Z') RETURNING id`;
    const [fact] = await sql<{ id: number }[]>`INSERT INTO facts (public_id, story_id, editorial_language, title) VALUES (${randomUUID()}, ${st!.id}, ${language}, ${language === 'en' ? 'English fact' : '中文事实'}) RETURNING id`;
    for (const suffix of ['a', 'b', 'c', 'd']) {
      const id = `${prefix}-${suffix}`;
      await makeAnalyzedArticle(id, `discovery-editorial-${suffix}`, language);
      await sql`INSERT INTO fact_articles (fact_id, article_id, role) VALUES (${fact!.id}, ${id}, 'primary')`;
    }
    return publicId;
  };
  const enStoryId = await makeStory('zh-ready-en', 'en');
  const zhStoryId = await makeStory('zh-ready-native', 'zh');

  // Before translating the English reports & story: native Chinese is emitted, untranslated English is NOT.
  const beforeFull = new Set((await loadDiscoveryEntries(at)).map(e => e.loc));
  const beforeSitemap = new Set((await loadDiscoveryEntries(at, { stories: 500, urls: 500 })).map(e => e.loc));
  for (const locs of [beforeFull, beforeSitemap]) {
    assert.ok(locs.has(`/monthly/${zhMonthlyKey}`) && locs.has(`/zh/monthly/${zhMonthlyKey}`));
    assert.ok(locs.has(`/story/${zhStoryId}`) && locs.has(`/zh/story/${zhStoryId}`));
    assert.ok(locs.has(`/weekly/${enWeeklyKey}`) && !locs.has(`/zh/weekly/${enWeeklyKey}`));
    assert.ok(locs.has(`/monthly/${enMonthlyKey}`) && !locs.has(`/zh/monthly/${enMonthlyKey}`));
    assert.ok(locs.has(`/story/${enStoryId}`) && !locs.has(`/zh/story/${enStoryId}`));
  }
  assert.ok(beforeFull.has(`/daily/${enDailyKey}`) && !beforeFull.has(`/zh/daily/${enDailyKey}`));
  assert.ok(!beforeSitemap.has(`/daily/${enDailyKey}`) && !beforeSitemap.has(`/zh/daily/${enDailyKey}`));

  // Save valid Chinese translations for the English reports and English story.
  for (const [kind, key] of [['daily', enDailyKey], ['weekly', enWeeklyKey], ['monthly', enMonthlyKey]] as const) {
    const entry = await currentContent('report', `${kind}:${key}`, 'zh');
    assert.ok(entry);
    await saveTranslation({ ...entry, translations: Object.fromEntries(entry.segments.map(s => [s.key, `中文 ${s.key}`])) }, 'offline-agent', 'test-model', [], true);
  }
  const storyEntry = await currentContent('story', enStoryId, 'zh');
  assert.ok(storyEntry);
  await saveTranslation({ ...storyEntry, translations: Object.fromEntries(storyEntry.segments.map(s => [s.key, `中文 ${s.key}`])) }, 'offline-agent', 'test-model', [], true);

  const afterFull = await loadDiscoveryEntries(at);
  const afterSitemap = await loadDiscoveryEntries(at, { stories: 500, urls: 500 });
  const afterFullLocs = new Set(afterFull.map(e => e.loc));
  const afterSitemapLocs = new Set(afterSitemap.map(e => e.loc));
  for (const locs of [afterFullLocs, afterSitemapLocs]) {
    assert.ok(locs.has(`/zh/weekly/${enWeeklyKey}`));
    assert.ok(locs.has(`/zh/monthly/${enMonthlyKey}`));
    assert.ok(locs.has(`/zh/story/${enStoryId}`));
  }
  assert.ok(afterFullLocs.has(`/zh/daily/${enDailyKey}`), 'translated daily appears in full notifications');
  assert.ok(!afterSitemapLocs.has(`/zh/daily/${enDailyKey}`), 'dated daily stays out of XML sitemap');

  // packSitemap outputs reciprocal hreflang on both editions and keeps news:news only on English.
  const xml = packSitemap(afterSitemap)['/sitemap.xml']!;
  const urlBlock = (loc: string) => xml.split('<url>').find(part => part.includes(`<loc>${siteUrl(loc)}</loc>`)) ?? '';
  for (const loc of [`/story/${enStoryId}`, `/zh/story/${enStoryId}`, `/weekly/${enWeeklyKey}`, `/zh/weekly/${enWeeklyKey}`, '/daily', '/zh/daily']) {
    const enPath = loc.replace(/^\/zh(?=\/|$)/, '') || '/';
    const block = urlBlock(loc);
    assert.match(block, new RegExp(`hreflang="en" href="[^"]*${enPath}"`), loc);
    assert.match(block, new RegExp(`hreflang="zh-CN" href="[^"]*/zh${enPath === '/' ? '' : enPath}"`), loc);
    assert.match(block, new RegExp(`hreflang="x-default" href="[^"]*${enPath}"`), loc);
  }
  assert.match(urlBlock(`/story/${enStoryId}`), /<news:news>/);
  assert.doesNotMatch(urlBlock(`/zh/story/${enStoryId}`), /<news:news>/);
  assert.doesNotMatch(urlBlock(`/zh/story/${zhStoryId}`), /<news:news>/);

  // limits.urls slicing never leaves half of a paired entry.
  const pairIndex = afterSitemap.findIndex((e, i) => !e.loc.startsWith('/zh') && afterSitemap[i + 1]?.loc === `/zh${e.loc}`);
  assert.ok(pairIndex >= 0);
  const sliced = await loadDiscoveryEntries(at, { stories: 500, urls: pairIndex + 1 });
  assert.ok(!sliced.some(e => e.loc === afterSitemap[pairIndex]!.loc), 'an English half-pair at the limit boundary is dropped rather than orphaned');

  // Stale translation after editing the English report or story drops /zh/ immediately.
  await sql`UPDATE reports SET content = jsonb_set(content, '{lead,title}', '"Edited English Weekly"') WHERE kind = 'weekly' AND key = ${enWeeklyKey}`;
  await sql`UPDATE stories SET title = 'Edited English Story' WHERE public_id = ${enStoryId}`;
  const staleLocs = new Set((await loadDiscoveryEntries(at, { stories: 500, urls: 500 })).map(e => e.loc));
  assert.ok(!staleLocs.has(`/zh/weekly/${enWeeklyKey}`), 'stale report translation is not emitted');
  assert.ok(!staleLocs.has(`/zh/story/${enStoryId}`), 'stale story translation is not emitted');
});

test('a story with a digest needs four sources for the sitemap and two for other engines; thinner stories stay noindex everywhere', async () => {
  await material('story-one-a');
  await material('story-one-b');
  await material('story-one-c');
  await material('story-one-d');
  for (const [id, source] of [['story-wide-a', 'discovery-editorial'], ['story-wide-b', 'discovery-editorial-b'], ['story-wide-c', 'discovery-editorial-c'], ['story-wide-d', 'discovery-editorial-d'],
    ['story-bare-a', 'discovery-editorial'], ['story-bare-b', 'discovery-editorial-b'], ['story-bare-c', 'discovery-editorial-c'], ['story-bare-d', 'discovery-editorial-d'],
    ['story-listed-a', 'discovery-editorial'], ['story-listed-b', 'discovery-editorial-b'], ['story-listed-c', 'discovery-editorial-c'], ['story-listed-d', 'discovery-editorial-d']]) await material(id!, { source });
  const add = async (ids: string[], digest: string | null, mentions: string[] = []) => {
    const publicId = randomUUID();
    const [story] = await sql<{ id: number }[]>`INSERT INTO stories (public_id,title,latest_at,digest,digest_updated_at,created_at,updated_at)
      VALUES (${publicId},'事件','2026-10-08T00:00:00Z',${digest},${digest ? '2026-10-07T00:00:00Z' : null},'2026-10-01','2026-10-05') RETURNING id`;
    const [fact] = await sql<{ id: number }[]>`INSERT INTO facts (public_id,story_id,title) VALUES (${randomUUID()},${story!.id},'事实') RETURNING id`;
    for (const id of ids) await sql`INSERT INTO fact_articles (fact_id,article_id,role) VALUES (${fact!.id},${id},'primary')`;
    for (const id of mentions) await sql`INSERT INTO fact_articles (fact_id,article_id,role) VALUES (${fact!.id},${id},'mention')`;
    return publicId;
  };
  const oneSource = await add(['story-one-a', 'story-one-b', 'story-one-c', 'story-one-d'], '综述');
  const noDigest = await add(['story-bare-a', 'story-bare-b', 'story-bare-c', 'story-bare-d'], null);
  const standing = await add(['story-wide-a', 'story-wide-b', 'story-wide-c', 'story-wide-d'], '综述');
  const listedOnly = await add(['story-listed-a', 'story-listed-b', 'story-listed-c'], '综述', ['story-listed-d']);
  const at = new Date('2026-10-09');
  const full = await loadDiscoveryEntries(at);
  const sitemap = await loadDiscoveryEntries(at, { stories: 500, urls: 100 });
  for (const listed of [full, sitemap]) {
    assert.ok(!listed.some(e => e.loc === `/story/${oneSource}`), 'four reports from one outlet: its page is noindex everywhere');
    assert.ok(!listed.some(e => e.loc === `/story/${noDigest}`), 'no digest: the page only lists reports');
    assert.ok(listed.some(e => e.loc === `/story/${standing}`));
  }
  assert.ok(!sitemap.some(e => e.loc === `/story/${listedOnly}`), 'a fourth outlet that only lists the event in a roundup does not meet Google\'s 4-source sitemap bar');
  assert.ok(full.some(e => e.loc === `/story/${listedOnly}`), 'three primary sources with a digest stay in notifications for other engines');
  // The event page's robots tags read the same rule.
  const flags = async (publicId: string) => {
    const [row] = await sql<{ id: number }[]>`SELECT id FROM stories WHERE public_id = ${publicId}`;
    const d = (await loadStoryDetail(Number(row!.id), at))!;
    return { indexable: d.indexable, googleNoindex: d.googleNoindex };
  };
  assert.deepEqual(
    [await flags(oneSource), await flags(noDigest), await flags(listedOnly), await flags(standing)],
    [{ indexable: false, googleNoindex: false }, { indexable: false, googleNoindex: false }, { indexable: true, googleNoindex: true }, { indexable: true, googleNoindex: false }],
  );
});

test('dry runs leave changes pending, corrections and disappeared URLs are submitted again', async () => {
  await material('changed-story-item');
  await material('changed-story-other', { source: 'discovery-editorial-b' });
  await material('changed-story-third', { source: 'discovery-editorial-c' });
  const publicId = randomUUID();
  const [story] = await sql<{ id: number }[]>`INSERT INTO stories (public_id,title,digest,created_at,updated_at) VALUES (${publicId},'事件','综述','2026-10-01','2026-10-01') RETURNING id`;
  const [fact] = await sql<{ id: number }[]>`INSERT INTO facts (public_id,story_id,title) VALUES (${randomUUID()},${story!.id},'事实') RETURNING id`;
  for (const id of ['changed-story-item', 'changed-story-other', 'changed-story-third']) await sql`INSERT INTO fact_articles (fact_id,article_id,role) VALUES (${fact!.id},${id},'primary')`;
  config.indexNowSubmitEnabled = false;
  globalThis.fetch = async () => { throw new Error('dry run made a network request'); };
  assert.equal((await submitIndexNow()).status, 'disabled');
  assert.equal((await sql`SELECT 1 FROM settings WHERE key='indexnow.watermark'`).length, 0);
  const batches = capture();
  assert.equal((await submitIndexNow()).status, 'sent');
  assert.ok(batches[0]!.some(url => url.endsWith(`/story/${publicId}`)));
  assert.equal((await submitIndexNow()).status, 'empty');
  await sql`UPDATE stories SET digest='已核实的新进展',digest_updated_at=now(),updated_at=now() WHERE id=${story!.id}`;
  await sql`UPDATE reports SET content='{"headline":"更正"}',revision=revision+1,updated_at=now() WHERE key='2026-W40'`;
  await sql`INSERT INTO translations (article_id,revision,body_text,created_at) VALUES ('changed-story-item',1,'新的译文',now())`;
  await submitIndexNow();
  assert.ok(batches[1]!.some(url => url.endsWith(`/story/${publicId}`)), 'an existing story is updated');
  assert.ok(batches[1]!.some(url => url.endsWith('/items/changed-story-item')), 'a translation changes the public article');
  assert.ok(batches[1]!.some(url => url.endsWith('/weekly/2026-W40')), 'a corrected report is resubmitted');
  const [target] = await sql<{ id: number }[]>`INSERT INTO stories (public_id,title) VALUES (${randomUUID()},'存续事件') RETURNING id`;
  await sql`UPDATE stories SET merged_into=${target!.id},updated_at=now() WHERE id=${story!.id}`;
  await sql`UPDATE publications SET visibility='withdrawn',indexable=false,updated_at=now() WHERE article_id='changed-story-item'`;
  await submitIndexNow();
  assert.ok(batches[2]!.some(url => url.endsWith(`/story/${publicId}`)), 'an old merge URL needs a recrawl');
  assert.ok(batches[2]!.some(url => url.endsWith('/items/changed-story-item')), 'a withdrawn URL needs a recrawl');
  assert.equal((await submitIndexNow()).status, 'empty');
});

test('batches over the service limit make progress even when every change has the same timestamp', async () => {
  let entries: SitemapEntry[] = Array.from({ length: 10_005 }, (_, n) => ({ loc: `/bulk/${String(n).padStart(5, '0')}`, lastmod: new Date('2026-10-01') }));
  installModules([{ name: 'bulk', sitemap: { entries: async () => entries } }]);
  const batches = capture();
  const first = await submitIndexNow();
  assert.equal(first.urls, 10_000);
  assert.equal(first.more, true);
  const second = await submitIndexNow();
  assert.equal(second.more, false);
  assert.ok(second.urls > 0);
  const submitted = new Set(batches.flat());
  assert.equal([...submitted].filter(url => new URL(url).pathname.startsWith('/bulk/')).length, 10_005);
  assert.equal((await submitIndexNow()).status, 'empty');
  entries = entries.slice(1);
  await submitIndexNow();
  assert.ok(batches.at(-1)!.some(url => url.endsWith('/bulk/00000')));
});

test('failed requests and failed inventories never acknowledge a batch', async () => {
  capture(503);
  assert.equal((await submitIndexNow()).status, 'failed');
  assert.equal((await sql`SELECT 1 FROM settings WHERE key='indexnow.watermark'`).length, 0);
  globalThis.fetch = async () => { throw new Error('transport failed'); };
  await assert.rejects(submitIndexNow(), /transport failed/);
  assert.equal((await sql`SELECT 1 FROM settings WHERE key='indexnow.watermark'`).length, 0);
  const batches = capture(202);
  assert.equal((await submitIndexNow()).status, 'sent', 'accepted is a receipt, not proof of indexing');
  const [before] = await sql`SELECT value FROM settings WHERE key='indexnow.watermark'`;
  installModules([{ name: 'broken', sitemap: { entries: async () => { throw new Error('module read failed'); } } }]);
  await assert.rejects(submitIndexNow(), /module read failed/);
  const [after] = await sql`SELECT value FROM settings WHERE key='indexnow.watermark'`;
  assert.deepEqual(after!.value, before!.value);
  assert.equal(batches.length, 1);
});
