# 内置年度快照

获取与核对时间：2026-10-19T17:01:18.000Z（北京时间／台北时间 2026-10-20）。

原始 JSON 来自 [NateScarlet/holiday-cn](https://github.com/NateScarlet/holiday-cn)，以其 [MIT 许可](LICENSE) 分发，文件保留 `$id`、`$schema` 和原公告链接。运行时只保留标准化业务数据；`../holiday-seeds.ts` 的 SHA-256 按标准化 JSON 计算。

| 年份 | 获取地址 | 官方依据 | 核对结果 |
| --- | --- | --- | --- |
| 2025 | https://raw.githubusercontent.com/NateScarlet/holiday-cn/master/2025.json | [国办发明电〔2024〕12号](https://www.gov.cn/zhengce/zhengceku/202411/content_6986383.htm)，[国务院公报](https://www.gov.cn/gongbao/2024/issue_11726/material/gwygb202433.pdf) | 公告全部放假区间和 5 个补班日逐日匹配，共 33 条 |
| 2026 | https://raw.githubusercontent.com/NateScarlet/holiday-cn/master/2026.json | [国办发明电〔2025〕7号](https://www.gov.cn/zhengce/zhengceku/202511/content_7047091.htm)，[北京市政府转载](https://www.beijing.gov.cn/fuwu/bmfw/sy/jrts/202511/t20251104_4258838.html) | 公告全部放假区间和 6 个补班日逐日匹配，共 39 条 |

核对使用官方公告正文／官方转载中的日期区间展开，与下载文件的每个日期及休息标志比较。此核对只证明当前内置快照；后续自动获取会执行结构及范围校验，不声称已人工核对未来下载内容。第三方数据若有事实错误，需要依据原公告修订上游并刷新。

不内置尚未核对的未来年度。12 月普通日期是否已确认还取决于次年公告是否在缓存中。内置数据只填充缺失年度，不覆盖下载过的年度修订。
