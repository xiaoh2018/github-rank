# PHP GitHub 热门项目榜单站（最小版）

上传全部文件到虚拟主机网站根目录。

1. 改 `config.php`：填 `github_token`、改 `admin_password`。
2. 数据库默认 SQLite（data/ 需可写）；用 MySQL 改 config 的 db 段。
3. 打开 `admin.php` 登录，点「抓取榜单」。
4. 定时抓取：主机计划任务或外部定时访问 `fetch.php?key=你的后台密码`，建议每 3 小时。
5. SEO 入口：`sitemap.php`、`llms.php`、`robots.txt`；问答页带 FAQ 结构化数据。
6. 绑域名后在 config 填 `base_url`。

注意：无 Token 抓取按共享 IP 限 60 次/小时，虚拟主机必须带 Token。
