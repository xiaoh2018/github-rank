<?php require __DIR__.'/lib.php'; header('Content-Type: application/xml; charset=utf-8');
$b=base_url(); echo '<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">';
foreach(['index.php','index.php?period=30','articles.php','faq.php'] as $p)echo '<url><loc>'.e("$b/$p").'</loc></url>';
foreach(db()->query("SELECT id FROM articles")->fetchAll() as $a)echo '<url><loc>'.e("$b/article.php?id=".$a['id']).'</loc></url>';
echo '</urlset>';
