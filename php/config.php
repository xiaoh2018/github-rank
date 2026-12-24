<?php
// 未安装的默认配置：首次打开网站会进入 install.php 安装向导，一步步配置后自动写入并锁定。
// 不要手动改这里的密码字段；已安装的真实配置在 data/config.local.php。
return [
  'installed' => false,
  'site_name' => 'GitHub 热门项目排行榜',
  'site_desc' => '按星标、增速发现近7天/30天最火的开源项目，数据来自 GitHub 官方 API。',
  'base_url' => '',
  'github_token' => '',
  'admin_password' => '',
  'admin_password_hash' => '',
  'fetch_key' => '',
  'db' => ['driver'=>'sqlite','sqlite_path'=>__DIR__.'/data/rank.sqlite',
           'host'=>'localhost','name'=>'','user'=>'','pass'=>''],
];
