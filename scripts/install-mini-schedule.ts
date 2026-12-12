// Installs, inspects, triggers, or removes the macOS LaunchAgents on Mac mini:
//   1. `ai.eacc.wechat-video`           — Daily 07:10 Beijing time runner (`scripts/wechat-video-daily.ts`)
//   2. `ai.eacc.wechat-video-bot`       — Persistent Telegram mobile review & 1-tap publish daemon
//                                         (`scripts/wechat-video-telegram-bot.ts --daemon`, KeepAlive=true,
//                                         installed automatically when TELEGRAM_BOT_TOKEN & TELEGRAM_CHAT_ID are set)
//   3. `ai.eacc.wechat-video-analytics` — Weekly Sunday 20:30 WeChat Channels analytics + AI review
//                                         (`scripts/wechat-video-analytics.ts --notify --days 14`)
//
// Usage:
//   npm run wechat-video:install-mini -- [--time 07:10] [--schedule-time 07:30] [--wait-minutes 85]
//     [--mode draft|publish] [--backend hybrid] [--style editorial] [--analytics-time 20:30]
//     [--dry-run] [--daily-only] [--bot-only] [--analytics-only] [--status] [--uninstall] [--run-now]
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { homedir, userInfo } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..");

export const LAUNCH_AGENT_LABEL = "ai.eacc.wechat-video";
export const PLIST_PATH = path.join(homedir(), "Library", "LaunchAgents", `${LAUNCH_AGENT_LABEL}.plist`);
export const BOT_LAUNCH_AGENT_LABEL = "ai.eacc.wechat-video-bot";
export const BOT_PLIST_PATH = path.join(homedir(), "Library", "LaunchAgents", `${BOT_LAUNCH_AGENT_LABEL}.plist`);
export const LOG_DIR = path.join(homedir(), "Library", "Logs", "e-acc-wechat-video");
export const STDOUT_LOG = path.join(LOG_DIR, "daily.out.log");
export const STDERR_LOG = path.join(LOG_DIR, "daily.err.log");
export const BOT_STDOUT_LOG = path.join(LOG_DIR, "bot.out.log");
export const BOT_STDERR_LOG = path.join(LOG_DIR, "bot.err.log");
export const ANALYTICS_LAUNCH_AGENT_LABEL = "ai.eacc.wechat-video-analytics";
export const ANALYTICS_PLIST_PATH = path.join(homedir(), "Library", "LaunchAgents", `${ANALYTICS_LAUNCH_AGENT_LABEL}.plist`);
export const ANALYTICS_STDOUT_LOG = path.join(LOG_DIR, "analytics.out.log");
export const ANALYTICS_STDERR_LOG = path.join(LOG_DIR, "analytics.err.log");

const arg = (name: string) => {
  const at = process.argv.indexOf(name);
  return at > 0 ? process.argv[at + 1] : undefined;
};
const hasFlag = (name: string) => process.argv.includes(name);

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function parseClock(value: string, flagName: string): { hour: number; minute: number; text: string } {
  const m = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!m) throw new Error(`${flagName} 必须是 HH:MM（24 小时制），收到：${value}`);
  const hour = Number(m[1]);
  const minute = Number(m[2]);
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) {
    throw new Error(`${flagName} 超出合法时间范围：${value}`);
  }
  return {
    hour,
    minute,
    text: `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`,
  };
}

/** Builds a clean PATH for launchd containing Node (incl. keg-only node@24), Homebrew, ~/.local/bin (agy/uv), and system bins. */
function buildLaunchdPath(nodeBin: string): string {
  const candidates = [
    path.dirname(nodeBin),
    "/opt/homebrew/opt/node@24/bin",
    "/opt/homebrew/bin",
    "/opt/homebrew/sbin",
    path.join(homedir(), ".local", "bin"),
    "/usr/local/bin",
    "/usr/bin",
    "/bin",
    "/usr/sbin",
    "/sbin",
  ];
  for (const part of (process.env.PATH ?? "").split(":")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    if (trimmed.includes(".nvm") || trimmed.includes(".volta") || trimmed.includes(".fnm") || trimmed.includes(".local/bin")) {
      candidates.push(trimmed);
    }
  }
  return [...new Set(candidates)].join(":");
}

