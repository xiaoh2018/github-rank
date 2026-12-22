<?php
function cfg(){ static $c=null; if($c===null)$c=require __DIR__.'/config.php'; return $c; }
function db(){
  static $pdo=null; if($pdo)return $pdo; $d=cfg()['db'];
  if($d['driver']==='mysql'){
    $pdo=new PDO("mysql:host={$d['host']};dbname={$d['name']};charset=utf8mb4",$d['user'],$d['pass']);
  }else{
    if(!is_dir(dirname($d['sqlite_path'])))mkdir(dirname($d['sqlite_path']),0755,true);
    $pdo=new PDO('sqlite:'.$d['sqlite_path']);
  }
  $pdo->setAttribute(PDO::ATTR_ERRMODE,PDO::ERRMODE_EXCEPTION);
  $pdo->setAttribute(PDO::ATTR_DEFAULT_FETCH_MODE,PDO::FETCH_ASSOC);
  init_db($pdo); return $pdo;
}
function init_db($pdo){
  $pdo->exec("CREATE TABLE IF NOT EXISTS repos(id INTEGER PRIMARY KEY,full_name VARCHAR(191) UNIQUE,description TEXT,language VARCHAR(64),stars INTEGER DEFAULT 0,forks INTEGER DEFAULT 0,url VARCHAR(255),created_at VARCHAR(32),pushed_at VARCHAR(32),period VARCHAR(16),fetched_at VARCHAR(32))");
  $ai=(cfg()['db']['driver']==='mysql')?'INT AUTO_INCREMENT PRIMARY KEY':'INTEGER PRIMARY KEY AUTOINCREMENT';
  $pdo->exec("CREATE TABLE IF NOT EXISTS articles(id $ai,title VARCHAR(255),summary TEXT,body TEXT,created_at VARCHAR(32))");
  $pdo->exec("CREATE TABLE IF NOT EXISTS faqs(id $ai,q VARCHAR(255),a TEXT)");
  if((int)$pdo->query("SELECT COUNT(*) c FROM faqs")->fetch()['c']===0){
    $s=$pdo->prepare("INSERT INTO faqs(q,a) VALUES(?,?)");
    $s->execute(['怎么发现新火起来的开源项目？','看本站近7天榜，按星标排序，数据来自 GitHub 官方 API。']);
    $s->execute(['GitHub热门项目排行榜准吗？','数据来自 GitHub 官方 API，无人工排序、无广告置顶。']);
  }
}
function e($s){return htmlspecialchars((string)$s,ENT_QUOTES,'UTF-8');}
function base_url(){ $b=cfg()['base_url']; if($b)return rtrim($b,'/');
  $https=(!empty($_SERVER['HTTPS'])&&$_SERVER['HTTPS']!=='off'); return ($https?'https':'http').'://'.($_SERVER['HTTP_HOST']??'localhost'); }
function head_html($title,$desc){
  echo '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">';
  echo '<title>'.e($title).'</title><meta name="description" content="'.e($desc).'">';
  echo '<link rel="stylesheet" href="style.css"></head><body><header><h1><a href="index.php">'.e(cfg()['site_name']).'</a></h1>';
  echo '<nav><a href="index.php?period=7">近7天</a> <a href="index.php?period=30">近30天</a> <a href="articles.php">文章</a> <a href="faq.php">问答</a></nav></header><main>';
}
function foot_html(){ echo '</main><footer>数据取自 GitHub 官方 API</footer></body></html>'; }
function fetch_repos($period){
  $days=(int)$period; $since=date('Y-m-d',time()-$days*86400);
  $url='https://api.github.com/search/repositories?q='.urlencode("created:>$since").'&sort=stars&order=desc&per_page=100';
  $h=["User-Agent: php-github-rank","Accept: application/vnd.github+json"];
  if(cfg()['github_token'])$h[]='Authorization: Bearer '.cfg()['github_token'];
  $ctx=stream_context_create(['http'=>['header'=>implode("\r\n",$h),'timeout'=>20]]);
  $json=@file_get_contents($url,false,$ctx);
  if($json===false)throw new Exception('GitHub API 请求失败，检查 Token 和主机出站');
  $data=json_decode($json,true); $pdo=db(); $now=date('Y-m-d H:i:s');
  $pdo->prepare("DELETE FROM repos WHERE period=?")->execute([(string)$days]);
  $s=$pdo->prepare("INSERT OR REPLACE INTO repos(id,full_name,description,language,stars,forks,url,created_at,pushed_at,period,fetched_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)");
  // MySQL 不支持 OR REPLACE 语法差异时改用 REPLACE INTO（SQLite/MySQL 均支持 REPLACE）
  $s=$pdo->prepare("REPLACE INTO repos(id,full_name,description,language,stars,forks,url,created_at,pushed_at,period,fetched_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)");
  $n=0; foreach(($data['items']??[]) as $r){ $s->execute([$r['id'],$r['full_name'],$r['description']??'',$r['language']??'',$r['stargazers_count'],$r['forks_count'],$r['html_url'],$r['created_at'],$r['pushed_at'],(string)$days,$now]); $n++; }
  return $n;
}
