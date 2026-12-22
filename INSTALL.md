# 安装 Vibe Learning

## 选择回答工具

先检查已有安装、用户指定的工具和登录状态。尚未指定时请用户选择。只安装所选工具的依赖，不读取或输出登录令牌，不修改系统代理和默认浏览器。

| 用户选择 | 在仓库根目录运行 | 需要准备 |
|---|---|---|
| 只用 Codex | `node configure.mjs codex` | 已登录的 Codex CLI |
| 只用 DSH | `node configure.mjs dsh` | DeepSeek Harness 和下方桥接插件 |
| 只用 Claude Code | `node configure.mjs claude` | 已登录的 Claude Code CLI |
| DSH 和 Codex | `node configure.mjs both` | 前两项，首次默认 DSH |

## 安装步骤

1. 需要 Node.js 20 或更新版本。Windows 版从 `C:\Program Files\Google\Chrome\Application\chrome.exe` 打开页面。先检查 Chrome 是否存在。
2. 在长期保留的目录运行 `git clone https://github.com/bzjdly/vibe-learning.git`，进入 `vibe-learning`。已有副本先核对远端和改动，干净且远端一致时可用 `git pull --ff-only`。保留本地修改，不覆盖其他版本。运行应用无需安装开发依赖。
3. 按上表执行一条配置命令。以后可重新执行来更换。设置在数据目录的 `agents.json`，环境变量 `VIBE_LEARNING_AGENT` 优先。全新安装未配置时沿用 Claude Code。
4. 配置所选工具，见下节。用 `node book.mjs check examples/linear-algebra.md` 验证课程格式。想体验示例时可运行 `node book.mjs publish examples/linear-algebra.md`。
5. Windows 运行 `node setup-windows.mjs` 创建白底 VL 桌面快捷方式并启动。桌面重定向时先将 `VIBE_LEARNING_DESKTOP` 设为实际桌面路径。不需要快捷方式或在其他系统上运行 `node serve.mjs` 即可。
6. 打开 [本机首页](http://127.0.0.1:4178/)，核对 `/api/home` 的 agents 数组与选择一致。单工具应隐藏菜单，双工具应可切换。使用已有页面时刷新。分别说明页面、登录、真实问答的验证结果。实际提问会消耗额度。

停止服务用 `node serve.mjs stop`。默认数据目录为 `~/.vibe-learning`，可通过 `VIBE_LEARNING_HOME` 指定。不要将该目录复制到代码仓库。测试开发版本用 `npm ci`、`npm test`、`npm run test:reading`，最后一项需要 Chrome，可用 CHROME 指定可执行文件。

## 工具配置

- Codex 用 `codex login status` 检查。默认使用 GPT-6.2 Sol 和 low，按账号可用模型调整 `VIBE_LEARNING_CODEX_MODEL` 和 `VIBE_LEARNING_CODEX_EFFORT`。Windows 若只有 cmd 启动脚本，请将 `VIBE_LEARNING_CODEX_BIN` 设为实际 codex.exe 的完整路径。通过快捷方式启动时需确保进程能继承设置。
- Claude Code 用 `claude --version` 检查安装，并确认已登录。
- DSH 使用本仓库的 `dsh-bridge` 插件。检查当前桌面配置，支持本地插件时直接加载该目录。使用 pnpm 的桌面配置通常位于 `~/.dsh/profiles/desktop/package.json`。备份后把 `vibe-learning-dsh-bridge` 作为依赖链接到 `link:<插件绝对路径>`（使用正斜杠），并将同名字符串加入 `dsh.profile.bundles`，保留其他项。在该配置目录运行 `pnpm install`，重启 DSH 并启用插件。确认 `~/.vibe-learning/dsh-bridge.json` 已生成，不打印内容。默认使用账号的 deepseek-flash 和 low，具体版本取决于账号。配置结构不一致时使用对应版本的插件管理器。
