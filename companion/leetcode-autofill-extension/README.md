# Orca LeetCode Code Fill

这是 Orca「力扣刷题」插件的配套扩展，用来同步浏览器中的力扣登录，并把插件复制的代码填入已经打开的力扣编辑器。

## 安装

1. 在 Chrome 或 Edge 打开扩展管理页：Chrome 输入 `chrome://extensions`，Edge 输入 `edge://extensions`。
2. 打开「开发者模式」。
3. 点击「加载已解压的扩展程序」，选择本目录。
4. 登录 `leetcode.cn` 后点击浏览器工具栏中的扩展图标，再点击「同步登录到 Orca」。
5. 回到 Orca 登录页，点击「从剪贴板验证并登录」。
6. 进入任意题目的练习页，点击「复制代码并去力扣测试」。

登录同步只读取 `leetcode.cn` 的 `LEETCODE_SESSION`，将其写入剪贴板供 Orca 的一次用户点击导入；Orca 随后把会话保存到自己的加密 secrets，并在导入成功后清空剪贴板。

代码自动填入只会响应带 `#orca-autofill=javascript` 或 `#orca-autofill=python3` 标记的力扣题目页。它读取一次剪贴板以取得 Orca 刚复制的代码，随后：

1. 在力扣页面切换为 JavaScript 或 Python3。
2. 等待 Monaco 编辑器就绪。
3. 填入代码并留下提示。

扩展不会读取密码或其它网站的数据，不发起来源不明的网络请求，也不会自动点击“提交”。如果剪贴板读取被浏览器拒绝，或力扣更改了页面结构，扩展会显示提示；原代码仍在剪贴板中，可以手动粘贴。
