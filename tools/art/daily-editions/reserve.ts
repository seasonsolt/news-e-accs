import type { DailyArtTheme } from "@aihot/site/daily-art";

// Working collection only. These themes do not participate in the published daily rotation.
export const RESERVE_DAILY_ART_THEMES: readonly DailyArtTheme[] = [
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
