<?php require __DIR__.'/lib.php';
// 定时抓取：fetch.php?key=安装时生成的抓取 key（旧版兼容后台密码）
$key=$_GET['key']??'';$ok=(!empty(cfg()['fetch_key'])&&hash_equals(cfg()['fetch_key'],$key))||check_admin_password($key);
if(!$ok&&php_sapi_name()!=='cli'){http_response_code(403);exit('forbidden');}
header('Content-Type: text/plain; charset=utf-8');
try{ echo '7d: '.fetch_repos(7)."\n30d: ".fetch_repos(30)."\n365d: ".fetch_repos(365)."\nall: ".fetch_repos('all')."\n"; }
catch(Exception $ex){ http_response_code(502); echo $ex->getMessage()."\n"; }
