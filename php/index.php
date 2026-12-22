<?php require __DIR__.'/lib.php';
$period=($_GET['period']??'7')==='30'?'30':'7';
try{ $rows=db()->prepare("SELECT * FROM repos WHERE period=? ORDER BY stars DESC LIMIT 100"); $rows->execute([$period]); $rows=$rows->fetchAll(); }
catch(Exception $ex){ $rows=[]; }
head_html("近{$period}天 GitHub 最火的开源项目有哪些？ - ".cfg()['site_name'],cfg()['site_desc']);
echo '<h2>近'.e($period).'天热门项目</h2>';
if(!$rows)echo '<p>暂无数据。填好 config.php 的 Token 后访问 fetch.php 抓取，或在后台点抓取。</p>';
echo '<ol class="rank">';
foreach($rows as $r){ echo '<li><a href="'.e($r['url']).'" rel="nofollow">'.e($r['full_name']).'</a> ★'.(int)$r['stars'].' '.e($r['language']).'<br>'.e($r['description']).'</li>'; }
echo '</ol>';
$arts=db()->query("SELECT * FROM articles ORDER BY id DESC LIMIT 5")->fetchAll();
if($arts){ echo '<h2>最新文章</h2><ul>'; foreach($arts as $a)echo '<li><a href="article.php?id='.(int)$a['id'].'">'.e($a['title']).'</a></li>'; echo '</ul>'; }
foot_html();
