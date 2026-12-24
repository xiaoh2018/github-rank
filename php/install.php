<?php
// 安装向导：首次打开网站自动进入，一步步配置；装完写 config 并锁定，之后不再进安装。
session_start();
$root = __DIR__;
$lockFile = $root . '/data/installed.lock';
$localCfg = $root . '/data/config.local.php';
function h($s){ return htmlspecialchars((string)$s, ENT_QUOTES, 'UTF-8'); }
function installed($lockFile, $localCfg){
  if (is_file($lockFile)) return true;
  if (is_file($localCfg)) { $c = @include $localCfg; if (is_array($c) && !empty($c['installed'])) return true; }
  return false;
}
if (empty($_SESSION['install_csrf'])) $_SESSION['install_csrf'] = bin2hex(random_bytes(16));
$csrf = $_SESSION['install_csrf'];
$done = installed($lockFile, $localCfg);
$step = max(1, min(4, (int)($_REQUEST['step'] ?? 1)));
$err = '';
$fetchKeyShown = '';

if (!$done && $_SERVER['REQUEST_METHOD'] === 'POST') {
  if (!hash_equals($csrf, $_POST['csrf'] ?? '')) { $err = '表单已过期，请刷新重试。'; }
  elseif ($step === 2) {
    $_SESSION['install_site'] = [
      'site_name' => trim($_POST['site_name'] ?? '') ?: 'GitHub 热门项目排行榜',
      'site_desc' => trim($_POST['site_desc'] ?? ''),
      'base_url'  => rtrim(trim($_POST['base_url'] ?? ''), '/'),
    ];
    header('Location: install.php?step=3'); exit;
  } elseif ($step === 3) {
    $site = $_SESSION['install_site'] ?? null;
    $pw = $_POST['admin_password'] ?? ''; $pw2 = $_POST['admin_password2'] ?? '';
    if (!$site) { header('Location: install.php?step=2'); exit; }
    if (strlen($pw) < 8) $err = '管理员密码至少 8 位。';
    elseif (!hash_equals($pw, $pw2)) $err = '两次输入的密码不一致。';
    else {
      $fetchKey = bin2hex(random_bytes(16));
      $cfg = [
        'installed' => true,
        'site_name' => $site['site_name'],
        'site_desc' => $site['site_desc'] ?: '按星标、增速发现近7天/30天最火的开源项目，数据来自 GitHub 官方 API。',
        'base_url' => $site['base_url'],
        'github_token' => trim($_POST['github_token'] ?? ''),
        'admin_password' => '',
        'admin_password_hash' => password_hash($pw, PASSWORD_DEFAULT),
        'fetch_key' => $fetchKey,
        'db' => ['driver'=>'sqlite','sqlite_path'=>__DIR__.'/data/rank.sqlite','host'=>'localhost','name'=>'','user'=>'','pass'=>''],
      ];
      // db 路径写成相对表达式，换目录不失效；其余用 var_export 安全转义
      $dbLine = "  'db' => ['driver'=>'sqlite','sqlite_path'=>__DIR__.'/data/rank.sqlite','host'=>'localhost','name'=>'','user'=>'','pass'=>''],\n";
      unset($cfg['db']);
      $body = "<?php\n// 由安装向导生成，请勿把本文件发给任何人。\nreturn [\n";
      foreach ($cfg as $k => $v) $body .= '  ' . var_export($k, true) . ' => ' . var_export($v, true) . ",\n";
      $body .= $dbLine . "];\n";
      if (!is_dir($root . '/data')) @mkdir($root . '/data', 0755, true);
      // 主配置写 data/config.local.php（不在源码包里，后续部署覆盖 config.php 也不会冲掉已装配置）；
      // 同时尽量写一份 config.php。绝不触碰 data/store.json 已有数据。
      $okLocal = @file_put_contents($localCfg, $body, LOCK_EX) !== false;
      if ($okLocal) @chmod($localCfg, 0600);
      $okMain = @file_put_contents($root . '/config.php', $body, LOCK_EX) !== false;
      if (!$okLocal && !$okMain) {
        $err = '写配置文件失败：请确认网站根目录和 data/ 目录可写（权限 755/775），再重试。';
      } else {
        @file_put_contents($lockFile, date('Y-m-d H:i:s') . "\n", LOCK_EX);
        unset($_SESSION['install_site']);
        $done = true; $step = 4; $fetchKeyShown = $fetchKey;
      }
    }
  }
}
$site = $_SESSION['install_site'] ?? ['site_name'=>'GitHub 热门项目排行榜','site_desc'=>'按星标、增速发现近7天/30天最火的开源项目，数据来自 GitHub 官方 API。','base_url'=>''];
$checks = [
  ['PHP 版本 ≥ 7.4', version_compare(PHP_VERSION, '7.4', '>='), PHP_VERSION],
  ['data/ 目录可写', is_dir($root.'/data') ? is_writable($root.'/data') : is_writable($root), is_dir($root.'/data') ? 'data/' : '将自动创建'],
  ['根目录可写（写 config.php）', is_writable($root), is_writable($root) ? '可写' : '不可写时只写 data/config.local.php，也能装'],
  ['JSON 扩展', extension_loaded('json'), extension_loaded('json') ? '有' : '缺失'],
  ['cURL（抓 GitHub 数据）', extension_loaded('curl'), extension_loaded('curl') ? '有' : '没有也能装，抓取可能受限'],
  ['已有数据 data/store.json', true, is_file($root.'/data/store.json') ? '已存在，安装不会覆盖它' : '暂无，装完首次抓取生成'],
];
$canInstall = $checks[0][1] && $checks[1][1] && $checks[3][1];
?><!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>安装向导 - GitHub 热门项目排行榜</title>
<style>body{font-family:system-ui,-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;background:#f6f7f9;color:#1c2430;margin:0;padding:24px 16px}.card{max-width:640px;margin:0 auto;background:#fff;border:1px solid #e3e7ee;border-radius:14px;padding:28px}h1{font-size:22px;margin:0 0 6px}.sub{color:#667085;margin:0 0 20px}.steps{display:flex;gap:8px;margin-bottom:22px;flex-wrap:wrap}.steps span{padding:6px 12px;border-radius:999px;background:#eef1f6;color:#667085;font-size:13px}.steps span.on{background:#f0b429;color:#1c2430;font-weight:600}label{display:block;font-weight:600;margin:16px 0 6px}input{width:100%;box-sizing:border-box;padding:11px 12px;border:1px solid #cfd6e1;border-radius:9px;font-size:15px}.hint{color:#667085;font-size:13px;margin-top:5px}.btn{display:inline-block;margin-top:24px;background:#f0b429;border:0;color:#1c2430;font-weight:700;padding:12px 26px;border-radius:10px;font-size:15px;cursor:pointer;text-decoration:none}.btn.ghost{background:#eef1f6}.err{background:#fff1f1;border:1px solid #f3c2c2;color:#a11;padding:12px;border-radius:10px}table{width:100%;border-collapse:collapse}td{padding:9px 4px;border-bottom:1px solid #eef1f6}.ok{color:#12805c;font-weight:700}.bad{color:#c0392b;font-weight:700}code{background:#eef1f6;padding:2px 7px;border-radius:6px;word-break:break-all}</style>
</head><body><div class="card">
<h1>安装向导</h1><p class="sub">一步步配置，装完自动锁定，以后打开网站直接进榜单。</p>
<div class="steps">
<span class="<?= $step===1?'on':'' ?>">1 环境检查</span><span class="<?= $step===2?'on':'' ?>">2 站点配置</span><span class="<?= $step===3?'on':'' ?>">3 管理员密码</span><span class="<?= $step===4?'on':'' ?>">4 完成</span>
</div>
<?php if ($err): ?><p class="err"><?= h($err) ?></p><?php endif; ?>

<?php if ($done && $step !== 4): ?>
  <p><b>已经安装过了。</b>安装向导已锁定，不会再让你配置。</p>
  <a class="btn" href="index.php">进入榜单</a> <a class="btn ghost" href="admin.php">进后台</a>

<?php elseif ($step === 1): ?>
  <table><?php foreach ($checks as $c): ?><tr><td><?= h($c[0]) ?></td><td class="<?= $c[1]?'ok':'bad' ?>"><?= $c[1]?'✓':'✗' ?></td><td><?= h($c[2]) ?></td></tr><?php endforeach; ?></table>
  <?php if ($canInstall): ?><a class="btn" href="install.php?step=2">下一步：站点配置</a>
  <?php else: ?><p class="err">环境不满足：请先把 data/ 目录设为可写（755/775），再刷新本页。</p><?php endif; ?>

<?php elseif ($step === 2): ?>
  <form method="post" action="install.php?step=2">
    <input type="hidden" name="csrf" value="<?= h($csrf) ?>">
    <label>站点名称</label><input name="site_name" value="<?= h($site['site_name']) ?>" required>
    <label>站点介绍</label><input name="site_desc" value="<?= h($site['site_desc']) ?>">
    <label>站点地址（可留空，自动识别）</label><input name="base_url" value="<?= h($site['base_url']) ?>" placeholder="如 http://etool.hsk.top">
    <button class="btn">下一步：设置管理员密码</button>
  </form>

<?php elseif ($step === 3): ?>
  <form method="post" action="install.php?step=3">
    <input type="hidden" name="csrf" value="<?= h($csrf) ?>">
    <label>管理员密码（至少 8 位，后台登录用）</label><input type="password" name="admin_password" required autocomplete="new-password">
    <label>再输入一次</label><input type="password" name="admin_password2" required autocomplete="new-password">
    <label>GitHub Token（可选，留空走公开 API）</label><input name="github_token" autocomplete="off">
    <p class="hint">密码只存哈希，不存明文。点安装后写配置文件并锁定安装向导，已有榜单数据不会被覆盖。</p>
    <button class="btn">安装</button> <a class="btn ghost" href="install.php?step=2">上一步</a>
  </form>

<?php elseif ($step === 4): ?>
  <p><b>安装完成。</b>配置已写入，安装向导已锁定。</p>
  <?php if ($fetchKeyShown): ?><p>定时抓取地址（只显示这一次，存好）：<br><code>fetch.php?key=<?= h($fetchKeyShown) ?></code></p><?php endif; ?>
  <a class="btn" href="index.php">进入榜单</a> <a class="btn ghost" href="admin.php">进后台登录</a>
<?php endif; ?>
</div></body></html>
