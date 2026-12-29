# 力扣刷题 · LeetCode Practice 2.0

一个运行在 Orca 右侧栏里的在线力扣练习插件。插件不再内置题库、参考解或本地判题器；登录后的题单、题目、运行结果、提交结果和完成进度都来自力扣线上服务，思路与答案由用户配置的 AI 导师按最优复杂度生成。

## 功能

- 首次打开先进入力扣登录页；账号密码只在 `leetcode.cn` 官方页面输入，插件不接收密码。
- 从官方热题 100 学习计划在线读取题单，支持搜索、难度和专题筛选。
- 在线读取中文题目与提示；思路区只展示 AI 导师的最优时间复杂度/空间复杂度白话讲解，题解区只展示与之对应的 JavaScript / Python 3 答案。
- 在题解代码中选中一段后，选区旁会出现 AI 老师图标；点击后用 150～300 字的短气泡结合生活化画面解释这段代码，可关闭、重新打开和缓存。
- 算法思路里的 LaTeX 公式会排版为可读数学样式，包括斜体变量、上下标、分数、根号、运算符和多行分段公式。
- 内置 JavaScript / Python 3 代码编辑器，提供语法高亮、行号、括号与引号补全、块自动缩进、Tab / Shift+Tab、注释切换、撤销、动态补全和快捷模板。
- 「在线运行」通过 LeetCode MCP 的 `run_code` 在力扣服务端执行，不产生正式提交记录。
- 「正式提交」通过 `submit_solution` 进入力扣完整隐藏测试并创建提交记录；按钮需要二次确认。
- 完成进度通过力扣账号在线读取。草稿、所选题目和编辑器设置仍只保存在本机。

## 登录与 LeetCode MCP

插件通过固定版本 `@jinzcdev/leetcode-mcp-server@1.5.1` 的 stdio MCP 服务访问力扣，使用以下工具：

- `get_user_status`：验证登录会话
- `run_code`：线上运行，不产生正式提交
- `submit_solution`：正式提交完整隐藏测试
- `get_problem_progress`：读取账号完成进度

首次使用 MCP 时，`npx` 会下载该固定版本到 npm 缓存，因此本机需要 Node.js、npm、网络和可执行的 `npx`。可用 `LEETCODE_MCP_NPX` 指定 `npx` 路径。

### AI 导师配置

题库导航右侧的 `AI` 标记用于配置 OpenAI 兼容模型接口。内置 DeepSeek、OpenAI 和自定义接口预设。API Key 保存到 Orca 加密 secrets；接口地址和模型名称存入插件普通存储。

生成内容只包含题目约束下的最优方案：一句话本质、白话核心想法、逐步执行、手走例子、为什么最优以及最优时间和空间复杂度。对应 JavaScript/Python 代码会先通过 LeetCode MCP `run_code` 的公开样例校验；失败时自动要求模型修复一次，仍失败则不缓存并显示错误。

力扣没有公开的 OAuth 或密码登录接口，因此登录采用浏览器扩展桥接流程：

1. 安装并加载 `companion/leetcode-autofill-extension` 扩展。
2. 在插件登录页点击居中的连接开关。worker 启动只监听 `127.0.0.1` 的两分钟临时服务，并打开一次性本机桥接页。
3. 配套扩展通过固定公钥 ID 和 `externally_connectable` 直接接收本机页面的消息。如果浏览器已登录，扩展立即回传会话；否则把该标签页导航到力扣官方登录页，监听 `LEETCODE_SESSION` 写入并自动回传。
4. worker 通过 MCP 验证后把会话保存到 Orca 加密 secrets，右侧自动进入题库。

连接端在首次成功使用、两分钟超时或退出登录时关闭。手动复制或粘贴会话只保留在高级兜底区域。会话属于账号凭据，不应发送到聊天、写入仓库或提交到日志。

## 自动填入力扣编辑器（可选）

同一配套扩展还可以在跳转后自动填入代码：

1. 在 `chrome://extensions` 或 `edge://extensions` 打开开发者模式。
2. 点击「加载已解压的扩展程序」，选择 `companion/leetcode-autofill-extension`。
3. 在练习页点击「复制代码并去力扣测试」。

插件会先复制代码，再启动只监听 `127.0.0.1` 的一次性桥接页，把题目、语言和代码直接交给扩展。扩展会把标签页导航到对应力扣题目并写入 Monaco 编辑器，不依赖 URL 标记或页面读取剪贴板。它不会自动提交。未安装扩展时，代码仍已复制到剪贴板，可以手动粘贴。

## 权限与隐私

- `storage:own`：保存编辑器草稿、面板状态和会话内在线缓存。
- `secrets:own`：通过 Orca 加密 secrets 保存 `LEETCODE_SESSION`。
- `trusted-worker`：启动本机 MCP 子进程并通过 stdio 通信。
- 扩展权限仅涉及 `leetcode.cn` / `leetcode.com` 的题目页、写入剪贴板（登录兜底）和 `leetcode.cn` 会话 Cookie。自动填入代码通过一次性本机桥接和扩展 session 传递，不写入持久存储。

插件不会自动点击「正式提交」。提交属于有外部副作用的操作，每次都需要在界面中二次确认。

## 开发检查

```sh
npm install
npm run typecheck
/Applications/Orca.app/Contents/Resources/bin/orca plugin test . --json
/Applications/Orca.app/Contents/Resources/bin/orca plugin validate . --json
```

自动化测试使用本地 fake MCP 子进程验证登录、`run_code`、`submit_solution`、进度和解析逻辑，不访问真实账号；真实 MCP 协议另以公开工具握手验证。

## 线上来源与限制

- 题单：`https://leetcode.cn/studyplan/top-100-liked/`
- 题目正文与代码模板：力扣中国站公开 GraphQL 接口
- 运行、提交和进度：LeetCode MCP 调用的力扣线上接口
- 思路与答案：用户配置的 OpenAI 兼容模型服务
- 社区 MCP 和力扣内部接口不是官方稳定协议；力扣改版、Cookie 过期或 MCP 发布新版本时可能需要更新适配。

