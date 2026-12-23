<?php require __DIR__.'/lib.php';
$faqs=db()->query("SELECT * FROM faqs ORDER BY id")->fetchAll();
head_html('常见问题 - '.cfg()['site_name'],'GitHub 热门项目排行榜常见问题');
echo '<h2 class="sec">问答</h2>';
$ld=['@context'=>'https://schema.org','@type'=>'FAQPage','mainEntity'=>[]];
foreach($faqs as $f){ echo '<section class="faq"><h2>'.e($f['q']).'</h2><p>'.e($f['a']).'</p></section>';
 $ld['mainEntity'][]=['@type'=>'Question','name'=>$f['q'],'acceptedAnswer'=>['@type'=>'Answer','text'=>$f['a']]]; }
echo '<script type="application/ld+json">'.json_encode($ld,JSON_UNESCAPED_UNICODE).'</script>';
foot_html();
