# Chronicle 插画 · 2026-12（2026 第四季度关键节点）

六张原创 3:2 场景插画（1536×1024），使用内置 Nano Banana 图像生成绘制，保存在 `moments/`，完整提示词在 `prompts/`。均为按当年视觉语汇绘制的编辑概念图，不是新闻现场照片或产品界面截图。事实依据与措辞边界见[第四季度核查记录](../../../docs/chronicle/q4-2026-additions.md)。

| 里程碑 ID | 画风 | 构图 |
|---|---|---|
| `genie-4` | 微缩剧场摄影 | 暗色石台上的无边界微缩山谷，河面升起琥珀色声波涟漪，右侧背影俯身时山谷由暮雨实时化为晴雪 |
| `anthropic-ipo` | 当代财经纪实建筑摄影 | 黎明湿润广场对面的交易所弧形玻璃幕墙泛起抽象光带，一层大厅中央矗立一列黑色服务器机柜 |
| `lean-riemann-formalization` | 古典铜版蚀刻与形式逻辑树 | 复平面波纹上延伸至地平线的金色临界线，上方升起哥特拱肋般汇入三块基石的形式化证明树 |
| `joint-crypto-disclosure` | 暗房微距静物摄影 | 冷青与暖珀两束检视光交汇在带细微裂纹的椭圆环光学玻璃铜锁芯上，后方置一枚完好的晶格多面体 |
| `starship-full-recovery` | 2020 年代黎明长焦航天摄影 | 海岸黎明中发射塔机械臂夹住带灼烧隔热瓦的上面级飞船，近旁台架上直立着同次回收的一级助推器 |
| `tesla-cybercab-delivery` | 当代清晨纪实街头摄影 | 橡树街区住宅路边停靠敞开蝶翼门的双座暖金色轿跑，舱内无方向盘与踏板，车主背影端杯驻足端详 |

## 复现与派生图生成

1. 原图统一归一化为无水印 `1536×1024` PNG（`tools/art/chronicle-2026-12/moments/<id>.png`）。
2. 生成标准 800 / 1600 WebP 与深度视差图：
   ```bash
   for id in genie-4 anthropic-ipo lean-riemann-formalization joint-crypto-disclosure starship-full-recovery tesla-cybercab-delivery; do
     cwebp -quiet -q 76 -resize 1600 0 tools/art/chronicle-2026-12/moments/$id.png -o apps/web/public/media/art/moments/$id-1600.webp
     cwebp -quiet -q 76 -resize 800 0 tools/art/chronicle-2026-12/moments/$id.png -o apps/web/public/media/art/moments/$id-800.webp
   done
   uv run tools/make-depth.py apps/web/public/media/art/moments
   rm -f apps/web/public/media/art/moments/*-hd-depth.webp
   ```
3. 更新 `tools/art/chronicle-upscale-2026-10-27/manifest.json` 后运行 Real-ESRGAN `realesrgan-x4plus` 放大生成 `3840` 与 `hd-{800,1600}`：
   ```bash
   python3 tools/upscale-chronicle.py tools/art/chronicle-upscale-2026-10-27/manifest.json \
     --binary ~/Applications/realesrgan/realesrgan-ncnn-vulkan --state-dir .data/chronicle-upscale-2026-12 \
     --only genie-4 --only anthropic-ipo --only lean-riemann-formalization \
     --only joint-crypto-disclosure --only starship-full-recovery --only tesla-cybercab-delivery
   ```
