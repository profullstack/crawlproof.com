// Drop-in ad unit served at https://crawlproof.com/ad.js.
// Publishers paste, once per slot:
//   <div data-cp-ad data-slot="<slot_id>" data-format="banner_300x250"></div>
//   <script src="https://crawlproof.com/ad.js" async></script>
// Each container is filled with an isolated iframe. Best-effort — any failure
// leaves the container empty and never breaks the host page.

import { ENTRY_PAGE_SNIPPET } from "@/lib/ads/entryPage";
import { env } from "@/lib/env";
import { VISITOR_SNIPPET } from "@/lib/tracker/visitorSnippet";

const FORMATS = {
  banner_300x250: [300, 250],
  banner_728x90: [728, 90],
  banner_320x50: [320, 50],
  text_link: [600, 40],
} as const;

const snippet = `(function(){
  try {
    var ORIGIN = ${JSON.stringify(env.siteUrl)};
    var SIZES = ${JSON.stringify(FORMATS)};
${VISITOR_SNIPPET}
${ENTRY_PAGE_SNIPPET}
    // What the publisher asked for, or a width-appropriate guess when they said
    // nothing. An explicit format is passed through as-is: whether it actually
    // fits is decided server-side, which is the only place that knows the other
    // formats the slot offers. The measured width rides along as ?w= and the
    // response says what was really served.
    function pickFormat(el, w) {
      var f = el.getAttribute('data-format');
      if (f && SIZES[f]) return f;
      if (w >= 728) return 'banner_728x90';
      if (w >= 300) return 'banner_300x250';
      return 'banner_320x50';
    }
    // --- theme detection -------------------------------------------------
    // Which polarity the unit should render in. A dark ad on a black-on-white
    // blog reads as a hole punched in the page, so we measure rather than
    // assume: the first ancestor with a real background colour wins.
    function luma(c) {
      var m = /rgba?\\(([^)]+)\\)/.exec(c || '');
      if (!m) return null;
      var p = m[1].split(',').map(function (x) { return parseFloat(x); });
      if (p.length < 3) return null;
      // Fully transparent tells us nothing about what the viewer sees.
      if (p.length > 3 && p[3] === 0) return null;
      var a = p.length > 3 ? p[3] : 1;
      // Composite over white — an unstyled page is white, whatever the OS says.
      var f = function (v) { var s = (v * a + 255 * (1 - a)) / 255;
        return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4); };
      return 0.2126 * f(p[0]) + 0.7152 * f(p[1]) + 0.0722 * f(p[2]);
    }
    function detectTheme(el) {
      // 1. An explicit data-theme on the unit always wins — this is the knob a
      //    publisher reaches for when our guess is wrong for their page.
      var want = (el.getAttribute('data-theme') || '').toLowerCase();
      if (want === 'light' || want === 'dark') return want;
      try {
        // 2. Walk up for the first painted background.
        for (var n = el; n && n.nodeType === 1; n = n.parentElement) {
          var l = luma(getComputedStyle(n).backgroundColor);
          if (l !== null) return l >= 0.5 ? 'light' : 'dark';
        }
        // 3. Nothing painted anywhere — the browser is showing its own canvas.
        //    A page that opted into a dark canvas says so via color-scheme;
        //    otherwise what the viewer sees is white, regardless of their OS
        //    preference, so prefers-color-scheme must NOT decide this.
        var cs = getComputedStyle(document.documentElement).colorScheme || '';
        if (cs.indexOf('dark') !== -1 && cs.indexOf('light') === -1) return 'dark';
        return 'light';
      } catch (_) {
        return 'auto';
      }
    }
    // --- placeholder --------------------------------------------------------
    // Between the tag running and the creative arriving the slot used to be an
    // empty, zero-height box, so the page jumped when the ad landed, and on a
    // slow host stylesheet whatever raw markup sat there read like an injected
    // ad. Instead we paint a skeleton straight away: an inline SVG built here
    // (no request, nothing to wait for), sized to the format so the space is
    // reserved, faint enough to read as "loading" rather than as content.
    function skeleton(w, h, dark) {
      var ink = dark ? '#ffffff' : '#000000';
      var r = function (x, y, rw, rh, op) {
        return "<rect x='" + Math.round(x) + "' y='" + Math.round(y) + "' width='" + Math.max(0, Math.round(rw))
          + "' height='" + Math.max(0, Math.round(rh)) + "' rx='3' fill='" + ink + "' fill-opacity='" + op + "'/>";
      };
      var b = r(0, 0, w, h, 0.04);
      if (h >= 120) {
        var ih = h * 0.55;
        b += r(12, 12, w - 24, ih, 0.06) + r(12, ih + 26, (w - 24) * 0.72, 10, 0.07) + r(12, ih + 44, (w - 24) * 0.45, 10, 0.05);
      } else if (h >= 50) {
        var s = h - 16;
        b += r(8, 8, s, s, 0.06) + r(s + 18, h / 2 - 12, (w - s - 26) * 0.7, 8, 0.07) + r(s + 18, h / 2 + 4, (w - s - 26) * 0.45, 8, 0.05);
      } else {
        b += r(8, h / 2 - 5, w * 0.5, 10, 0.07);
      }
      return "<svg xmlns='http://www.w3.org/2000/svg' width='" + w + "' height='" + h + "' viewBox='0 0 " + w + " " + h + "'>" + b + "</svg>";
    }
    function showPlaceholder(el, format, theme) {
      // The publisher's own fallback markup is theirs to show; leave it alone.
      if (el.children.length) return;
      var dims = SIZES[format] || SIZES.banner_300x250;
      var dark = theme === 'dark' || (theme !== 'light' && window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches);
      var ph = document.createElement('div');
      ph.setAttribute('data-cp-placeholder', '');
      ph.setAttribute('aria-hidden', 'true');
      var url = 'data:image/svg+xml,' + encodeURIComponent(skeleton(dims[0], dims[1], dark));
      ph.style.cssText = 'display:block;max-width:100%;overflow:hidden;border-radius:4px;'
        + 'width:' + (format === 'text_link' ? '100%' : dims[0] + 'px') + ';height:' + dims[1] + 'px;'
        + 'background:url("' + url + '") left top no-repeat';
      el.appendChild(ph);
    }
    function clearPlaceholder(el) {
      var ph = el.querySelector('[data-cp-placeholder]');
      if (ph && ph.parentNode === el) el.removeChild(ph);
    }
    function fill(el) {
      if (el.getAttribute('data-cp-filled')) return;
      var slot = el.getAttribute('data-slot');
      if (!slot) return;
      var w = el.clientWidth || el.offsetWidth || 300;
      var format = pickFormat(el, w);
      var q = '?slot=' + encodeURIComponent(slot) + '&format=' + encodeURIComponent(format)
        + '&w=' + Math.round(w);
      // Mints the id if this is the first CrawlProof script on the page. It
      // used to only read one stats.js had already written, so an ad-tag-only
      // publisher reported every impression as an anonymous visitor.
      var v = getVisitorId();
      if (v) q += '&v=' + encodeURIComponent(v);
      // Some publishers keep these pages free of ads; the slot decides.
      if (isEntryPage(location.pathname, location.search)) q += '&entry=1';
      var theme = detectTheme(el);
      if (theme === 'light' || theme === 'dark') q += '&theme=' + theme;
      el.setAttribute('data-cp-filled', '1');
      showPlaceholder(el, format, theme);
      fetch(ORIGIN + '/api/ads/serve' + q, { mode: 'cors', credentials: 'omit', cache: 'no-store' })
        .then(function(r){ return r.json(); })
        .then(function(res){
          if (!res || !res.ok || !res.html) { clearPlaceholder(el); el.removeAttribute('data-cp-filled'); return; }
          // Serving may downgrade a format that could not fit the measured
          // width, so size from what came back rather than what we asked for.
          if (res.format && SIZES[res.format]) format = res.format;
          var dims = SIZES[format] || SIZES.banner_300x250;
          var iframe = document.createElement('iframe');
          iframe.setAttribute('title', 'Advertisement');
          iframe.setAttribute('scrolling', 'no');
          iframe.setAttribute('frameborder', '0');
          iframe.setAttribute('loading', 'lazy');
          // Sandbox: allow the ad's click link to open a new tab, and nothing
          // else — except on a fill that has something to measure.
          //
          // allow-scripts is granted ONLY to video and audio, the two media
          // that can report playback, and for the same reason the autoplay
          // permission below is: a tag that hands out a capability on every
          // fill is handing out more than it uses. A static banner still runs
          // nothing at all.
          //
          // allow-same-origin is NEVER granted, and the two together are why.
          // A frame with both can reach its own frameElement and delete the
          // sandbox attribute, which is not a sandbox at all. Without it this
          // document has an opaque origin: it cannot read the publisher's DOM,
          // cookies or storage, and the worst a compromised creative gets is
          // its own inert box. Keep them apart.
          var sandbox = 'allow-popups allow-popups-to-escape-sandbox allow-top-navigation-by-user-activation';
          if (res.media === 'video' || res.media === 'audio') sandbox += ' allow-scripts';
          iframe.setAttribute('sandbox', sandbox);
          // A muted <video> still needs the frame to hold the autoplay
          // permission, or Chrome refuses to start it and the unit is a poster
          // that never moves. Granted only on the fill that actually has a video
          // in it: the permission is not needed by any other medium, and a tag
          // that hands it out unconditionally is handing out more than it uses.
          // The companion is click-to-play, so audio needs nothing here.
          if (res.media === 'video') iframe.setAttribute('allow', 'autoplay');
          iframe.style.border = '0';
          // Text links are native full-width; banners keep their fixed box.
          iframe.style.width = (format === 'text_link') ? '100%' : (dims[0] + 'px');
          iframe.style.height = dims[1] + 'px';
          iframe.style.maxWidth = '100%';
          iframe.style.display = 'block';
          iframe.srcdoc = res.html;
          el.innerHTML = '';
          // A subtle disclosure label above the unit, linking back to
          // CrawlProof. Skipped for the native text link, which already carries
          // its own 'Sponsored' mark. Muted + no underline so it stays quiet on
          // any host page.
          if (format !== 'text_link') {
            var cap = document.createElement('a');
            cap.href = ORIGIN + '/?utm_source=ad-label&utm_medium=ad&utm_campaign=advertisement';
            cap.target = '_blank';
            cap.rel = 'noopener sponsored';
            cap.textContent = 'Advertisement';
            cap.style.cssText = 'display:block;margin:0 0 3px;font:600 9px/1.3 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;letter-spacing:.1em;text-transform:uppercase;color:#8a94a3;text-decoration:none;opacity:.75';
            el.appendChild(cap);
          }
          el.appendChild(iframe);
        })
        .catch(function(){ clearPlaceholder(el); el.removeAttribute('data-cp-filled'); });
    }
    function scan() {
      var nodes = document.querySelectorAll('[data-cp-ad]');
      for (var i = 0; i < nodes.length; i++) fill(nodes[i]);
    }
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', scan, { once: true });
    } else {
      scan();
    }
    // Expose a manual trigger for SPA/late-inserted slots.
    //
    // Deliberately NOT wired to a prefers-color-scheme listener: re-filling a
    // unit is a fresh /api/ads/serve call, and serving meters an impression.
    // Auto-refilling on every theme toggle would bill advertisers for ads
    // nobody newly saw. A site with a live theme switcher can call scan()
    // itself after clearing data-cp-filled, and pay the impression knowingly.
    window.crawlproofAds = { scan: scan };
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
