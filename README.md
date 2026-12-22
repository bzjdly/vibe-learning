<img src="assets/vl.svg" width="88" alt="VL">

# Vibe Learning · 教材版

把一本教材变成可以逐节阅读、随时划词追问的课程。你也可以直接问一个问题，让 AI 一边讲一边画图。

## 让 Agent 帮你安装

复制下面这句话，发给能在电脑上运行命令的 Agent。

> 请安装 https://github.com/bzjdly/vibe-learning 。先读仓库的 INSTALL.md，检查本机已登录的回答工具，让我选择只用 Codex、只用 DSH、只用 Claude Code，或 DSH 和 Codex 双工具。只配置我选的工具，保留已有课程和问答，启动后验证页面。

只用一个工具时，页面不会显示切换菜单。双工具模式下，切换后会开始新对话，旧回答依然可以阅读和划词。

[手动安装及修改选项](INSTALL.md) · [给 Agent 的备课说明](docs/教材备课与使用.md) · [线性代数示例](examples/linear-algebra.md)

## 开始学习

1. 把书名、版次和目录发给 Agent，有对应的 PDF 也可以提供。请它按备课说明整理完整大纲和每个知识点的核心讲义，检查后发布到本机。
2. 在首页打开课程，按目录跳转或逐步阅读。翻页只记录位置，不会把这一节标为已掌握。
3. 遇到难点选中文字，要求解释、推导或举例。还可以在回答里继续划词。

课程和问答默认保存在本机 `~/.vibe-learning/`。阅读已备好的讲义无需调用模型。提问和开题会将相关材料发送给选定工具，使用自己的账号额度。从 DSH 对话启动学习会带入当前会话的可见文字，详见[桥接说明](dsh-bridge/README.md)。

基于 [Tasihi89/vibe-learning](https://github.com/Tasihi89/vibe-learning) 扩展，保留原作者署名及 [MIT 许可](LICENSE)。
