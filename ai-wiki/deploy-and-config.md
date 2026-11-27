# 运行与配置

> 详细说明见仓库根目录 `README.md`。部署、发布只能由用户手动执行。

## 本地运行

- 安装：`npm run setup`（不要用普通 `npm ci`，原因见 README 与 `docs/engineering/storage-spike.md`）。
- 启动：`npm start`（先 build 再启动）。
- Node：`engines` 要求 >= 22.12.0。

## 数据目录

- 开发：`.local-data/development/`（数据库在 `data/reipanel.sqlite`）。
- 打包版：`~/Library/Application Support/reiPanel/`。
- smoke 测试：通过 `--core-user-data=<绝对路径>` 指定隔离目录。
- 主进程里统一用 `app.getPath('userData')`，三种环境自动跟随。
- 产品的显示名称是“Rei 工作台”（`src/contracts/product.ts`），但数据目录、包标识和包内可执行文件名仍是 `reiPanel`；打包产物在 `out/Rei 工作台-darwin-<arch>/`。
- 应用图标：`build/icon.icns`（打包用）、`build/icon.png`（开发模式的程序坞图标）、`src/renderer/logo.png`（应用内）。都由 `python3 scripts/make-icon.py` 从 `build/icon-source.png` 生成。

## 常用命令

| 命令 | 用途 | 备注 |
|---|---|---|
| `npm run typecheck` | 类型检查 | 可直接运行 |
| `npm run test:contracts` | 契约、Mock、client 测试 | 可直接运行 |
| `npm run test:core` | 核心测试 | 可直接运行 |
| `npm run build` | 全量构建 | 本项目已常驻授权，可直接运行 |
| `npm run package` | 本地桌面打包（供 E2E 验收） | 本项目已常驻授权，可直接运行（正式对外发布仍由用户把关） |
| `npm run test:smoke` / `test:desktop` / `scripts/*-smoke.mjs` | 构建 + 桌面端 E2E 测试 | 本项目已常驻授权；每次开发需运行针对性 E2E 并输出和检视截图以核验 UI |

## 环境变量

暂未发现业务必需的环境变量；服务启动使用用户登录 shell 环境（`main/service-shell.ts`）。
