# 工作台聊天接入

终端命令块的对话需要随块恢复，起草命令是一次性预览，设置页只需要一段示例回答。这三个入口按需组合 `src/renderer/chat/` 下的能力。对话可以放在弹框、侧栏或页面中。

| 接入时要决定的事 | 负责的位置 |
| --- | --- |
| 对话属于哪个对象、关闭后保留多久 | 业务模块持有稳定的 `ChatConversation`。例如命令块持有自己的会话，起草弹框每次新建会话。 |
| 本轮要把哪些数据给模型 | 模块构造有类型的 AI action。主进程检查权限、读取数据、组装提示词并决定可以使用的工具。 |
| 服务、模型、思考强度 | `useChatModels` 和 `ChatModelFields` 使用已有账号和模型目录，按服务记住选择。会话已有的有效选择优先。 |
| 如何发送、追问、接收和取消 | `useChatConversation` 管理回答状态，只把已完成的轮次交给下次请求。底层 `useChatGeneration` 按请求 ID 接收文本，卸载时取消本次生成。只需要一次生成时可直接用底层 hook。 |
| 消息如何显示和输入 | `ChatComposer` 管回车发送、Shift+回车换行及输入法选词。`ChatTranscript` 管滚动跟随，`ChatTurnMessage` 显示一轮问答，`ChatMessage` 可独立显示流式 Markdown。 |
| 回答可以触发什么操作 | 模块在对应回答下渲染操作。终端解析建议命令并提供「填入草稿」，执行仍由用户在终端确认。 |

## 接入一个新模块

1. 先确定会话所属对象和生命周期。需要追问时，把同一个会话对象传给 `useChatConversation` 和 `useChatModels`。
2. 在 `src/contracts/ai.ts` 定义这个场景实际需要的请求字段，在主进程实现相应的权限检查和 Pi 调用。终端的目录信任、AGENTS.md 和文件工具由终端请求启用。
3. 在模块容器里组合所需组件。发送前完成本模块的确认，再调用 `respond(question, history => action)`。如需回填或修改业务数据，在对应消息内放置显式操作。
4. 在隔离配置中用测试凭据验证该场景的请求内容、关闭与恢复，以及用户确认前后的业务状态。现有打包版回归入口是 `npm run test:ai:packaged`。

当前主进程通过 `AiSettingsHost.busy` 串行处理生成、模型探测等操作。各模块可以复用界面与请求代码，同时生成多路回答需要单独设计主进程调度和凭据刷新。

## 打包版验证

用隔离配置与本机测试服务运行 `npm run test:ai:packaged`。设置页分别经 ChatGPT 和自定义 API 的测试接口显示分段到达的文本及行内代码，点击「停止生成」后保留已收到的文字。终端验证了两轮追问、块之间的历史隔离、80 项列表的滚动、模型与思考强度、取消信任后还原草稿，以及使用项目文件起草命令。[设置页示例回答](evidence/shared-chat-settings.png) · [终端命令块对话](../plans/assets/macos-terminal/ai-chat-message.png)
