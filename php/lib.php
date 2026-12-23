<?php
function cfg(){ static $c=null; if($c===null)$c=require __DIR__.'/config.php'; return $c; }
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
    if(strpos($s,'DELETE FROM ARTICLES')===0){
      $this->data['articles']=array_values(array_filter($this->data['articles'],function($r)use($p){return $r['id']!=(int)$p[0];})); $this->save(); return [];
    }
    if(strpos($s,'DELETE FROM REPOS')===0){
      $this->data['repos']=array_values(array_filter($this->data['repos'],function($r)use($p){return (string)$r['period']!==(string)$p[0];})); $this->save(); return [];
    }
    if(strpos($s,'REPLACE INTO REPOS')===0||strpos($s,'INSERT')===0&&strpos($s,'REPOS')!==false){
      $keys=['id','full_name','description','language','stars','forks','url','created_at','pushed_at','period','fetched_at'];
      $row=array_combine($keys,$p);
      $this->data['repos']=array_values(array_filter($this->data['repos'],function($r)use($row){return !($r['id']==$row['id']&&(string)$r['period']===(string)$row['period']);}));
      $this->data['repos'][]=$row; $this->save(); return [];
    }
    if(strpos($s,'FROM REPOS')!==false){
      $rows=array_values(array_filter($this->data['repos'],function($r)use($p){return empty($p)||(string)$r['period']===(string)$p[0];}));
      usort($rows,function($a,$b){return $b['stars']<=>$a['stars'];});
      return array_slice($rows,0,100);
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
  echo '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="theme-color" content="#312e81">';
  echo '<title>'.e($title).'</title><meta name="description" content="'.e($desc).'">';
  echo '<link rel="icon" href="data:image/svg+xml,<svg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 100 100%22><text y=%22.9em%22 font-size=%2290%22>⭐</text></svg>">';
  echo '<link rel="stylesheet" href="style.css?v=3"><script>try{if(localStorage.getItem("theme")==="dark")document.documentElement.dataset.theme="dark"}catch(e){}</script></head><body><div class="wrap"><header>';
  echo '<div class="brand"><div class="title-row"><svg class="star-dot" width="20" height="20" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2l2.9 6.3 6.9.8-5.1 4.7 1.4 6.8L12 17.2l-6.1 3.4 1.4-6.8L2.2 9.1l6.9-.8z"/></svg><h1><a href="index.php">'.e(cfg()['site_name']).'</a></h1></div>';
  echo '<p class="sub">按星标数排序。"近 N 天"指创建时间在此之后的新项目，用来发现新火起来的仓库。</p></div>';
  $rank_on=($page==='index.php')?' is-on':'';
  echo '<nav class="mainnav"><a class="mnav'.$rank_on.'" href="index.php">榜单</a><a class="mnav'.($page==='articles.php'||$page==='article.php'?' is-on':'').'" href="articles.php">文章</a><a class="mnav'.($page==='faq.php'?' is-on':'').'" href="faq.php">问答</a></nav>';
  echo '<div class="head-actions"><button class="btn" type="button" onclick="toggleTheme()">切换主题</button></div></header><main>';
}
function foot_html(){ echo '</main><footer>数据取自 GitHub 官方 API · 按星标排序，无广告置顶</footer></div><script>function toggleTheme(){var d=document.documentElement.dataset.theme==="dark";document.documentElement.dataset.theme=d?"":"dark";try{localStorage.setItem("theme",d?"":"dark")}catch(e){}}</script></body></html>'; }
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
  $days=(int)$period; $since=date('Y-m-d',time()-$days*86400);
  $url='https://api.github.com/search/repositories?q='.urlencode("created:>$since").'&sort=stars&order=desc&per_page=100';
  $data=gh_get($url); $pdo=db(); $now=date('Y-m-d H:i:s');
  $pdo->prepare("DELETE FROM repos WHERE period=?")->execute([(string)$days]);
  $s=$pdo->prepare("REPLACE INTO repos(id,full_name,description,language,stars,forks,url,created_at,pushed_at,period,fetched_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)");
  $n=0; foreach($data['items'] as $r){ $s->execute([$r['id'],$r['full_name'],$r['description']??'',$r['language']??'',$r['stargazers_count'],$r['forks_count'],$r['html_url'],$r['created_at'],$r['pushed_at'],(string)$days,$now]); $n++; }
  return $n;
}
