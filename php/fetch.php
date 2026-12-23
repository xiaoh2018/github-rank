<?php require __DIR__.'/lib.php';
// 定时抓取：fetch.php?key=后台密码（GitHub Token 可选，无 Token 走公开 API）
if(($_GET['key']??'')!==cfg()['admin_password']&&php_sapi_name()!=='cli'){http_response_code(403);exit('forbidden');}
header('Content-Type: text/plain; charset=utf-8');
try{ echo '7d: '.fetch_repos(7)."\n30d: ".fetch_repos(30)."\n365d: ".fetch_repos(365)."\nall: ".fetch_repos('all')."\n"; }
catch(Exception $ex){ http_response_code(502); echo $ex->getMessage()."\n"; }
