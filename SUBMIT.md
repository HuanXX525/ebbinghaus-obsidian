# 社区插件提交条目

将以下内容添加到 `obsidian-releases` 仓库的 `community-plugins.json` 文件**末尾**：

```json
{
  "id": "ebbinghaus",
  "name": "Ebbinghaus Review Assistant",
  "author": "note-tools",
  "description": "Scan headings as knowledge points and review them following the Ebbinghaus forgetting curve.",
  "repo": "你的GitHub用户名/ebbinghaus-obsidian"
}
```

> **注意**：`repo` 字段请替换为你实际的 GitHub 仓库路径（不含 `https://github.com/`）。

## 提交清单

- [ ] GitHub 仓库已创建，包含 `main.js`、`manifest.json`、`styles.css`、`README.md`、`LICENSE`
- [ ] GitHub Release 已创建，tag 与 `manifest.json` 中 `version` 一致（不加 `v` 前缀）
- [ ] Release 中已上传 `main.js`、`manifest.json`、`styles.css` 三个文件
- [ ] 已 Fork `obsidianmd/obsidian-releases`
- [ ] 已在 `community-plugins.json` 末尾添加上述条目
- [ ] 已创建 PR 并填写官方模板 Checklist
