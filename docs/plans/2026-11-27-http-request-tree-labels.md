# 已保存接口树的名称与 method

已保存请求的名称占用行内可用宽度，长名称可以自然换行。method 和示例数量排在名称下方。展开示例、点击请求和行菜单仍有各自的操作位置。

打包版在 1480 和 1190 像素宽的窗口中，用三级文件夹下的 GET、PATCH、DELETE 三个请求实测。六次布局检查均确认 method 的文字只占一行，完整中文名称在当前行内可见。点击 DELETE 请求后，编辑器显示了对应接口的完整名称。

[常规窗口的接口树](assets/http-request-tree-labels/tree-1480.png) · [较窄窗口的接口树](assets/http-request-tree-labels/tree-1190.png)

复测命令为 `node scripts/http-request-tree-labels-smoke.mjs`。脚本使用临时配置。
