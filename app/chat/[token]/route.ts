// The operator page for one chat: https://crawlproof.com/chat/<token>, the link
// in every "Text a human" message. Whole transcript, a reply box, and the
// visitor's contact, with no sign-in (the link is the credential).
//
// A route handler rather than a page.tsx on purpose: the root layout loads
// analytics scripts that report the page URL, which here is a secret. This
// document loads nothing from anywhere else, and holds no chat data itself, so
// a link preview fetching it learns nothing.

import { randomBytes } from "node:crypto";

export const dynamic = "force-dynamic";

const html = (nonce: string) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<meta name="referrer" content="no-referrer">
<title>Chat · CrawlProof</title>
<style nonce="${nonce}">
:root{color-scheme:light dark;--bg:#fff;--fg:#111;--mut:#64748b;--line:#e2e8f0;--in:#f1f5f9;--acc:#4f46e5;--err:#b91c1c}
@media (prefers-color-scheme:dark){:root{--bg:#0b0d10;--fg:#f4f4f5;--mut:#a1a1aa;--line:#27272a;--in:#1f1f23;--err:#f87171}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.45 system-ui,-apple-system,Segoe UI,Roboto,sans-serif}
main{max-width:720px;margin:0 auto;height:100dvh;display:flex;flex-direction:column}
header{padding:12px 16px;border-bottom:1px solid var(--line)}
h1{font-size:17px;margin:0;overflow-wrap:anywhere}
header p{margin:4px 0 0;font-size:14px;color:var(--mut);overflow-wrap:anywhere}
a{color:inherit}
#log{flex:1;overflow-y:auto;padding:16px;display:flex;flex-direction:column;gap:10px}
.m{max-width:88%;padding:9px 12px;border-radius:12px;white-space:pre-wrap;overflow-wrap:anywhere;background:var(--in);align-self:flex-start}
.human{align-self:flex-end;background:var(--acc);color:#fff}
.ai{opacity:.75}
.system{align-self:center;background:none;font-size:13px;color:var(--mut);text-align:center;padding:0}
.who{display:block;font-size:12px;opacity:.75}
form{border-top:1px solid var(--line);padding:12px 16px calc(12px + env(safe-area-inset-bottom));display:flex;flex-direction:column;gap:8px}
textarea{width:100%;min-height:76px;resize:vertical;font:inherit;padding:10px;border:1px solid var(--line);border-radius:10px;background:var(--bg);color:var(--fg)}
.row{display:flex;gap:8px;align-items:center;justify-content:space-between}
button{font:inherit;min-height:44px;padding:0 18px;border-radius:10px;border:1px solid var(--line);background:none;color:inherit;cursor:pointer}
button.go{background:var(--acc);border-color:var(--acc);color:#fff}
button:disabled{opacity:.5;cursor:default}
#err{color:var(--err);font-size:14px}
#err:empty{display:none}
[hidden]{display:none!important}
</style>
</head>
<body>
<main>
<header><h1 id="title">Loading chat...</h1><p id="who" hidden></p><p id="page" hidden></p></header>
<div id="log" role="log" aria-live="polite"></div>
<form id="form" hidden>
<div id="err" role="alert"></div>
<textarea id="text" maxlength="2000" aria-label="Your reply" placeholder="Your reply shows in their chat window"></textarea>
<div class="row"><button type="button" id="close">Close chat</button><button class="go" id="send">Send reply</button></div>
</form>
</main>
<script nonce="${nonce}">
(function(){
  var token = location.pathname.split('/').filter(Boolean).pop();
  var $ = function(id){ return document.getElementById(id); };
  var last = 0, busy = false, timer = null;
  var STATUS = { ai: 'with the AI', waiting: 'waiting for you', human: 'you are on it', closed: 'closed' };
  var WHO = { visitor: 'Visitor', ai: 'AI', human: 'You' };
  function call(post) {
    return fetch('/api/chat/v1/operator' + (post ? '' : '?after=' + last), {
      method: post ? 'POST' : 'GET',
      cache: 'no-store',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: post ? JSON.stringify(Object.assign({ after: last }, post)) : undefined
    }).then(function(r){ return r.json().then(function(j){
      if (!r.ok) { var e = new Error(j.error || ('HTTP ' + r.status)); e.status = r.status; throw e; }
      return j;
    }); });
  }
  function link(parent, href, text) {
    var a = document.createElement('a'); a.href = href; a.textContent = text; a.rel = 'noreferrer noopener';
    if (/^http/.test(href)) a.target = '_blank';
    parent.appendChild(a);
  }
  function show(j) {
    $('title').textContent = '#' + j.code + ' on ' + j.site + ': ' + (STATUS[j.status] || j.status);
    document.title = '#' + j.code + ' ' + j.site;
    var who = $('who'), c = j.visitorContact || '';
    who.textContent = '';
    if (j.visitorName) who.appendChild(document.createTextNode(j.visitorName + (c ? ' · ' : '')));
    if (/^[^\\s@]+@[^\\s@]+$/.test(c)) link(who, 'mailto:' + encodeURIComponent(c).replace('%40', '@') + '?subject=' + encodeURIComponent('Your chat on ' + j.site), c);
    else if (/^[+()\\d\\s.-]{7,}$/.test(c)) link(who, 'tel:' + c.replace(/[^+\\d]/g, ''), c);
    else who.appendChild(document.createTextNode(c));
    who.hidden = !who.textContent;
    var pg = $('page'); pg.textContent = '';
    if (/^https?:\\/\\//i.test(j.pageUrl || '')) link(pg, j.pageUrl, j.pageUrl);
    pg.hidden = !pg.textContent;
    var log = $('log'), end = log.scrollHeight - log.scrollTop - log.clientHeight < 80, added = false;
    j.messages.forEach(function(m){
      if (m.id <= last) return;
      last = m.id; added = true;
      var d = document.createElement('div'); d.className = 'm ' + m.role;
      if (WHO[m.role]) {
        var w = document.createElement('span'); w.className = 'who';
        w.textContent = WHO[m.role] + ' · ' + new Date(m.created_at).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
        d.appendChild(w);
      }
      d.appendChild(document.createTextNode(m.body));
      log.appendChild(d);
    });
    if (added && end) log.scrollTop = log.scrollHeight;
    $('form').hidden = j.status === 'closed';
    return j.status;
  }
  function next(ms) { clearTimeout(timer); timer = setTimeout(poll, ms); }
  function poll() {
    if (busy || document.hidden) return next(4000);
    call().then(function(j){ if (show(j) !== 'closed') next(4000); }).catch(function(e){
      if (e.status === 404) { $('title').textContent = 'This chat link does not work.'; $('form').hidden = true; return; }
      if (!last) $('title').textContent = 'Could not load the chat. Trying again...';
      next(10000);
    });
  }
  function act(post, done) {
    if (busy) return;
    busy = true; $('send').disabled = $('close').disabled = true; $('err').textContent = '';
    call(post).then(function(j){ done(); show(j); $('log').scrollTop = $('log').scrollHeight; })
      .catch(function(e){ $('err').textContent = e.message || 'Not sent. Try again.'; })
      .then(function(){ busy = false; $('send').disabled = $('close').disabled = false; });
  }
  $('form').addEventListener('submit', function(e){
    e.preventDefault();
    var t = $('text').value.trim();
    if (t) act({ message: t }, function(){ $('text').value = ''; });
  });
  $('text').addEventListener('keydown', function(e){
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); $('form').requestSubmit(); }
  });
  $('close').addEventListener('click', function(){
    if (confirm('Close this chat? The visitor will have to start a new one.')) act({ close: true }, function(){});
  });
  poll();
})();
</script>
</body>
</html>`;

export async function GET() {
  const nonce = randomBytes(16).toString("base64");
  return new Response(html(nonce), {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
      "x-robots-tag": "noindex, nofollow",
      "content-security-policy": `default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
    },
  });
}
