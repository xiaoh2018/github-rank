<?php require __DIR__.'/lib.php';
$period=($_GET['period']??'7')==='30'?'30':'7';
$sort=in_array($_GET['sort']??'stars',['stars','forks','updated'])?$_GET['sort']:'stars';
try{ $rows=db()->prepare("SELECT * FROM repos WHERE period=? ORDER BY stars DESC LIMIT 100"); $rows->execute([$period]); $rows=$rows->fetchAll(); }
catch(Exception $ex){ $rows=[]; }
if($sort==='forks')usort($rows,function($a,$b){return ($b['forks']??0)<=>($a['forks']??0);});
if($sort==='updated')usort($rows,function($a,$b){return strcmp($b['pushed_at']??'',$a['pushed_at']??'');});
$langs=[]; foreach($rows as $r)if(!empty($r['language']))$langs[$r['language']]=($langs[$r['language']]??0)+1;
arsort($langs);
head_html("近{$period}天 GitHub 最火的开源项目有哪些？ - ".cfg()['site_name'],cfg()['site_desc']);
echo '<section class="panel"><div class="controls">';
echo '<div class="seg"><a class="btn on" href="index.php?period='.$period.'">项目榜</a></div>';
echo '<div class="seg"><a class="btn'.($period==='7'?' on':'').'" href="index.php?period=7">近 7 天</a><a class="btn'.($period==='30'?' on':'').'" href="index.php?period=30">近 30 天</a></div>';
echo '<select id="lang" onchange="filterCards()"><option value="">全部语言</option>';
foreach($langs as $l=>$c)echo '<option value="'.e(strtolower($l)).'">'.e($l).' ('.$c.')</option>';
echo '</select>';
echo '<select onchange="location.href=\'index.php?period='.$period.'&sort=\'+this.value">';
foreach(['stars'=>'按星标','forks'=>'按 Fork','updated'=>'按最近更新'] as $k=>$v)echo '<option value="'.$k.'"'.($sort===$k?' selected':'').'>'.$v.'</option>';
echo '</select>';
echo '<input type="text" id="q" class="grow" placeholder="搜索：如 rust 命令行、AI 绘图、前端 框架（按 / 快速定位）" oninput="filterCards()">';
echo '</div></section>';
$total=0; foreach($rows as $r)$total+=(int)$r['stars'];
echo '<div class="stats"><div class="stat"><b>'.count($rows).'</b><span>上榜项目</span></div>';
echo '<div class="stat"><b>'.fmt_num($total).'</b><span>总星标</span></div>';
echo '<div class="stat"><b>'.($rows?'★ '.fmt_num($rows[0]['stars']):'-').'</b><span>榜首星标</span></div>';
echo '<div class="stat"><b>'.e($rows?substr($rows[0]['fetched_at']??'',5,11):'-').'</b><span>更新时间</span></div></div>';
if(!$rows)echo '<div class="empty">暂无数据，稍后刷新看看。</div>';
echo '<ol id="list">';
$i=0;
foreach($rows as $r){ $i++;
  echo '<li class="item" data-lang="'.e(strtolower($r['language']??'')).'" data-s="'.e(strtolower($r['full_name'].' '.($r['language']??'').' '.($r['description']??''))).'">';
  echo '<div class="rank">'.($i<=3?'<span class="rank-top rank-'.$i.'">'.$i.'</span>':str_pad($i,2,'0',STR_PAD_LEFT)).'</div><div>';
  echo '<a class="name" href="'.e($r['url']).'" target="_blank" rel="nofollow noopener">'.e($r['full_name']).'</a>';
  if(!empty($r['description']))echo '<p class="desc">'.e($r['description']).'</p>';
  echo '<div class="meta"><span class="stars">★ '.fmt_num($r['stars']).'</span><span>⑂ '.fmt_num($r['forks']??0).'</span>';
  if(!empty($r['language']))echo '<span><i class="lang-dot" style="background:'.lang_color($r['language']).'"></i>'.e($r['language']).'</span>';
  if(!empty($r['created_at']))echo '<span>创建 '.e(substr($r['created_at'],0,10)).'</span>';
  if(!empty($r['pushed_at']))echo '<span>更新 '.e(substr($r['pushed_at'],0,10)).'</span>';
  echo '</div></div></li>';
}
echo '</ol><div class="empty" id="none" style="display:none">没找到匹配的项目。</div>';
echo '<script>function filterCards(){var q=document.getElementById("q").value.trim().toLowerCase(),l=document.getElementById("lang").value,n=0;document.querySelectorAll("#list .item").forEach(function(c){var hit=(!q||c.dataset.s.indexOf(q)>-1)&&(!l||c.dataset.lang===l);c.style.display=hit?"":"none";if(hit)n++});document.getElementById("none").style.display=n?"none":""}document.addEventListener("keydown",function(e){if(e.key==="/"&&document.activeElement.tagName!=="INPUT"){e.preventDefault();document.getElementById("q").focus()}})</script>';
$arts=db()->query("SELECT * FROM articles ORDER BY id DESC LIMIT 6")->fetchAll();
if($arts){ echo '<h2 class="sec">最新文章</h2><div class="arts">'; foreach($arts as $a)echo '<div class="art"><h3><a href="article.php?id='.(int)$a['id'].'">'.e($a['title']).'</a></h3><p>'.e($a['summary']).'</p></div>'; echo '</div>'; }
foot_html();
