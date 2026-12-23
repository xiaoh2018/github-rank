<?php require __DIR__.'/lib.php';
$q=trim($_GET['q']??'');
$faqs=db()->query("SELECT * FROM faqs ORDER BY id")->fetchAll();
if($q)$faqs=array_values(array_filter($faqs,function($f)use($q){return strpos(strtolower($f['q'].' '.$f['a']),strtolower($q))!==false;}));
head_html('常见问题 - '.cfg()['site_name'],'数据从哪来、多久更新一次、能不能被搜到、有问题怎么找站长，常见问题都在这儿。');
echo '<p class="sub">数据从哪来、多久更新一次、能不能被搜到、有问题怎么找站长，常见问题都在这儿。</p>';
echo '<form class="controls panel" method="get"><input class="grow" name="q" autocomplete="off" oninput="instantFilter(this.value)" value="'.e($q).'" placeholder="搜索问题或答案" aria-label="搜问题或关键词"><button class="btn on">搜索问答</button></form><h2 class="sec">问答</h2>';
$ld=['@context'=>'https://schema.org','@type'=>'FAQPage','mainEntity'=>[]];
foreach($faqs as $f){echo '<section class="faq"><h2>'.e($f['q']).'</h2><p>'.e($f['a']).'</p></section>';$ld['mainEntity'][]=['@type'=>'Question','name'=>$f['q'],'acceptedAnswer'=>['@type'=>'Answer','text'=>$f['a']]];}
if(!$faqs)echo '<div class="empty">没找到匹配的问答。</div>';
echo '<script type="application/ld+json">'.json_encode($ld,JSON_UNESCAPED_UNICODE).'</script>';foot_html();
<?php echo '<script>function instantFilter(v){var ws=v.trim().toLowerCase().split(/\s+/).filter(Boolean);document.querySelectorAll(".art,.faq-item,.item,article,li").forEach(function(c){if(c.closest("form"))return;var hay=c.textContent.toLowerCase();c.style.display=ws.every(function(w){return hay.indexOf(w)>-1})?"":"none"})}</script>';