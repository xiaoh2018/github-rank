import { openCdp } from './lib/cdp.mjs';

const BASE = process.env.PROBE_BASE || 'http://127.0.0.1:8123';
const width = Number(process.env.WIDTH || 1294);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

(async () => {
  const cdp = await openCdp({ width, height: 1000, mobile: false });
  const waitFor = async (expression, timeout = 20000) => {
    for (let elapsed = 0; elapsed < timeout; elapsed += 150) {
      if (await cdp.js(expression) === true) return true;
      await sleep(150);
    }
    return false;
  };
  const evaluate = (expression) => cdp.js(expression);
  try {
  await cdp.init();
  await cdp.send('Page.navigate', { url: BASE + '/admin' });
  if (!await waitFor("!!document.getElementById('pw')")) throw new Error('登录页未出现');
  await sleep(500);
  await evaluate("(function(){var p=document.getElementById('pw');var f=document.getElementById('loginForm');p.value='dev';f.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));return true;})()");
  if (!await waitFor("!!document.getElementById('app') && document.getElementById('app').hidden === false", 12000)) {
    const state = await evaluate("({url:location.href,gate:document.getElementById('gate')&&document.getElementById('gate').hidden,app:document.getElementById('app')&&document.getElementById('app').hidden,err:(document.getElementById('loginErr')||{}).textContent,bar:(document.getElementById('errBar')||{}).textContent})");
    throw new Error('后台登录失败 ' + JSON.stringify(state));
  }
  await evaluate("document.querySelector('.nav[data-tab=\"articles\"]').click(); true");
  if (!await waitFor("!!document.querySelector('#pane-articles table') && document.querySelectorAll('#artTbody tr').length>0")) throw new Error('文章表未出现');
  await sleep(800);
  await evaluate("window.scrollTo(0,0); true");
  const result = await evaluate(`(function(){
    var tr = document.querySelector('#artTbody tr');
    var td = tr && tr.children[4];
    var table = document.querySelector('#pane-articles table');
    if (!table || !tr || !td) return {error:'article table missing',ready:false};
    function overlap(a,b){return a.x < b.right-0.5 && a.right > b.x+0.5 && a.y < b.bottom-0.5 && a.bottom > b.y+0.5;}
    var acts = td ? Array.from(td.querySelectorAll('button,a')) : [];
    function rect(el){var r=el.getBoundingClientRect();return {x:Math.round(r.x),y:Math.round(r.y),w:Math.round(r.width),h:Math.round(r.height),right:Math.round(r.right),bottom:Math.round(r.bottom)};}
    var actRects = acts.map(function(a){return {text:a.textContent.trim(),rect:rect(a)};});
    var overlaps = [];
    for(var i=0;i<actRects.length;i++)for(var j=i+1;j<actRects.length;j++){
      if(overlap(actRects[i].rect,actRects[j].rect)) overlaps.push([actRects[i].text,actRects[j].text]);
    }
    return {
      width: innerWidth,
      table: rect(table),
      tableLayout: getComputedStyle(table).tableLayout,
      td: rect(td),
      tdDisplay: getComputedStyle(td).display,
      tdGrid: getComputedStyle(td).gridTemplateColumns,
      tdWhite: getComputedStyle(td).whiteSpace,
      acts: actRects.map(function(a){return {text:a.text,display:getComputedStyle(acts[actRects.indexOf(a)]).display,rect:a.rect};}),
      overlaps: overlaps,
      panes: getComputedStyle(document.getElementById('pane-articles')).maxWidth,
      card: rect(document.querySelector('#pane-articles .card:has(#artTbody)'))
    };
  })()`);
  if (!result || result.ready === false) throw new Error(result && result.error || '文章表测量失败');
  console.log(JSON.stringify(result, null, 2));
  } finally {
    await cdp.close();
  }
})().catch((error) => {
  console.error('ERROR ' + error.message);
  process.exit(1);
});
