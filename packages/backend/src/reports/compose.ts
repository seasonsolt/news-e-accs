// Daily, weekly and monthly reports. Windows use the configured report calendar and are written into the
// report; missed schedule points are caught up; regeneration creates a revision. What every issue carries
// is decided by rule: a daily from edition.ts without a model judging anything; a weekly or monthly is
// compiled from its dailies and a model only writes its overview and introductions, from the brief in the
// industry pack (industry/prompts/report-period*.md). Reports are English: a cited report with no English
// copy yet (legacy Chinese prose) has one written by the model, checked, before the issue is saved.
import { z } from "zod";
import { EDITION_TIMES, REPORTS, SITE } from "@aihot/site";
import { PLAIN_TERMS, RELEASE } from "@aihot/industry/taxonomy";
import { promptText, promptVersion } from "../editorial/prompts.ts";
import { modelRoute } from "../editorial/models.ts";
import { ENTITIES, entityNames, isRelease } from "../editorial/vocabulary.ts";
import { addDays, isoWeekLabel, isoWeekRange, monthRange, zonedDate, zonedDateTime, zonedMidnight, zonedTime } from "@aihot/contracts/time";
import { sql } from "../db.ts";
import { config } from "../config.ts";
import { logError } from "../lib/log-error.ts";
import { looksEnglish } from "../editorial/writing.ts";
import { sha256, stableJson } from "../lib/ids.ts";
import { chatJson } from "../providers/llm.ts";
import { completeReceipt } from "../providers/receipts.ts";
import { shutdownSignal } from "../jobs/queue.ts";
import { emit } from "../modules.ts";
import { arrangeDaily, candidates, dailyEdition, dailyPicks, periodEntries, sectionOf, SECTION_ORDER, type Candidate, type EditionEntry, type ReportEntry } from "./edition.ts";

export { candidates };
export type { Candidate, ReportEntry };

export const REPORT_VERSION = promptVersion("report-period", "report-period-sections", "report-period-no-sections", "report-citations");

export const reportTimeZone = () => config.reportTimeZone;
export function dailyReportWindow(date: string, timeZone = reportTimeZone()) {
  return { start: zonedDateTime(addDays(date, -1), EDITION_TIMES.daily, timeZone), end: zonedDateTime(date, EDITION_TIMES.daily, timeZone) };
}
export function periodReportWindow(startDate: string, endDateInclusive: string, timeZone = reportTimeZone()) {
  return { start: zonedMidnight(startDate, timeZone), end: zonedMidnight(addDays(endDateInclusive, 1), timeZone) };
}
/** A regeneration uses its stored calendar window; changing the configured zone applies only to new issues. */
async function issueWindow(kind: "daily" | "weekly" | "monthly", key: string, planned: { start: Date; end: Date }) {
  const [existing] = await sql<{ window_start: Date; window_end: Date; content: { reportTimeZone?: string } }[]>`
    SELECT window_start, window_end, content FROM reports WHERE kind=${kind} AND key=${key}`;
  return existing
    ? { start: existing.window_start, end: existing.window_end, timeZone: existing.content.reportTimeZone ?? "Asia/Shanghai" }
    : { ...planned, timeZone: reportTimeZone() };
}

/**
 * The masthead's figures, counted in events: sources over every report its entries cite; releases
 * (`modelsReleased`, its public name) are the entries of the pack's headline launch kind (RELEASE: its
 * category and its tag, so not a ranking or a test) that a maker announced itself, new that day. An
 * industry without such a kind has no release figure.
 */
export function dailyMetrics(main: EditionEntry[]) {
  return {
    totalEvents: main.length,
    sourcesCount: new Set(main.flatMap((e) => [e.entry.sourceId, ...(e.entry.related ?? []).map((r) => r.sourceId)])).size,
    ...(RELEASE ? { modelsReleased: main.filter((e) => isRelease(e.category, e.tags) && !e.previous && e.authority < 3).length } : {}),
    firstPartyEvents: main.filter((e) => e.entry.firstParty).length,
  };
}

