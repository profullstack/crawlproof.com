import { gate } from "@/lib/crawl-gateway";
import { isAdClickPath, isEmailTrackingPath, isTrackerAssetPath } from "@/lib/crawl-policy";
import { NextResponse, type NextRequest } from "next/server";
import { createServerClient, type CookieOptions } from "@supabase/ssr";
import { trackReferralCode } from "@profullstack/stack/referrals";
import { isNavigation } from "@/lib/affiliate/cookie";

type Cookie = { name: string; value: string; options?: CookieOptions };

export async function proxy(request: NextRequest) {
  // The status page's health probe: no gateway, no session refresh.
  if (request.nextUrl.pathname === "/api/health") return NextResponse.next();
  // OAuth discovery, registration, token and revoke (lib/mcp-oauth.ts) are
  // called by ChatGPT/Claude backends with no session and a 10 s budget: no
  // crawl gateway, no Supabase session refresh.
  if (isOAuthMachinePath(request.nextUrl.pathname)) return NextResponse.next();
  // A/B test API: server-to-server calls from products, crp_ bearer only, no
  // session to refresh, and a product's assign call must never meet a 402.
  if (request.nextUrl.pathname.startsWith("/api/abtest/")) return NextResponse.next();
  // Hosted blogs: other sites' web servers proxy their /blog here, so there is no
  // session, and one busy blog must not spend the crawl limits of all of them.
  if (request.nextUrl.pathname.startsWith("/hosted-blog/")) return NextResponse.next();
  // Ad routes enforce their gate themselves, before DB work. Avoid counting a
  // request twice or making an unrelated Supabase Auth call for each click.
  if (isAdClickPath(request.nextUrl.pathname)) return NextResponse.next();
  // Email tracking (/t/<id>/c, /t/<id>/u, the events API) is fetched by mail
  // proxies, link scanners and the sender's CLI. None of them should meet the
  // crawl gateway's 402, and none of them carry a session worth refreshing.
  if (isEmailTrackingPath(request.nextUrl.pathname)) return NextResponse.next();
  // Tracker scripts embedded on customers' pages (stats.js, careers.js, the
  // WebMCP plugin): public static assets, no session, never a 402.
  if (isTrackerAssetPath(request.nextUrl.pathname)) return NextResponse.next();
  // Crawl gateway first: AI training crawlers get 402 Payment Required (or the
  // sales page at /crawl) unless they present a paid pass. People, Googlebot
  // and retrieval crawlers fall through to everything below.
  const answer = await gate(request);
  if (answer) return answer;

  // 308 redirect www.crawlproof.com -> crawlproof.com (preserves method + body).
  const host = request.headers.get("host") ?? "";
  if (host.toLowerCase().startsWith("www.")) {
    const target = request.nextUrl.clone();
    target.host = host.slice(4);
    target.protocol = "https";
    target.port = "";
    return NextResponse.redirect(target, 308);
  }

  // Myna Studio (app/studio, relayed to mynaposter.com) has its own sign-in
  // cookie scoped to /studio; no Supabase session to refresh there.
  if (request.nextUrl.pathname === "/studio" || request.nextUrl.pathname.startsWith("/studio/")) return NextResponse.next();

  // OpenAffiliate: a navigation that carries ?oa=<code> goes through the click
  // route, which records the click, sets the attribution cookie and comes back
  // to the same path without the parameter. Only a navigation: an image, a
  // frame, a script or a prefetch carrying the parameter sets nothing, which
  // is the whole defence against cookie stuffing. The click route itself and
  // the API are excluded so the redirect cannot loop.
  {
    const oa = request.nextUrl.searchParams.get("oa");
    const p = request.nextUrl.pathname;
    if (oa && !p.startsWith("/api/") && !p.startsWith("/_next/") && isNavigation(request.headers)) {
      const clean = request.nextUrl.clone();
      clean.searchParams.delete("oa");
      const click = request.nextUrl.clone();
      click.pathname = "/api/affiliate/v1/click";
      click.search = "";
      click.searchParams.set("oa", oa.toLowerCase());
      click.searchParams.set("to", `${clean.pathname}${clean.search}`);
      return NextResponse.redirect(click, 302);
    }
  }

  let response = NextResponse.next({ request });

  const supabase = createServerClient<any>(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookies: Cookie[]) {
          cookies.forEach(({ name, value }) => request.cookies.set(name, value));
          response = NextResponse.next({ request });
          cookies.forEach(({ name, value, options }) =>
            response.cookies.set(name, value, options),
          );
        },
      },
    },
  );

  const { data, error } = await supabase.auth.getUser();
  const user = error ? null : data.user;

  const path = request.nextUrl.pathname;
  // Every signed-in resource lives under /dashboard, so that one prefix is the
  // whole gate. The old top-level paths (/projects, /audits, /settings, …) are
  // 307'd here by next.config redirects, which run BEFORE middleware — so a
  // signed-out visitor on an old bookmark lands on /dashboard/... and is
  // caught by this check anyway, with the redirect param pointing at the new
  // path rather than the dead one.
  const isApp = path.startsWith("/dashboard");

  if (isApp && !user) {
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    // Keep the query: an order link carries the sites the visitor ticked.
    url.search = "";
    url.searchParams.set("redirect", `${path}${request.nextUrl.search}`);
    // 302 (Found) — temporary redirect: the resource exists but the user must
    // authenticate first. Using an explicit status avoids relying on the
    // Next.js default and keeps caches from storing the redirect permanently.
    return NextResponse.redirect(url, 302);
  }

  return trackReferralCode(request, response as any);
}

function isOAuthMachinePath(path: string): boolean {
  return (
    path.startsWith("/.well-known/oauth-") ||
    path === "/api/oauth/register" ||
    path === "/api/oauth/token" ||
    path === "/api/oauth/revoke"
  );
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|robots.txt|sitemap.xml|llms.txt|skill.md|install.sh|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)",
  ],
};
