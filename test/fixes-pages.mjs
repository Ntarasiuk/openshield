// Pages for the "fixes" part of e2e.mjs.
const LOREM = 'The council voted on Tuesday to extend the riverside path by two miles, after a long debate about cost and trees. '.repeat(12);
const shell = (title, body, head = '') => `<!doctype html><html><head><title>${title}</title>${head}</head><body style="font:16px sans-serif;margin:20px">${body}</body></html>`;

export function fixesPage(url, other) {
  const path = url.split('?')[0];
  const js = (s) => ({ type: 'text/javascript', body: s });
  const html = (body) => ({ type: 'text/html', body });
  if (path === '/frame') return html('<body style="margin:0;background:#fc0">BUY NOW');
  if (path === '/fx/app.js') return js(`document.querySelector('main').innerHTML = '<h2>Story</h2><p>${LOREM}</p>' + '<button>Reply</button>'.repeat(10);`);
  if (path === '/fx/color.js') return js('document.documentElement.dataset.ok = "1";');
  if (path.startsWith('/fx/')) return js('/* tracker */');

  // Ads with names no list knows, next to things that only look like ads.
  if (path === '/town') {
    const card = (i, extra = '') => `<div class="k${i}f8a2c91"><a href="/story${i}"><img src="/ads/p.gif" width="200" height="110"></a><p>Story number ${i} about town</p>${extra}</div>`;
    return html(shell('ads', `
      <h1>Town news</h1>
      <div id="wrapq7"><div id="zq7-top"></div></div>
      <script>var googletag=window.googletag||{cmd:[]};googletag.cmd.push(function(){googletag.defineSlot('/123/top',[[728,90]],'zq7-top');});
        document.getElementById('zq7-top').innerHTML='<iframe style="width:728px;height:90px" srcdoc="ad"></iframe>';</script>
      <main><p id="story">${LOREM}</p><p id="mention">Sponsored content is a growing part of local news. <b>Sponsored</b> posts must be marked.</p>
        <table><tr><td id="cell">Sponsored</td><td>$400</td></tr></table>
        <iframe id="video" src="https://www.youtube.com/embed/x" width="300" height="250" title="Video"></iframe>
        <iframe id="widget" src="${other}/frame" width="300" height="250" title="Weather"></iframe>
      </main>
      <section id="feed">${card(1)}${card(2)}${card(3, '<span>Sponsored</span>')}${card(4)}${card(5)}</section>
      <div id="sections">${[1, 2, 3, 4].map((s) => `<section class="sec${s}"><h2>Section ${s}</h2>${[1, 2, 3, 4].map((n) => `<a href="/s${s}/${n}"><img src="/ads/p.gif" width="200" height="60">A story from section ${s} number ${n}</a>`).join('')}${s === 2 ? '<p>Advertisement</p>' : s === 3 ? '<p style="position:absolute;width:1px;height:1px;overflow:hidden">Advertisement</p>' : ''}</section>`).join('')}</div>
      <div id="player"><video width="400" height="220"></video><span>Ad</span><a href="/more">Learn more</a></div>
      <div id="split"><a href="${other}/buy?utm_medium=cpc"><img src="/ads/p.gif" width="300" height="250"></a><div><span>S</span><span>p</span><span>o</span><span>n</span><span>s</span><span>o</span><span>r</span><span>e</span><span>d</span></div></div>
      <form id="login"><input type="email"><input type="password"><button>Log in</button></form>`));
  }
  // One plain ad, plus one whose only selector would take the article with it.
  if (path === '/one-ad') return html(shell('one ad', `<h1>Blog</h1>
    <div class="partner-strip" id="ad1" style="width:300px"><span>Advertisement</span><iframe src="${other}/frame" width="300" height="250"></iframe></div>
    <main><p>${LOREM}</p></main>${'<button>x</button>'.repeat(8)}`));
  if (path === '/sticky-ad') return html(shell('comes back', `<h1>Blog</h1><main><p>${LOREM}</p></main><div id="host"></div>
    <script>let n=0;const put=()=>{const d=document.createElement('div');d.className='zone-'+'abcdefgh'[n++];d.innerHTML='<span>Advertisement</span><iframe src="${other}/frame" width="300" height="250"></iframe>';document.getElementById('host').replaceChildren(d);};put();
    setInterval(()=>{const d=document.getElementById('host').firstChild;if(n<3&&d&&getComputedStyle(d).display==='none')put();},200);</script>`));

  const trackers = Array.from({ length: 14 }, (_, i) => `<script src="${other}/fx/t${i}.js"></script>`).join('');
  if (path === '/needs-script') return html(shell('needs script', `<h1>App</h1><main></main>${trackers}<script src="${other}/fx/app.js"></script>`));
  if (path === '/needs-element') return html(shell('needs element', `<h1>App</h1><div class="trk-a">a</div><div class="trk-b">b</div><main class="story-body-q"><p>${LOREM}</p></main>`));
  if (path === '/needs-flag') return html(shell('needs flag', `<h1>App</h1><main></main><script>window.siteReady=true;addEventListener('load',()=>setTimeout(()=>{document.querySelector('main').textContent=window.siteReady?${JSON.stringify(LOREM)}:'Please turn off your ad blocker to continue.';},300));</script>`));
  if (path === '/subtle') return html(shell('subtle', `<h1>App</h1><main><p>${LOREM}</p></main>${trackers}<script src="${other}/fx/color.js"></script>`));
  if (path === '/prompts') return html(shell('prompts', `<h1>Shop</h1><aside class="right-rail-x"><h3>Popular</h3><p>links and more links</p></aside><main><p>${LOREM.repeat(3)}</p></main>
    <div id="dim" style="position:fixed;inset:0;background:rgba(0,0,0,.5);z-index:500"></div>
    <div id="nl" style="position:fixed;left:30%;top:20%;width:400px;height:260px;background:#fff;z-index:501"><h3>Join our newsletter</h3><p>Get 10% off your first order</p><input type="email"><button>Subscribe</button></div>
    <div id="signin" style="position:fixed;right:10px;bottom:10px;width:260px;height:160px;background:#eee;z-index:400"><p>Sign up or log in</p><input type="email"><input type="password"></div>
    <script>document.body.style.overflow='hidden'</script>`));
  return null;
}
