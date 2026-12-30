import Link from "next/link";

const TABS = [
  ["listings", "/dashboard/backlinks", "My listings"],
  ["orders", "/dashboard/backlinks/orders", "Orders and balance"],
  ["market", "/backlinks", "Browse the marketplace"],
] as const;

export function BacklinkTabs({ current }: { current: "listings" | "orders" }) {
  return (
    <nav aria-label="Backlinks" className="mt-4 flex flex-wrap gap-2 text-sm">
      {TABS.map(([id, href, label]) => (
        <Link key={id} href={href} aria-current={id === current ? "page" : undefined} className={`btn px-3 py-1.5 text-sm ${id === current ? "btn-primary" : ""}`}>
          {label}
        </Link>
      ))}
    </nav>
  );
}
