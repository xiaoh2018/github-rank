<?php require __DIR__.'/lib.php';
// 定时抓取入口：主机 cron 或外部定时访问 fetch.php?key=后台密码
if(($_GET['key']??'')!==cfg()['admin_password']&&php_sapi_name()!=='cli'){http_response_code(403);exit('forbidden');}
header('Content-Type: text/plain; charset=utf-8');
echo '7d: '.fetch_repos(7)."\n30d: ".fetch_repos(30)."\n";
