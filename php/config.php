<?php
// 配置：填 GitHub Token（5000次/小时）和后台密码后改名保留。不要把 Token 发给任何人。
return [
  'site_name' => 'GitHub 热门项目排行榜',
  'site_desc' => '按星标、增速发现近7天/30天最火的开源项目，数据来自 GitHub 官方 API。',
  'base_url' => '', // 如 https://example.com 留空自动识别
  'github_token' => '', // 必填：GitHub Settings > Developer settings > Personal access tokens
  'admin_password' => 'change-me', // 必改
  // 数据库：默认 SQLite 免配置；用 MySQL 时填下面并把 driver 改 mysql
  'db' => ['driver'=>'sqlite','sqlite_path'=>__DIR__.'/data/rank.sqlite',
           'host'=>'localhost','name'=>'','user'=>'','pass'=>''],
];
