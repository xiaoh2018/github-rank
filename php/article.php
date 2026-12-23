<?php require __DIR__.'/lib.php';
$s=db()->prepare("SELECT * FROM articles WHERE id=?"); $s->execute([(int)($_GET['id']??0)]); $a=$s->fetch();
if(!$a){ http_response_code(404); head_html('未找到',''); echo '<div class="empty">文章不存在</div>'; foot_html(); exit; }
head_html($a['title'].' - '.cfg()['site_name'],$a['summary']);
echo '<article class="page"><h2>'.e($a['title']).'</h2>'.nl2br(e($a['body'])).'</article>'; foot_html();
