# 在线简历与本人导出

在私有内容仓库的 `resume/resume.md` 中维护简历。保存并推送到 `main` 后，等待私有 Actions 的简历发布步骤成功，再访问博客的 `/resume/`。用 `publish: false` 明确撤回已上线简历。编辑或保存文章草稿沿用独立的发布流程。

`/resume/owner/` 接受专用导出口令。解锁后，浏览器在本机生成包含本人姓名和手机号的 PDF。口令为 32 字节随机值的无填充 Base64URL 表示，设置为私有仓库 Actions Secret `RESUME_EXPORT_KEY`。该值应放在本人密码管理器。更新 Secret 后执行一次写作后台的重建动作。已下载或历史公开产物中的加密数据仍可能由旧口令解锁。

简历 DSL 用 Markdown 标题和列表。邮件地址放在 H1 后的单独一行，下一段写简介。H2 分板块；H3 写公司及任职时间，使用「 · 」分隔；H4 写项目。正文可用普通段落、无序列表、加粗、斜体与 HTTPS 链接。首部用 `resumeVersion: 1`、`publish: true`、`publicName` 和带引号的 `ownerPhone`。在 H1 写真实姓名，公开页面使用 `publicName`，PDF 解锁后使用 H1 的姓名及 `ownerPhone`。分支及构建产物只从批准发布的文档生成。

PDF 中文字体来自 [Noto Sans SC](https://github.com/google/fonts/tree/2894aab31764f10f29c421bdfd2340d3b382d384/ofl/notosanssc)。Regular 和 Bold 从上述版本的变量 TrueType 字体实例化至 400、700，随字体一同分发 SIL OFL 许可。 构建时按公开简历需要的字形生成子集，加入固定的数字与联系方式标点。浏览器嵌入该子集，避免运行时重复裁剪字体。

## 在网页和 PDF 中隐藏内容

在私有 Markdown 中用独立的 `::: hidden` 和 `:::` 行包住一条经历、一个段落或整个标题板块：

```markdown
::: hidden
- 这条经历保留在私有源稿。
:::
```

隐藏标题时，把标题、正文和所有下级标题一起包住。结束标记后从同级或更高级的标题继续，也可直接结束简历。隐藏内容从网页和 PDF 共用的数据中移除。删除首尾标记即可恢复。未闭合或只包住标题的标记会阻止发布，线上保留上一版。