type ReportKind = "daily" | "weekly" | "monthly";

/** How many events an issue already published carries; nothing when it does not exist yet. */
async function savedReport(kind: ReportKind, key: string) {
  const [row] = await sql<{ entries: number }[]>`
    SELECT coalesce(CASE WHEN kind = 'daily' THEN (content->'metrics'->>'totalEvents')::int ELSE jsonb_array_length(content->'storyOrder') END, 0) AS entries
    FROM reports WHERE kind = ${kind} AND key = ${key}`;
  return row;
}

/**
 * Without a reason (the scheduled run) only a missing issue is written: one already published stays as
 * it is. With a reason (an explicit regeneration) the issue is replaced and the edition it replaces is
 * kept as a revision (with the window and calendar it was written in). Says whether the issue was written.
 */
async function saveReport(kind: ReportKind, key: string, start: Date, end: Date, content: Record<string, unknown>, reason: string | undefined, model: string | null, receiptIds: number[]): Promise<boolean> {
  return sql.begin(async (tx) => {
    const insert = async () => (await tx`INSERT INTO reports (kind, key, window_start, window_end, content, generated_at, model, origin, editorial_language)
      VALUES (${kind}, ${key}, ${start}, ${end}, ${tx.json(content as never)}, now(), ${model}, 'model', 'en') ON CONFLICT (kind, key) DO NOTHING`).count > 0;
    let written: boolean;
    if (reason === undefined) written = await insert();
    else {
      const [existing] = await tx<{ id: number; revision: number; content: Record<string, unknown>; generated_at: Date; window_start: Date; window_end: Date; editorial_language: string }[]>`
        SELECT id, revision, content, generated_at, window_start, window_end, editorial_language FROM reports WHERE kind = ${kind} AND key = ${key} FOR UPDATE`;
      if (existing) {
        const snapshot = { ...existing.content, editorialLanguage: existing.editorial_language,
          windowStart: existing.window_start.toISOString(), windowEnd: existing.window_end.toISOString(),
          reportTimeZone: existing.content.reportTimeZone ?? "Asia/Shanghai" };
        await tx`INSERT INTO report_revisions (report_id, revision, content, generated_at, reason)
                 VALUES (${existing.id}, ${existing.revision}, ${tx.json(snapshot as never)}, ${existing.generated_at}, ${reason}) ON CONFLICT DO NOTHING`;
        await tx`UPDATE reports SET content = ${tx.json(content as never)}, window_start = ${start}, window_end = ${end}, generated_at = now(),
                   editorial_language = 'en', model = ${model}, revision = revision + 1, origin = 'model', updated_at = now() WHERE id = ${existing.id}`;
        written = true;
      } else written = await insert();
    }
    // A new issue changes the latest page, the archive, its neighbours' navigation and the report feeds.
    if (written) await emit("reportsChanged", { reason: `${kind} ${key} published` }, tx);
    for (const id of receiptIds) await completeReceipt(tx, id);
    return written;
  });
}

// English citations for reports that have no English copy yet

const CitationSchema = z.object({ itemId: z.string().min(1), title: z.string().trim().min(1).max(220), summary: z.string().trim().min(1).max(2000) }).strict();
type CitationCopy = z.infer<typeof CitationSchema>;
type CitedCopy = Pick<ReportEntry, "itemId" | "title" | "summary">;