/** Prefers stable Homebrew symlink over versioned Cellar path so Node upgrades don't break launchd. */
function resolveStableNodeBin(): string {
  const execPath = process.execPath;
  if (execPath.includes("/opt/homebrew/Cellar/node@24/") && existsSync("/opt/homebrew/opt/node@24/bin/node")) {
    return "/opt/homebrew/opt/node@24/bin/node";
  }
  if (execPath.includes("/opt/homebrew/Cellar/node/") && existsSync("/opt/homebrew/bin/node")) {
    return "/opt/homebrew/bin/node";
  }
  if (execPath.includes("/usr/local/Cellar/node/") && existsSync("/usr/local/bin/node")) {
    return "/usr/local/bin/node";
  }
  return execPath;
}

export interface LaunchAgentConfig {
  hour: number;
  minute: number;
  scheduleTime: string;
  waitMinutes?: number;
  mode: "publish" | "draft" | "dry-run";
  backend: string;
  style: string;
  nodeBin?: string;
  repoRoot?: string;
  stdoutLog?: string;
  stderrLog?: string;
}

export function buildLaunchAgentPlist(cfg: LaunchAgentConfig): string {
  const nodeBin = cfg.nodeBin ?? resolveStableNodeBin();
  const repoRoot = cfg.repoRoot ?? REPO_ROOT;
  const stdoutLog = cfg.stdoutLog ?? STDOUT_LOG;
  const stderrLog = cfg.stderrLog ?? STDERR_LOG;
  const dailyScript = path.join(repoRoot, "scripts", "wechat-video-daily.ts");
  const waitMinutes = cfg.waitMinutes ?? 85;
  const programArgs = [
    nodeBin,
    "--env-file-if-exists=.env",
    dailyScript,
    "--schedule-time",
    cfg.scheduleTime,
    "--wait-minutes",
    String(waitMinutes),
    "--mode",
    cfg.mode,
    "--backend",
    cfg.backend,
    "--style",
    cfg.style,
  ];
  const launchdPath = buildLaunchdPath(nodeBin);

  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${escapeXml(LAUNCH_AGENT_LABEL)}</string>

  <key>ProgramArguments</key>
  <array>
${programArgs.map((item) => `    <string>${escapeXml(item)}</string>`).join("\n")}
  </array>

  <key>WorkingDirectory</key>
  <string>${escapeXml(repoRoot)}</string>

  <key>StartCalendarInterval</key>
  <dict>
    <key>Hour</key>
    <integer>${cfg.hour}</integer>
    <key>Minute</key>
    <integer>${cfg.minute}</integer>
  </dict>

  <key>EnvironmentVariables</key>
  <dict>
    <key>HOME</key>
    <string>${escapeXml(homedir())}</string>
    <key>PATH</key>
    <string>${escapeXml(launchdPath)}</string>
  </dict>

  <key>ProcessType</key>
  <string>Standard</string>

  <key>RunAtLoad</key>
  <false/>

  <key>StandardOutPath</key>
  <string>${escapeXml(stdoutLog)}</string>

  <key>StandardErrorPath</key>
  <string>${escapeXml(stderrLog)}</string>
</dict>
</plist>
`;
}

export interface BotLaunchAgentConfig {
  nodeBin?: string;
  repoRoot?: string;
  stdoutLog?: string;
  stderrLog?: string;
}

export function buildBotLaunchAgentPlist(cfg: BotLaunchAgentConfig = {}): string {
  const nodeBin = cfg.nodeBin ?? resolveStableNodeBin();
  const repoRoot = cfg.repoRoot ?? REPO_ROOT;
  const stdoutLog = cfg.stdoutLog ?? BOT_STDOUT_LOG;
  const stderrLog = cfg.stderrLog ?? BOT_STDERR_LOG;
  const botScript = path.join(repoRoot, "scripts", "wechat-video-telegram-bot.ts");
  const programArgs = [nodeBin, "--env-file-if-exists=.env", botScript, "--daemon"];
  const launchdPath = buildLaunchdPath(nodeBin);

  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${escapeXml(BOT_LAUNCH_AGENT_LABEL)}</string>

  <key>ProgramArguments</key>
  <array>
${programArgs.map((item) => `    <string>${escapeXml(item)}</string>`).join("\n")}
  </array>

  <key>WorkingDirectory</key>
  <string>${escapeXml(repoRoot)}</string>

  <key>EnvironmentVariables</key>
  <dict>
    <key>HOME</key>
    <string>${escapeXml(homedir())}</string>
    <key>PATH</key>
    <string>${escapeXml(launchdPath)}</string>
  </dict>

  <key>ProcessType</key>
  <string>Standard</string>

  <key>RunAtLoad</key>
  <true/>

  <key>KeepAlive</key>
  <true/>

  <key>ThrottleInterval</key>
  <integer>15</integer>

  <key>StandardOutPath</key>
  <string>${escapeXml(stdoutLog)}</string>

  <key>StandardErrorPath</key>
  <string>${escapeXml(stderrLog)}</string>
</dict>
</plist>
`;
}

