// Edition artwork for both the public site and the daily letter. Colors are sRGB hex values.
export interface DailyArtTheme {
  readonly id: string;
  readonly name: string;
  readonly nameZh: string;
  /** Horizontal object-position, from 0 (left) to 100 (right), for narrower crops. */
  readonly focus: number;
  readonly accent: string;
  readonly ink: string;
  readonly paper: string;
}

export const DAILY_ART_THEMES: readonly DailyArtTheme[] = [
  { id: "tidal-observatory", name: "Tidal observatory", nameZh: "潮汐观测站", focus: 24, accent: "#16615e", ink: "#142e30", paper: "#eaf5ef" },
  { id: "cobalt-cyanotype", name: "Cobalt cyanotype", nameZh: "钴蓝日光印相", focus: 83, accent: "#214b86", ink: "#172942", paper: "#eef3fa" },
  { id: "orbital-foundry", name: "Orbital foundry", nameZh: "轨道铸造厂", focus: 85, accent: "#9b3b21", ink: "#35241e", paper: "#fff1e4" },
  { id: "desert-transit", name: "Desert transit", nameZh: "赤砂磁悬浮", focus: 24, accent: "#87422f", ink: "#392921", paper: "#fbefe3" },
  { id: "lunar-archive", name: "Lunar archive", nameZh: "月面档案馆", focus: 68, accent: "#43596e", ink: "#202d36", paper: "#f0f3f6" },
  { id: "prismatic-optics", name: "Prismatic optics", nameZh: "棱镜光学台", focus: 76, accent: "#704083", ink: "#30213b", paper: "#f6eff9" },
  { id: "amber-circuits", name: "Amber circuits", nameZh: "琥珀电路", focus: 24, accent: "#805017", ink: "#352b1f", paper: "#fff3db" },
  { id: "polar-radar", name: "Polar radar", nameZh: "极地雷达", focus: 18, accent: "#135968", ink: "#192f37", paper: "#e9f5f4" },
  { id: "paper-cosmos", name: "Paper cosmos", nameZh: "剪纸宇宙", focus: 22, accent: "#454d82", ink: "#24283d", paper: "#f6f2e7" },
  { id: "vermilion-risograph", name: "Vermilion risograph", nameZh: "朱红孔版印刷", focus: 20, accent: "#962f41", ink: "#39212e", paper: "#fceff0" },
  { id: "signal-garden", name: "Signal garden", nameZh: "信号温室", focus: 22, accent: "#42602e", ink: "#253021", paper: "#eff4e6" },
  { id: "nocturne-city", name: "Nocturne city", nameZh: "夜航木版画", focus: 32, accent: "#614776", ink: "#2d283b", paper: "#f3eef6" },
  { id: "abyssal-engraving", name: "Abyssal engraving", nameZh: "深海铜版画", focus: 22, accent: "#396559", ink: "#22352d", paper: "#edf4e9" },
  { id: "basalt-bauhaus", name: "Basalt Bauhaus", nameZh: "包豪斯岩层", focus: 75, accent: "#795318", ink: "#302d28", paper: "#f8f2dc" },
  { id: "cloud-loom", name: "Cloud loom", nameZh: "织锦气象站", focus: 29, accent: "#275764", ink: "#21383b", paper: "#eff5ed" },
  { id: "alpine-contours", name: "Alpine contours", nameZh: "阿尔卑斯等高线", focus: 64, accent: "#34604e", ink: "#20362d", paper: "#f0f5e9" },
  { id: "pixel-causeway", name: "Pixel causeway", nameZh: "像素潮汐堤", focus: 28, accent: "#534d8f", ink: "#272641", paper: "#f4f1fb" },
  { id: "neon-rain", name: "Neon rain", nameZh: "霓虹雨站", focus: 26, accent: "#93404a", ink: "#352b38", paper: "#f8f1f4" },
  { id: "ceramic-relief", name: "Ceramic relief", nameZh: "青釉水渠", focus: 24, accent: "#23665d", ink: "#24372e", paper: "#f2f5e8" },
  { id: "mercury-stream", name: "Mercury stream", nameZh: "流动镜面", focus: 81, accent: "#405c75", ink: "#232d39", paper: "#f0f4f7" },
  { id: "solar-courtyard", name: "Solar courtyard", nameZh: "日光庭院", focus: 28, accent: "#85502b", ink: "#3e3026", paper: "#fcf4e8" },
  { id: "midnight-planetarium", name: "Midnight planetarium", nameZh: "粉彩星象馆", focus: 79, accent: "#5c4d83", ink: "#292c40", paper: "#f4f1f8" },
  { id: "linocut-harbor", name: "Linocut harbor", nameZh: "木刻港湾", focus: 27, accent: "#804625", ink: "#302d24", paper: "#f6efdf" },
  { id: "stained-glass-orbit", name: "Stained glass orbit", nameZh: "彩窗太阳帆", focus: 68, accent: "#355a83", ink: "#24313e", paper: "#edf3f5" },
  { id: "infrared-array", name: "Infrared array", nameZh: "红外天文台", focus: 29, accent: "#884861", ink: "#352a38", paper: "#faeff2" },
  { id: "glacier-core", name: "Glacier core", nameZh: "冰芯切面", focus: 75, accent: "#285d78", ink: "#1e303e", paper: "#edf5f8" },
  { id: "silk-ink-bridge", name: "Silk ink bridge", nameZh: "水墨悬桥", focus: 25, accent: "#476147", ink: "#29362d", paper: "#f1f2e7" },
  { id: "constructivist-tower", name: "Constructivist tower", nameZh: "构成主义电塔", focus: 78, accent: "#88362e", ink: "#362420", paper: "#faefe6" },
  { id: "lunar-quilt", name: "Lunar quilt", nameZh: "月面绗缝", focus: 23, accent: "#514c6e", ink: "#2b2c3b", paper: "#f6f0e9" },
  { id: "thermogram-turbines", name: "Thermogram turbines", nameZh: "风场热像", focus: 78, accent: "#713885", ink: "#34213d", paper: "#fbf0fa" },
  { id: "dichroic-lab", name: "Dichroic lab", nameZh: "二向色光学台", focus: 74, accent: "#366573", ink: "#202f37", paper: "#eef5f5" },
  { id: "fossil-circuit", name: "Fossil circuit", nameZh: "化石与芯片", focus: 27, accent: "#795325", ink: "#372e21", paper: "#faf1e1" },
  { id: "basalt-interferometer", name: "Basalt interferometer", nameZh: "石镶干涉仪", focus: 27, accent: "#645747", ink: "#302e2a", paper: "#f6f3eb" },
  { id: "cloud-chamber", name: "Cloud chamber", nameZh: "云室径迹", focus: 79, accent: "#535962", ink: "#25292d", paper: "#f3f4f5" },
  { id: "coral-bathysphere", name: "Coral bathysphere", nameZh: "珊瑚潜航", focus: 90, accent: "#984d37", ink: "#342b2a", paper: "#fff0e8" },
  { id: "bookcloth-server", name: "Bookcloth server hall", nameZh: "布面压印机房", focus: 12, accent: "#6d5a2c", ink: "#25352b", paper: "#f3f0df" },
  { id: "methane-dunes", name: "Methane dunes", nameZh: "泰坦沙丘", focus: 8, accent: "#8b4d20", ink: "#3c2d1f", paper: "#fff1d7" },
  { id: "butterfly-microscope", name: "Butterfly under the microscope", nameZh: "蝶翼显微镜", focus: 82, accent: "#53519a", ink: "#2b2946", paper: "#f2edfb" },
  { id: "porcelain-orbiter", name: "Porcelain orbiter", nameZh: "青花轨道站", focus: 89, accent: "#355a91", ink: "#27354a", paper: "#f7f3e8" },
  { id: "amber-waveguide", name: "Glass waveguide", nameZh: "玻璃波导", focus: 94, accent: "#8b5b54", ink: "#3b2d2d", paper: "#faf0e9" },
  { id: "aurora-sounding", name: "Aurora sounding", nameZh: "极光探空", focus: 90, accent: "#455d83", ink: "#232f47", paper: "#f0f3fa" },
  { id: "terracotta-archive", name: "Terracotta archive", nameZh: "陶土档案馆", focus: 12, accent: "#9c452a", ink: "#3c2a22", paper: "#fff0e3" },
  { id: "kelp-hydrophone", name: "Kelp hydrophone", nameZh: "海藻水听器", focus: 89, accent: "#53672a", ink: "#2d3825", paper: "#f1f5df" },
  { id: "moire-observatory", name: "Moiré observatory", nameZh: "摩尔纹观测站", focus: 6, accent: "#9a3b30", ink: "#312e29", paper: "#fbefd7" },
  { id: "salt-flat-heliostat", name: "Salt flat heliostat", nameZh: "盐滩定日镜", focus: 94, accent: "#74618d", ink: "#352d43", paper: "#f6eff8" },
  { id: "nacre-antenna", name: "Nacre antenna", nameZh: "珠母天线", focus: 23, accent: "#476b62", ink: "#313d3c", paper: "#f4f1eb" },
  { id: "ion-sail-regatta", name: "Ion sail regatta", nameZh: "离子帆赛", focus: 78, accent: "#846123", ink: "#143c3c", paper: "#faf3dd" },
  { id: "loom-memory", name: "Loom memory", nameZh: "织机记忆", focus: 23, accent: "#934b36", ink: "#152b33", paper: "#f5ede3" },
  { id: "cryovolcanic-plume", name: "Cryovolcanic plume", nameZh: "冰火山羽流", focus: 79, accent: "#525860", ink: "#252a31", paper: "#f2f3f4" },
  { id: "saffron-spore-atlas", name: "Saffron spore atlas", nameZh: "藏红花孢子图谱", focus: 82, accent: "#805826", ink: "#433542", paper: "#f9f0dc" },
];