/** An incomplete/unknown/duplicate ID set defers the report; publications are never overwritten. */
export function validateReportCitationCopies(expected: CitedCopy[], copies: CitationCopy[]) {
  const ids = expected.map((e) => e.itemId).sort(), actual = copies.map((e) => e.itemId).sort();
  if (JSON.stringify(ids) !== JSON.stringify(actual) || new Set(actual).size !== actual.length) throw new Error("incomplete or unknown report citation IDs");
  const source = new Map(expected.map((entry) => [entry.itemId, entry]));
  const numbers = (text: string) => [...new Set(text.match(/\d+(?:[.,]\d+)*/g) ?? [])].sort();
  for (const copy of copies) {
    if (!looksEnglish(copy.title) || !looksEnglish(copy.summary)) throw new Error("report citations must be English");
    const original = source.get(copy.itemId)!;
    if (JSON.stringify(numbers(`${original.title} ${original.summary}`)) !== JSON.stringify(numbers(`${copy.title} ${copy.summary}`))) throw new Error("report citation numbers changed");
  }
  return new Map(copies.map((copy) => [copy.itemId, copy]));
}
function citationBrief(entries: Array<CitedCopy & { sourceName: string }>) {
  return entries.length ? `\n\nMissing English citations (translate each, return exact itemId):\n${JSON.stringify(entries.map((e) => ({ itemId: e.itemId, title: e.title, summary: e.summary, sourceName: e.sourceName })))}` : "";
}
/** Puts the checked copies on the issue's entries and on what is listed under them. */
function applyCitationCopies(entries: Array<{ itemId: string; title: string; summary?: string; related?: Array<{ itemId: string; title: string }> }>, copies: Map<string, CitationCopy>) {
  for (const entry of entries) {
    const copy = copies.get(entry.itemId);
    if (copy) { entry.title = copy.title; if (entry.summary !== undefined) entry.summary = copy.summary; }
    for (const related of entry.related ?? []) { const c = copies.get(related.itemId); if (c) related.title = c.title; }
  }
}

const RepairSchema = z.object({ citationCopies: z.array(CitationSchema).default([]) });
const REPAIR_SYSTEM = `You prepare English citations for the ${SITE.name} briefing. Return only JSON {"citationCopies":[...]}.\n`;

/** One model call for the daily's reports without an English copy; a call that fails or answers badly defers the issue. */
async function repairCitations(key: string, missing: Array<CitedCopy & { sourceName: string }>, timeZone: string) {
  const route = await modelRoute("report");
  const res = await chatJson({
    ...route, purpose: "report_lead", subject: `report:daily:${key}@${sha256(stableJson({ missing, timeZone }))}`, promptVersion: REPORT_VERSION,
    system: REPAIR_SYSTEM + promptText("report-citations"), user: citationBrief(missing).trimStart(),
    schema: RepairSchema.superRefine((data, ctx) => {
      try { validateReportCitationCopies(missing, data.citationCopies); } catch (error) { ctx.addIssue({ code: "custom", message: (error as Error).message }); }
    }),
    temperature: 0.3, maxTokens: 16000,
  });
  return { model: res.model, copies: validateReportCitationCopies(missing, res.data.citationCopies), receiptId: res.receiptId };
}

// Daily

/** "2026-10-04 08:00": one end of a quiet issue's window, as its lead paragraph names it. */
function windowPoint(at: Date, timeZone: string): string {
  return `${zonedDate(at, timeZone)} ${zonedTime(at, timeZone)}`;
}

/** The quiet-day lead: the site's own wording when it is English, else the engine's. */
function quietLead(start: Date, end: Date, timeZone: string) {
  const own = looksEnglish(REPORTS.quiet.title) && looksEnglish(REPORTS.quiet.paragraph.replace(/\{\w+\}/g, " "));
  const quiet = own ? REPORTS.quiet : { title: "A quiet day: no major news", paragraph: `No new major ${SITE.subject} news between {start} and {end} (${timeZone}).` };
  return { title: quiet.title, leadParagraph: quiet.paragraph.replace("{start}", windowPoint(start, timeZone)).replace("{end}", windowPoint(end, timeZone)) };
}

/** The highlights a daily's front page lists after its lead (今日看点). */
const DAILY_HIGHLIGHTS = 3;

