// Feedback-survey widget served at https://crawlproof.com/feedback.js.
//
// Customers never paste this themselves — /stats.js lazy-loads it (after the
// page settles) once a project has the feedback module on, which it does by
// default. It asks the project's own visitors ONE quick multiple-choice
// question (a random one each load) with an optional "Other" text box, in a
// small corner card, and posts the answer to /api/tracker/v1/feedback, which
// emails the project owner.
//
// Same two hard rules as ad.js/stats.js/careers.js: no dependencies, and any
// failure leaves the host page exactly as it was. It throttles itself per
// visitor (localStorage) so it never nags.

import { env } from "@/lib/env";

const snippet = `(function(){
  try {
    var ORIGIN = ${JSON.stringify(env.siteUrl)};
    var cfg = window.__crawlproofFeedback || {};
    var siteId = cfg.site;
    if (!siteId) {
      var s = document.currentScript;
      if (!s) {
        var all = document.getElementsByTagName('script');
        for (var i = all.length - 1; i >= 0; i--) {
          if (all[i].src && all[i].src.indexOf('/feedback.js') !== -1) { s = all[i]; break; }
        }
      }
      siteId = s && s.dataset && s.dataset.site;
    }
    if (!siteId) return;
    if (window.__crawlproofFeedbackMounted) return;
    window.__crawlproofFeedbackMounted = true;

    // Per-visitor throttle: don't show again for 180 days after an answer, or
    // 7 days after a dismissal. Any storage error just means we proceed.
    var KEY = 'cp_feedback_v1';
    var DAY = 86400000;
    function state() { try { return JSON.parse(localStorage.getItem(KEY) || '{}') || {}; } catch (e) { return {}; } }
    function save(o) { try { localStorage.setItem(KEY, JSON.stringify(o)); } catch (e) {} }
    var st = state();
    var now = Date.now();
    if (st.a && (now - st.a) < 180 * DAY) return;
    if (st.d && (now - st.d) < 7 * DAY) return;

    function api(path) { return ORIGIN.replace(/\\/+$/, '') + path; }

    fetch(api('/api/tracker/v1/feedback?site=' + encodeURIComponent(siteId)), {
      method: 'GET', credentials: 'omit'
    }).then(function(r){ return r.ok ? r.json() : null; }).then(function(d){
      if (!d || !d.enabled || !d.question || !d.question.options) return;
      render(d.question);
    }).catch(function(){});

    // One prompt at a time, shared with the offer card and the chat panel. A page
    // that marked a slot for an offer is at a success moment: leave it alone.
    function render(q) {
      if (window.__crawlproofPrompt || document.querySelector('[data-cp-slot]')) return;
      window.__crawlproofPrompt = 'feedback';
      var wrap = document.createElement('div');
      wrap.id = 'cp-feedback';
      wrap.setAttribute('role', 'dialog');
      wrap.setAttribute('aria-label', 'Quick feedback');
      wrap.style.cssText = 'position:fixed;z-index:2147482000;right:20px;bottom:20px;width:320px;max-width:calc(100vw - 32px);' +
        'background:#ffffff;color:#0f172a;border:1px solid #e2e8f0;border-radius:14px;' +
        'box-shadow:0 12px 40px rgba(2,6,23,.22);font:14px/1.5 -apple-system,BlinkMacSystemFont,Segoe UI,Roboto,Helvetica,Arial,sans-serif;' +
        'padding:16px 16px 14px;box-sizing:border-box';

      // Build from a STATIC skeleton (only literal HTML reaches innerHTML) and
      // fill the dynamic bits with textContent / value / createElement. The
      // question text is already from our own fixed pool, but keeping it off
      // innerHTML means there is no HTML sink to reason about at all (CWE-79).
      // Styles travel as data and are applied through the CSSOM: a strict
      // Content-Security-Policy drops style attributes that arrive as markup,
      // and the card then showed unstyled.
      function paint() {
        var all = wrap.querySelectorAll('[data-cp-css]');
        for (var k = 0; k < all.length; k++) {
          all[k].style.cssText = all[k].getAttribute('data-cp-css');
          all[k].removeAttribute('data-cp-css');
        }
      }
      wrap.innerHTML =
        '<button type="button" aria-label="Close" data-cp-close data-cp-css="position:absolute;top:8px;right:10px;border:none;background:none;' +
          'font-size:18px;line-height:1;color:#94a3b8;cursor:pointer">&times;</button>' +
        '<div data-cp-title data-cp-css="font-weight:700;font-size:15px;margin:0 20px 10px 0;color:#0f172a"></div>' +
        '<form data-cp-form>' +
          '<div data-cp-opts></div>' +
          '<input type="text" data-cp-other placeholder="Tell us more" maxlength="2000" data-cp-css="display:none;width:100%;' +
            'margin:2px 0 6px;padding:9px 11px;border:1px solid #e2e8f0;border-radius:9px;font:inherit;box-sizing:border-box">' +
          '<input type="text" name="company" tabindex="-1" autocomplete="off" aria-hidden="true" ' +
            'data-cp-css="position:absolute;left:-9999px;width:1px;height:1px;opacity:0">' +
          '<div data-cp-css="margin-top:8px"><button type="submit" data-cp-css="background:#4f46e5;color:#fff;border:none;border-radius:9px;' +
            'padding:9px 16px;font:inherit;font-weight:600;cursor:pointer">Send</button>' +
          '<span data-cp-msg data-cp-css="margin-left:10px;color:#64748b;font-size:13px"></span></div>' +
        '</form>' +
        '<div data-cp-css="margin-top:8px;font-size:11px;color:#94a3b8">Powered by CrawlProof</div>';
      paint();

      wrap.querySelector('[data-cp-title]').textContent = q.prompt;

      var optsBox = wrap.querySelector('[data-cp-opts]');
      function addOption(value, label) {
        var lab = document.createElement('label');
        lab.className = 'cp-fb-opt';
        lab.style.cssText = 'display:flex;align-items:center;gap:9px;margin:0 0 6px;padding:9px 11px;' +
          'border:1px solid #e2e8f0;border-radius:9px;cursor:pointer';
        var input = document.createElement('input');
        input.type = 'radio'; input.name = 'cp_fb'; input.value = value;
        input.style.cssText = 'margin:0;width:auto;accent-color:#4f46e5';
        var span = document.createElement('span');
        span.textContent = label;
        lab.appendChild(input); lab.appendChild(span);
        optsBox.appendChild(lab);
      }
      for (var i = 0; i < q.options.length; i++) addOption(q.options[i], q.options[i]);
      addOption('Other', 'Other\\u2026');

      document.body.appendChild(wrap);

      var form = wrap.querySelector('[data-cp-form]');
      var other = wrap.querySelector('[data-cp-other]');
      var msg = wrap.querySelector('[data-cp-msg]');
      function close(markDismiss) {
        if (markDismiss) { st.d = Date.now(); save(st); }
        if (wrap.parentNode) wrap.parentNode.removeChild(wrap);
        window.__crawlproofPrompt = null;
      }
      wrap.querySelector('[data-cp-close]').addEventListener('click', function(){ close(true); });
      form.addEventListener('change', function(e){
        if (e.target && e.target.name === 'cp_fb') {
          var isOther = e.target.value === 'Other';
          other.style.display = isOther ? 'block' : 'none';
          if (isOther) { try { other.focus(); } catch (_) {} }
        }
      });
      form.addEventListener('submit', function(e){
        e.preventDefault();
        var picked = form.querySelector('input[name="cp_fb"]:checked');
        if (!picked) { msg.textContent = 'Pick an answer'; return; }
        if (picked.value === 'Other' && !(other.value || '').trim()) { msg.textContent = 'Add a note'; other.focus(); return; }
        msg.textContent = 'Sending…';
        var payload = {
          site: siteId, questionId: q.id, answer: picked.value,
          other: picked.value === 'Other' ? other.value.trim() : null,
          path: location.pathname, url: location.href,
          company: (form.company && form.company.value) || ''
        };
        fetch(api('/api/tracker/v1/feedback'), {
          method: 'POST', credentials: 'omit',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload)
        }).then(function(r){ return r.json().catch(function(){ return {}; }); }).then(function(res){
          if (res && res.ok) {
            st.a = Date.now(); save(st);
            wrap.innerHTML = '<div data-cp-css="padding:6px 2px;font-weight:600;color:#0f172a">Thanks — that really helps.</div>';
            paint();
            setTimeout(function(){ close(false); }, 2200);
          } else {
            msg.textContent = (res && res.error) || 'Could not send';
          }
        }).catch(function(){ msg.textContent = 'Could not send'; });
      });
    }
  } catch (_) { /* never break the host page */ }
})();`;

export const runtime = "nodejs";

export async function GET() {
  return new Response(snippet, {
    headers: {
      "content-type": "application/javascript; charset=utf-8",
      // Short TTL: the question pool and behaviour can change; the per-visitor
      // throttle lives in the browser, not the cache.
      "cache-control": "public, max-age=300",
      "access-control-allow-origin": "*",
    },
  });
}
