<?php require __DIR__.'/lib.php';
$period=in_array($_GET['period']??'7',['7','30','365','all'],true)?($_GET['period']??'7'):'7';
$view=in_array($_GET['view']??'projects',['projects','favorites','developers','organizations'],true)?($_GET['view']??'projects'):'projects';
$sort=in_array($_GET['sort']??'stars',['stars','today','activity','forks','updated'],true)?($_GET['sort']??'stars'):'stars';
$per=in_array((int)($_GET['per']??20),[20,50,100],true)?(int)($_GET['per']??20):20;
$page=max(1,(int)($_GET['page']??1)); $q=trim($_GET['q']??''); $lang=$_GET['lang']??''; $cat=$_GET['cat']??'';
$cats=['AI'=>['ai','agent','llm','gpt','模型','智能'],'前端'=>['frontend','ui','react','vue','css','前端','界面'],'后端'=>['backend','server','api','database','后端','服务器'],'工具'=>['tool','cli','工具','命令行'],'游戏'=>['game','游戏'],'安全'=>['security','安全','pentest'],'移动'=>['android','ios','mobile','手机'],'数据'=>['data','数据','analytics']];
$zhmap=['绘图'=>'image','命令行'=>'cli','框架'=>'framework','智能'=>'ai','翻译'=>'translate','下载'=>'download','视频'=>'video','图片'=>'image','音乐'=>'music','聊天'=>'chat','浏览器'=>'browser'];
try{$s=db()->prepare("SELECT * FROM repos WHERE period=? ORDER BY stars DESC LIMIT 500");$s->execute([$period]);$rows=$s->fetchAll();}catch(Exception $ex){$rows=[];}
$langs=[];foreach($rows as $r)if(!empty($r['language']))$langs[$r['language']]=($langs[$r['language']]??0)+1;arsort($langs);
$age=function($r){return max(1,(time()-strtotime($r['created_at']??'now'))/86400);};
if($sort==='forks')usort($rows,function($a,$b){return ($b['forks']??0)<=>($a['forks']??0);});
if($sort==='updated')usort($rows,function($a,$b){return strcmp($b['pushed_at']??'',$a['pushed_at']??'');});
if($sort==='today')usort($rows,function($a,$b)use($age){return ($b['stars']/$age($b))<=>($a['stars']/$age($a));});
if($sort==='activity')usort($rows,function($a,$b){$sc=function($r){return ($r['forks']??0)*2+max(0,30-(time()-strtotime($r['pushed_at']??'now'))/86400)*100;};return $sc($b)<=>$sc($a);});
$filtered=array_values(array_filter($rows,function($r)use($q,$lang,$cat,$cats,$zhmap){
 if($lang&&strtolower($r['language']??'')!==strtolower($lang))return false;
 $hay=strtolower($r['full_name'].' '.($r['language']??'').' '.($r['description']??'').' '.implode(' ',$r['topics']??[]));
 if($cat&&isset($cats[$cat])){$hit=false;foreach($cats[$cat] as $k)if(strpos($hay,strtolower($k))!==false)$hit=true;if(!$hit)return false;}
 if($q){foreach(preg_split('/\s+/',$q) as $w){$w=strtolower($zhmap[$w]??$w);if(strpos($hay,$w)===false)return false;}}
 return true;}));
