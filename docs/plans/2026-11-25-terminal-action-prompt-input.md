# 用运维按钮的表单回答交互脚本

编辑运维按钮时，点参数下的「用于回答脚本提示」，填入脚本显示的整行问题，即可用同一表单值生成命令参数并回答该问题。如果脚本只在启动后读取该值，点「添加交互输入」填写提示原文和默认回答。运行前可改回答，并核对 SSH 主机、目录和最终命令。

在本次命令块里，工作台对当前光标所在行做完整文本匹配，忽略行首和行尾空白。每条绑定只使用一次。未配置的问题、已经回答过的问题和原生方向键菜单留给用户操作。密码、验证码等敏感提示沿用终端手动输入。

## macOS 打包版验收

运行 `npm run package` 后执行 `node scripts/terminal-action-smoke.mjs --prompt-input`。两台一次性 Docker SSH 主机在同一目录放置相同脚本，工作台使用隔离配置。

| 操作 | 核对结果 |
|---|---|
| 保存同一个提示的两条绑定 | 表单提示只能绑定一个回答。修正后保存，退出再打开，工具栏按钮和表单绑定均可用。 |
| 在 ops-b 预览后取消 | 脚本执行次数为零。 |
| 把服务改为 checkout-api、行数改为 80，确认运行 | 脚本只收到一个启动参数 checkout-api。随后通过两次标准输入分别收到 checkout-api 和 80。 |
| 脚本询问是否保存 | 未手动输入前没有回答记录。键盘选择 n 后继续。 |
| 同一脚本再次询问服务名 | 一直等到手动输入 manually-reviewed，脚本读到该值并正常退出。 |
| 在该窗格的新命令中再次询问服务名 | 新命令等待手动输入并读到 manual-only。原窗格仍有草稿。ops-b 脚本只启动一次，ops-a 为零次。 |

原有运维按钮场景用 `node scripts/terminal-action-smoke.mjs --check-only` 回归。本机默认值和 SSH 端包含空格、中文及单引号的参数均正确，键盘确认和原草稿通过检查。

[运行前的表单](assets/macos-terminal/action-prompt-input/preview.png) · [键盘接手未配置的问题](assets/macos-terminal/action-prompt-input/manual.png)
