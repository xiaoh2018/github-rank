<?php
function cfg(){
  static $c=null;
  if($c===null){
    $c=['installed'=>false,'site_name'=>'GitHub 热门项目排行榜','site_desc'=>'按星标、增速发现近7天/30天最火的开源项目，数据来自 GitHub 官方 API。','base_url'=>'','github_token'=>'','admin_password'=>'','admin_password_hash'=>'','fetch_key'=>'','db'=>['driver'=>'sqlite','sqlite_path'=>__DIR__.'/data/rank.sqlite','host'=>'localhost','name'=>'','user'=>'','pass'=>'']];
    if(is_file(__DIR__.'/config.php')){ $f=@include __DIR__.'/config.php'; if(is_array($f))$c=array_merge($c,$f); }
    // 安装向导写的主配置：不在源码包里，后续部署覆盖 config.php 也不会冲掉已装配置
    if(is_file(__DIR__.'/data/config.local.php')){ $f=@include __DIR__.'/data/config.local.php'; if(is_array($f))$c=array_merge($c,$f); }
  }
  return $c;
}
function is_installed(){
  if(is_file(__DIR__.'/data/installed.lock'))return true;
  $c=cfg(); return !empty($c['installed']);
}
function check_admin_password($pw){
  $c=cfg();
  if(!empty($c['admin_password_hash']))return password_verify((string)$pw,$c['admin_password_hash']);
  return !empty($c['admin_password'])&&hash_equals($c['admin_password'],(string)$pw);
}
// 未安装：首次打开任何页面先进入安装向导（install.php 本身、命令行除外）
if(php_sapi_name()!=='cli'&&basename($_SERVER['SCRIPT_NAME']??'')!=='install.php'&&!is_installed()){
  header('Location: install.php'); exit;
}
class JsonStmt{
  private $sql,$db,$rows=[];
  function __construct($sql,$db){$this->sql=$sql;$this->db=$db;}
  function execute($p=[]){ $this->rows=$this->db->run($this->sql,$p); return true; }
  function fetch(){ return $this->rows[0]??false; }
  function fetchAll(){ return $this->rows; }
}
class JsonDB{
  private $file,$data;
  function __construct(){
    $dir=__DIR__.'/data'; if(!is_dir($dir))mkdir($dir,0755,true);
    $this->file=$dir.'/store.json';
    $this->data=file_exists($this->file)?(json_decode(file_get_contents($this->file),true)?:[]):[];
    $this->data+=['repos'=>[],'articles'=>[],'faqs'=>[],'seq'=>['articles'=>0,'faqs'=>0]];
    if(empty($this->data['faqs'])){
      $this->data['faqs']=[
        ['id'=>++$this->data['seq']['faqs'],'q'=>'怎么发现新火起来的开源项目？','a'=>'看本站近7天榜，按星标排序，数据来自 GitHub 官方 API。'],
        ['id'=>++$this->data['seq']['faqs'],'q'=>'GitHub热门项目排行榜准吗？','a'=>'数据来自 GitHub 官方 API，无人工排序、无广告置顶。']];
      $this->save();
    }
  }
  private function save(){ file_put_contents($this->file,json_encode($this->data,JSON_UNESCAPED_UNICODE),LOCK_EX); }
  function prepare($sql){ return new JsonStmt($sql,$this); }
  function query($sql){ $s=new JsonStmt($sql,$this); $s->execute([]); return $s; }
  function run($sql,$p){
    $s=strtoupper(preg_replace('/\s+/',' ',$sql));
    if(strpos($s,'INSERT INTO ARTICLES')===0){
      $this->data['articles'][]=['id'=>++$this->data['seq']['articles'],'title'=>$p[0],'summary'=>$p[1],'body'=>$p[2],'created_at'=>$p[3]]; $this->save(); return [];
    }
    if(strpos($s,'INSERT INTO FAQS')===0){
      $this->data['faqs'][]=['id'=>++$this->data['seq']['faqs'],'q'=>$p[0],'a'=>$p[1]]; $this->save(); return [];
    }
    if(strpos($s,'UPDATE ARTICLES')===0){foreach($this->data['articles'] as &$r)if($r['id']==(int)$p[3]){$r['title']=$p[0];$r['summary']=$p[1];$r['body']=$p[2];}$this->save();return [];}
    if(strpos($s,'UPDATE FAQS')===0){foreach($this->data['faqs'] as &$r)if($r['id']==(int)$p[2]){$r['q']=$p[0];$r['a']=$p[1];}$this->save();return [];}
    if(strpos($s,'DELETE FROM FAQS')===0){$this->data['faqs']=array_values(array_filter($this->data['faqs'],function($r)use($p){return $r['id']!=(int)$p[0];}));$this->save();return [];}
    if(strpos($s,'DELETE FROM ARTICLES')===0){
      $this->data['articles']=array_values(array_filter($this->data['articles'],function($r)use($p){return $r['id']!=(int)$p[0];})); $this->save(); return [];
    }
    if(strpos($s,'DELETE FROM REPOS')===0){
      $this->data['repos']=array_values(array_filter($this->data['repos'],function($r)use($p){return (string)$r['period']!==(string)$p[0];})); $this->save(); return [];
    }
    if(strpos($s,'REPLACE INTO REPOS')===0||strpos($s,'INSERT')===0&&strpos($s,'REPOS')!==false){
      $keys=['id','full_name','description','language','stars','forks','url','created_at','pushed_at','period','fetched_at','topics','owner_type','owner_avatar'];
      $row=array_combine($keys,$p);
      $this->data['repos']=array_values(array_filter($this->data['repos'],function($r)use($row){return !($r['id']==$row['id']&&(string)$r['period']===(string)$row['period']);}));
      $this->data['repos'][]=$row; $this->save(); return [];
    }
    if(strpos($s,'FROM REPOS')!==false){
      $rows=array_values(array_filter($this->data['repos'],function($r)use($p){return empty($p)||(string)$r['period']===(string)$p[0];}));
      usort($rows,function($a,$b){return $b['stars']<=>$a['stars'];});
      return array_slice($rows,0,500);
    }
    if(strpos($s,'FROM ARTICLES')!==false){
      $rows=$this->data['articles'];
      if(strpos($s,'WHERE ID=?')!==false)$rows=array_values(array_filter($rows,function($r)use($p){return $r['id']==(int)$p[0];}));
      usort($rows,function($a,$b){return $b['id']<=>$a['id'];});
      if(preg_match('/LIMIT (\d+)/',$s,$m))$rows=array_slice($rows,0,(int)$m[1]);
      return $rows;
    }
    if(strpos($s,'FROM FAQS')!==false){
      $rows=$this->data['faqs']; usort($rows,function($a,$b){return $a['id']<=>$b['id'];}); return $rows;
    }
    return [];
  }
}
function db(){ static $db=null; if(!$db)$db=new JsonDB(); return $db; }
function e($s){return htmlspecialchars((string)$s,ENT_QUOTES,'UTF-8');}
function base_url(){ $b=cfg()['base_url']; if($b)return rtrim($b,'/'); $https=(!empty($_SERVER['HTTPS'])&&$_SERVER['HTTPS']!=='off'); return ($https?'https':'http').'://'.($_SERVER['HTTP_HOST']??'localhost'); }
function fmt_num($n){ $n=(int)$n; return $n>=10000?rtrim(rtrim(number_format($n/10000,1),'0'),'.').'万':number_format($n); }
function lang_color($l){ $m=['Python'=>'#3572A5','JavaScript'=>'#f1e05a','TypeScript'=>'#3178c6','Rust'=>'#dea584','Go'=>'#00ADD8','Java'=>'#b07219','C'=>'#555','C++'=>'#f34b7d','C#'=>'#178600','PHP'=>'#4F5D95','Ruby'=>'#701516','Swift'=>'#F05138','Kotlin'=>'#A97BFF','Shell'=>'#89e051','HTML'=>'#e34c26','CSS'=>'#663399','Vue'=>'#41b883']; return $m[$l]??'#94a3b8'; }
function head_html($title,$desc){
  $page=basename($_SERVER['SCRIPT_NAME']??'index.php'); $period=($_GET['period']??'7')==='30'?'30':'7';
  $on=function($k)use($page,$period){ $hit=($k==='7'&&$page==='index.php'&&$period==='7')||($k==='30'&&$page==='index.php'&&$period==='30')||($k==='articles'&&in_array($page,['articles.php','article.php']))||($k==='faq'&&$page==='faq.php'); return $hit?' class="on"':''; };
  echo '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="theme-color" content="#f0b429">';
  echo '<title>'.e($title).'</title><meta name="description" content="'.e($desc).'">';
  echo '<link rel="icon" href="data:image/svg+xml,<svg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 100 100%22><text y=%22.9em%22 font-size=%2290%22>⭐</text></svg>">';
  echo '<link rel="stylesheet" href="style.css?v=6"><script>try{if(localStorage.getItem("theme")==="dark")document.documentElement.dataset.theme="dark"}catch(e){}</script></head><body><div class="wrap"><header>';
  echo '<div class="brand"><div class="title-row"><svg class="star-dot" width="20" height="20" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2l2.9 6.3 6.9.8-5.1 4.7 1.4 6.8L12 17.2l-6.1 3.4 1.4-6.8L2.2 9.1l6.9-.8z"/></svg><h1><a href="index.php">'.e(cfg()['site_name']).'</a></h1></div>';
  echo '<p class="sub">按星标数排序。"近 N 天"指创建时间在此之后的新项目，用来发现新火起来的仓库。</p></div>';
  $rank_on=($page==='index.php')?' is-on':'';
  echo '<nav class="mainnav" aria-label="主导航"><a class="mnav'.$rank_on.'" href="index.php">榜单</a><a class="mnav'.($page==='articles.php'||$page==='article.php'?' is-on':'').'" href="articles.php">文章</a><a class="mnav'.($page==='faq.php'?' is-on':'').'" href="faq.php">问答</a></nav>';
  echo '<div class="head-actions"><button class="btn" type="button" onclick="showAbout()">关于本站</button><button class="btn" type="button" onclick="showSettings()">设置</button><button class="btn" id="descBtn" type="button" aria-pressed="false" title="项目描述用中文翻译；再点一次改成 GitHub 原文" onclick="toggleDesc()">描述：中文</button><button class="btn" type="button" onclick="toggleTheme()">切换主题</button></div></header>';
  echo '<div id="modal" class="modal" style="display:none" onclick="if(event.target===this)closeModal()"><div class="modal-card"><button class="btn modal-x" onclick="closeModal()">关闭</button><div id="modalBody"></div></div></div>';
}
function foot_html(){ echo '<footer>数据取自 GitHub，每 3 小时自动更新，每个榜取前 100 个 · 筛选条件会写进网址，复制链接就能分享同一个视图 · <a href="feed.php">榜单 Top 50（RSS）</a> · <a href="feed.php?type=articles">文章（RSS）</a><br><button class="btn" onclick="showAbout()">数据怎么来的</button> <button class="btn" onclick="scrollTo({top:0,behavior:\'smooth\'})">回到顶部</button> <a class="btn" href="admin.php">后台</a></footer></div>';
echo <<<'JS'
<script>
function toggleTheme(){var d=document.documentElement.dataset.theme==="dark";document.documentElement.dataset.theme=d?"":"dark";try{localStorage.setItem("theme",d?"":"dark")}catch(e){}}
function ls(k,v){try{if(v===undefined)return JSON.parse(localStorage.getItem(k)||"null");localStorage.setItem(k,JSON.stringify(v))}catch(e){return null}}
/* 描述翻译：默认中文，点切换原文；译文缓存本地 */
var descZh=ls("descZh")!==false;
function applyDescBtn(){var b=document.getElementById("descBtn");if(b)b.textContent=descZh?"描述：中文":"描述：原文"}
async function tr(t){var c=ls("trCache")||{};if(c[t])return c[t];try{var r=await fetch("https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=zh-CN&dt=t&q="+encodeURIComponent(t));var j=await r.json();var s=j[0].map(function(x){return x[0]}).join("");c[t]=s;ls("trCache",c);return s}catch(e){return t}}
async function renderDesc(){applyDescBtn();var els=document.querySelectorAll(".desc[data-orig]");for(var i=0;i<els.length;i++){var el=els[i],o=el.dataset.orig,zh=el.dataset.zh||'';if(descZh&&zh){el.textContent=zh;continue}if(!o){el.textContent=zh;continue}if(!descZh||/[\u4e00-\u9fff]/.test(o)){el.textContent=o}else{el.textContent=await tr(o)}}}
function toggleDesc(){descZh=!descZh;ls("descZh",descZh);renderDesc()}
/* 收藏 / 屏蔽 */
function favs(){return ls("favs")||[]} function blocked(){return ls("blocked")||[]}
function markFav(){var f=favs(),b=blocked();document.querySelectorAll(".item[data-name]").forEach(function(c){var n=c.dataset.name;if(b.indexOf(n)>-1)c.style.display="none";var btn=c.querySelector(".fav-btn");var on=f.indexOf(n)>-1;c.classList.toggle("faved",on);if(btn){btn.textContent=on?"★":"☆";btn.classList.toggle("on",on);btn.title=on?"取消收藏":"收藏"}});var only=document.body.dataset.view==="favorites";if(only)document.querySelectorAll(".item[data-name]").forEach(function(c){if(f.indexOf(c.dataset.name)<0)c.style.display="none"})}
function toggleFav(n){var f=favs(),i=f.indexOf(n);if(i>-1)f.splice(i,1);else f.push(n);ls("favs",f);markFav()}
function blockItem(n){var b=blocked();if(b.indexOf(n)<0)b.push(n);ls("blocked",b);markFav()}
function copyLink(n){navigator.clipboard&&navigator.clipboard.writeText("https://github.com/"+n)}
/* 密度 */
function setDensity(d){ls("density",d);document.body.dataset.density=d;document.querySelectorAll(".dens-b").forEach(function(b){b.setAttribute("aria-pressed",b.dataset.dens===d?"true":"false")})}
document.body.dataset.density=ls("density")||"standard";
document.addEventListener("DOMContentLoaded",function(){renderDesc();markFav();setDensity(document.body.dataset.density||"standard")});
window.addEventListener("scroll",function(){var t=document.getElementById("top");if(t)t.classList.toggle("show",scrollY>600)});
/* 弹窗：关于 / 设置 */
function closeModal(){document.getElementById("modal").style.display="none"}
function openModal(h){document.getElementById("modalBody").innerHTML=h;document.getElementById("modal").style.display="flex"}
function showAbout(){openModal("<h2>关于本排行榜</h2><p>它把 GitHub 上星标数较高的开源仓库按时间范围（近 7 天、近 30 天、近 1 年）整理成排行榜，并单独提供全站按星标降序的总榜，并提供语言分布、今日增量、活跃度、热门开发者与组织等视图。</p><p>页面默认读取定时抓取的数据，数据来自 GitHub 公开的 Search API。总榜是全站按星标降序前列，近 7 天 / 30 天 / 1 年只收该时间段内新建的仓库。筛选条件会写进网址，复制地址栏即可分享同一视图。</p><p>搜索框只检索本站已经抓取并展示的榜单数据。搜不到时不会自动请求 GitHub 全站，可以调整时间范围、语言或分类，也可以点项目名直接去 GitHub 继续查找。</p><h3>数据是怎么取的（技术细节）</h3><p>抓取规则：每个榜单按星标降序查询，取前 100 个。口径：今日增量按星标与创建时间估算；开发者榜与组织榜按上榜项目作者聚合星标。搜索支持多关键词和中文主题词映射。</p><p>订阅：<a href='feed.php'>榜单 Top 50（RSS）</a> · <a href='feed.php?type=articles'>文章（RSS）</a></p>")}
function showSettings(){var t=ls("ghToken")||"";openModal("<h2>设置</h2><h3>配色主题</h3><p>只影响这个浏览器</p><button class='btn' onclick='toggleTheme()'>暖纸白 / 冷暗 切换主题</button><h3>GitHub Token（可选 · 不上传）</h3><p>粘贴以 ghp_ 开头的 Token（可不填，只存在你自己的浏览器里）。只在立即刷新时用到。不填也能看榜单，数据每 3 小时自动更新。</p><input id='tok' style='width:100%' placeholder='ghp_...' value='"+t+"'><p><button class='btn' onclick=\"ls('ghToken',document.getElementById('tok').value);alert('已保存')\">保存</button> <button class='btn' onclick=\"ls('ghToken','');showSettings()\">清除</button> <a class='btn' target='_blank' href='https://github.com/settings/tokens/new'>打开 GitHub 创建 Token 页面</a></p><p>怎么获取 Token（约 1 分钟）：登录 GitHub，名称随便填比如 ghrank，选 90 days，权限一个都不要勾，拉到最下面点 Generate token，立即复制回来粘贴保存。泄露了就回 GitHub 设置页删掉，本页点清除也会立刻失效。</p><h3>数据</h3><p>收藏只存在这个浏览器</p><p><button class='btn' onclick='exportFav()'>导出备份</button> <label class='btn'>导入备份<input type='file' hidden onchange='importFav(this)'></label> <button class='btn' onclick='exportCsv()'>导出 CSV</button> <button class='btn' onclick=\"if(confirm('清空收藏？')){ls('favs',[]);markFav()}\">清空收藏</button></p><p>屏蔽的项目（"+blocked().length+"）<button class='btn' onclick=\"ls('blocked',[]);location.reload()\">撤销屏蔽</button></p><p><button class='btn' onclick=\"localStorage.clear();location.reload()\">清除全部本地数据</button></p>")}
function dl(name,text,type){var a=document.createElement("a");a.href=URL.createObjectURL(new Blob([text],{type:type}));a.download=name;a.click()}
function exportFav(){dl("favorites.json",JSON.stringify(favs()),"application/json")}
function exportCsv(){dl("favorites.csv","full_name,url\n"+favs().map(function(n){return n+",https://github.com/"+n}).join("\n"),"text/csv")}
function importFav(inp){var f=inp.files[0];if(!f)return;f.text().then(function(t){try{ls("favs",JSON.parse(t));markFav();alert("导入完成")}catch(e){alert("文件不对")}})}
</script>
JS;
echo '<button id="top" type="button" aria-label="回到顶部" onclick="scrollTo({top:0,behavior:\'smooth\'})">↑</button></body></html>'; }