$titles=['7'=>'近7天','30'=>'近30天','365'=>'近1年','all'=>'总榜'];
head_html($titles[$period]." GitHub 最火的开源项目有哪些？ - ".cfg()['site_name'],'GitHub热门项目排行榜：按近 7 天、近 30 天、近 1 年查看星标最多的开源仓库，另有全站星标总榜，并提供今日增量、活跃度、语言分布、热门开发者与组织榜单。');
echo '<script>document.body.dataset.view="'.e($view).'"</script>';
$qs=function($over)use($period,$view,$sort,$per,$q,$lang,$cat){return 'index.php?'.http_build_query(array_merge(['period'=>$period,'view'=>$view,'sort'=>$sort,'per'=>$per,'q'=>$q,'lang'=>$lang,'cat'=>$cat],$over));};
echo '<section class="panel"><div class="controls">';
echo '<div class="seg">';
foreach(['projects'=>'项目榜','favorites'=>'收藏','developers'=>'开发者榜','organizations'=>'组织榜'] as $k=>$v)echo '<a class="btn'.($view===$k?' on':'').'" href="'.$qs(['view'=>$k,'page'=>1]).'">'.$v.'</a>';
echo '</div><div class="seg">';
foreach(['7'=>'近 7 天','30'=>'近 30 天','365'=>'近 1 年','all'=>'总榜'] as $k=>$v)echo '<a class="btn'.($period===$k?' on':'').'" href="'.$qs(['period'=>$k,'page'=>1]).'" title="'.($k==='all'?'全站星标前 500（不分时间）':'').'">'.$v.'</a>';
echo '</div>';
echo '<form method="get" class="controls" style="flex:1"><input type="hidden" name="period" value="'.e($period).'"><input type="hidden" name="view" value="'.e($view).'">';
echo '<label>筛选 <select name="lang"><option value="">全部语言</option>';foreach($langs as $l=>$c)echo '<option value="'.e($l).'"'.($lang===$l?' selected':'').'>'.e($l).' ('.$c.')</option>';echo '</select></label>';
echo '<label>排序 <select name="sort">';foreach(['stars'=>'按星标','today'=>'按今日增量','activity'=>'按活跃度','forks'=>'按 Fork','updated'=>'按最近更新'] as $k=>$v)echo '<option value="'.$k.'"'.($sort===$k?' selected':'').'>'.$v.'</option>';echo '</select></label>';
echo '<label>每页 <select name="per">';foreach([20,50,100] as $n)echo '<option value="'.$n.'"'.($per===$n?' selected':'').'>每页 '.$n.' 条</option>';echo '</select></label>';
echo '<label>密度 <select onchange="setDensity(this.value)"><option value="compact">紧凑</option><option value="standard" selected>标准</option><option value="card">卡片</option></select></label>';
echo '<input type="search" id="q" name="q" class="grow" autocomplete="off" oninput="instantSearch(this.value)" value="'.e($q).'" placeholder="搜索：如 rust 命令行、AI 绘图、前端 框架（按 / 快速定位）" aria-label="搜项目、语言、标签"><button class="btn on">搜索</button></form>';
echo '</div><div class="cats"><span>项目分类</span>';
echo '<a class="tag'.($cat===''?' on':'').'" href="'.$qs(['cat'=>'','page'=>1]).'">全部</a>';
foreach(array_keys($cats) as $c)echo '<a class="tag'.($cat===$c?' on':'').'" href="'.$qs(['cat'=>$c,'page'=>1]).'">'.e($c).'</a>';
if($cat)echo '<span>正在看主题 '.e($cat).' <a href="'.$qs(['cat'=>'']).'">清除主题</a></span>';
echo '</div></section>';
echo '<div class="toolrow"><div class="controls"><a class="btn ghost" href="'.$qs(['view'=>'favorites','page'=>1]).'">☆ 只看收藏</a><button class="btn ghost" type="button" id="btnRefresh" onclick="refreshNow()">↻ 立即刷新</button><button class="btn ghost" type="button" id="btnClearQ" onclick="clearQ()"'.($q?'':' hidden').'>清空搜索</button></div></div><p class="note" id="srcNote"></p><div id="status" role="status"></div>';
$total=0;foreach($filtered as $r)$total+=(int)$r['stars'];
echo '<div class="stats"><div class="stat"><b>'.count($filtered).'</b><span>上榜项目</span></div><div class="stat"><b>'.fmt_num($total).'</b><span>总星标</span></div><div class="stat"><b>'.($filtered?'★ '.fmt_num($filtered[0]['stars']):'-').'</b><span>榜首星标</span></div><div class="stat"><b>'.e($rows?substr($rows[0]['fetched_at']??'',5,11):'-').'</b><span>更新时间</span></div></div>';
if($langs){echo '<section class="panel"><h2 class="sec" style="margin:0 0 8px">分析：语言 · 作者 · 变化</h2><div class="langbar">';$mx=max($langs);foreach(array_slice($langs,0,10,true) as $l=>$c)echo '<div class="langrow"><span><i class="lang-dot" style="background:'.lang_color($l).'"></i>'.e($l).'</span><div class="bar"><i style="width:'.round($c/$mx*100).'%"></i></div><b>'.$c.'</b></div>';echo '</div></section>';}
if($view==='developers'||$view==='organizations'){
 $owners=[];foreach($filtered as $r){$o=explode('/',$r['full_name'])[0];$type=$r['owner_type']??'';if($view==='organizations'&&$type!=='Organization')continue;if($view==='developers'&&$type==='Organization')continue;if(!isset($owners[$o]))$owners[$o]=['name'=>$o,'stars'=>0,'repos'=>0,'avatar'=>$r['owner_avatar']??''];$owners[$o]['stars']+=$r['stars'];$owners[$o]['repos']++;}
 $owners=array_values($owners);usort($owners,function($a,$b){return $b['stars']<=>$a['stars'];});
 echo '<ol id="list">';$i=0;foreach(array_slice($owners,0,50) as $o){$i++;echo '<li class="item"><div class="rank">'.$i.'</div><div>'.($o['avatar']?'<img class="avatar" src="'.e($o['avatar']).'" alt="">':'').'<a class="name" target="_blank" href="https://github.com/'.e($o['name']).'">'.e($o['name']).'</a><div class="meta"><span class="stars">★ '.fmt_num($o['stars']).'</span><span>上榜项目 '.$o['repos'].'</span></div></div></li>';}echo '</ol>';
 if(!$owners)echo '<div class="empty">暂无数据，稍后刷新看看。</div>';
}else{
 $pages=max(1,ceil(count($filtered)/$per));$page=min($page,$pages);$slice=array_slice($filtered,($page-1)*$per,$per);
 if(!$slice)echo '<div class="empty">'.($view==='favorites'?'还没有收藏，点项目旁的 ☆ 收藏。':'没找到匹配的项目。').'</div>';
 echo '<ol id="list">';$i=($page-1)*$per;
 foreach($slice as $r){$i++;
  echo '<li class="item" data-name="'.e($r['full_name']).'"><div class="rank">'.($i<=3?'<span class="rank-top rank-'.$i.'">'.$i.'</span>':str_pad($i,2,'0',STR_PAD_LEFT)).'</div><div>';
  echo '<a class="name" href="'.e($r['url']).'" target="_blank" rel="nofollow noopener">'.e($r['full_name']).'</a> ';
  echo '<button class="btn fav-btn" onclick="toggleFav(this.closest(\'.item\').dataset.name)">☆ 收藏</button> <button class="btn" onclick="copyLink(this.closest(\'.item\').dataset.name)">复制</button> <button class="btn" onclick="blockItem(this.closest(\'.item\').dataset.name)">不感兴趣</button>';
  if(!empty($r['description']))echo '<p class="desc" data-orig="'.e($r['description']).'">'.e($r['description']).'</p>';
  if(!empty($r['topics'])){echo '<div class="cats">';foreach(array_slice($r['topics'],0,6) as $t)echo '<a class="tag" href="'.$qs(['q'=>$t]).'">'.e($t).'</a>';echo '</div>';}
  echo '<div class="meta"><span class="stars">★ '.fmt_num($r['stars']).'</span><span>今日增量 ≈'.fmt_num(round($r['stars']/$age($r))).'</span><span>⑂ '.fmt_num($r['forks']??0).'</span>';
  if(!empty($r['language']))echo '<span><i class="lang-dot" style="background:'.lang_color($r['language']).'"></i>'.e($r['language']).'</span>';
  if(!empty($r['created_at']))echo '<span>创建 '.e(substr($r['created_at'],0,10)).'</span>';
  if(!empty($r['pushed_at']))echo '<span>更新 '.e(substr($r['pushed_at'],0,10)).'</span>';
  echo '</div></div></li>';}
 echo '</ol>';
 echo '<nav class="pager">';if($page>1)echo '<a class="btn" href="'.$qs(['page'=>$page-1]).'">上一页</a>';echo '<span>跳到 '.$page.' / '.$pages.' 页</span>';if($page<$pages)echo '<a class="btn" href="'.$qs(['page'=>$page+1]).'">下一页</a>';echo '</nav>';
}
echo '<script>document.addEventListener("keydown",function(e){if(e.key==="/"&&document.activeElement.tagName!=="INPUT"){e.preventDefault();document.getElementById("q").focus()}})</script>';
echo <<<'JS'
<script>
var ZHMAP={'绘图':'image','命令行':'cli','框架':'framework','智能':'ai','翻译':'translate','下载':'download','视频':'video','图片':'image','音乐':'music','聊天':'chat','浏览器':'browser'};
function instantSearch(v){var ws=v.trim().toLowerCase().split(/\s+/).filter(Boolean).map(function(w){return ZHMAP[w]||w});var n=0;document.querySelectorAll('#list .item').forEach(function(c){var hay=c.textContent.toLowerCase();var hit=ws.every(function(w){return hay.indexOf(w)>-1});c.style.display=hit?'':'none';if(hit)n++});var b=document.getElementById('btnClearQ');if(b)b.hidden=!v;document.getElementById('status').textContent=v?('当前页匹配 '+n+' 个，按回车在全部榜单里搜'):'';try{var u=new URL(location.href);if(v)u.searchParams.set('q',v);else u.searchParams.delete('q');history.replaceState(null,'',u)}catch(e){}}
function clearQ(){var q=document.getElementById('q');q.value='';instantSearch('');q.focus()}
function esc(s){return String(s||'').replace(/[&<>"']/g,function(c){return{'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]})}
async function refreshNow(){var btn=document.getElementById('btnRefresh'),note=document.getElementById('srcNote');btn.disabled=true;btn.textContent='↻ 刷新中…';note.textContent='正在从 GitHub 实时抓取…';
var period=new URLSearchParams(location.search).get('period')||'7';var query='stars:>50';if(period!=='all'){var d=new Date(Date.now()-parseInt(period)*864e5);query+=' created:>='+d.toISOString().slice(0,10)}
var h={'Accept':'application/vnd.github+json'};var tok=(typeof ls==='function'&&ls('ghToken'))||'';if(tok)h['Authorization']='Bearer '+tok;
try{var r=await fetch('https://api.github.com/search/repositories?q='+encodeURIComponent(query)+'&sort=stars&order=desc&per_page=100',{headers:h});if(!r.ok)throw new Error('GitHub 返回 '+r.status+(r.status===403?'（限额，设置里填 Token 可提高）':''));var j=await r.json();var items=j.items||[];
document.getElementById('list').innerHTML=items.map(function(x,i){return '<li class="item" data-name="'+esc(x.full_name)+'"><div class="rank">'+(i+1)+'</div><div><a class="name" target="_blank" rel="nofollow noopener" href="'+esc(x.html_url)+'">'+esc(x.full_name)+'</a> <button class="btn fav-btn" onclick="toggleFav(this.closest(\'.item\').dataset.name)">☆ 收藏</button>'+(x.description?'<p class="desc" data-orig="'+esc(x.description)+'">'+esc(x.description)+'</p>':'')+'<div class="meta"><span class="stars">★ '+x.stargazers_count.toLocaleString()+'</span><span>⑂ '+(x.forks_count||0).toLocaleString()+'</span>'+(x.language?'<span>'+esc(x.language)+'</span>':'')+'<span>创建 '+String(x.created_at).slice(0,10)+'</span><span>更新 '+String(x.pushed_at).slice(0,10)+'</span></div></div></li>'}).join('');
note.textContent='已实时刷新：'+items.length+' 个项目 · '+new Date().toLocaleTimeString()+'（浏览器直连 GitHub，不写服务器）';if(typeof renderDesc==='function')renderDesc();if(typeof markFav==='function')markFav();
}catch(e){note.textContent='刷新失败：'+e.message+'，仍显示服务器数据。'}btn.disabled=false;btn.textContent='↻ 立即刷新'}
</script>
JS;
$arts=db()->query("SELECT * FROM articles ORDER BY id DESC LIMIT 6")->fetchAll();
echo '<h2 class="sec">最新文章 <a class="btn" href="articles.php">全部文章</a></h2>';
if($arts){echo '<div class="arts">';foreach($arts as $a)echo '<div class="art"><h3><a href="article.php?id='.(int)$a['id'].'">'.e($a['title']).'</a></h3><p>'.e($a['summary']).'</p></div>';echo '</div>';}else echo '<div class="empty">暂无文章</div>';
foot_html();
