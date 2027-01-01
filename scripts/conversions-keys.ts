// The key a merchant, gateway or partner signs with. Derived from CONVERSIONS_SECRET and
// never stored; raise key_version in its table to rotate one without touching the others.
//
//   CONVERSIONS_SECRET=... bun scripts/conversions-keys.ts merchant pwamart [version]
//   CONVERSIONS_SECRET=... bun scripts/conversions-keys.ts gateway r4ck.dev
//
// Prints the key and nothing else, so it can go straight into a vault.
import { gatewayKey, merchantKey, partnerKey } from "../lib/conversions/keys";

const [kind, id, version = "1"] = process.argv.slice(2);
const make = { merchant: merchantKey, gateway: gatewayKey, partner: partnerKey }[kind as "merchant"];
if (!make || !/^[a-z0-9][a-z0-9._-]*$/.test(id ?? "") || !/^\d+$/.test(version)) {
  console.error("usage: bun scripts/conversions-keys.ts merchant|gateway|partner <id> [version]");
  process.exit(2);
}
process.stdout.write(make(id, Number(version)));
