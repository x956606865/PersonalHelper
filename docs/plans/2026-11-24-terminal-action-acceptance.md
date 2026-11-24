# 终端运维按钮验收

「终端工具 → 新增运维按钮」可以直接保存命令或脚本调用。已有常用命令也可以在工具菜单中固定，或在编辑时勾选「固定到终端工具栏」。按钮沿用常用命令的名称、参数标记及默认值，参数支持文本、数字和单选。点击按钮后核对主机、目录和最终命令，点击「在新窗格运行」才启动。运行需要集成 zsh，新窗格工作目录与预览一致才会提交命令。

## macOS 打包版实测

在隔离配置中通过界面创建「查看服务日志」，将服务设为单选、行数设为数字、关键词设为文本。正常退出并重开后，工具栏仍有具名按钮，参数配置保留。在本机临时目录运行一次，脚本读取到三个默认值和预览中的工作目录，键盘回答后退出码为 0。

两台 Docker SSH 主机 ops-a 与 ops-b 各自提供同路径的脚本。脚本将启动次数、参数个数、每个参数以及工作目录写入各自主机的测试文件，随后在前台等待回答。

| 操作 | 实际结果 |
|---|---|
| 在 A 打开再取消；切到 B 填参数后取消 | 两台主机的启动记录均为空，B 的半条草稿保留。 |
| 在 B 选择服务、修改行数及关键词，核对后运行 | 仅 B 启动一次。接收的 3 个参数依次为 `api worker`、`50`、`台北's logs`，工作目录为 `/srv/services`。 |
| 脚本等待确认时，在新窗格用键盘选择并提交 | 脚本收到 `y`，输出归入预览命令对应的块，退出状态为 0。 |
| 回到 B 原窗格 | 草稿 `echo ops-b-draft` 可继续追加 `-continued`。 |

[工具栏](assets/macos-terminal/actions/toolbar.png) · [参数与预览](assets/macos-terminal/actions/preview.png) · [脚本等待输入](assets/macos-terminal/actions/interactive.png) · [命令块与原草稿](assets/macos-terminal/actions/result.png)

## 复测

使用本地镜像 `reipanel-ssh-draft-smoke:local`，或通过 `REI_ACTION_IMAGE` 指定兼容的 SSH 测试镜像。验收使用临时 SSH 密钥和工作台配置。

```sh
npm run package
node scripts/terminal-action-smoke.mjs
node scripts/terminal-smoke.mjs --packaged --saved-command-multi
```

原有常用命令的多参数标记、重开、Tab 逐项替换、旧格式读取和普通补全回归通过。另以本机 zsh 核对了 48 组参数引用组合，包括空值、反斜杠、引号、换行和中文。
