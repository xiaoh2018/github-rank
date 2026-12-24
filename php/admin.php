<?php require __DIR__.'/lib.php'; session_start();
if(isset($_GET['logout'])){session_destroy();header('Location: admin.php');exit;}
if($_SERVER['REQUEST_METHOD']==='POST'&&isset($_POST['password'])){
 if(check_admin_password($_POST['password']))$_SESSION['admin']=1; else $err='密码错误'; }
$tabs=['overview'=>['常用','概览'],'layout'=>['常用','榜单布局'],'articles'=>['常用','文章'],'qa'=>['常用','问答'],
'seo'=>['内容','SEO 与 GEO'],'links'=>['内容','友链'],'nav'=>['内容','导航页'],'ad'=>['内容','广告'],
'contact'=>['站点信息','联系方式'],'beian'=>['站点信息','备案信息'],
'theme'=>['外观与运维','主题'],'submit'=>['外观与运维','收录提交'],'keys'=>['外观与运维','设置与密钥'],'translate'=>['外观与运维','翻译']];
$tab=$_GET['tab']??'overview'; if(!isset($tabs[$tab]))$tab='overview';
function admin_head($title){ echo '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>'.e($title).' - 网站管理后台</title><style>
*{box-sizing:border-box}body{margin:0;font:14px/1.6 -apple-system,"PingFang SC","Microsoft YaHei",sans-serif;background:#f6f3ec;color:#1c2430}
.app{display:flex;min-height:100vh}.side{width:220px;flex:none;background:#151d2a;color:#c7ceda;padding:18px 12px;position:sticky;top:0;height:100vh;overflow:auto}
.brand{color:#fff;font-weight:700;font-size:16px;padding:4px 10px}.brand small{display:block;color:#84918d;font-weight:400;font-size:11px}
.navgroup{font-size:11px;letter-spacing:.08em;color:#84918d;margin:16px 0 6px;padding:0 10px}
.nav{display:block;padding:9px 12px;border-radius:8px;color:#c7ceda;text-decoration:none;margin-bottom:2px}.nav:hover{background:#222c3b;color:#fff}
.nav.on{background:#c9921a;color:#fff}.side-extra{margin-top:18px;padding:0 10px}.side-extra a{display:block;color:#a9bad2;text-decoration:none;padding:4px 0;font-size:13px}
.main{flex:1;padding:26px;max-width:980px}.main h1{font-size:22px;margin:0 0 4px}.sub{color:#6b7280;margin-bottom:18px}
.card{background:#fff;border:1px solid #e5e0d2;border-radius:12px;padding:18px;margin-bottom:16px;box-shadow:0 1px 3px rgba(0,0,0,.05)}
.stats{display:grid;grid-template-columns:repeat(4,1fr);gap:12px}.stat{background:#fbfaf7;border:1px solid #eee7d6;border-radius:10px;padding:14px}.stat b{display:block;font-size:20px;color:#a1710a}.stat span{font-size:12px;color:#6b7280}
input,textarea,select{width:100%;padding:9px 11px;border:1px solid #d8d2c2;border-radius:8px;font:inherit;margin:4px 0 10px;background:#fff}
label{font-weight:600;font-size:13px}.btn{display:inline-block;background:#fff;border:1px solid #d8d2c2;border-radius:8px;padding:8px 14px;cursor:pointer;font:inherit;text-decoration:none;color:#1c2430}
.btn.on{background:#151d2a;color:#fff;border-color:#151d2a}.msg{background:#ecfdf5;border:1px solid #a7f3d0;padding:10px 14px;border-radius:8px;margin-bottom:16px}
.login{max-width:360px;margin:12vh auto}.note{color:#6b7280;font-size:13px}
@media(max-width:760px){.app{flex-direction:column}.side{width:auto;height:auto;position:static;display:flex;flex-wrap:wrap;gap:4px}.navgroup,.brand small{display:none}.stats{grid-template-columns:repeat(2,1fr)}.main{padding:16px}}
</style></head><body>'; }
if(empty($_SESSION['admin'])){ admin_head('后台登录');
 echo '<div class="card login"><h1>网站管理后台</h1><p class="sub">仅管理员可见</p><form method="post"><label>后台密码</label><input type="password" name="password" autofocus><button class="btn on" style="width:100%">进入后台</button></form><p>'.e($err??'').'</p></div></body></html>'; exit; }
$msg=''; $set=site_settings();
if($_SERVER['REQUEST_METHOD']==='POST'){
 try{
  if(isset($_POST['fetch']))$msg='抓取完成：近7天 '.fetch_repos(7).'，近30天 '.fetch_repos(30).'，近1年 '.fetch_repos(365).'，总榜 '.fetch_repos('all');
  if(isset($_POST['fetch_one']))$msg='抓取完成：'.fetch_repos($_POST['fetch_one']).' 个';
  if(isset($_POST['save_settings'])){ $patch=[]; foreach($_POST as $k=>$v){ if(strpos($k,'set_')===0)$patch[substr($k,4)]=trim((string)$v); } $set=save_site_settings($patch); $msg='已保存'; }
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
function field($set,$k,$label,$ph='',$area=false){ $v=e($set[$k]??''); echo '<label>'.e($label).'</label>';
 if($area)echo '<textarea name="set_'.$k.'" rows="5" placeholder="'.e($ph).'">'.$v.'</textarea>';
 else echo '<input name="set_'.$k.'" value="'.$v.'" placeholder="'.e($ph).'">'; }
function settings_form($set,$fields){ echo '<form method="post"><input type="hidden" name="save_settings" value="1">';
 foreach($fields as $f)field($set,$f[0],$f[1],$f[2]??'',!empty($f[3]));
 echo '<button class="btn on">保存</button></form>'; }
admin_head($tabs[$tab][1]);
echo '<div class="app"><aside class="side"><div class="brand">网站管理后台<small>仅管理员可见</small></div>';
$group=''; foreach($tabs as $k=>$v){ if($v[0]!==$group){$group=$v[0];echo '<div class="navgroup">'.e($group).'</div>';}
 $badge=$k==='articles'?' ('.count($arts).')':''; echo '<a class="nav'.($k===$tab?' on':'').'" href="admin.php?tab='.$k.'">'.e($v[1]).$badge.'</a>'; }
echo '<div class="side-extra"><a href="index.php" target="_blank">↗ 打开前台首页</a><a href="faq.php" target="_blank">↗ 问答页</a><a href="llms.php" target="_blank">↗ llms.txt</a><a href="admin.php?logout=1">退出登录</a></div></aside>';
echo '<main class="main"><h1>'.e($tabs[$tab][1]).'</h1><div class="sub">'.e(cfg()['site_name']).'</div>';
if($msg)echo '<div class="msg">'.e($msg).'</div>';
switch($tab){
case 'overview':
 echo '<div class="card"><div class="stats"><div class="stat"><b>'.$counts['7'].'</b><span>近7天项目</span></div><div class="stat"><b>'.$counts['30'].'</b><span>近30天项目</span></div><div class="stat"><b>'.$counts['365'].'</b><span>近1年项目</span></div><div class="stat"><b>'.$counts['all'].'</b><span>总榜项目</span></div></div>';
 echo '<p>文章 '.count($arts).' 篇 · 问答 '.count($faqs).' 条 · 最近抓取 '.e($last?:'-').'</p>';
 echo '<form method="post"><button class="btn on" name="fetch" value="1">↻ 抓取全部榜单</button> ';
 foreach(['7'=>'近7天','30'=>'近30天','365'=>'近1年','all'=>'总榜'] as $k=>$v)echo '<button class="btn" name="fetch_one" value="'.$k.'">只抓'.$v.'</button> ';
 echo '</form><p class="note">定时抓取：fetch.php?key=安装完成页给的抓取 key（每3小时）</p></div>';
 echo '<div class="card"><h3>站点体检</h3><p>前台 <a href="index.php">index.php</a> · 文章 <a href="articles.php">articles.php</a> · 问答 <a href="faq.php">faq.php</a> · RSS <a href="feed.php">feed.php</a> · sitemap <a href="sitemap.php">sitemap.php</a> · llms <a href="llms.php">llms.php</a></p></div>';
 break;
case 'layout':
 echo '<div class="card">'; settings_form($set,[['layout_per_page','每页显示数量','100'],['layout_default_period','默认榜单','7 / 30 / 365 / all'],['layout_density','默认密度','standard / compact'],['layout_note','榜单说明文字','',1]]); echo '</div>'; break;
case 'articles':
 echo '<div class="card"><h3>发文章</h3><form method="post"><label>标题</label><input name="title" placeholder="标题用问句"><label>摘要</label><input name="summary"><label>正文</label><textarea name="body" rows="10"></textarea><button class="btn on">发布</button></form></div>';
 echo '<div class="card"><h3>文章列表（'.count($arts).'）</h3>'; if(!$arts)echo '<p>暂无文章</p>';
 foreach($arts as $a)echo '<form method="post" style="border-top:1px solid #eee;padding:10px 0"><input name="title" value="'.e($a['title']).'"><input name="summary" value="'.e($a['summary']??'').'"><textarea name="body" rows="5">'.e($a['body']??'').'</textarea><button class="btn" name="edit_article" value="'.(int)$a['id'].'">保存</button> <button class="btn" name="del_article" value="'.(int)$a['id'].'" onclick="return confirm(\'下线这篇？\')">下线</button> <a class="btn" href="article.php?id='.(int)$a['id'].'">预览</a></form>';
 echo '</div>'; break;
case 'qa':
 echo '<div class="card"><h3>加问答</h3><form method="post"><label>问题</label><input name="q"><label>答案</label><textarea name="a" rows="3"></textarea><button class="btn on">添加</button></form></div>';
 echo '<div class="card"><h3>问答列表（'.count($faqs).'）</h3>';
 foreach($faqs as $f)echo '<form method="post" style="border-top:1px solid #eee;padding:10px 0"><input name="q" value="'.e($f['q']).'"><textarea name="a" rows="3">'.e($f['a']).'</textarea><button class="btn" name="edit_faq" value="'.(int)$f['id'].'">保存</button> <button class="btn" name="del_faq" value="'.(int)$f['id'].'" onclick="return confirm(\'删除这条？\')">删除</button></form>';
 echo '</div>'; break;
case 'seo':
 echo '<div class="card">'; settings_form($set,[['seo_title','SEO 标题'],['seo_desc','SEO 描述','',1],['seo_keywords','关键词'],['geo_llms_note','llms.txt 补充说明','',1],['indexnow_key','IndexNow Key'],['baidu_token','百度推送 Token']]); echo '<p class="note">查看：<a href="llms.php">llms.txt</a> · <a href="sitemap.php">sitemap</a> · <a href="robots.txt">robots.txt</a></p></div>'; break;
case 'links':
 echo '<div class="card"><p class="note">每行一条：名称|网址</p>'; settings_form($set,[['links','友链列表','名称|https://example.com',1]]); echo '</div>'; break;
case 'nav':
 echo '<div class="card"><p class="note">每行一条：分类|名称|网址|描述</p>'; settings_form($set,[['nav_items','导航站点','开发|GitHub|https://github.com|代码托管',1]]); echo '</div>'; break;
case 'ad':
 echo '<div class="card">'; settings_form($set,[['ad_home','首页广告代码','',1],['ad_article','文章页广告代码','',1],['ad_note','广告说明']]); echo '</div>'; break;
case 'contact':
 echo '<div class="card">'; settings_form($set,[['contact_email','邮箱'],['contact_wechat','微信'],['contact_note','联系说明','',1]]); echo '</div>'; break;
case 'beian':
 echo '<div class="card">'; settings_form($set,[['beian_icp','ICP 备案号'],['beian_police','公安备案号']]); echo '</div>'; break;
case 'theme':
 echo '<div class="card">'; settings_form($set,[['theme_default','默认主题','light / dark'],['theme_accent','主题色','#c9921a']]); echo '</div>'; break;
case 'submit':
 echo '<div class="card">'; settings_form($set,[['submit_enabled','开放收录提交','1 开 / 0 关'],['submit_note','提交说明','',1]]); echo '</div>'; break;
case 'keys':
 echo '<div class="card">'; settings_form($set,[['site_name_override','站名'],['github_token_note','GitHub Token 状态','在安装配置里设置，这里只记备注']]);
 echo '<p class="note">管理员密码、抓取 key 在安装向导设置，存 data/config.local.php，不在这里显示。改密码请重新运行安装向导或改配置文件。</p></div>'; break;
case 'translate':
 echo '<div class="card">'; settings_form($set,[['translate_default','描述默认语言','zh / orig'],['translate_note','翻译说明','',1]]);
 echo '<p class="note">前台描述翻译走浏览器端接口，译文缓存本地。</p></div>'; break;
}
echo '</main></div></body></html>';
