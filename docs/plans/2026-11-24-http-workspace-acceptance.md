# 重开工作台后恢复 API 请求标签和草稿

在 macOS arm64 打包版中使用临时工作台配置和两个独立的回环 HTTP 服务，分别代表本机和 QA。通过工作台正常退出并使用同一配置重开。服务端记录每次收到的请求及正文。

| 操作 | 核对结果 |
| --- | --- |
| 在 QA 的「查订单」把 status 从 all 改成 failed，停用 debug=1 | 重开后该标签仍使用 QA，status 为 failed，debug 保留原值并保持停用。 |
| 在本机的「创建订单」留下未完成的多行 JSON，用键盘将光标放到 count 的值处 | 重开接口模块时，标签顺序仍是「查订单」「创建订单」，当前标签为「创建订单」，正文编辑器获得焦点，光标起止位置均为 29，可直接输入 3。 |
| 切换标签核对草稿，再手动发送「创建订单」 | 重开和切换期间两端收到 0 次请求。发送后本机收到 1 次 POST /orders，原始正文与补完的多行 JSON 逐字一致；QA 总计 0 次。两条已保存请求的模板仍与验收前一致。 |
| 新建未命名的上传标签，选择「中文 附件.txt」，退出并移除临时源文件后重开 | 未命名标签、files 字段和文件名恢复，显示「待选择」，发送按钮禁用。关闭该标签再退出重开，只剩原有两个标签。 |

恢复时加载请求草稿。环境和鉴权保存引用，发送时按该标签的环境解析。上一轮响应可在请求历史中查看；上传文件需重新选择。

## 复现

运行 `npm run typecheck`、`npm run package`、`node scripts/http-workspace-smoke.mjs`。验收脚本创建独立配置并在结束时清理两个测试服务。

[恢复编辑位置](assets/http-workspace/restored.png) · [QA 参数草稿](assets/http-workspace/qa-draft.png) · [恢复的上传字段](assets/http-workspace/reselect-file.png)
