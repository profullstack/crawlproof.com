// Drop-in stats tracker served at https://crawlproof.com/stats.js.
// Customers paste:
//   <script data-site="<project_id>" src="https://crawlproof.com/stats.js"></script>
// We deliberately keep this tiny, dependency-free, and best-effort — failures
// must never break the host page.

import { env } from "@/lib/env";
import { VISITOR_SNIPPET } from "@/lib/tracker/visitorSnippet";
import { EXCLUDED_PATH } from "@/packages/conversions/src/core";

// The WebMCP plugin loads this. It is served from crawlproof.com itself
// (app/npm/[...path], proxying jsDelivr @0) because every site that runs
// stats.js already allows crawlproof.com in its CSP, while many do not allow
// cdn.jsdelivr.net. The path keeps "@profullstack/webmcp" so the load-once
// check below still recognises it.
const WEBMCP_EMBED = `${env.siteUrl}/npm/@profullstack/webmcp@0/src/embed.js`;

const snippet = `(function(){
  try {
    var s = document.currentScript;
    if (!s) {
      var scripts = document.getElementsByTagName('script');
      for (var i = scripts.length - 1; i >= 0; i--) {
        if (scripts[i].src && scripts[i].src.indexOf('/stats.js') !== -1) { s = scripts[i]; break; }
      }
    }
    var siteId = s && s.dataset && s.dataset.site;
    if (!siteId) return;
    // Load once per site per page. A second copy of the tag (a template and a
    // plugin both adding it, or a SPA re-inserting it) would double every
    // pageview, click and module load, so it stops here.
    var loaded = window.__crawlproofStats = window.__crawlproofStats || {};
    if (loaded[siteId]) return;
    loaded[siteId] = true;
    var endpoint = ${JSON.stringify(env.siteUrl)} + '/api/track';

    // Careers module. Opt-in per project in the dashboard, but we only pay to
    // load it on pages that look like a careers page — every other pageview
    // costs one querySelector and a string compare. /careers.js itself decides
    // whether the project actually has the module on.
    // Opt out entirely with data-careers="off"; point it elsewhere with
    // data-careers-path="/jobs".
    (function(){
      try {
        if (s.dataset.careers === 'off') return;
        var wanted = s.dataset.careersPath || '/careers';
        function maybeLoad() {
          try {
            var path = location.pathname.replace(/\\/+$/, '') || '/';
            var target = wanted.replace(/\\/+$/, '') || '/';
            if (!document.querySelector('[data-cp-careers]') && path !== target) return;
            if (window.__crawlproofCareers) return;
            window.__crawlproofCareers = { site: siteId };
            var cs = document.createElement('script');
            cs.src = ${JSON.stringify(env.siteUrl)} + '/careers.js';
            cs.async = true;
            (document.head || document.documentElement).appendChild(cs);
          } catch (_) {}
        }
        if (document.readyState === 'loading') {
          document.addEventListener('DOMContentLoaded', maybeLoad);
        } else {
          maybeLoad();
        }
      } catch (_) {}
    })();

    // Feedback survey module. On by default per project in the dashboard;
    // /feedback.js decides whether the project has it on, throttles itself per
    // visitor, and renders one quick question. Loads on any page (not path-
    // gated like careers) after load, with a small delay so it never competes
    // with the host page painting. Opt out entirely with data-feedback="off".
    (function(){
      try {
        if (s.dataset.feedback === 'off') return;
        function maybeLoad() {
          try {
            if (window.__crawlproofFeedback) return;
            window.__crawlproofFeedback = { site: siteId };
            var fs = document.createElement('script');
            fs.src = ${JSON.stringify(env.siteUrl)} + '/feedback.js';
            fs.async = true;
            (document.head || document.documentElement).appendChild(fs);
          } catch (_) {}
        }
        function schedule() { setTimeout(maybeLoad, 1500); }
        if (document.readyState === 'loading') {
          document.addEventListener('DOMContentLoaded', schedule);
        } else {
          schedule();
        }
      } catch (_) {}
    })();

    // WebMCP plugin. Loads the @profullstack/webmcp embed (site_info, open_page,
    // search, forms as tools, and the site's own MCP server) so an AI agent in
    // the visitor's browser can use the site through tools instead of clicks.
    // On when the tag has data-webmcp, or when the project switched it on in
    // the dashboard (asked only if the tag says nothing); data-webmcp="off"
    // always wins. Only browsers that ship WebMCP ever fetch anything; everyone
    // else pays one property check. Loaded at most once per page: skipped when
    // the page already has the embed or another copy of this tag injected it.
    (function(){
      try {
        var d = s.dataset;
        if (d.webmcp === 'off' || d.webmcp === 'false') return;
        var mc = null;
        try { mc = document.modelContext || navigator.modelContext; } catch (_) {}
        if (!mc || typeof mc.registerTool !== 'function') return;
        function present() {
          return window.__crawlproofWebMCP || window.ProfullstackWebMCP
            // The site's own tag may not have run yet (module scripts are
            // deferred, this one is not), so look for the element too.
            || document.querySelector('script[src*="@profullstack/webmcp"],script[type="module"][data-webmcp]');
        }
        if (present()) return;
        if (d.webmcp !== undefined) return inject({});
        fetch(${JSON.stringify(env.siteUrl)} + '/api/tracker/v1/webmcp?site=' + encodeURIComponent(siteId), { credentials: 'omit', mode: 'cors' })
          .then(function(r){ return r.ok ? r.json() : null; })
          .then(function(j){ if (j && j.enabled && !present()) inject(j.config || {}); })
          .catch(function(){});
      } catch (_) {}
      function inject(server) {
        window.__crawlproofWebMCP = true;
        var cfg = window.webmcpConfig || {};
        function put(key, value) { if (value != null && value !== '' && cfg[key] == null) cfg[key] = value; }
        put('mcp', d.webmcpMcp);
        put('mcpPrefix', d.webmcpMcpPrefix);
        if (d.webmcpMcpExclude) put('mcpExclude', d.webmcpMcpExclude.split(',').map(function(x){ return x.trim(); }));
        put('search', d.webmcpSearch);
        put('searchApi', d.webmcpSearchApi);
        put('searchDescription', d.webmcpSearchDescription);
        put('name', d.webmcpName);
        put('description', d.webmcpDescription);
        if (d.webmcpPages) { try { put('pages', JSON.parse(d.webmcpPages)); } catch (_) {} }
        if (d.webmcpForms === 'false') put('forms', false);
        if (d.webmcpLlmsTxt) put('llmsTxt', d.webmcpLlmsTxt === 'false' ? false : d.webmcpLlmsTxt);
        // Tag attributes first, then the dashboard config for anything unset.
        for (var k in server) put(k, server[k]);
        window.webmcpConfig = cfg;
        var ws = document.createElement('script');
        ws.type = 'module';
        ws.src = ${JSON.stringify(WEBMCP_EMBED)};
        ws.async = true;
        (document.head || document.documentElement).appendChild(ws);
      }
    })();

    // AI chat plugin. On by default per project (Stats -> AI chat). The config answer
    // is browser-cached (an hour when off, five minutes when on), so a site
    // without chat pays one cached request. Loads after the page is idle and
    // never twice (the footer may print a direct chat.js tag too).
    // data-chat="off" on the tag always wins.
    (function(){
      try {
        if (s.dataset.chat === 'off' || s.dataset.chat === 'false') return;
        function present() {
          return window.__crawlproofChat || window.__crawlproofChatMounted
            || document.querySelector('script[src*="/chat.js"]');
        }
        function go() {
          if (present()) return;
          fetch(${JSON.stringify(env.siteUrl)} + '/api/chat/v1/config?site=' + encodeURIComponent(siteId), { credentials: 'omit', mode: 'cors' })
            .then(function(r){ return r.ok ? r.json() : null; })
            .then(function(j){
              if (!j || !j.enabled || present()) return;
              window.__crawlproofChat = { site: siteId, config: j };
              var cs = document.createElement('script');
              cs.src = ${JSON.stringify(env.siteUrl)} + '/chat.js';
              cs.async = true;
              (document.head || document.documentElement).appendChild(cs);
            })
            .catch(function(){});
        }
        var idle = window.requestIdleCallback || function(fn){ return setTimeout(fn, 1500); };
        if (document.readyState === 'complete') idle(go);
        else window.addEventListener('load', function(){ idle(go); });
      } catch (_) {}
    })();

    // Conversions plugin (Stats -> Conversions, on by default). Does nothing until
    // the engaged signal below says a person is here, then asks once whether this
    // host has a rule for this page; almost every site answers no and that answer
    // is browser-cached for five minutes. Only a match loads the offer module.
    // data-conversions="off" on the tag always wins. A site that asks for consent
    // sets data-conversions-consent="required" and calls
    // crawlproof('consent', true), or false to take it back.
    var cv = null;
    (function(){
      var d = s.dataset, hot = false, asked = 0;
      if (d.conversions === 'off' || d.conversions === 'false' || window.__crawlproofConversions) return;
      var granted = d.conversionsConsent !== 'required' && !navigator.globalPrivacyControl;
      cv = window.__crawlproofConversions = {
        site: siteId, origin: ${JSON.stringify(env.siteUrl)}, route: null,
        session: getSessionId, visitor: function(){ return visitorId; },
        consent: function(){ return granted; }
      };
      function check() {
        if (!hot || !granted || ${EXCLUDED_PATH.toString()}.test(location.pathname)) return;
        var mine = ++asked;
        fetch(cv.origin + '/api/tracker/v1/conversions/config?site=' + encodeURIComponent(siteId), { credentials: 'omit', mode: 'cors' })
          .then(function(r){ return r.ok ? r.json() : null; })
          .then(function(j){
            if (!j || j.v !== 1 || !j.enabled || !j.routes || mine !== asked || !granted) return;
            lsSet('crawlproof.active', getSessionId());
            var path = location.pathname.replace(/\\/+$/, '').split('/');
            cv.route = null;
            for (var i = 0; i < j.routes.length && !cv.route; i++) {
              var p = j.routes[i].pattern.replace(/\\/+$/, '').split('/'), hit = true;
              for (var n = 0; n < p.length && hit; n++) {
                if (p[n] === '**') { n = -1; break; }
                hit = p[n] === '*' ? !!path[n] : p[n] === path[n];
              }
              if (hit && (n === -1 || p.length === path.length)) cv.route = j.routes[i].key;
            }
            if (!cv.route) return;
            if (cv.open) return cv.open();
            if (cv.loading) return;
            cv.loading = true;
            var cs = document.createElement('script');
            cs.src = cv.origin + '/stats/conversions/' + j.asset;
            cs.async = true;
            (document.head || document.documentElement).appendChild(cs);
          })
          .catch(function(){});
      }
      cv.engaged = function(){ if (!hot) { hot = true; check(); } };
      cv.nav = function(){ asked++; if (cv.close) cv.close(); cv.route = null; setTimeout(check, 600); };
      cv.setConsent = function(v){ granted = v === true; if (granted) return check(); asked++; if (cv.close) cv.close();
        try { localStorage.removeItem('crawlproof.offers'); localStorage.removeItem('crawlproof.active'); } catch (_) {} };
      // Already active earlier in this session: a success page need not wait again.
      window.addEventListener('load', function(){ setTimeout(function(){
        if (!navigator.webdriver && lsGet('crawlproof.active') === getSessionId()) cv.engaged();
      }, 800); });
    })();

    function pageUrl() { return location.origin + location.pathname + location.search; }
${VISITOR_SNIPPET}
    // Session-only companion state. The visitor equivalents live in the shared
    // snippet above, which /ad.js also inlines so both agree on the same id.
    var memSession = null, memSessionTs = 0;
    // Session id with a 30-minute inactivity window, shared across tabs. The
    // window slides on every event, so an active visit stays one session and
    // reopening within 30 min reuses it instead of minting a new one.
    var SESSION_TTL = 1800000; // 30 min
    function getSessionId() {
      var k = 'crawlproof.session', now = Date.now();
      var raw = lsGet(k);
      if (raw) {
        var sep = raw.lastIndexOf('|');
        if (sep > 0) {
          var id = raw.slice(0, sep);
          var ts = parseInt(raw.slice(sep + 1), 10) || 0;
          if (id && (now - ts) < SESSION_TTL) { lsSet(k, id + '|' + now); return id; }
        }
      }
      if (memSession && (now - memSessionTs) < SESSION_TTL) {
        memSessionTs = now; lsSet(k, memSession + '|' + now); return memSession;
      }
      var fresh = uuid('s');
      memSession = fresh; memSessionTs = now;
      lsSet(k, fresh + '|' + now);
      return fresh;
    }
    var visitorId = getVisitorId();

    // Declared actor (opt-in, see lib/tracker/actors.ts). A link carrying
    // ?crp_actor=<cpa_ token> stores the token for this site and is stripped
    // from the address bar at once; ?crp_actor=off forgets it. The token rides
    // every beacon. Nothing is stored or sent for a visitor who never opts in.
    var ACTOR_KEY = 'crawlproof.actor';
    function setActor(token) {
      try {
        if (token && /^cpa_[A-Za-z0-9_-]{32,124}$/.test(token)) lsSet(ACTOR_KEY, token);
        else localStorage.removeItem(ACTOR_KEY);
      } catch (_) {}
    }
    try {
      var u = new URL(location.href);
      if (u.searchParams.has('crp_actor')) {
        setActor(u.searchParams.get('crp_actor'));
        u.searchParams.delete('crp_actor');
        history.replaceState(history.state, '', u.pathname + u.search + u.hash);
      }
    } catch (_) {}
    function labelFor(el) {
      try {
        return el.getAttribute('data-cp-label')
          || el.getAttribute('aria-label')
          || el.getAttribute('title')
          || el.getAttribute('id')
          || (el.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 120)
          || el.tagName.toLowerCase();
      } catch (_) {
        return '';
      }
    }
    function send(eventName, target) {
      try {
        var payload = {
          websiteId: siteId,
          site: siteId,
          domain: location.hostname,
          href: pageUrl(),
          referrer: document.referrer || null,
          viewport: {
            width: Math.max(0, window.innerWidth || 0),
            height: Math.max(0, window.innerHeight || 0)
          },
          visitorId: visitorId,
          actor: lsGet(ACTOR_KEY) || null,
          sessionId: getSessionId(),
          language: navigator.language || '',
          timezone: (window.Intl && Intl.DateTimeFormat) ? Intl.DateTimeFormat().resolvedOptions().timeZone : '',
          screenWidth: screen && screen.width ? screen.width : 0,
          screenHeight: screen && screen.height ? screen.height : 0,
          type: eventName || 'pageview',
          target: target || ''
        };
        fetch(endpoint, {
          method: 'POST',
          keepalive: true,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
          credentials: 'omit',
          mode: 'cors',
          cache: 'no-store'
        }).catch(function(){});
      } catch (_) {}
    }
    function cpTrack(name, arg) {
      // Custom behavioral event with an optional string "target" label.
      send(name || 'custom', typeof arg === 'string' ? arg : '');
    }
    // Callable API so the async stub pattern works:
    //   window.crawlproof('track', 'signup_click')
    // plus method form: window.crawlproof.track('signup_click').
    var prev = window.crawlproof;
    function api(method) {
      var args = Array.prototype.slice.call(arguments, 1);
      try {
        if (method === 'track') return cpTrack(args[0], args[1]);
        if (method === 'actor') return setActor(args[0]);
        if (method === 'consent') return cv && cv.setConsent(args[0]);
        return cpTrack(method, args[0]);
      } catch (_) {}
    }
    api.track = cpTrack;
    window.crawlproof = api;
    // Drain calls queued before the script loaded.
    try {
      var queued = prev && prev.q;
      if (queued && queued.length) {
        for (var qi = 0; qi < queued.length; qi++) api.apply(null, queued[qi]);
      }
    } catch (_) {}

    // Engaged (shown as "Active users"): at most one beacon per page view once
    // a person shows they are there, a trusted pointerdown / keydown /
    // touchstart / wheel, or 10s visible and focused in total. Never from a
    // browser that says it is automated (navigator.webdriver). Waits for the
    // page view so the two arrive in order. See lib/tracker/engaged.ts.
    var pvSent = false, engSent = false, engWant = false, engMs = 0, engTimer = 0;
    function engaged() {
      try {
        if (engSent || navigator.webdriver) return;
        if (!pvSent) { engWant = true; return; }
        engSent = true; engWant = false;
        if (engTimer) { clearInterval(engTimer); engTimer = 0; }
        send('engaged');
        if (cv) cv.engaged();
      } catch (_) {}
    }
    function engInput(e) { if (e && e.isTrusted) engaged(); }
    var engEvents = ['pointerdown', 'keydown', 'touchstart', 'wheel'];
    for (var ei = 0; ei < engEvents.length; ei++) {
      window.addEventListener(engEvents[ei], engInput, { capture: true, passive: true });
    }
    function engWatch() {
      engSent = false; engWant = false; engMs = 0;
      if (engTimer) clearInterval(engTimer);
      engTimer = setInterval(function(){
        try {
          if (document.visibilityState === 'visible' && (!document.hasFocus || document.hasFocus())) engMs += 1000;
          if (engMs >= 10000) engaged();
        } catch (_) {}
      }, 1000);
    }
    function pageview() {
      send('pageview');
      pvSent = true;
      if (engWant) engaged();
    }
    engWatch();

    if (document.readyState === 'complete') pageview();
    else window.addEventListener('load', pageview, { once: true });

    document.addEventListener('click', function(e) {
      try {
        var el = e.target && e.target.closest && e.target.closest('a,button,input[type="button"],input[type="submit"],[role="button"],[data-track],[data-cp-track]');
        if (!el) return;
        var name = el.getAttribute('data-cp-track') || el.getAttribute('data-track');
        if (name) { send(name, labelFor(el)); return; }
        if (el.tagName === 'A') {
          var href = el.getAttribute('href') || '';
          if (!href || href.charAt(0) === '#') return;
          var a = new URL(href, location.href);
          if (el.hasAttribute('download') || /\\.(pdf|zip|csv|xlsx?|docx?|pptx?|mp[34]|mov|avi|dmg|pkg|exe)$/i.test(a.pathname)) send('download_click', a.pathname);
          else if (a.hostname && a.hostname !== location.hostname) send('outbound_click', a.hostname + a.pathname);
          else send('internal_click', a.pathname || labelFor(el));
          return;
        }
        send('button_click', labelFor(el));
      } catch (_) {}
    }, true);

    // Agent tool calls. The WebMCP embed (the plugin above, or the site's own
    // copy) fires webmcp:call after every call an in-browser agent makes, with
    // the tool name and outcome only, never its input or result. Each one is a
    // webmcp_tool event: target "search_site", or "search_site:error".
    document.addEventListener('webmcp:call', function(e){
      try {
        var c = (e && e.detail) || {};
        if (!c.name) return;
        send('webmcp_tool', String(c.name).slice(0, 64) + (c.ok === false ? ':' + (c.error === 'aborted' ? 'aborted' : 'error') : ''));
      } catch (_) {}
    });

    document.addEventListener('submit', function(e){
      var form = e.target;
      send('form_submit', form && (form.getAttribute('name') || form.getAttribute('id') || form.getAttribute('action') || 'form'));
    }, true);

    var scrollMarks = {};
    function onScroll() {
      try {
        var doc = document.documentElement;
        var max = Math.max(1, doc.scrollHeight - innerHeight);
        var pct = Math.floor((scrollY / max) * 100);
        var marks = [25, 50, 75, 100];
        for (var i = 0; i < marks.length; i++) {
          if (pct >= marks[i] && !scrollMarks[marks[i]]) {
            scrollMarks[marks[i]] = true;
            send('scroll_' + marks[i]);
          }
        }
      } catch (_) {}
    }
    window.addEventListener('scroll', onScroll, { passive: true });

    // SPA: re-emit on history changes.
    var lastPath = location.pathname + location.search;
    function onNav() {
      var p = location.pathname + location.search;
      if (p === lastPath) return;
      lastPath = p;
      scrollMarks = {};
      engWatch();
      pageview();
      if (cv) cv.nav();
    }
    var ps = history.pushState;
    history.pushState = function(){ var r = ps.apply(this, arguments); onNav(); return r; };
    var rs = history.replaceState;
    history.replaceState = function(){ var r = rs.apply(this, arguments); onNav(); return r; };
    window.addEventListener('popstate', onNav);
  } catch (_) {}
})();`;

export async function GET() {
  return new Response(snippet, {
    headers: {
      "content-type": "application/javascript; charset=utf-8",
      // Short cache so we can ship snippet fixes quickly; CDN can still front it.
      "cache-control": "public, max-age=300, s-maxage=300",
      "access-control-allow-origin": "*",
    },
  });
}