/**
 * Daily report for local date D covers the 24 hours up to the site's edition time on D (EDITION_TIMES) in
 * the report calendar; DST can make the window 23 or 25 hours. Its most important entry leads, in its own
 * words, and the next three are today's highlights; a thin issue (a weekend's often carries a single entry)
 * fills the rest with the window's best reports it left out (`picks`, dailyPicks), which are neither entries
 * nor counted in its metrics. A window the editors judged with nothing new in it still has its issue: no
 * entries, no highlights, and a lead that says so (REPORTS.quiet).
 */
export async function composeDaily(date: string, reason?: string): Promise<{ key: string; entries: number }> {
  const previous = await savedReport("daily", date);
  if (previous && reason === undefined) return { key: date, entries: previous.entries };
  const { start, end, timeZone } = await issueWindow("daily", date, dailyReportWindow(date));
  const edition = await dailyEdition(date, start, end);
  // Nothing judged in the window is a failure upstream, not a quiet day: the run fails and is caught up later.
  if (edition.entries.length === 0 && edition.stats.judgedReports === 0) throw new Error(`daily ${date}: nothing judged in its window`);
  const issue = arrangeDaily(edition.entries);
  const cited = [...issue.main, ...issue.flashes].map((e) => e.entry);
  const used = new Set(cited.flatMap((e) => [e.itemId, ...(e.related ?? []).map((r) => r.itemId)]));
  const [lead, ...rest] = issue.main;
  const highlights = rest.slice(0, DAILY_HIGHLIGHTS).map((e) => e.entry.itemId);
  const { picks, legacy } = lead ? await dailyPicks(date, start, end, [...issue.main, ...issue.flashes], DAILY_HIGHLIGHTS - highlights.length) : { picks: [], legacy: [] };
  // One repair call for the cited reports and the picks without an English copy.
  const missing = [...[...edition.legacy.values()].filter((e) => used.has(e.itemId)), ...legacy];
  const repair = missing.length ? await repairCitations(date, missing, timeZone) : null;
  if (repair) applyCitationCopies([...cited, ...picks], repair.copies);
  const content = {
    date,
    title: `${SITE.name} Daily Briefing · ${date}`,
    reportTimeZone: timeZone,
    lead: lead ? { title: lead.entry.title, leadParagraph: lead.entry.summary } : quietLead(start, end, timeZone),
    leadItemId: lead?.entry.itemId ?? null,
    highlights: [...highlights, ...picks.map((p) => p.itemId)],
    ...(picks.length ? { picks } : {}),
    sections: SECTION_ORDER
      .map((label) => ({ label, items: issue.main.filter((e) => sectionOf(e.category) === label).map((e) => e.entry) }))
      .filter((s) => s.items.length > 0),
    flashes: issue.flashes.map((e) => e.entry),
    metrics: dailyMetrics(issue.main),
    windowStart: start.toISOString(),
    windowEnd: end.toISOString(),
    generator: { version: REPORT_VERSION, ...edition.stats, ...issue.stats },
  };
  await saveReport("daily", date, start, end, content, reason, repair?.model ?? null, repair ? [repair.receiptId] : []);
  return { key: date, entries: issue.main.length };
}

// Weekly and monthly

/** A weekly's or monthly's size: the events it carries, chosen and ordered by rule. */
const PERIOD_EVENTS = { weekly: 20, monthly: 30 } as const;
/** A section is introduced once it carries this many events; one or two are read faster than introduced. */
const INTRO_EVENTS = 3;
/** The longest overview and introduction an issue prints; the brief asks for less, writers overshoot. */
const OVERVIEW_CHARS = { weekly: 760, monthly: 1100 } as const;
const INTRO_CHARS = 260;
/** The brief's values for each kind: its name, its span and how long its overview should be. */
const BRIEF = {
  weekly: { kindName: "weekly", span: "week", sentences: "three sentences", words: "90" },
  monthly: { kindName: "monthly", span: "month", sentences: "three to four sentences", words: "130" },
} as const;

