# v371 排查发现

## 页面来源

- 用户真实入口是首页 SPA：`/?page=articles&post=tech%2F1`。
- 静态文章页 `/articles/tech/1.html` 只是 SEO/直达壳，不能代替 SPA 验证。
- 生产 raw `main/index.html` 当前仍是旧 SPA：有 `artDlgBody`，没有 `.adl-doc`。

## 布局问题

- 旧 SPA 使用全屏 dialog、720px 正文、顶部目录和内层滚动，未满足 660/238。
- 移动端目录需要作为正文后的辅助区域，默认收起。
- 1294px 后台文章表是实际用户宽度，原先不在门禁中；操作列按钮会被压碎或裁掉。
- 后台卡片外层 `.card` 的宽度与表格列预算必须分开验证，不能只看按钮是否彼此重叠。

## 验证工具问题

- `scripts/debug-admin-width.mjs` 原先把 CDP 的 `{result:{result:{value}}}` 取错，等待条件永远不生效。
- `dev-server.mjs` 启动时复制 `worker.js`；修改后不重启，截图会继续使用旧 CSS。
- 这类假验证会制造“已修复”的错误结论，必须在发布记录中明确。
