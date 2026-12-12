// Platform-neutral publishing & analytics contract for the daily video pipeline.
// Each distribution target (视频号, later 抖音 / B站 / YouTube …) implements `PublishChannel`; the daily runner and the
// weekly review only talk to this interface, never to a platform's browser automation directly.

export type AspectRatio = "9:16" | "16:9";

export type PublishMode = "publish" | "draft" | "dry-run";

export type PublishOutcome = "dry-run" | "draft" | "published" | "scheduled" | "auth_required" | "failed";

export interface PublishRequest {
  /** Rendered episode folder (`<outRoot>/YYYY-MM-DD`) holding the MP4, covers, caption.txt and metrics.json. */
  dir: string;
  mode: PublishMode;
  /** HH:mm Beijing time for a scheduled post; omitted publishes (or saves) immediately. */
  scheduleTime?: string;
  /** On an expired session, push a live login QR to the owner's Telegram and wait for a genuine scan. */
  telegramLiveLogin?: boolean;
  /** Owner reviewed the episode, so soft QA warnings no longer block publishing (hard invariants still do). */
  humanApproved?: boolean;
  headed?: boolean;
  timeoutMs?: number;
}

export interface PublishResult {
  channel: string;
  ok: boolean;
  status: PublishOutcome;
  /** What the channel actually did after its quality gate and safety valve. */
  effectiveAction: PublishMode | null;
  detail: string;
  gateReasons: string[];
  shortTitle: string | null;
  screenshotPath: string | null;
  /** Exit code of the underlying publisher process, when it runs as one. */
  exitCode: number | null;
}

/** One post's public performance; any figure the platform did not expose is `null`, never a guessed zero. */
export interface PostMetrics {
  id: string | null;
  title: string;
  description: string | null;
  /** ISO 8601 in Beijing time. */
  publishedAt: string | null;
  /** YYYY-MM-DD in Beijing time. */
  publishDate: string | null;
  durationSec: number | null;
  views: number | null;
  /** 0..1. */
  completionRate: number | null;
  /** 0..1 share of viewers who swiped away within the first seconds (视频号「快速划走率」) — the hook's verdict. */
  fastSkipRate: number | null;
  avgWatchSec: number | null;
  likes: number | null;
  shares: number | null;
  favorites: number | null;
  comments: number | null;
  newFollowers: number | null;
  source: "api" | "dom" | "api+dom";
}

export interface AnalyticsSnapshot {
  channel: string;
  /** ISO 8601 in Beijing time. */
  capturedAt: string;
  /** YYYY-MM-DD in Beijing time. */
  capturedDate: string;
  days: number;
  authRequired: boolean;
  authReason: string | null;
  followers: { total: number | null; delta: number | null };
  posts: PostMetrics[];
  sources: { apiResponses: number; apiPosts: number; domPosts: number };
  errors: string[];
}

export interface FetchAnalyticsOptions {
  /** Look-back window in days (default 14). */
  days?: number;
  /** Episode root (default ~/Movies/e-acc-daily); a QR screenshot for live login may be written beneath it. */
  outRoot?: string;
  headed?: boolean;
  telegramLiveLogin?: boolean;
}

export interface PublishChannel {
  id: string;
  label: string;
  supportedAspects: AspectRatio[];
  publish(req: PublishRequest): Promise<PublishResult>;
  /** Read-only performance snapshot; must never publish, edit or delete anything. */
  fetchAnalytics?(opts?: FetchAnalyticsOptions): Promise<AnalyticsSnapshot>;
}