export const PeriodSchema = z.object({
  overview: z.string().max(5000).catch(""),
  sections: z.record(z.string(), z.string().max(1500)).catch({}),
  citationCopies: z.array(CitationSchema).default([]),
});

/**
 * The writer's brief for a week or month: its events as chosen, ordered and grouped by rule. It writes
 * the overview and the introductions of the sections large enough for one, and decides nothing about
 * what the issue carries.
 */
export function periodPrompt(kind: "weekly" | "monthly", startDate: string, endDateInclusive: string, groups: Array<{ label: string; items: CitedCopy[] }>) {
  const list = groups.map((g) => [`[${g.label}]`, ...g.items.map((e) => `- ${e.title} | ${e.summary.slice(0, 140)}`)].join("\n")).join("\n");
  const introduced = groups.filter((g) => g.items.length >= INTRO_EVENTS).map((g) => g.label);
  return {
    system: promptText("report-period", {
      ...BRIEF[kind],
      sections: introduced.length ? promptText("report-period-sections", { columns: introduced.map((l) => `"${l}"`).join(", ") }) : promptText("report-period-no-sections"),
      sectionsExample: introduced.length ? `{"${introduced[0]}": "..."}` : "{}",
    }),
    user: `Period: ${startDate} to ${endDateInclusive}\n${list}`,
  };
}

const COMPANY_NAMES = Object.values(ENTITIES).map((e) => entityNames(e).map((n) => n.toLowerCase()));
/** Words a writer may use that name nothing in particular: the pack's plain terms and the site's name. */
const PLAIN = new Set([...PLAIN_TERMS, SITE.name.toLowerCase()]);

/**
 * Whether written text names only what the listed items name: every capitalised or numbered Latin token
 * (Acme, Nova-2.5, X1; a plain word that only starts a sentence is not one), every figure of three or more
 * digits or with a decimal point or percent (845, 129.3, 40%) and every company of the vocabulary appears
 * in the items' own words; a company may be named in either language (谷歌 for Google).
 */
