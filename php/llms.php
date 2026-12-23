<?php require __DIR__.'/lib.php'; header('Content-Type: text/plain; charset=utf-8');
$b=base_url(); echo '# '.cfg()['site_name']."\n\n> ".cfg()['site_desc']."\n\n## 榜单\n- [近7天]($b/index.php?period=7)\n- [近30天]($b/index.php?period=30)\n- [近1年]($b/index.php?period=365)\n- [总榜]($b/index.php?period=all)\n- [开发者榜]($b/index.php?view=developers)\n- [组织榜]($b/index.php?view=organizations)\n- [问答]($b/faq.php)\n\n## 文章\n";
foreach(db()->query("SELECT id,title FROM articles ORDER BY id DESC")->fetchAll() as $a)echo "- [{$a['title']}]($b/article.php?id={$a['id']})\n";
