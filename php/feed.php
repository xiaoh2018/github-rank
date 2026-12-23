<?php require __DIR__.'/lib.php';header('Content-Type: application/rss+xml; charset=utf-8');$b=base_url();
echo '<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>'.e(cfg()['site_name']).'</title><link>'.e($b).'</link><description>'.e(cfg()['site_desc']).'</description>';
if(($_GET['type']??'')==='articles'){foreach(db()->query("SELECT * FROM articles ORDER BY id DESC LIMIT 50")->fetchAll() as $a)echo '<item><title>'.e($a['title']).'</title><link>'.e($b.'/article.php?id='.$a['id']).'</link><description>'.e($a['summary']).'</description></item>';}
else{$s=db()->prepare("SELECT * FROM repos WHERE period=? ORDER BY stars DESC LIMIT 50");$s->execute(['7']);foreach($s->fetchAll() as $r)echo '<item><title>'.e($r['full_name'].' ★'.$r['stars']).'</title><link>'.e($r['url']).'</link><description>'.e($r['description']).'</description></item>';}
echo '</channel></rss>';
