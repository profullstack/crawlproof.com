// Secrets for Conversions, all derived from one CONVERSIONS_SECRET (vault
// crawlproof-com--prod). Nothing derived is stored: a merchant or partner key is
// rotated by raising its key_version. Unset secret = the money endpoints answer 503
// and everything else keeps working.
import { createHmac } from "node:crypto";
import { customerKey } from "@/packages/conversions/src/server";

export function conversionsSecret(): string | null {
  const s = process.env.CONVERSIONS_SECRET?.trim();
  return s && s.length >= 32 ? s : null;
}
const derive = (label: string) => {
  const s = conversionsSecret();
  if (!s) throw new Error("CONVERSIONS_SECRET is not set");
  return createHmac("sha256", s).update(label).digest("hex");
};
export const merchantKey = (id: string, version: number) => derive(`merchant:${id}:${version}`);
export const partnerKey = (id: string, version: number) => derive(`partner:${id}:${version}`);
export const gatewayKey = (id: string, version: number) => derive(`gateway:${id}:${version}`);
/** The portfolio-wide identity of a buyer. Useless without our secret. */
export const buyerKey = (customer: string) => derive(`buyer:${customer}`);
export const buyerKeyForEmail = (email: string) => buyerKey(customerKey(email));
/** Pseudonymous session: cannot be joined back to the tracker's visitor id. */
export const sessionHash = (site: string, session: string) =>
  createHmac("sha256", conversionsSecret() ?? "no-secret").update(`session:${site}:${session}`).digest("hex").slice(0, 32);
