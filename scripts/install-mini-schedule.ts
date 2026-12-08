// Installs, inspects, triggers, or removes the macOS LaunchAgent (`ai.eacc.wechat-video`)
// that runs `scripts/wechat-video-daily.ts` on Mac mini every morning at 07:10 Beijing time
// (3 minutes after e-acc.ai's 07:07 auto-storyboard, targeting a 07:30 WeChat Channels drop).
//
// Usage:
//   npm run wechat-video:install-mini -- [--time 07:10] [--schedule-time 07:30] [--mode publish|draft]
//     [--backend hybrid] [--style editorial] [--dry-run] [--status] [--uninstall] [--run-now]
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
export const LOG_DIR = path.join(homedir(), "Library", "Logs", "e-acc-wechat-video");
export const STDOUT_LOG = path.join(LOG_DIR, "daily.out.log");
export const STDERR_LOG = path.join(LOG_DIR, "daily.err.log");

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

/** Builds a clean PATH for launchd containing Node, Homebrew (Apple Silicon + Intel), and system bins. */
function buildLaunchdPath(nodeBin: string): string {
  const candidates = [
    path.dirname(nodeBin),
    "/opt/homebrew/bin",
    "/opt/homebrew/sbin",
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

export interface LaunchAgentConfig {
  hour: number;
  minute: number;
  scheduleTime: string;
  mode: "publish" | "draft" | "dry-run";
  backend: string;
  style: string;
  nodeBin?: string;
  repoRoot?: string;
  stdoutLog?: string;
  stderrLog?: string;
}

/** Prefers stable Homebrew symlink over versioned Cellar path so Node upgrades don't break launchd. */
function resolveStableNodeBin(): string {
  const execPath = process.execPath;
  if (execPath.includes("/opt/homebrew/Cellar/node/") && existsSync("/opt/homebrew/bin/node")) {
    return "/opt/homebrew/bin/node";
  }
  if (execPath.includes("/usr/local/Cellar/node/") && existsSync("/usr/local/bin/node")) {
    return "/usr/local/bin/node";
  }
  return execPath;
}

export function buildLaunchAgentPlist(cfg: LaunchAgentConfig): string {
  const nodeBin = cfg.nodeBin ?? resolveStableNodeBin();
  const repoRoot = cfg.repoRoot ?? REPO_ROOT;
  const stdoutLog = cfg.stdoutLog ?? STDOUT_LOG;
  const stderrLog = cfg.stderrLog ?? STDERR_LOG;
  const dailyScript = path.join(repoRoot, "scripts", "wechat-video-daily.ts");
  const programArgs = [
    nodeBin,
    "--env-file-if-exists=.env",
    dailyScript,
    "--schedule-time",
    cfg.scheduleTime,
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

async function tailFile(filePath: string, lines = 20): Promise<string> {
  const raw = await readFile(filePath, "utf8").catch(() => "");
  if (!raw.trim()) return "（暂无日志）";
  return raw.trim().split("\n").slice(-lines).join("\n");
}

function guiDomain(): string {
  const uid = typeof process.getuid === "function" ? process.getuid() : userInfo().uid;
  return `gui/${uid}`;
}

async function main() {
  const domain = guiDomain();
  const serviceTarget = `${domain}/${LAUNCH_AGENT_LABEL}`;

  if (hasFlag("--status")) {
    const plistExists = await readFile(PLIST_PATH, "utf8").then(() => true).catch(() => false);
    console.log(`Plist: ${PLIST_PATH} (${plistExists ? "已安装" : "未安装"})`);
    console.log(`Logs : ${STDOUT_LOG}`);
    console.log(`       ${STDERR_LOG}`);
    if (process.platform === "darwin") {
      const info = await runLaunchctl(["print", serviceTarget]);
      console.log(`\nlaunchctl print ${serviceTarget}:`);
      if (info.ok) {
        const summaryLines = info.stdout
          .split("\n")
          .filter((l) => /state =|runs =|last exit code|path =|working directory|program =/.test(l))
          .slice(0, 12);
        console.log(summaryLines.length > 0 ? summaryLines.join("\n") : info.stdout.slice(0, 600));
      } else {
        console.log(`未加载（${info.stderr || "service not loaded"}）`);
      }
    }
    console.log("\n--- 最近标准输出 ---");
    console.log(await tailFile(STDOUT_LOG, 15));
    console.log("\n--- 最近错误输出 ---");
    console.log(await tailFile(STDERR_LOG, 15));
    return;
  }

  if (hasFlag("--uninstall")) {
    if (process.platform === "darwin") {
      await runLaunchctl(["bootout", serviceTarget]);
    }
    await unlink(PLIST_PATH).catch(() => {});
    console.log(`已卸载并删除 LaunchAgent：${PLIST_PATH}`);
    return;
  }

  if (hasFlag("--run-now")) {
    if (process.platform !== "darwin") {
      throw new Error("--run-now 仅支持 macOS launchd");
    }
    const res = await runLaunchctl(["kickstart", "-k", serviceTarget]);
    if (!res.ok) throw new Error(`立即触发失败：${res.stderr}`);
    console.log(`已触发 ${serviceTarget}，查看实时日志：\n  tail -f "${STDOUT_LOG}" "${STDERR_LOG}"`);
    return;
  }

  const fireClock = parseClock(arg("--time") ?? "07:10", "--time");
  const scheduleClock = parseClock(arg("--schedule-time") ?? "07:30", "--schedule-time");
  const modeRaw = (arg("--mode") ?? "publish").toLowerCase();
  const mode: "publish" | "draft" | "dry-run" =
    modeRaw === "dry-run" ? "dry-run" : modeRaw === "draft" ? "draft" : "publish";
  const backend = (arg("--backend") ?? "hybrid").toLowerCase();
  const style = (arg("--style") ?? "editorial").toLowerCase();
  const dryRun = hasFlag("--dry-run");

  const plistXml = buildLaunchAgentPlist({
    hour: fireClock.hour,
    minute: fireClock.minute,
    scheduleTime: scheduleClock.text,
    mode,
    backend,
    style,
  });

  if (dryRun) {
    console.log(`# DRY RUN — 目标路径：${PLIST_PATH}`);
    console.log(`# 日志目录：${LOG_DIR}`);
    console.log(`# 触发时间：每天 ${fireClock.text}（目标定时发表 ${scheduleClock.text}，mode=${mode}，backend=${backend}，style=${style}）`);
    console.log(`# 安装后命令：launchctl bootstrap ${domain} "${PLIST_PATH}"\n`);
    console.log(plistXml);
    return;
  }

  if (process.platform !== "darwin") {
    throw new Error("install-mini-schedule.ts 安装的是 macOS LaunchAgent（仅支持 darwin；其他系统请传 --dry-run 查看配置）");
  }

  await mkdir(path.dirname(PLIST_PATH), { recursive: true });
  await mkdir(LOG_DIR, { recursive: true });
  await writeFile(PLIST_PATH, plistXml, "utf8");

  // Unload any previous version cleanly, then bootstrap the new plist into user's GUI launchd domain.
  await runLaunchctl(["bootout", serviceTarget]);
  const boot = await runLaunchctl(["bootstrap", domain, PLIST_PATH]);
  if (!boot.ok) {
    throw new Error(`launchctl bootstrap 失败：${boot.stderr}`);
  }

  console.log(`✅ 已安装并启用 macOS LaunchAgent：${LAUNCH_AGENT_LABEL}`);
  console.log(`   Plist ：${PLIST_PATH}`);
  console.log(`   时间  ：每天 ${fireClock.text} 自动执行（目标定时发表 ${scheduleClock.text}，mode=${mode}，backend=${backend}）`);
  console.log(`   日志  ：${STDOUT_LOG}`);
  console.log(`           ${STDERR_LOG}`);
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
