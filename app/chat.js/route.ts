// AI chat widget served at https://crawlproof.com/chat.js.
//
// Loaded two ways:
//   1. /stats.js lazy-loads it when the project has the chat module on
//      (Stats -> AI chat in the dashboard). No second tag to paste.
//   2. Directly: <script async src="https://crawlproof.com/chat.js" data-site="<project_id>"></script>
//      (the @profullstack/footer `chat` option prints this).
//
// Answers come from AI on c0mpute; "Text a human" texts the site's human
// through smshub and their SMS replies show up here.
//
// Same hard rules as stats.js and careers.js: no dependencies, and any failure
// leaves the host page as it was. Everything renders inside a shadow root with
// a constructable stylesheet (no inline <style>, so strict CSPs keep working),
// and every message is set with textContent, never as HTML.

import { env } from "@/lib/env";

const snippet = `(function(){
  try {
    var ORIGIN = ${JSON.stringify(env.siteUrl)};
    var pre = window.__crawlproofChat || {};
    var siteId = pre.site;
    if (!siteId) {
      var sc = document.currentScript;
      if (!sc) {
        var all = document.getElementsByTagName('script');
        for (var i = all.length - 1; i >= 0; i--) {
          if (all[i].src && all[i].src.indexOf('/chat.js') !== -1) { sc = all[i]; break; }
        }
      }
      siteId = sc && sc.dataset && sc.dataset.site;
    }
    if (!siteId || window.__crawlproofChatMounted) return;
    window.__crawlproofChatMounted = true;

    var KEY = 'crawlproof.chat.' + siteId;
    function load() { try { return JSON.parse(localStorage.getItem(KEY) || 'null') || {}; } catch (_) { return {}; } }
    function save(st) { try { localStorage.setItem(KEY, JSON.stringify(st)); } catch (_) {} }
    function pageCtx() {
      var d = document.querySelector('meta[name="description"]') || document.querySelector('meta[property="og:description"]');
      return { title: (document.title || '').slice(0, 200), description: d ? String(d.getAttribute('content') || '').slice(0, 400) : '' };
    }
    function visitor() { try { return localStorage.getItem('crawlproof.visitor') || ''; } catch (_) { return ''; } }

    function api(path, opts) {
      return fetch(ORIGIN + '/api/chat/v1/' + path, Object.assign({ credentials: 'omit', mode: 'cors' }, opts || {}))
        .then(function(r){ return r.json().then(function(j){ if (!r.ok) throw new Error(j && j.error || ('HTTP ' + r.status)); return j; }); });
    }

    function boot(cfg) {
      if (!cfg || !cfg.enabled) return;
      var st = load();
      var lastId = 0, status = st.status || 'ai', pending = false, open = false, timer = null, unread = false;

      var host = document.createElement('div');
      host.setAttribute('data-crawlproof-chat', '');
      host.style.cssText = 'position:fixed;z-index:2147483000;bottom:0;' + (cfg.position === 'left' ? 'left:0' : 'right:0');
      var root = host.attachShadow ? host.attachShadow({ mode: 'open' }) : host;
      var accent = cfg.accent || '#4f46e5';
      var css = [
        ':host{all:initial}',
        '*{box-sizing:border-box;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif}',
        '.btn{position:fixed;bottom:18px;' + (cfg.position === 'left' ? 'left' : 'right') + ':18px;width:56px;height:56px;border-radius:50%;border:0;background:' + accent + ';color:#fff;cursor:pointer;box-shadow:0 6px 20px rgba(0,0,0,.25);display:flex;align-items:center;justify-content:center}',
        '.btn svg{width:26px;height:26px;fill:currentColor}',
        '.dot{position:absolute;top:6px;right:6px;width:12px;height:12px;border-radius:50%;background:#ef4444;border:2px solid #fff;display:none}',
        '.dot.on{display:block}',
        '.panel{position:fixed;bottom:86px;' + (cfg.position === 'left' ? 'left' : 'right') + ':18px;width:min(370px,calc(100vw - 24px));height:min(540px,calc(100vh - 110px));background:#fff;color:#111;border-radius:14px;box-shadow:0 12px 40px rgba(0,0,0,.28);display:none;flex-direction:column;overflow:hidden;font-size:14px;line-height:1.4}',
        '.panel.on{display:flex}',
        '@media (prefers-color-scheme:dark){.panel{background:#18181b;color:#f4f4f5}.in{background:#27272a!important}.ta,.f input{background:#27272a!important;color:#f4f4f5!important;border-color:#3f3f46!important}.foot{border-color:#3f3f46!important}}',
        '.head{background:' + accent + ';color:#fff;padding:12px 14px;display:flex;align-items:center;justify-content:space-between;gap:8px}',
        '.head b{font-size:15px}',
        '.x{background:transparent;border:0;color:#fff;font-size:22px;line-height:1;cursor:pointer;padding:0 4px}',
        '.log{flex:1;overflow-y:auto;padding:12px;display:flex;flex-direction:column;gap:8px}',
        '.m{max-width:85%;padding:8px 11px;border-radius:12px;white-space:pre-wrap;word-wrap:break-word}',
        '.out{align-self:flex-end;background:' + accent + ';color:#fff;border-bottom-right-radius:4px}',
        '.in{align-self:flex-start;background:#f1f5f9;border-bottom-left-radius:4px}',
        '.who{display:block;font-size:11px;opacity:.65;margin-bottom:2px}',
        '.sys{align-self:center;font-size:12px;opacity:.7;text-align:center;max-width:95%}',
        '.typing{align-self:flex-start;font-size:12px;opacity:.6;padding:2px 4px}',
        '.foot{border-top:1px solid #e5e7eb;padding:8px;display:flex;flex-direction:column;gap:6px}',
        '.row{display:flex;gap:6px}',
        '.ta{flex:1;resize:none;border:1px solid #d1d5db;border-radius:10px;padding:8px 10px;font-size:14px;min-height:40px;max-height:110px;background:#fff;color:#111}',
        '.send{border:0;border-radius:10px;background:' + accent + ';color:#fff;padding:0 14px;cursor:pointer;font-size:14px}',
        '.send:disabled{opacity:.5;cursor:default}',
        '.human{align-self:flex-start;background:transparent;border:0;color:inherit;opacity:.8;text-decoration:underline;cursor:pointer;font-size:12px;padding:2px}',
        '.f{display:none;flex-direction:column;gap:6px;padding:8px;border:1px solid #e5e7eb;border-radius:10px}',
        '.f.on{display:flex}',
        '.f input{border:1px solid #d1d5db;border-radius:8px;padding:7px 9px;font-size:13px;background:#fff;color:#111}',
        '.f p{margin:0;font-size:12px;opacity:.75}',
        '.err{color:#dc2626;font-size:12px;min-height:0}',
        '.brand{font-size:10px;opacity:.5;text-align:center}',
        '.brand a{color:inherit}'
      ].join('');
      var styled = false;
      try {
        if (root !== host && 'adoptedStyleSheets' in root && typeof CSSStyleSheet === 'function') {
          var sheet = new CSSStyleSheet(); sheet.replaceSync(css); root.adoptedStyleSheets = [sheet]; styled = true;
        }
      } catch (_) {}
      if (!styled) { var se = document.createElement('style'); se.textContent = css; root.appendChild(se); }

      function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }

      var btn = el('button', 'btn');
      btn.type = 'button';
      btn.setAttribute('aria-label', cfg.title || 'Chat');
      btn.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 4h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H8l-4 4V6a2 2 0 0 1 2-2z"/></svg>';
      var dot = el('span', 'dot'); btn.appendChild(dot);

      var panel = el('div', 'panel');
      panel.setAttribute('role', 'dialog');
      panel.setAttribute('aria-label', cfg.title || 'Chat');
      var head = el('div', 'head'); head.appendChild(el('b', null, cfg.title || 'Chat'));
      var x = el('button', 'x', '\\u00d7'); x.type = 'button'; x.setAttribute('aria-label', 'Close chat'); head.appendChild(x);
      var log = el('div', 'log'); log.setAttribute('aria-live', 'polite');
      var typing = el('div', 'typing', 'Typing\\u2026');
      var foot = el('div', 'foot');
      var form = el('div', 'f');
      form.appendChild(el('p', null, 'A person will get your chat by text message and reply here. Leave a way to reach you in case you close this page (optional).'));
      var nameIn = el('input'); nameIn.placeholder = 'Your name'; nameIn.maxLength = 80; nameIn.autocomplete = 'name';
      var contactIn = el('input'); contactIn.placeholder = 'Phone or email'; contactIn.maxLength = 120; contactIn.autocomplete = 'email';
      var formRow = el('div', 'row');
      var formSend = el('button', 'send', 'Text them'); formSend.type = 'button';
      var formCancel = el('button', 'human', 'Cancel'); formCancel.type = 'button';
      form.appendChild(nameIn); form.appendChild(contactIn); formRow.appendChild(formSend); formRow.appendChild(formCancel); form.appendChild(formRow);
      var humanBtn = el('button', 'human', cfg.humanLabel || 'Text a human'); humanBtn.type = 'button';
      var err = el('div', 'err');
      var row = el('div', 'row');
      var ta = el('textarea', 'ta'); ta.rows = 1; ta.placeholder = 'Type a message\\u2026'; ta.maxLength = 2000; ta.setAttribute('aria-label', 'Message');
      var send = el('button', 'send', 'Send'); send.type = 'button';
      row.appendChild(ta); row.appendChild(send);
      foot.appendChild(form);
      if (cfg.human) foot.appendChild(humanBtn);
      foot.appendChild(err); foot.appendChild(row);
      var brand = el('div', 'brand'); var ba = el('a', null, 'AI chat by CrawlProof'); ba.href = ORIGIN + '/?ref=chat'; ba.target = '_blank'; ba.rel = 'noopener'; brand.appendChild(ba); foot.appendChild(brand);
      panel.appendChild(head); panel.appendChild(log); panel.appendChild(foot);
      root.appendChild(panel); root.appendChild(btn);
      (document.body || document.documentElement).appendChild(host);

      function scroll() { log.scrollTop = log.scrollHeight; }
      function add(m) {
        if (m.id && m.id <= lastId) return;
        if (m.id) lastId = m.id;
        if (m.role === 'system') { log.appendChild(el('div', 'sys', m.body)); }
        else {
          var b = el('div', 'm ' + (m.role === 'visitor' ? 'out' : 'in'));
          if (m.role === 'human') b.appendChild(el('span', 'who', 'Person'));
          b.appendChild(document.createTextNode(m.body));
          log.appendChild(b);
          if (m.role !== 'visitor') { pending = false; if (!open) { unread = true; dot.className = 'dot on'; } }
        }
        if (typing.parentNode) log.appendChild(typing);
        scroll();
      }
      function showTyping(on) {
        if (on && !typing.parentNode) log.appendChild(typing);
        if (!on && typing.parentNode) typing.parentNode.removeChild(typing);
        scroll();
      }
      function apply(j) {
        if (j.status) { status = j.status; st.status = status; save(st); }
        (j.messages || []).forEach(add);
        humanBtn.style.display = status === 'ai' ? '' : 'none';
        showTyping(pending);
        schedule();
      }
      function schedule() {
        clearTimeout(timer);
        if (!st.conversation || status === 'closed') return;
        var waitingOnHuman = status === 'waiting' || status === 'human';
        if (!pending && !waitingOnHuman) return;
        var ms = pending ? 2000 : (open ? 3000 : 20000);
        if (pending && st.pendingSince && Date.now() - st.pendingSince > 120000) { pending = false; showTyping(false); return; }
        timer = setTimeout(poll, ms);
      }
      function poll() {
        api('messages?site=' + encodeURIComponent(siteId) + '&conversation=' + encodeURIComponent(st.conversation) + '&token=' + encodeURIComponent(st.token) + '&after=' + lastId)
          .then(apply)
          .catch(function(e){
            if (/not found|closed/i.test(e.message)) { st = {}; save(st); status = 'ai'; return; }
            timer = setTimeout(poll, 10000);
          });
      }
      function greet() { if (!log.firstChild && cfg.greeting) add({ id: 0, role: 'ai', body: cfg.greeting }); unread = false; dot.className = 'dot'; }
      function toggle(on) {
        open = on == null ? !open : on;
        // One prompt at a time, shared with the feedback card and the offer card.
        if (open) window.__crawlproofPrompt = window.__crawlproofPrompt || 'chat';
        else if (window.__crawlproofPrompt === 'chat') window.__crawlproofPrompt = null;
        panel.className = 'panel' + (open ? ' on' : '');
        if (open) { unread = false; dot.className = 'dot'; greet(); setTimeout(function(){ try { ta.focus(); } catch (_) {} }, 50); schedule(); }
      }
      function sendMsg() {
        var text = ta.value.trim();
        if (!text || send.disabled) return;
        err.textContent = '';
        send.disabled = true;
        var local = el('div', 'm out', text); log.appendChild(local); scroll();
        ta.value = '';
        api('messages', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ site: siteId, conversation: st.conversation || '', token: st.token || '', message: text, page: location.href, visitor: visitor(), after: lastId, ctx: pageCtx() })
        }).then(function(j){
          st.conversation = j.conversation; st.token = j.token || st.token;
          if (j.pending) { pending = true; st.pendingSince = Date.now(); }
          save(st);
          if (local.parentNode) local.parentNode.removeChild(local);
          apply(j);
        }).catch(function(e){
          err.textContent = e.message || 'Could not send.';
          ta.value = text;
          if (local.parentNode) local.parentNode.removeChild(local);
        }).then(function(){ send.disabled = false; });
      }
      function askHuman() {
        err.textContent = '';
        if (!st.conversation) { err.textContent = 'Type your question first, then tap ' + (cfg.humanLabel || 'Text a human') + '.'; return; }
        formSend.disabled = true;
        api('human', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ site: siteId, conversation: st.conversation, token: st.token, name: nameIn.value, contact: contactIn.value, after: lastId })
        }).then(function(j){ form.className = 'f'; pending = false; apply(j); })
          .catch(function(e){ err.textContent = e.message || 'Could not reach a person.'; })
          .then(function(){ formSend.disabled = false; });
      }

      btn.addEventListener('click', function(){ toggle(); });
      x.addEventListener('click', function(){ toggle(false); });
      send.addEventListener('click', sendMsg);
      ta.addEventListener('keydown', function(e){ e.stopPropagation(); if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendMsg(); } });
      // Host pages with single-key shortcuts must not eat what people type here.
      [nameIn, contactIn].forEach(function(i){ i.addEventListener('keydown', function(e){ e.stopPropagation(); }); });
      humanBtn.addEventListener('click', function(){ form.className = 'f on'; nameIn.focus(); });
      formCancel.addEventListener('click', function(){ form.className = 'f'; });
      formSend.addEventListener('click', askHuman);

      if (st.conversation) {
        api('messages?site=' + encodeURIComponent(siteId) + '&conversation=' + encodeURIComponent(st.conversation) + '&token=' + encodeURIComponent(st.token) + '&after=0')
          .then(function(j){ greet(); apply(j); })
          .catch(function(){ st = {}; save(st); status = 'ai'; });
      }
    }

    function start() {
      if (pre.config) return boot(pre.config);
      fetch(ORIGIN + '/api/chat/v1/config?site=' + encodeURIComponent(siteId), { credentials: 'omit', mode: 'cors' })
        .then(function(r){ return r.ok ? r.json() : null; })
        .then(boot)
        .catch(function(){});
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
    else start();
  } catch (_) {}
})();`;

export async function GET() {
  return new Response(snippet, {
    headers: {
      "content-type": "application/javascript; charset=utf-8",
      "cache-control": "public, max-age=300, s-maxage=300",
      "access-control-allow-origin": "*",
    },
  });
}
