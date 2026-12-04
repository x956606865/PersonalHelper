# Rei 工作台官网与 macOS 发布

[产品官网](https://x956606865.github.io/PersonalHelper/) 提供可放大的真实界面和 Apple 芯片版下载。首页以订单接口增加游标分页为例，展示统一 AI 模型管理、按项目配置共享 MCP、Agent 维护接口和文档，以及受控的 PostgreSQL 更新。终端日志引用和多功能表格另有实景展示。公开截图使用演示数据。官网源文件在 `website/`，没有第三方字体、分析脚本或外部图片依赖。

## 发布 macOS 版

使用有该仓库推送权限的 Git 账号。更新 `package.json` 和锁文件中的版本号，提交并推送到 origin 后，运行 `npm run release:mac`。此命令将当前已推送的提交快进到发布分支 `release/mac`。也可以推送与包版本相同的 `vX.Y.Z` 标签触发同一流程。首次公开版使用仓库已有版本 0.0.19。

GitHub Actions 的 Apple 芯片 macOS runner 会安装锁定依赖、构建应用、验证签名，并在隔离数据目录用打包版启动两次以核验 SQLite 与持久化。随后创建带「应用程序」快捷方式的 DMG，校验磁盘映像，把 DMG 和 SHA-256 校验文件上传至当前源代码提交对应的 GitHub Release 草稿。核对远端摘要后公开发布。本机曾在上传约 165 MiB 的 DMG 时遇到 HTTP 408，现由 runner 将产物直接上传到 Release。中途失败可在 Actions 页面重新运行原任务；已公开版本保留原资产。日常开发验收仍使用 `npm run package`。

首版使用临时签名，尚未经过 Apple 公证。支持 Apple 芯片和 macOS 13 及以上，首次打开可能受 Gatekeeper 限制。官网的下载入口直接指向最新 Release 中的固定文件名 `ReiPanel-macOS-arm64.dmg`。在下载文件所在目录执行 `shasum -a 256 -c ReiPanel-macOS-arm64.dmg.sha256` 可核对安装包。

## 发布官网

运行 `npm run test:site`，使用本机 Chrome 检查桌面和手机宽度、八个界面、特色入口与目标截图的对应关系、键盘切换、放大与关闭、安装说明和下载入口。验收截图保存在 `docs/engineering/evidence/product-site/`。设置 `REI_SITE_URL` 可在同一脚本中测试线上站点。

更新接口截图时，先运行 `npm run package` 和 `node scripts/product-site-api-capture.mjs`。脚本在隔离的桌面项目中通过 MCP 写入订单接口和两篇关联文档，并实际向本机演示服务发出请求，核对 200 响应与订单编号。将 `.cache/product-site-capture/` 的两张 PNG 转为 WebP，替换官网同名图片。

提交 `website/` 后运行 `npm run deploy:site`，将该目录发布至 `gh-pages` 分支；GitHub Pages 的发布源为此分支的根目录。发布后核对官网可以匿名访问、下载按钮能获取当前安装包，并将下载文件摘要与 Release 比对。

![桌面官网](evidence/product-site/desktop.png)

![手机官网](evidence/product-site/mobile.png)
