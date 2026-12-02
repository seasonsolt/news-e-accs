import type { ReactNode } from "react";
import type { ReportNavigationEntry, ReportKind } from "@aihot/contracts/site";
import { dailyArtForDate } from "@aihot/site/daily-art";
import { dailyArtStyle, useDailyArt } from "../art/DailyArt";
import { ReportArchive, ReportPhoneNav } from "./ReportNav";

/**
 * A report page: its deck across the window, then the issue beside its archive column (desktop, a
 * card that follows the reader); phones get the kind tabs and recent issues above the issue instead.
 * Empty states (no issue yet) pass a plain deck. A daily issue carries its own column of other issues
 * (DailyIssue), so it goes without the archive card.
 */
export function ReportLayout({ kind, index, current, today, deck, archive = true, editionDate, children }: { kind: ReportKind; index: ReportNavigationEntry[]; current: string | null; today: string; deck: ReactNode; archive?: boolean; editionDate?: string; children: ReactNode }) {
  const art = useDailyArt();
  const dailyTheme = kind === "daily" ? (editionDate ? dailyArtForDate(editionDate) : art?.theme ?? dailyArtForDate(today)) : null;
  return (
    <div
      className={`report-shell pb-6 lg:pb-12 ${dailyTheme ? "emotion-surface" : ""}`}
      style={dailyTheme ? dailyArtStyle(dailyTheme) : undefined}
    >
      {deck}
      <div className={`mt-6 lg:mt-10 lg:flex lg:items-start lg:gap-10 ${dailyTheme ? "emotion-bridge" : ""}`}>
        {archive && <ReportArchive kind={kind} index={index} current={current} />}
        <div className="min-w-0 flex-1">
          <ReportPhoneNav kind={kind} index={index} current={current} today={today} />
          <div className="w-full">{children}</div>
        </div>
      </div>
    </div>
  );
}
