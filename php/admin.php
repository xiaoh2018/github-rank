<?php require __DIR__.'/lib.php'; session_start();
if(isset($_GET['logout'])){session_destroy();header('Location: admin.php');exit;}
if($_SERVER['REQUEST_METHOD']==='POST'&&isset($_POST['password'])){
 if(hash_equals(cfg()['admin_password'],$_POST['password']))$_SESSION['admin']=1; else $err='密码错误'; }
if(empty($_SESSION['admin'])){ head_html('后台登录',''); echo '<form method="post"><input type="password" name="password" placeholder="后台密码"><button>登录</button></form>'.e($err??''); foot_html(); exit; }
$msg='';
if($_SERVER['REQUEST_METHOD']==='POST'){
 try{
  if(isset($_POST['fetch']))$msg='抓取完成：近7天 '.fetch_repos(7).' 个，近30天 '.fetch_repos(30).' 个';
  if(isset($_POST['title'])){ db()->prepare("INSERT INTO articles(title,summary,body,created_at) VALUES(?,?,?,?)")
    ->execute([$_POST['title'],$_POST['summary'],$_POST['body'],date('Y-m-d H:i:s')]); $msg='文章已发布'; }
  if(isset($_POST['q'])){ db()->prepare("INSERT INTO faqs(q,a) VALUES(?,?)")->execute([$_POST['q'],$_POST['a']]); $msg='问答已添加'; }
  if(isset($_POST['del_article'])){ db()->prepare("DELETE FROM articles WHERE id=?")->execute([(int)$_POST['del_article']]); $msg='文章已下线'; }
 }catch(Exception $ex){ $msg='失败：'.$ex->getMessage(); }
}
head_html('后台',''); echo '<p>'.e($msg).'</p><p><a href="admin.php?logout=1">退出</a></p>';
echo '<form method="post"><button name="fetch" value="1">抓取榜单</button></form>';
echo '<h2>发文章</h2><form method="post"><input name="title" placeholder="标题用问句" style="width:100%"><br><input name="summary" placeholder="摘要" style="width:100%"><br><textarea name="body" rows="10" style="width:100%"></textarea><br><button>发布</button></form>';
echo '<h2>加问答</h2><form method="post"><input name="q" placeholder="问题" style="width:100%"><br><textarea name="a" rows="3" style="width:100%"></textarea><br><button>添加</button></form>';
echo '<h2>文章列表</h2>';
foreach(db()->query("SELECT id,title FROM articles ORDER BY id DESC")->fetchAll() as $a)
 echo '<form method="post">'.e($a['title']).' <button name="del_article" value="'.(int)$a['id'].'">下线</button></form>';
foot_html();
