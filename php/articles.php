<?php require __DIR__.'/lib.php';
head_html('文章 - '.cfg()['site_name'],cfg()['site_desc']);
foreach(db()->query("SELECT * FROM articles ORDER BY id DESC")->fetchAll() as $a){
 echo '<article><h2><a href="article.php?id='.(int)$a['id'].'">'.e($a['title']).'</a></h2><p>'.e($a['summary']).'</p></article>'; }
foot_html();
