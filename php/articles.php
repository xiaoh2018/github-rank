<?php require __DIR__.'/lib.php';
$q=trim($_GET['q']??'');$sort=$_GET['sort']??'new';$cat=$_GET['cat']??'';$tag=$_GET['tag']??'';
$arts=db()->query("SELECT * FROM articles ORDER BY id DESC")->fetchAll();
$cats=[];$tags=[];foreach($arts as $a){if(!empty($a['category']))$cats[$a['category']]=1;foreach($a['tags']??[] as $t)$tags[$t]=1;}
$arts=array_values(array_filter($arts,function($a)use($q,$cat,$tag){if($cat&&($a['category']??'')!==$cat)return false;if($tag&&!in_array($tag,$a['tags']??[]))return false;if($q){$h=strtolower($a['title'].' '.$a['summary'].' '.implode(' ',$a['tags']??[]));foreach(preg_split('/\s+/',$q) as $w)if(strpos($h,strtolower($w))===false)return false;}return true;}));
if($sort==='old')usort($arts,function($a,$b){return $a['id']<=>$b['id'];});
if($sort==='title')usort($arts,function($a,$b){return strcmp($a['title'],$b['title']);});
head_html('文章 - '.cfg()['site_name'],cfg()['site_desc']);
echo '<p class="sub">站长写的一些记录，按时间倒序，最新的在最前面。</p><form class="controls panel" method="get"><input class="grow" name="q" autocomplete="off" oninput="instantFilter(this.value)" value="'.e($q).'" placeholder="搜索标题、摘要、标签，可输入多个词" aria-label="搜标题、摘要、标签">';
echo '<select name="sort">';foreach(['new'=>'最新在前','old'=>'最早在前','title'=>'标题排序'] as $k=>$v)echo '<option value="'.$k.'"'.($sort===$k?' selected':'').'>'.$v.'</option>';echo '</select>';
echo '<select name="cat"><option value="">全部分类</option>';foreach(array_keys($cats) as $c)echo '<option'.($cat===$c?' selected':'').'>'.e($c).'</option>';echo '</select>';
echo '<select name="tag"><option value="">全部标签</option>';foreach(array_keys($tags) as $t)echo '<option'.($tag===$t?' selected':'').'>'.e($t).'</option>';echo '</select><button class="btn on">搜索文章</button></form>';
echo '<h2 class="sec">文章</h2><div class="arts">';
foreach($arts as $a)echo '<div class="art"><h3><a href="article.php?id='.(int)$a['id'].'">'.e($a['title']).'</a></h3><p>'.e($a['summary']).'</p><p class="meta">'.e(substr($a['created_at']??'',0,10)).' '.e($a['category']??'').'</p></div>';
echo '</div>';if(!$arts)echo '<div class="empty">暂无文章</div>';foot_html();
<?php echo '<script>function instantFilter(v){var ws=v.trim().toLowerCase().split(/\s+/).filter(Boolean);document.querySelectorAll(".art,.faq-item,.item,article,li").forEach(function(c){if(c.closest("form"))return;var hay=c.textContent.toLowerCase();c.style.display=ws.every(function(w){return hay.indexOf(w)>-1})?"":"none"})}</script>';