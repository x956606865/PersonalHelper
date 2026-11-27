# 工作台输入框焦点验收

2026-11-27 在 macOS arm64 打包版使用独立测试配置运行。复测命令为 `npm run package` 和 `node scripts/field-focus-smoke.mjs`。类型检查 `npm run typecheck` 通过。

| 场景 | 实测结果 |
| --- | --- |
| 环境管理，QA 的 region 本地值为「华南」 | 浅色与深色主题下分别点击，使用 Shift+Tab 离开再按 Tab 回到原字段。四边均为 1px 实线，颜色随主题变化，字段位置、尺寸和值保持一致。 |
| 环境选择器、已保存请求搜索、请求 URL | 聚焦时外层显示细边框，内部输入区域没有第二圈轮廓或阴影。 |
| 导入弹窗的多行编辑器、待办的快捷输入框 | 可正常聚焦，四边使用相同的焦点色。 |

[浅色环境变量](assets/field-focus/light.png) · [深色环境变量](assets/field-focus/dark.png) · [多行输入](assets/field-focus/multiline.png)
