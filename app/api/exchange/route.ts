// GET /api/exchange — the Exchange catalog as JSON, the same data /exchange
// renders, with live c0mpute counts. Public, cacheable, no key.
import { EXCHANGE, loadExchangeLive } from "@/lib/exchange/catalog";

export const revalidate = 300;

export async function GET() {
  const live = await loadExchangeLive(revalidate);
  return Response.json(
    { object: "exchange", page: "https://crawlproof.com/exchange", live, sections: EXCHANGE },
    {
      headers: {
        "cache-control": "public, max-age=300, s-maxage=300",
        "access-control-allow-origin": "*",
      },
    },
  );
}
