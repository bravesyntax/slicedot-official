// Runs the Hostinger CLI from GitHub Actions: `node .github/hostinger.mjs check|deploy`.
// This repository is public, so its logs are too: raw CLI output is never printed. Only the listed fields are
// shown, other websites on the account are dropped, and account usernames and email addresses are hidden.
import { spawn, spawnSync } from "node:child_process";

const BIN = process.env.HOSTINGER_BIN || "hostinger";
const DOMAIN = process.env.HOSTINGER_DOMAIN;
const OURS = ["bravesyntax.com", "store.bravesyntax.com", "slicedot.in"];
const SHOW = new Set([
  "data", "website", "domain", "key", "uuid", "state", "status", "created_at", "source_type", "is_enabled", "website_type", "type",
  "app_type", "node_version", "build_script", "entry_file", "output_directory", "package_manager", "root_directory",
  "dryRun", "dry_run", "source", "archive", "settings", "settingsSource", "settings_source", "overwritesContent",
  "files", "skipped", "count", "size", "bytes", "appType", "nodeVersion", "buildScript", "packageManager", "rootDirectory",
]);

export const hide = (text) =>
  String(text)
    .replace(/u\d{5,}/g, "u***")
    .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, "***@***")
    .replace(/("order_?[Ii]d"\s*:\s*)\d+/g, '$1"***"');

export function pick(value) {
  if (Array.isArray(value)) return value.map(pick).filter((v) => v !== undefined);
  if (value && typeof value === "object") {
    if (typeof value.domain === "string" && !OURS.includes(value.domain)) return undefined; // someone else's website
    return Object.fromEntries(
      Object.entries(value).flatMap(([k, v]) => {
        if (!SHOW.has(k)) return [];
        const out = pick(v);
        return out === undefined ? [] : [[k, out]];
      }),
    );
  }
  return typeof value === "string" ? hide(value) : value;
}

function cli(args) {
  const r = spawnSync(BIN, [...args, "--format", "json"], { encoding: "utf8", maxBuffer: 20 * 1024 * 1024 });
  let json = null;
  try {
    json = JSON.parse(r.stdout);
  } catch {
    /* not JSON: reported below */
  }
  return { code: r.status ?? 1, json, error: hide((r.stderr || r.error?.message || "").trim()).slice(0, 1500) };
}

function report(title, args) {
  const r = cli(args);
  console.log(`\n## ${title} (exit ${r.code})`);
  if (r.code === 0 && r.json !== null) console.log(JSON.stringify(pick(r.json), null, 1));
  else console.log(r.error || "no readable output");
  return r;
}

const list = (json) => (Array.isArray(json) ? json : (json?.data ?? []));
const envKeys = () => {
  const r = cli(["hosting", "nodejs", "list-environment-variables", DOMAIN]);
  return r.code === 0 ? list(r.json).map((v) => v.key).sort() : null;
};

function check() {
  const results = [
    report("Our websites on this account", ["hosting", "websites", "list", "--all"]),
    report("Stored build settings", ["hosting", "nodejs", "build-settings", DOMAIN]),
    report("Recent builds", ["hosting", "nodejs", "list-builds", DOMAIN, "--per-page", "5"]),
  ];
  const keys = envKeys();
  console.log(`\n## Environment variables on ${DOMAIN} (names only)\n${keys ? `${keys.length}: ${keys.join(", ")}` : "could not be read"}`);
  results.push(report("Dry run (nothing is uploaded or built)", ["up", "--dry-run", "--domain", DOMAIN, "--type", "nodejs"]));
  if (!keys || results.some((r) => r.code !== 0)) process.exitCode = 1;
}

async function deploy() {
  const before = envKeys();
  // A deploy must never go to a site whose settings are missing: the app cannot start without them.
  if (!before?.length) throw new Error(`No environment variables found on ${DOMAIN}; not deploying.`);
  const message = hide((process.env.DEPLOY_MESSAGE || "Deploy from GitHub Actions").split("\n")[0]).slice(0, 200);
  const args = [
    "up", "--domain", DOMAIN, "--type", "nodejs", "--yes", "--message", message,
    "--app-type", "next", "--build-script", "build", "--package-manager", "npm", "--output-directory", ".next",
    "--node-version", process.env.HOSTINGER_NODE_VERSION || "22",
  ];
  const code = await new Promise((resolve) => {
    const child = spawn(BIN, args, { stdio: ["ignore", "pipe", "pipe"] });
    for (const stream of [child.stdout, child.stderr]) {
      let rest = "";
      stream.setEncoding("utf8");
      stream.on("data", (chunk) => {
        const lines = (rest + chunk).split("\n");
        rest = lines.pop();
        for (const line of lines) console.log(hide(line));
      });
      stream.on("end", () => rest && console.log(hide(rest)));
    }
    child.on("error", (err) => (console.log(hide(err.message)), resolve(1)));
    child.on("close", resolve);
  });
  const after = envKeys();
  console.log(`\nEnvironment variables: ${before.length} before, ${after?.length ?? "unknown"} after`);
  if (code !== 0) process.exitCode = code;
  else if (after?.join() !== before.join()) throw new Error("Environment variables changed during the deploy; check hPanel.");
}

const mode = process.argv[2];
if (mode === "check" || mode === "deploy") {
  if (!DOMAIN) throw new Error("HOSTINGER_DOMAIN is not set");
  if (!process.env.HOSTINGER_API_TOKEN) throw new Error("The HOSTINGER_API_TOKEN secret is not set");
  await (mode === "check" ? check() : deploy());
}
