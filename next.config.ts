import type { NextConfig } from "next";

// Top-level paths that used to serve the signed-in app and now live under
// /dashboard. `ads` is handled separately below — it kept its top-level path
// for the public marketing page.
const APP_ROUTE_PREFIXES = [
  "admin",
  "analytics",
  "audits",
  "autoblog",
  "github",
  "invites",
  "projects",
  "promote",
  "settings",
  "social",
] as const;

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // Produce a self-contained server bundle in .next/standalone/ so the
  // production Dockerfile stays small. Used by the Railway image.
  output: "standalone",
  // Playwright launches a real Chromium binary and resolves it through its own
  // package layout, so bundling it into a server chunk breaks that lookup at
  // runtime. Keep it external and let Node require it from node_modules.
  // imapflow opens raw TLS sockets and resolves its own compiled deps at
  // runtime; bundling it breaks both. nodemailer is here for the same reason.
  // ssh2 optionally requires native .node bindings it probes for at load time.
  serverExternalPackages: ["playwright", "playwright-core", "imapflow", "nodemailer", "ssh2"],
  // sharp 0.35 loads libvips-cpp.so through a path the tracer does not follow, so
  // the standalone output would ship without it and image routes would 500
  // (ERR_DLOPEN_FAILED). Name it explicitly.
  outputFileTracingIncludes: {
    "*": ["node_modules/@img/sharp-libvips-linux*/lib/**"],
  },
  experimental: {
    serverActions: {
      bodySizeLimit: "2mb",
    },
  },
  images: {
    remotePatterns: [{ protocol: "https", hostname: "**" }],
  },
  // The curl installer: shown as text in a browser, never offered as a download.
  async headers() {
    return [
      {
        source: "/install.sh",
        headers: [{ key: "Content-Type", value: "text/plain; charset=utf-8" }],
      },
      // The OAuth consent page must never be framed (clickjacking an Allow).
      {
        source: "/oauth/authorize",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
        ],
      },
    ];
  },
  // Permanent redirect: www.crawlproof.com → crawlproof.com (308 preserves
  // the HTTP method and body, making it the correct choice for permanent moves
  // on non-GET requests as well as GET).
  async redirects() {
    return [
      {
        source: "/:path*",
        has: [{ type: "host", value: "www.crawlproof.com" }],
        destination: "https://crawlproof.com/:path*",
        permanent: true, // emits 308
      },
      // Signed-in UI moved under /dashboard so the top level belongs entirely
      // to public pages. These keep old bookmarks, emails already sent, and
      // links in past reports working.
      //
      // 307 rather than 308 on purpose: none of these are indexed (they all sat
      // behind a login), so there is no SEO to preserve, and a temporary
      // redirect stays reversible instead of being cached in browsers forever
      // if a top-level path is later wanted for a public page.
      ...APP_ROUTE_PREFIXES.flatMap((prefix) => [
        { source: `/${prefix}`, destination: `/dashboard/${prefix}`, permanent: false },
        {
          source: `/${prefix}/:path*`,
          destination: `/dashboard/${prefix}/:path*`,
          permanent: false,
        },
      ]),
      // /fleet (the Fleet project's URL, and what w3bs/threatcrush link to) is
      // the signed-in fleet panel; signed-out visitors land on /login from there.
      { source: "/fleet", destination: "/dashboard/fleet", permanent: false },
      // /ads is the exception at both ends. The bare path is now the public
      // marketing page (it redirects signed-in visitors on its own), and
      // /ads/house/* is artwork in public/ — redirects run before the
      // filesystem, so a blanket /ads/:path* would 404 every house creative.
      // Traffic is bought and sold on the Exchange (as ad clicks, never raw
      // visitors); the obvious URLs people guess all land there.
      { source: "/traffic", destination: "/exchange#traffic", permanent: false },
      { source: "/traffic-exchange", destination: "/exchange", permanent: false },
      { source: "/marketplace", destination: "/exchange", permanent: false },
      {
        source: "/ads/:path((?!house/).*)",
        destination: "/dashboard/ads/:path",
        permanent: false,
      },
    ];
  },
};

export default nextConfig;
