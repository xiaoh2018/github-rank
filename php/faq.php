<?php require __DIR__.'/lib.php';
$q=trim($_GET['q']??'');
$faqs=db()->query("SELECT * FROM faqs ORDER BY id")->fetchAll();
if($q)$faqs=array_values(array_filter($faqs,function($f)use($q){return strpos(strtolower($f['q'].' '.$f['a']),strtolower($q))!==false;}));
head_html('常见问题 - '.cfg()['site_name'],'数据从哪来、多久更新一次、能不能被搜到、有问题怎么找站长，常见问题都在这儿。');
echo '<section class="artview faqview"><div class="artvhead"><h2>问答</h2><p class="artvlead">数据从哪来、多久更新一次、能不能被搜到、有问题怎么找站长——常见问题都在这儿。</p></div>';
echo '<form class="artvbar" method="get"><input name="q" autocomplete="off" oninput="instantFilter(this.value)" value="'.e($q).'" placeholder="搜索问题或答案…" aria-label="搜索问答"></form><p class="artv-count" role="status">共 '.count($faqs).' 条</p>';
$ld=['@context'=>'https://schema.org','@type'=>'FAQPage','mainEntity'=>[]];
foreach($faqs as $f){echo '<section class="faq"><h2>'.e($f['q']).'</h2><p>'.e($f['a']).'</p></section>';$ld['mainEntity'][]=['@type'=>'Question','name'=>$f['q'],'acceptedAnswer'=>['@type'=>'Answer','text'=>$f['a']]];}
if(!$faqs)echo '<div class="empty">没找到匹配的问答。</div>';
echo '</section><script type="application/ld+json">'.json_encode($ld,JSON_UNESCAPED_UNICODE).'</script>';foot_html();
echo '<script>function instantFilter(v){var ws=v.trim().toLowerCase().split(/\s+/).filter(Boolean);document.querySelectorAll(".faq").forEach(function(c){if(c.closest("form"))return;var hay=c.textContent.toLowerCase();c.style.display=ws.every(function(w){return hay.indexOf(w)>-1})?"":"none"})}</script>';