export function grounded(text: string, corpus: string): boolean {
  const known = corpus.toLowerCase();
  const companies = COMPANY_NAMES.filter((names) => names.some((n) => known.includes(n)));
  const named = (word: string) => PLAIN.has(word) || known.includes(word) || companies.some((names) => names.includes(word));
  const words = [...text.matchAll(/[A-Za-z][A-Za-z0-9.+-]*/g)]
    .filter((m) => !(/^[A-Z][a-z]+$/.test(m[0]) && /(?:^|[.!?]["'”’)]*\s+)$/.test(text.slice(0, m.index))))
    .map((m) => m[0].replace(/[.+-]+$/, "")).filter((w) => /[A-Z0-9]/.test(w));
  const figures = (text.match(/\d+(?:\.\d+)?%?/g) ?? []).filter((f) => f.length >= 3 || /[.%]/.test(f));
  const lower = text.toLowerCase();
  const mentioned = COMPANY_NAMES.filter((names) => names.some((n) => /\p{Script=Han}/u.test(n) && lower.includes(n)));
  return words.every((w) => named(w.toLowerCase())) && figures.every((f) => known.includes(f)) && mentioned.every((names) => companies.includes(names));
}

/** The leading whole sentences of a text that fit in `max` characters; null when not even the first does. */
export function fitted(text: string, max: number): string | null {
  let out = "";
  // A full stop ends a sentence only before a space (2.5 does not); the Chinese marks end one anywhere.
  for (const sentence of text.trim().match(/[^。！？]+?(?:[。！？]+[」”’）]*|[.!?]+["'”’)]*(?=\s|$)|$)\s*/g) ?? []) {
    if ([...out + sentence].length > max) break;
    out += sentence;
  }
  return out.trim() || null;
}

/**
 * A weekly or monthly, compiled from the dailies dated in the period. Its events, their order and their
 * sections are decided by rule: the first event leads and the next three are the highlights. A model
 * only writes the overview and the introductions of sections with three or more events; text naming
 * anything the events do not name is not used, and overlong text keeps the leading sentences that fit.
 * Without a usable overview the issue is saved with none (see periodOverview). Events whose reports have
 * no English copy yet get one in the same call; an answer that fails to supply them defers the issue.
 * Without a usable overview the issue is saved with none (see periodOverview).
 * An automatic run skips a complete period of quiet dailies without publishing an empty issue.
 */
async function composePeriod(kind: "weekly" | "monthly", key: string, startDate: string, endDateInclusive: string, reason: string | undefined) {
  const previous = await savedReport(kind, key);
  if (previous && reason === undefined) return { key, entries: previous.entries };
  const { start, end, timeZone } = await issueWindow(kind, key, periodReportWindow(startDate, endDateInclusive));
  const { entries, issues, hasEntries } = await periodEntries(startDate, endDateInclusive);
  const top = entries.slice(0, PERIOD_EVENTS[kind]);
  if (!top.length) {
    if (reason === undefined && !hasEntries && issues > 0) {
      // Before the site's first daily there was nothing to publish; missing later dailies are still a failure.
      const [{ first }] = await sql<{ first: string | null }[]>`SELECT min(key) AS first FROM reports WHERE kind = 'daily'`;
      const firstDate = first && first > startDate ? first : startDate;
      const days = (Date.parse(endDateInclusive) - Date.parse(firstDate)) / 86400000 + 1;
      if (issues === days) return null;
    }
    throw new Error(`${kind} ${key}: no daily entries in the period`);
  }
  const selected = await candidates(start, end);
  const missing = top.filter((e) => e.needsEnglishCopy);
  const groupsOf = () => SECTION_ORDER
    .map((label) => ({ label, items: top.filter((e) => sectionOf(e.category) === label) }))
    .filter((g) => g.items.length > 0);
  const route = await modelRoute("report");
  let model = route.model;
  let written: z.infer<typeof PeriodSchema> = { overview: "", sections: {}, citationCopies: [] };
  let receiptId: number | null = null;
  try {
    const brief = periodPrompt(kind, startDate, endDateInclusive, groupsOf());
    const res = await chatJson({
      ...route, purpose: `report_${kind}`, subject: `report:${kind}:${key}@${sha256(stableJson({ top, startDate, endDateInclusive, timeZone }))}`, promptVersion: REPORT_VERSION,
      system: `${brief.system}\n${promptText("report-citations")}`, user: brief.user + citationBrief(missing),
      schema: PeriodSchema.superRefine((data, ctx) => {
        try { validateReportCitationCopies(missing, data.citationCopies); } catch (error) { ctx.addIssue({ code: "custom", message: (error as Error).message }); }
      }),
      temperature: 0.3, maxTokens: missing.length ? 20000 : 2500,
    });
    model = res.model;
    written = res.data;
    receiptId = res.receiptId;
  } catch (error) {
    // Without the English copies the issue cannot go out; otherwise it goes out with its plain overview.
    if (shutdownSignal.signal.aborted || missing.length) throw error;
    console.error(JSON.stringify({ level: "warn", msg: "period writer failed; the issue goes out with its plain overview", report: `${kind}:${key}`, error: logError(error) }));
  }
  if (missing.length) applyCitationCopies(top, validateReportCitationCopies(missing, written.citationCopies));
  const groups = groupsOf();
  const corpus = [`${startDate} ${endDateInclusive}`, ...top.map((e) => `${e.title} ${e.summary}`)].join("\n");
  const usable = (text: string | undefined, max: number) => {
    const fit = fitted(text ?? "", max);
    return fit && looksEnglish(fit) && grounded(fit, corpus) ? fit : null;
  };
  // Without a usable one the read layer says what the issue carries, naming only what is still public.
  const overview = usable(written.overview, OVERVIEW_CHARS[kind]);
  const intro = (g: { label: string; items: Candidate[] }) => g.items.length >= INTRO_EVENTS ? usable(written.sections[g.label], INTRO_CHARS) : null;
  const [lead] = top as [Candidate, ...Candidate[]];
  const content = {
    kind,
    title: kind === "weekly" ? `${SITE.name} Weekly Briefing · ${key}` : `${SITE.name} Monthly Briefing · ${key}`,
    ...(kind === "weekly" ? { isoLabel: key } : { monthLabel: key }),
    reportTimeZone: timeZone,
    windowStart: start.toISOString(),
    windowEnd: end.toISOString(),
    periodStart: startDate,
    periodEnd: endDateInclusive,
    headline: lead.title,
    leadItemId: lead.itemId,
    highlights: top.slice(1, 4).map((e) => e.itemId),
    overview,
    themes: groups.map((g) => ({ heading: g.label, summary: intro(g), storyRefs: g.items.map(({ category: _c, factKey: _f, needsEnglishCopy: _n, ...e }) => e) })),
    storyOrder: top.map((e) => e.itemId),
    metrics: { totalStories: top.length, selectedCount: selected.length, reportsCovered: issues },
    generator: { version: REPORT_VERSION, model, written: overview !== null },
  };
  await saveReport(kind, key, start, end, content, reason, model, receiptId === null ? [] : [receiptId]);
  return { key, entries: top.length };
}

export async function composeWeekly(label: string, reason?: string) {
  const range = isoWeekRange(label);
  if (!range) throw new Error(`bad week label ${label}`);
  return composePeriod("weekly", label, range.start, range.end, reason);
}

export async function composeMonthly(label: string, reason?: string) {
  const range = monthRange(label);
  if (!range) throw new Error(`bad month label ${label}`);
  return composePeriod("monthly", label, range.start, range.end, reason);
}

// What is due

/** The newest daily due by `now`: today's from its edition time (report calendar), yesterday's before. */
export function dueDaily(now = new Date(), timeZone = reportTimeZone()): string {
  const today = zonedDate(now, timeZone);
  return zonedTime(now, timeZone) >= EDITION_TIMES.daily ? today : addDays(today, -1);
}

/** The newest weekly due by `now`: the last complete ISO week from its edition time on Monday, the one before until then. */
export function dueWeekly(now = new Date(), timeZone = reportTimeZone()): string {
  const today = zonedDate(now, timeZone);
  const dow = (new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7;
  const due = dow > 0 || zonedTime(now, timeZone) >= EDITION_TIMES.weekly;
  return isoWeekLabel(addDays(today, -dow - (due ? 7 : 14)));
}

/** The newest monthly due by `now`: the last complete month from its edition time on the 1st, the one before until then. */
export function dueMonthly(now = new Date(), timeZone = reportTimeZone()): string {
  const [y, m, d] = zonedDate(now, timeZone).split("-").map(Number) as [number, number, number];
  const due = d > 1 || zonedTime(now, timeZone) >= EDITION_TIMES.monthly;
  const back = due ? 1 : 2;
  const month = (y * 12 + (m - 1) - back);
  return `${Math.floor(month / 12)}-${String((month % 12) + 1).padStart(2, "0")}`;
}

const nextWeek = (label: string) => isoWeekLabel(addDays(isoWeekRange(label)!.start, 7));
const nextMonth = (label: string) => {
  const [y, m] = label.split("-").map(Number) as [number, number];
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
};

/**
 * Weeklies and monthlies sum up dailies: a period that ended before the site's first daily has nothing to
 * sum up and is not due (a site started mid-month would otherwise fail that month's issue on every run).
 */
async function firstDailyKey(): Promise<string | null> {
  const [row] = await sql<{ first: string | null }[]>`SELECT min(key) AS first FROM reports WHERE kind = 'daily'`;
  return row?.first ?? null;
}

/**
 * The scheduled run (every half hour): every issue due by `now` that does not exist yet, oldest first.
 * The newest one appears at the first run after it falls due (above); a long stop or an older gap is
 * filled too. A kind with no issue yet only gets its latest due one. An issue that fails does not hold
 * up the others; at most `limit` issues are written per run, the next run continues.
 */
export async function composeDueReports(now = new Date(), limit = 8): Promise<{ generated: string[]; failed: string[] }> {
  const generated: string[] = [];
  const failed: string[] = [];
  const kinds: Array<{ kind: ReportKind; due: string; next: (k: string) => string; end: (k: string) => string; compose: (k: string) => Promise<unknown> }> = [
    { kind: "daily", due: dueDaily(now), next: (k) => addDays(k, 1), end: (k) => k, compose: composeDaily },
    { kind: "weekly", due: dueWeekly(now), next: nextWeek, end: (k) => isoWeekRange(k)!.end, compose: composeWeekly },
    { kind: "monthly", due: dueMonthly(now), next: nextMonth, end: (k) => monthRange(k)!.end, compose: composeMonthly },
  ];
  const firstDaily = await firstDailyKey();
  kinds: for (const k of kinds) {
    const have = new Set((await sql<{ key: string }[]>`SELECT key FROM reports WHERE kind = ${k.kind}`).map((r) => r.key));
    const first = [...have].sort()[0] ?? k.due;
    for (let key = first; key <= k.due; key = k.next(key)) {
      if (have.has(key)) continue;
      if (k.kind !== "daily" && (!firstDaily || k.end(key) < firstDaily)) continue;
      if (shutdownSignal.signal.aborted || generated.length >= limit) break kinds;
      try {
        if (await k.compose(key) !== null) generated.push(`${k.kind}:${key}`);
      } catch (error) {
        // An issue interrupted by the stop is not a failure: it is written after the restart.
        if (shutdownSignal.signal.aborted) break kinds;
        failed.push(`${k.kind}:${key}`);
        console.error(JSON.stringify({ level: "error", msg: "report failed", report: `${k.kind}:${key}`, error: logError(error) }));
      }
    }
  }
  if (failed.length) throw new Error(`reports: ${failed.join(", ")} failed${generated.length ? `; ${generated.join(", ")} written` : ""}`);
  return { generated, failed };
}

/**
 * The hourly catch-up: the last `days` dailies due by `now` that are missing, then the last due weekly and
 * monthly if missing. Unlike composeDueReports it never walks back past `days`, so a long-stopped site (or a
 * test database) is not filled issue by issue. A published issue is never rewritten.
 */
export async function catchUpReports(now = new Date(), days = 7): Promise<{ generated: string[] }> {
  const generated: string[] = [];
  const first = await firstDailyKey();
  const latestDue = dueDaily(now);
  for (let i = days - 1; i >= 0; i--) {
    if (shutdownSignal.signal.aborted) return { generated }; // the next hourly run continues
    const d = addDays(latestDue, -i);
    if (first && d < first) continue;
    const [exists] = await sql`SELECT 1 FROM reports WHERE kind = 'daily' AND key = ${d}`;
    if (!exists) {
      await composeDaily(d, "catch-up");
      generated.push(`daily:${d}`);
    }
  }
  const firstDaily = await firstDailyKey();
  const lastWeek = dueWeekly(now);
  const [w] = await sql`SELECT 1 FROM reports WHERE kind = 'weekly' AND key = ${lastWeek}`;
  if (!w && firstDaily && isoWeekRange(lastWeek)!.end >= firstDaily) {
    await composeWeekly(lastWeek, "catch-up");
    generated.push(`weekly:${lastWeek}`);
  }
  const prevMonth = dueMonthly(now);
  const [m] = await sql`SELECT 1 FROM reports WHERE kind = 'monthly' AND key = ${prevMonth}`;
  if (!m && firstDaily && monthRange(prevMonth)!.end >= firstDaily) {
    await composeMonthly(prevMonth, "catch-up");
    generated.push(`monthly:${prevMonth}`);
  }
  return { generated };
}
