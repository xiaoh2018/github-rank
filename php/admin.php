<?php require __DIR__.'/lib.php'; session_start();
if(isset($_GET['logout'])){session_destroy();header('Location: admin.php');exit;}
if($_SERVER['REQUEST_METHOD']==='POST'&&isset($_POST['password'])){
 if(hash_equals(cfg()['admin_password'],$_POST['password']))$_SESSION['admin']=1; else $err='密码错误'; }
if(empty($_SESSION['admin'])){ head_html('后台登录',''); echo '<section class="panel"><h2>后台登录</h2><form method="post"><input type="password" name="password" placeholder="后台密码" autofocus> <button class="btn on">登录</button></form><p>'.e($err??'').'</p></section>'; foot_html(); exit; }
$msg='';
if($_SERVER['REQUEST_METHOD']==='POST'){
 try{
  if(isset($_POST['fetch']))$msg='抓取完成：近7天 '.fetch_repos(7).'，近30天 '.fetch_repos(30).'，近1年 '.fetch_repos(365).'，总榜 '.fetch_repos('all');
  if(isset($_POST['fetch_one']))$msg='抓取完成：'.fetch_repos($_POST['fetch_one']).' 个';
  if(isset($_POST['title'])&&!isset($_POST['edit_article'])){ db()->prepare("INSERT INTO articles(title,summary,body,created_at) VALUES(?,?,?,?)")->execute([$_POST['title'],$_POST['summary'],$_POST['body'],date('Y-m-d H:i:s')]); $msg='文章已发布'; }
  if(isset($_POST['edit_article'])){ db()->prepare("UPDATE articles SET title=?,summary=?,body=? WHERE id=?")->execute([$_POST['title'],$_POST['summary'],$_POST['body'],(int)$_POST['edit_article']]); $msg='文章已保存'; }
  if(isset($_POST['q'])&&!isset($_POST['edit_faq'])){ db()->prepare("INSERT INTO faqs(q,a) VALUES(?,?)")->execute([$_POST['q'],$_POST['a']]); $msg='问答已添加'; }
  if(isset($_POST['edit_faq'])){ db()->prepare("UPDATE faqs SET q=?,a=? WHERE id=?")->execute([$_POST['q'],$_POST['a'],(int)$_POST['edit_faq']]); $msg='问答已保存'; }
  if(isset($_POST['del_article'])){ db()->prepare("DELETE FROM articles WHERE id=?")->execute([(int)$_POST['del_article']]); $msg='文章已下线'; }
  if(isset($_POST['del_faq'])){ db()->prepare("DELETE FROM faqs WHERE id=?")->execute([(int)$_POST['del_faq']]); $msg='问答已删除'; }
 }catch(Exception $ex){ $msg='失败：'.$ex->getMessage(); }
}
$arts=db()->query("SELECT * FROM articles ORDER BY id DESC")->fetchAll();
$faqs=db()->query("SELECT * FROM faqs ORDER BY id")->fetchAll();
$counts=[];$last='';foreach(['7','30','365','all'] as $per){$s=db()->prepare("SELECT * FROM repos WHERE period=?");$s->execute([$per]);$r=$s->fetchAll();$counts[$per]=count($r);if($r&&($r[0]['fetched_at']??'')>$last)$last=$r[0]['fetched_at'];}
head_html('后台','');
echo '<section class="panel"><h2>后台总览</h2>'.($msg?'<p><b>'.e($msg).'</b></p>':'');
echo '<div class="stats"><div class="stat"><b>'.$counts['7'].'</b><span>近7天</span></div><div class="stat"><b>'.$counts['30'].'</b><span>近30天</span></div><div class="stat"><b>'.$counts['365'].'</b><span>近1年</span></div><div class="stat"><b>'.$counts['all'].'</b><span>总榜</span></div></div>';
echo '<p>文章 '.count($arts).' 篇 · 问答 '.count($faqs).' 条 · 最近抓取 '.e($last?:'-').' · <a href="index.php">看前台</a> · <a href="admin.php?logout=1">退出</a></p>';
echo '<form method="post"><button class="btn on" name="fetch" value="1">↻ 抓取全部榜单</button> ';
foreach(['7'=>'近7天','30'=>'近30天','365'=>'近1年','all'=>'总榜'] as $k=>$v)echo '<button class="btn" name="fetch_one" value="'.$k.'">只抓'.$v.'</button> ';
echo '</form><p class="note">定时抓取地址：fetch.php?key=后台密码（每3小时）</p></section>';
echo '<section class="panel"><h2>发文章</h2><form method="post"><input name="title" placeholder="标题用问句" style="width:100%"><br><input name="summary" placeholder="摘要" style="width:100%"><br><textarea name="body" rows="10" style="width:100%" placeholder="正文"></textarea><br><button class="btn on">发布</button></form></section>';
echo '<section class="panel"><h2>文章列表（可编辑）</h2>';
if(!$arts)echo '<p>暂无文章</p>';
foreach($arts as $a)echo '<form method="post" style="border-top:1px solid #ddd;padding:8px 0"><input name="title" value="'.e($a['title']).'" style="width:100%"><input name="summary" value="'.e($a['summary']??'').'" style="width:100%"><textarea name="body" rows="5" style="width:100%">'.e($a['body']??'').'</textarea><button class="btn" name="edit_article" value="'.(int)$a['id'].'">保存</button> <button class="btn" name="del_article" value="'.(int)$a['id'].'" onclick="return confirm(\'下线这篇？\')">下线</button> <a href="article.php?id='.(int)$a['id'].'">预览</a></form>';
echo '</section><section class="panel"><h2>加问答</h2><form method="post"><input name="q" placeholder="问题" style="width:100%"><br><textarea name="a" rows="3" style="width:100%" placeholder="答案"></textarea><br><button class="btn on">添加</button></form><h2>问答列表（可编辑）</h2>';
foreach($faqs as $f)echo '<form method="post" style="border-top:1px solid #ddd;padding:8px 0"><input name="q" value="'.e($f['q']).'" style="width:100%"><textarea name="a" rows="3" style="width:100%">'.e($f['a']).'</textarea><button class="btn" name="edit_faq" value="'.(int)$f['id'].'">保存</button> <button class="btn" name="del_faq" value="'.(int)$f['id'].'" onclick="return confirm(\'删除这条？\')">删除</button></form>';
echo '</section>';
foot_html();
