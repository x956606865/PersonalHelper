# 请求头名称补全验收

在 macOS arm64 打包版使用临时配置，以本机 HTTP 服务记录实际收到的请求和请求头。

| 操作 | 实测结果 |
| --- | --- |
| 在名称栏输入 `aCc` | 就地列出 `Accept`、`Accept-Encoding`、`Accept-Language`，大小写不影响匹配。 |
| 用 ↑↓ 切换到 `Accept-Language` 并按 Tab | 名称填入当前行，焦点进入同行值栏，可直接输入 `zh-CN`。 |
| 在第二行输入 `Ac` 后按 Esc，再手输 `X-Trace-Id` | Esc 收起候选并保留前缀和焦点。自定义名称可正常编辑，Tab 进入值栏。 |
| 在第三行输入 `cach`，点击 `Cache-Control` | 名称填入，焦点进入值栏，可直接输入 `no-cache`。 |
| 点击发送 | 编辑期间服务收到 0 次请求。点击后收到 1 次 GET，三个头各出现一次，值分别为 `zh-CN`、`trace-42` 和 `no-cache`。 |

已通过 `npm run typecheck`、`npm run package` 和 `node scripts/http-header-name-smoke.mjs`。

[打包版候选列表截图](assets/http-header-names/suggestions.png)
