<?php require __DIR__.'/lib.php';
head_html('文章 - '.cfg()['site_name'],cfg()['site_desc']);
echo '<h2 class="sec">文章</h2><div class="arts">';
foreach(db()->query("SELECT * FROM articles ORDER BY id DESC")->fetchAll() as $a){
 echo '<div class="art"><h3><a href="article.php?id='.(int)$a['id'].'">'.e($a['title']).'</a></h3><p>'.e($a['summary']).'</p></div>'; }
echo '</div>'; foot_html();