/* 作者没写简介的项目：用 README 首段补原文 + 人工中文译文，避免卡片空白 */
function desc_map(){ return [
 'anthropics/rattle'=>['Rattle is a Rust-like, dependently-typed language for end-to-end verification of general-purpose programs, with fast compilation and fast binaries.','Anthropic 的研究预览：类 Rust 的依赖类型编程语言，主打程序端到端形式化验证（一直验证到可执行文件字节），同时追求编译快、二进制性能高。作者未写简介，此为 README 摘要。'],
 'taehnkim/webxtract'=>['Extract title, authors, publication date, and clean article body from raw HTML in ~4.6 ms. Zero runtime dependencies.','从原始 HTML 里快速提取标题、作者、发布日期和干净正文，约 4.6 毫秒，零运行时依赖，可跑在 Node、边缘 Worker 和浏览器。'],
 'Mdx2025/prisma-render'=>['Build 3D models in code. Render photorealistic images and animations on the CPU. No GPU required.','用代码建 3D 模型、只用 CPU 渲染照片级图片和动画，不需要 GPU 的实验性 C++20 引擎。'],
 'dodoflump/K2XPC'=>['K2XPC runs Killzone 2 natively on Windows, built from your own copy of the game. It is not an emulator.','让 PS3 游戏《杀戮地带2》在 Windows 上原生运行（把原代码转译成 x86-64，不是模拟器），需自备正版游戏。'],
 'Destroyerterbarn/PClabs'=>['','作者未填写简介，README 也没有项目说明；主题标签涉及游戏移植。点项目名去 GitHub 看详情。'],
 'wy51ai/weduboard'=>['老师在无限白板上写例题、画图或贴入题目截图，AI 读懂板书并生成可审核的题目草稿。','教师白板与教研工作台：在无限白板上写画或贴题目截图，AI 读懂板书生成可审核的题目草稿，支持课堂投屏、组卷和题库导入。'],
 'QwenLM/Qwen-SVG'=>['Qwen-SVG generates visuals, language, and audio through a shared code representation.','通义千问的 SVG 生成模型：用共享的代码表示同时生成视觉、语言和音频。'],
 'MiniMax-AI/MFlashKV'=>['MFlashKV lets accelerator kernels read and write 4 KiB blocks on an NVMe SSD.','MiniMax 的存储加速库：让 GPU 等加速器内核直接读写 NVMe SSD 上的 4 KiB 数据块，服务大模型 KV 缓存。'],
 'lostfnm/hotd0g'=>['Hotd0g is a sandbox escape for iOS 15.0 to 27.3 (RC).','iOS 15.0–27.3 的沙盒逃逸漏洞研究（安全研究项目，介绍其利用链原理）。'],
 'LumineResearch/Lumine2'=>['Lumine 2: The First Generalist Agent that Completes Full-Length AAA Games','通用游戏智能体：能完整打通整部 3A 大作的 AI Agent，含模型权重与数据集。'],
 'wespreadjam/openaeo'=>['Free, open-source AEO: how to get your product recommended when buyers ask ChatGPT, Claude, Gemini and other AI what to use.','免费开源的 AEO（AI 搜索优化）工具包：让产品在用户问 ChatGPT、Claude、Gemini 等 AI 时被推荐，含审计技能和案例知识库。'],
 'larp-more-better/larp-more-better'=>['General-purpose Windows x64 compatibility and translation runtime for Xbox Series (GDK) titles.','在 Windows x64 上运行 Xbox Series（GDK）游戏的兼容转译运行时，需自备正版游戏文件。'],
 'EchoStretch/kstuff-ng'=>['FPKG support. FSELF loading. Integrated rest-mode handling. Next-generation PS5 kstuff.','PS5 的 kstuff 下一代载荷：支持 FPKG、FSELF 加载和待机模式处理，兼容固件 1.00–13.60。'],
 'google-research/harness2'=>['Recursive Agent Harnessing for an Open World','Google Research 的智能体框架研究：面向开放世界的递归 Agent 编排（Harness²），含论文与基准测试。'],
];}
function repo_desc($r){
  $name=$r['full_name']??''; $orig=trim((string)($r['description']??'')); $map=desc_map();
  if(isset($map[$name]))return ['orig'=>$orig!==''?$orig:$map[$name][0],'zh'=>$map[$name][1]];
  if($orig!=='')return ['orig'=>$orig,'zh'=>''];
  $bits=[]; if(!empty($r['language']))$bits[]=$r['language'].' 项目';
  if(!empty($r['topics']))$bits[]='主题：'.implode('、',array_slice($r['topics'],0,4));
  return ['orig'=>'','zh'=>'作者未填写简介'.($bits?'（'.implode('，',$bits).'）':'').'，点项目名去 GitHub 看 README。'];
}
function gh_readme_desc($full){
  $url='https://api.github.com/repos/'.$full.'/readme';
  $h=["User-Agent: php-github-rank","Accept: application/vnd.github.raw+json"];
  if(!empty(cfg()['github_token']))$h[]='Authorization: Bearer '.cfg()['github_token'];
  $body=false;
  if(function_exists('curl_init')){$ch=curl_init($url);curl_setopt_array($ch,[CURLOPT_RETURNTRANSFER=>true,CURLOPT_HTTPHEADER=>$h,CURLOPT_TIMEOUT=>8,CURLOPT_CONNECTTIMEOUT=>5]);$body=curl_exec($ch);$code=curl_getinfo($ch,CURLINFO_RESPONSE_CODE);curl_close($ch);if($code!==200)$body=false;}
  else{$ctx=stream_context_create(['http'=>['header'=>implode("\r\n",$h),'timeout'=>8,'ignore_errors'=>true]]);$body=@file_get_contents($url,false,$ctx);}
  if(!$body)return '';
  foreach(preg_split('/\n\s*\n/',$body) as $para){
    $t=trim($para);
    if($t===''||$t[0]==='#'||$t[0]==='<'||$t[0]==='>'||$t[0]==='|'||strpos($t,'![')===0||strpos($t,'[!')!==false)continue;
    $t=preg_replace('/!\[[^\]]*\]\([^)]*\)/','',$t);
    $t=preg_replace('/\[([^\]]+)\]\([^)]*\)/','$1',$t);
    $t=trim(preg_replace('/\s+/',' ',strip_tags(str_replace(['**','__','`'],'',$t))));
    if(mb_strlen($t)>=40)return mb_substr($t,0,240);
  }
  return '';
}
function gh_get($url){
  $h=["User-Agent: php-github-rank","Accept: application/vnd.github+json","X-GitHub-Api-Version: 2022-11-28"];
  if(!empty(cfg()['github_token']))$h[]='Authorization: Bearer '.cfg()['github_token']; // Token 可选：无 Token 走公开 API 限额
  $last='';
  for($try=0;$try<3;$try++){
    if($try)sleep(2*$try);
    $body=false;$code=0;
    if(function_exists('curl_init')){
      $ch=curl_init($url);curl_setopt_array($ch,[CURLOPT_RETURNTRANSFER=>true,CURLOPT_HTTPHEADER=>$h,CURLOPT_TIMEOUT=>25,CURLOPT_CONNECTTIMEOUT=>10]);
      $body=curl_exec($ch);$code=curl_getinfo($ch,CURLINFO_RESPONSE_CODE);$last=curl_error($ch);curl_close($ch);
    }else{
      $ctx=stream_context_create(['http'=>['header'=>implode("\r\n",$h),'timeout'=>25,'ignore_errors'=>true]]);
      $body=@file_get_contents($url,false,$ctx);
      if(isset($http_response_header[0])&&preg_match('/ (\d{3}) /',$http_response_header[0],$m))$code=(int)$m[1];
    }
    $data=$body?json_decode($body,true):null;
    if($code===200&&!empty($data['items']))return $data;
    $last='HTTP '.$code.' '.($data['message']??$last);
    if($code!==403&&$code!==429&&$code!==0)break;
  }
  throw new Exception('GitHub API 抓取失败（'.$last.'），无 Token 时为公开限额，稍后重试');
}
function fetch_repos($period){
  if((string)$period==='all'){$q='stars:>50000';$days='all';}
  else{$days=(int)$period;$since=date('Y-m-d',time()-$days*86400);$q="created:>$since";}
  $url='https://api.github.com/search/repositories?q='.urlencode($q).'&sort=stars&order=desc&per_page=100';
  $data=gh_get($url); $pdo=db(); $now=date('Y-m-d H:i:s');
  $pdo->prepare("DELETE FROM repos WHERE period=?")->execute([(string)$days]);
  $s=$pdo->prepare("REPLACE INTO repos(id,full_name,description,language,stars,forks,url,created_at,pushed_at,period,fetched_at,topics,owner_type,owner_avatar) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)");
  $n=0; $cache=[]; foreach($data['items'] as $r){ $desc=trim((string)($r['description']??'')); if($desc===''){ $m=desc_map(); if(isset($m[$r['full_name']])&&$m[$r['full_name']][0]!=='')$desc=$m[$r['full_name']][0]; else { if(!isset($cache[$r['full_name']]))$cache[$r['full_name']]=gh_readme_desc($r['full_name']); $desc=$cache[$r['full_name']]; } } $s->execute([$r['id'],$r['full_name'],$desc,$r['language']??'',$r['stargazers_count'],$r['forks_count'],$r['html_url'],$r['created_at'],$r['pushed_at'],(string)$days,$now,$r['topics']??[],$r['owner']['type']??'',$r['owner']['avatar_url']??'']); $n++; }
  return $n;
}
function site_settings(){ $f=__DIR__.'/data/settings.json'; $d=is_file($f)?(json_decode(file_get_contents($f),true)?:[]):[]; return $d; }
function save_site_settings($patch){ $d=array_merge(site_settings(),$patch); if(!is_dir(__DIR__.'/data'))mkdir(__DIR__.'/data',0755,true); file_put_contents(__DIR__.'/data/settings.json',json_encode($d,JSON_UNESCAPED_UNICODE|JSON_PRETTY_PRINT),LOCK_EX); return $d; }
