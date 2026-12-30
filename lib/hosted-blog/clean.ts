// Content a buyer sends goes live on somebody else's domain, so it is rebuilt
// from an allowlist: no script, style, frame, form or event handler survives,
// and only the links the order paid for stay links.
import * as cheerio from "cheerio";
import { samePage } from "@/lib/backlinks/page";
import type { Rel } from "@/lib/backlinks/core";

const TAGS = new Set("p,br,hr,h2,h3,h4,ul,ol,li,blockquote,strong,b,em,i,code,pre,table,thead,tbody,tr,th,td,a,img".split(","));
const DROP = "script,style,iframe,object,embed,form,input,button,textarea,select,svg,math,template,noscript,link,meta,base,video,audio";

export type OrderedLink = { url: string; anchor: string };

export function cleanArticle(html: string, links: OrderedLink[], rel: Rel): string {
  const $ = cheerio.load(html, null, false);
  $(DROP).remove();
  $("h1").each((_, el) => void ((el as { tagName: string }).tagName = "h2"));
  const placed = new Set<string>();
  // Deepest first, so unwrapping a parent never skips a child.
  for (const el of $("*").toArray().reverse()) {
    const tag = (el as { tagName: string }).tagName.toLowerCase();
    const href = $(el).attr("href");
    const src = $(el).attr("src");
    const alt = $(el).attr("alt");
    for (const name of Object.keys((el as { attribs?: Record<string, string> }).attribs ?? {})) $(el).removeAttr(name);
    if (!TAGS.has(tag)) {
      $(el).replaceWith($(el).contents());
    } else if (tag === "a") {
      const paid = links.find((l) => href && samePage(href, l.url));
      if (!paid) $(el).replaceWith($(el).contents());
      else {
        $(el).attr("href", paid.url);
        if (rel !== "dofollow") $(el).attr("rel", rel);
        placed.add(paid.url);
      }
    } else if (tag === "img") {
      if (src && /^https:\/\//i.test(src)) $(el).attr("src", src).attr("alt", alt ?? "").attr("loading", "lazy");
      else $(el).remove();
    }
  }
  // An article that forgot a link it paid for gets it in a closing line.
  for (const l of links) {
    if (placed.has(l.url)) continue;
    const a = $("<a></a>").attr("href", l.url).text(l.anchor);
    if (rel !== "dofollow") a.attr("rel", rel);
    $.root().append($("<p></p>").text("Read more: ").append(a));
  }
  return $.html().trim();
}

/** Title from the first heading or line; the rest is the body. */
export function splitTitle(markdown: string): { title: string; body: string } {
  const lines = markdown.replace(/\r\n?/g, "\n").trim().split("\n");
  const title = (lines[0] ?? "").replace(/^#+\s*/, "").replace(/[*_`]/g, "").trim();
  if (!title || title.length > 160) return { title: "", body: markdown.trim() };
  return { title, body: lines.slice(1).join("\n").trim() };
}