export interface AnalyticsLaunchAgentConfig {
  /** launchd Weekday (0 = Sunday). */
  weekday: number;
  hour: number;
  minute: number;
  days?: number;
  nodeBin?: string;
  repoRoot?: string;
}

export function buildAnalyticsLaunchAgentPlist(cfg: AnalyticsLaunchAgentConfig): string {
  const nodeBin = cfg.nodeBin ?? resolveStableNodeBin();
  const repoRoot = cfg.repoRoot ?? REPO_ROOT;
  const script = path.join(repoRoot, "scripts", "wechat-video-analytics.ts");
  const programArgs = [nodeBin, "--env-file-if-exists=.env", script, "--notify", "--days", String(cfg.days ?? 14)];
  const launchdPath = buildLaunchdPath(nodeBin);

  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${escapeXml(ANALYTICS_LAUNCH_AGENT_LABEL)}</string>

  <key>ProgramArguments</key>
  <array>
${programArgs.map((item) => `    <string>${escapeXml(item)}</string>`).join("\n")}
  </array>

  <key>WorkingDirectory</key>
  <string>${escapeXml(repoRoot)}</string>

  <key>StartCalendarInterval</key>
  <dict>
    <key>Weekday</key>
    <integer>${cfg.weekday}</integer>
    <key>Hour</key>
    <integer>${cfg.hour}</integer>
    <key>Minute</key>
    <integer>${cfg.minute}</integer>
  </dict>

  <key>EnvironmentVariables</key>
  <dict>
    <key>HOME</key>
    <string>${escapeXml(homedir())}</string>
    <key>PATH</key>
    <string>${escapeXml(launchdPath)}</string>
  </dict>

  <key>ProcessType</key>
  <string>Background</string>

  <key>RunAtLoad</key>
  <false/>

  <key>StandardOutPath</key>
  <string>${escapeXml(ANALYTICS_STDOUT_LOG)}</string>

  <key>StandardErrorPath</key>
  <string>${escapeXml(ANALYTICS_STDERR_LOG)}</string>
</dict>
</plist>
`;
}

async function runLaunchctl(args: string[]): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  try {
    const { stdout, stderr } = await execFileAsync("launchctl", args, { timeout: 15_000 });
    return { ok: true, stdout: stdout.trim(), stderr: stderr.trim() };
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; message?: string };
    return {
      ok: false,
      stdout: (e.stdout ?? "").trim(),
      stderr: (e.stderr ?? e.message ?? String(err)).trim(),
    };
  }
}

async function tailFile(filePath: string, lines = 15): Promise<string> {
  const raw = await readFile(filePath, "utf8").catch(() => "");
  if (!raw.trim()) return "（暂无日志）";
  return raw.trim().split("\n").slice(-lines).join("\n");
}

function guiDomain(): string {
  const uid = typeof process.getuid === "function" ? process.getuid() : userInfo().uid;
  return `gui/${uid}`;
}

async function printServiceStatus(domain: string, label: string, plistPath: string, outLog: string, errLog: string): Promise<void> {
  const plistExists = await readFile(plistPath, "utf8").then(() => true).catch(() => false);
  console.log(`\n=== ${label} ===`);
  console.log(`Plist: ${plistPath} (${plistExists ? "已安装" : "未安装"})`);
  console.log(`Logs : ${outLog}`);
  console.log(`       ${errLog}`);
  if (process.platform === "darwin") {
    const info = await runLaunchctl(["print", `${domain}/${label}`]);
    if (info.ok) {
      const summaryLines = info.stdout
        .split("\n")
        .filter((l) => /state =|runs =|last exit code|path =|working directory|program =/.test(l))
        .slice(0, 10);
      console.log(summaryLines.length > 0 ? summaryLines.join("\n") : info.stdout.slice(0, 500));
    } else {
      console.log(`launchd: 未加载（${info.stderr || "service not loaded"}）`);
    }
  }
  console.log("--- 最近标准输出 ---");
  console.log(await tailFile(outLog, 10));
  console.log("--- 最近错误输出 ---");
  console.log(await tailFile(errLog, 10));
}

/**
 * `launchctl bootout` returns before a running (KeepAlive) job has fully exited; bootstrapping immediately then
 * fails with "5: Input/output error". Wait for the old job to disappear, then retry bootstrap a few times.
 */
async function rebootstrap(domain: string, label: string, plistPath: string): Promise<{ ok: boolean; stderr: string }> {
  const target = `${domain}/${label}`;
  await runLaunchctl(["bootout", target]);
  for (let i = 0; i < 20; i++) {
    const still = await runLaunchctl(["print", target]);
    if (!still.ok) break;
    await new Promise((r) => setTimeout(r, 250));
  }
  let last = { ok: false, stderr: "" };
  for (let attempt = 0; attempt < 5; attempt++) {
    const res = await runLaunchctl(["bootstrap", domain, plistPath]);
    if (res.ok) return { ok: true, stderr: "" };
    last = { ok: false, stderr: res.stderr };
    await new Promise((r) => setTimeout(r, 600 * (attempt + 1)));
  }
  return last;
}

async function main() {
  const domain = guiDomain();
  const dailyTarget = `${domain}/${LAUNCH_AGENT_LABEL}`;
  const botTarget = `${domain}/${BOT_LAUNCH_AGENT_LABEL}`;
  const analyticsTarget = `${domain}/${ANALYTICS_LAUNCH_AGENT_LABEL}`;

  if (hasFlag("--status")) {
    await printServiceStatus(domain, LAUNCH_AGENT_LABEL, PLIST_PATH, STDOUT_LOG, STDERR_LOG);
    await printServiceStatus(domain, BOT_LAUNCH_AGENT_LABEL, BOT_PLIST_PATH, BOT_STDOUT_LOG, BOT_STDERR_LOG);
    await printServiceStatus(domain, ANALYTICS_LAUNCH_AGENT_LABEL, ANALYTICS_PLIST_PATH, ANALYTICS_STDOUT_LOG, ANALYTICS_STDERR_LOG);
    return;
  }

  if (hasFlag("--uninstall")) {
    if (process.platform === "darwin") {
      await runLaunchctl(["bootout", dailyTarget]);
      await runLaunchctl(["bootout", botTarget]);
      await runLaunchctl(["bootout", analyticsTarget]);
    }
    await unlink(PLIST_PATH).catch(() => {});
    await unlink(BOT_PLIST_PATH).catch(() => {});
    await unlink(ANALYTICS_PLIST_PATH).catch(() => {});
    console.log(`已卸载并删除 LaunchAgents：\n  - ${PLIST_PATH}\n  - ${BOT_PLIST_PATH}\n  - ${ANALYTICS_PLIST_PATH}`);
    return;
  }

  if (hasFlag("--run-now")) {
    if (process.platform !== "darwin") {
      throw new Error("--run-now 仅支持 macOS launchd");
    }
    const res = await runLaunchctl(["kickstart", "-k", dailyTarget]);
    if (!res.ok) throw new Error(`立即触发失败：${res.stderr}`);
    console.log(`已触发 ${dailyTarget}，查看实时日志：\n  tail -f "${STDOUT_LOG}" "${STDERR_LOG}"`);
    return;
  }

  const fireClock = parseClock(arg("--time") ?? "07:10", "--time");
  const scheduleClock = parseClock(arg("--schedule-time") ?? "07:30", "--schedule-time");
  const waitMinutesRaw = Number(arg("--wait-minutes") ?? 85);
  const waitMinutes = Number.isFinite(waitMinutesRaw) && waitMinutesRaw > 0 ? Math.round(waitMinutesRaw) : 85;
  const modeRaw = (arg("--mode") ?? "draft").toLowerCase();
  const mode: "publish" | "draft" | "dry-run" =
    modeRaw === "dry-run" ? "dry-run" : modeRaw === "publish" ? "publish" : "draft";
  const backend = (arg("--backend") ?? "hybrid").toLowerCase();
  const style = (arg("--style") ?? "editorial").toLowerCase();
  const dryRun = hasFlag("--dry-run");
  const dailyOnly = hasFlag("--daily-only");
  const botOnly = hasFlag("--bot-only");
  const analyticsOnly = hasFlag("--analytics-only");
  const wantDaily = !botOnly && !analyticsOnly;
  const wantBot = !dailyOnly && !analyticsOnly;
  const wantAnalytics = !dailyOnly && !botOnly;
  const analyticsClock = parseClock(arg("--analytics-time") ?? "20:30", "--analytics-time");
  const hasTelegramCreds = Boolean(process.env.TELEGRAM_BOT_TOKEN?.trim() && process.env.TELEGRAM_CHAT_ID?.trim());

  const dailyPlistXml = buildLaunchAgentPlist({
    hour: fireClock.hour,
    minute: fireClock.minute,
    scheduleTime: scheduleClock.text,
    waitMinutes,
    mode,
    backend,
    style,
  });
  const botPlistXml = buildBotLaunchAgentPlist();
  const analyticsPlistXml = buildAnalyticsLaunchAgentPlist({ weekday: 0, hour: analyticsClock.hour, minute: analyticsClock.minute, days: 14 });

  if (dryRun) {
    if (wantDaily) {
      console.log(`# DRY RUN [1/3] — 每日定时任务：${PLIST_PATH}`);
      console.log(`# 日志目录：${LOG_DIR}`);
      console.log(`# 触发时间：每天 ${fireClock.text}（wait=${waitMinutes}m，目标 ${scheduleClock.text}，mode=${mode}，backend=${backend}，style=${style}）`);
      console.log(`# 安装命令：launchctl bootstrap ${domain} "${PLIST_PATH}"\n`);
      console.log(dailyPlistXml);
    }
    if (wantBot) {
      console.log(`# DRY RUN [2/3] — Telegram 手机审片与远程发表常驻服务：${BOT_PLIST_PATH}`);
      console.log(`# TELEGRAM_BOT_TOKEN & TELEGRAM_CHAT_ID 当前状态：${hasTelegramCreds ? "已配置（安装时自动启用）" : "未配置（安装时将自动跳过，避免空跑重启）"}`);
      console.log(`# 安装命令：launchctl bootstrap ${domain} "${BOT_PLIST_PATH}"\n`);
      console.log(botPlistXml);
    }
    if (wantAnalytics) {
      console.log(`# DRY RUN [3/3] — 每周日 ${analyticsClock.text} 视频号数据复盘：${ANALYTICS_PLIST_PATH}`);
      console.log(`# 安装命令：launchctl bootstrap ${domain} "${ANALYTICS_PLIST_PATH}"\n`);
      console.log(analyticsPlistXml);
    }
    return;
  }

  if (process.platform !== "darwin") {
    throw new Error("install-mini-schedule.ts 安装的是 macOS LaunchAgent（仅支持 darwin；其他系统请传 --dry-run 查看配置）");
  }

  await mkdir(path.dirname(PLIST_PATH), { recursive: true });
  await mkdir(LOG_DIR, { recursive: true });

  if (wantDaily) {
    await writeFile(PLIST_PATH, dailyPlistXml, "utf8");
    const boot = await rebootstrap(domain, LAUNCH_AGENT_LABEL, PLIST_PATH);
    if (!boot.ok) {
      throw new Error(`launchctl bootstrap (${LAUNCH_AGENT_LABEL}) 失败：${boot.stderr}`);
    }
    console.log(`✅ 已安装并启用每日定时任务：${LAUNCH_AGENT_LABEL}`);
    console.log(`   Plist ：${PLIST_PATH}`);
    console.log(`   时间  ：每天 ${fireClock.text} 自动执行（最长等待日报 ${waitMinutes} 分钟，mode=${mode}，backend=${backend}）`);
    console.log(`   日志  ：${STDOUT_LOG}`);
    console.log(`           ${STDERR_LOG}`);
  }

  if (wantBot) {
    if (hasTelegramCreds) {
      await writeFile(BOT_PLIST_PATH, botPlistXml, "utf8");
      const bootBot = await rebootstrap(domain, BOT_LAUNCH_AGENT_LABEL, BOT_PLIST_PATH);
      if (!bootBot.ok) {
        throw new Error(`launchctl bootstrap (${BOT_LAUNCH_AGENT_LABEL}) 失败：${bootBot.stderr}`);
      }
      console.log(`\n✅ 已安装并启动 Telegram 远程审片与发表常驻服务：${BOT_LAUNCH_AGENT_LABEL}`);
      console.log(`   Plist ：${BOT_PLIST_PATH}`);
      console.log(`   日志  ：${BOT_STDOUT_LOG}`);
      console.log(`           ${BOT_STDERR_LOG}`);
    } else {
      // Unload cleanly if previously installed with stale/removed credentials so it doesn't crash-loop.
      await runLaunchctl(["bootout", botTarget]);
      console.log(`\nℹ️ 跳过安装 Telegram Bot 常驻服务（${BOT_LAUNCH_AGENT_LABEL}）：未检测到 TELEGRAM_BOT_TOKEN 与 TELEGRAM_CHAT_ID。`);
      console.log("   在 .env 填好两项后重新运行 `npm run wechat-video:install-mini` 即可自动启用手机端审片与一键远程发表。");
    }
  }

  if (wantAnalytics) {
    await writeFile(ANALYTICS_PLIST_PATH, analyticsPlistXml, "utf8");
    const bootAnalytics = await rebootstrap(domain, ANALYTICS_LAUNCH_AGENT_LABEL, ANALYTICS_PLIST_PATH);
    if (!bootAnalytics.ok) {
      throw new Error(`launchctl bootstrap (${ANALYTICS_LAUNCH_AGENT_LABEL}) 失败：${bootAnalytics.stderr}`);
    }
    console.log(`\n✅ 已安装每周视频号数据复盘：${ANALYTICS_LAUNCH_AGENT_LABEL}（每周日 ${analyticsClock.text}，--notify --days 14）`);
    console.log(`   Plist ：${ANALYTICS_PLIST_PATH}`);
    console.log(`   日志  ：${ANALYTICS_STDOUT_LOG}`);
    console.log(`           ${ANALYTICS_STDERR_LOG}`);
  }

  console.log("");
  console.log("提示（确保 Mac mini 清晨准时唤醒且不休眠）：");
  console.log("  sudo pmset repeat wakeorpoweron MTWRFSU 07:05:00");
  console.log("  npm run wechat-video:install-mini -- --status");
}

const isEntrypoint = Boolean(process.argv[1]) && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntrypoint) {
  main().catch((err) => {
    console.error(`install-mini-schedule: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
