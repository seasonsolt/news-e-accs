import { Link } from "@aihot/web/lib/navigation";
import { Text, useTranslate } from "@aihot/web/lib/i18n";

import type { LbBoardEntry } from "@aihot/leaderboard/contracts";
import { BrandMark } from "@aihot/web/components/BrandMark";
import { EvidenceBadge } from "./Evidence";
import { modelHref } from "./format";
import { useAt, withAt } from "@aihot/web/features/chrono/at";

const RANK_TEXT = ["text-rank-1", "text-rank-2", "text-rank-3"];

/**
 * The top three above the full table as an open hairline strip—no boxed cards—keeping the table high.
 */
export function Podium({ entries, board }: { entries: LbBoardEntry[]; board: string }) {
  const tx = useTranslate();
  const at = useAt();
  const top = entries.filter((e) => e.rank <= 3).slice(0, 3);
  if (top.length < 3) return null;
  return (
    <ol className="mt-5 hidden border-y border-line md:grid md:grid-cols-3 md:divide-x md:divide-line" aria-label={tx("前三名")}>
      {top.map((e, i) => {
        const pad = i === 0 ? "pl-0 pr-6" : i === top.length - 1 ? "pl-6 pr-0" : "px-6";
        return (
        <li key={e.model.slug} className="min-w-0">
          <Link to={withAt(modelHref(e.model.slug, board), at)} prefetch="intent" className={`group flex h-full flex-col py-4 transition-colors hover:bg-accent-softer/60 ${pad}`}>
            <span className="flex items-center justify-between gap-3">
              <span className={`mono text-[12px] font-bold tracking-[0.16em] ${RANK_TEXT[i]}`}>NO.{String(e.rank).padStart(2, "0")}</span>
              <span className="flex items-center gap-2 text-[12px] text-ink-4">
                <span className="num">{e.sourceCount}<Text value="项评测" /></span>
                <EvidenceBadge confidence={e.confidence} stability={e.stability} rank={e.rank} />
              </span>
            </span>
            <span className="mt-2.5 flex items-center gap-3">
              <BrandMark brand={e.model.brand} size={34} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[16px] font-[650] leading-snug text-ink transition-colors group-hover:text-accent">{e.model.name}</span>
                <span className="block truncate text-[12px] text-ink-4">{e.model.provider ?? "—"}</span>
              </span>
              <span className="shrink-0 text-right">
                <span className="block text-[12px] leading-none text-ink-4"><Text value="共识指数" /></span>
                <span className="mono mt-1 block text-[24px] font-semibold leading-none tracking-[-0.03em] text-ink">{e.score.toFixed(1)}</span>
              </span>
            </span>
          </Link>
        </li>
        );
      })}
    </ol>
  );
}
