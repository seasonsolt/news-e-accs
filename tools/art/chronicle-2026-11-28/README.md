# 加速史与栏目插图 · 2026-11-28

[打开重绘工作页](review.html)，可对照改前和当前原画、查看桌面与手机截图，并播放横竖版开场片。

后续十二项原画的新旧对照见 [2026-11-29 工作页](../chronicle-2026-11-29/review.html)。

两轮共绘制六张历史插图和四张栏目横幅。内置 imagegen 的原始输出在 [plates/](plates/)，逐图提示词在 [prompts/](prompts/)。历史插画采用各自年代的画风。四张栏目横幅采用近未来实验室的材质和光线。

| 条目 | 画面与取景 |
|---|---|
| [Intel 4004](plates/intel-4004-v2.png) | 打印计算器电路板上的长方形陶瓷封装，两条长边各八针。[Intel 4004 规格](https://download.intel.com/newsroom/2021/data-center/4004-infographic.pdf) |
| [太空时代](plates/space-age-v2.png) | 从月面看宇航员、登月舱和远处的地球。纪元始于 1957 年。开场片为这一幕标注 1969 年首次载人登月。[NASA 月面活动资料](https://www.nasa.gov/missions/apollo/apollo-11-mission-overview/) |
| [牛痘接种](plates/smallpox-vaccination-v2.png) | 以乡村水彩表现医生和男孩，视觉中心落在照看手臂的动作，窗外的牛交代背景。[英国科学博物馆人物资料](https://collection.sciencemuseumgroup.org.uk/people/cp37470/edward-jenner) |
| [首张黑洞照片](plates/black-hole-image-v2.png) | M87 环状成像出现在控制室的屏幕上，窗外呈现普通暮色与射电天线。橙环为原创插画中的科学示意。[ESO 发布说明与观测图](https://www.eso.org/public/news/eso1907/) |
| [人类首次进入太空](plates/gagarin-v2.png) | 用六十年代海报表现舱内宇航员透过圆窗看地球的单一视点。[NASA 东方一号飞行记录](https://www.nasa.gov/image-article/april-1961-first-human-entered-space/) |
| [活字印刷](plates/movable-type-v2.png) | 宋代工坊中的手、胶泥活字和铁框构成排字近景。[《梦溪笔谈》活字条目英译](https://asiacenter.harvard.edu/sites/default/files/2023-06/shengua_app3.pdf) |
| [前沿](plates/frontier-test-bench.png) | 三块读数面板让读者比较同一基准下的三条响应曲线。 |
| [产品](plates/product-prototype-lab.png) | 手持镜头模组对准原型机接口，呈现产品正在装配的瞬间。 |
| [论文](plates/papers-research-plate.png) | 论文图版、剖面和实物标本占据横幅右侧。 |
| [教程](plates/tips-assembly-guide.png) | 镊子、分解图和待装配的编码盘共同说明下一步操作。 |

《加速史》使用 800、1600 宽普通 WebP、800、1600 宽增强版、3840 宽增强版与配套深度图。增强图的原文件和输出摘要记录在[高清素材清单](../chronicle-upscale-2026-10-27/manifest.json)中。开场片的源图及取景在 [make-media.sh](../../make-media.sh)。四张栏目图的两档 WebP 可以在仓库根目录运行 `bash tools/make-art.sh tools/art/chronicle-2026-11-28/plates` 导出。

GPT-5 的铁路道岔、电脑操作的虚线手示意和社交网络的数码相机群像已由[前次重绘](../chronicle-redraw-2026-11/README.md)接入主线，本次复核沿用。
