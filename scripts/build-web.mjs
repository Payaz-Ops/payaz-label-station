// Copies the web app into www/ for the Android app (the repo root stays the
// GitHub Pages site). Run by `npm run sync` and by the GitHub build.
import { cpSync, rmSync, mkdirSync, readFileSync } from "node:fs";
rmSync("www", { recursive: true, force: true });
mkdirSync("www");
for (const p of ["index.html", "manifest.webmanifest", "js", "fonts", "img"]) cpSync(p, `www/${p}`, { recursive: true });
// The app's own version (the GitHub build number), so it can tell when a newer one is out
import { writeFileSync } from "node:fs";
writeFileSync("www/js/version.js", `// Written by scripts/build-web.mjs\nexport const APP_VERSION = ${process.env.TEST_APP ? 0 : Number(process.env.VERSION_CODE) || 0};\n`);

// TEST_APP=1 makes "Payaz Labels TEST", for trying changes on one tablet: it installs beside
// the real app and only ever uses Payaz Stock's test database and test website. No version
// number, so it never offers an update. Stops if anything it must change isn't found.
if (process.env.TEST_APP) {
  const change = (file, from, to) => {
    const s = readFileSync(`www/${file}`, "utf8");
    if (s.split(from).length !== 2) throw new Error(`TEST app: expected "${from}" once in ${file}`);
    writeFileSync(`www/${file}`, s.replace(from, () => to));
  };
  change("js/stock.js", 'const DATABASE = "stock";', 'const DATABASE = "stock-staging";');
  change("js/stock.js", 'const SERVER = "https://payaz-stock.web.app";', 'const SERVER = "https://payaz-stock-staging.web.app";');
  change("js/app.js", 'S.serverUrl || "https://payaz-stock.web.app"', "S.serverUrl");
  change("js/log.js", 'const BACKUP_DIR = "PayazLabels"', 'const BACKUP_DIR = "PayazLabels TEST"');
  change("index.html", "</header>", '<b style="background:#FDE047;color:#111;padding:6px 12px;border-radius:8px;order:-1">TEST</b>\n</header>');
  for (const f of ["js/app.js", "js/stock.js", "js/log.js", "js/orders.js"]) {
    const left = readFileSync(`www/${f}`, "utf8").split("\n").filter((l) => l.includes("payaz-stock.web.app") && !l.trim().startsWith("//"));
    if (left.length) throw new Error(`TEST app: ${f} still points at the live site: ${left[0].trim()}`);
  }
  console.log("TEST app: test database and test website only");
}
console.log("www/ ready");
