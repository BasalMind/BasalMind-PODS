// Writes the built panel assets to a directory (for test/ui/panel_footer_check.py).
import { mkdirSync, writeFileSync } from "node:fs";
import { ASSETS } from "../../src/panel_assets.generated.js";
const out = process.argv[2];
mkdirSync(out, { recursive: true });
for (const [path, a] of Object.entries(ASSETS)) writeFileSync(`${out}/${path.split("/").pop()}`, a.body);