// Keep published rotations intact when expanding the collection. Append a new effective date and pool size.
export const DAILY_ART_ROTATIONS: ReadonlyArray<{ from: string; count: number }> = [
  { from: "2026-11-28", count: 28 },
  { from: "2026-11-29", count: 40 },
  { from: "2026-11-30", count: 50 },
];

function shuffledCycle(cycle: number, count: number): DailyArtTheme[] {
  const pool = DAILY_ART_THEMES.slice(0, count);
  let state = Math.imul(cycle + 1, 0x9e3779b1) || 1;
  for (let i = pool.length - 1; i > 0; i--) {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    const j = (state >>> 0) % (i + 1);
    [pool[i], pool[j]] = [pool[j]!, pool[i]!];
  }
  return pool;
}

const dayNumber = (date: string) => Date.parse(date + "T00:00:00Z") / 86_400_000;

function cycleForDay(date: string) {
  const rotation = DAILY_ART_ROTATIONS.findLast((r) => r.from <= date) ?? DAILY_ART_ROTATIONS[0]!;
  const offset = dayNumber(date) - dayNumber(rotation.from);
  if (!Number.isInteger(offset)) throw new RangeError("Invalid edition date: " + date);
  const cycle = Math.floor(offset / rotation.count);
  return { order: shuffledCycle(cycle, rotation.count), position: offset - cycle * rotation.count };
}

/** Both surfaces use the edition calendar date (YYYY-MM-DD). Each style appears once per full cycle. */
export function dailyArtForDate(date: string): DailyArtTheme {
  const { order, position } = cycleForDay(date);
  // A first/second swap keeps the last slot of every cycle intact. This avoids an adjacent repeat
  // across midnight at a cycle boundary, including the first day of a new rotation.
  if (position <= 1) {
    const start = dayNumber(date) - position;
    const previousDate = new Date((start - 1) * 86_400_000).toISOString().slice(0, 10);
    if (order[0]!.id === dailyArtForDate(previousDate).id) return order[1 - position]!;
  }
  return order[position]!;
}

export const DAILY_ART_BANNER_WIDTHS = [800, 1600, 3840] as const;
export type DailyArtBannerWidth = (typeof DAILY_ART_BANNER_WIDTHS)[number];

export function dailyArtBanner(theme: DailyArtTheme, width: DailyArtBannerWidth): string {
  return `/media/art/daily-editions/${theme.id}-${width}.webp`;
}

export function dailyArtSrcSet(theme: DailyArtTheme): string {
  return DAILY_ART_BANNER_WIDTHS.map(width => `${dailyArtBanner(theme, width)} ${width}w`).join(", ");
}

export function dailyArtMail(theme: DailyArtTheme): string {
  return `/media/art/daily-editions/${theme.id}-mail-v2.jpg`;
}
