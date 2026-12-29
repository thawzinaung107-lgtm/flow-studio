// Flow Studio on cPanel: plain Node process behind the subdomain proxy
// (.htaccess RewriteRule [P] -> 127.0.0.1:34570), same pattern as
// Agent Drive (34568) and the VPN panel (34569). CommonJS, no top-level await.
const fs = require("node:fs");
const path = require("node:path");
const envPath = path.join(__dirname, ".env");
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
}
process.env.NODE_ENV = process.env.NODE_ENV || "production";
process.env.PORT = process.env.PORT || "34570";
process.env.HOST = process.env.HOST || "127.0.0.1";
// Run the queue in this long-lived Node process unless an external scheduler is selected.
process.env.FLOW_STUDIO_WORKER ??= "internal";
// cPanel rollout. Explicit .env overrides (including the kill switch) win.
// Premium uses only the enabled dashboard credential. Keep the Editor path independent.
process.env.JENCA_PREMIUM_KEY_SOURCE = "vault";
process.env.JENCA_VIDEO_ENABLED ??= "true";
process.env.EDITOR_JENCA_FAILOVER ??= "true";
process.env.JENCA_IMAGE_MAX_CREDITS ??= "1696";
process.chdir(__dirname);
// Nitro drains HTTP requests for five seconds. Do not let a pending background
// connection hold the old cPanel process open indefinitely after that drain.
function finishShutdown() {
  setTimeout(() => process.exit(0), 7000).unref();
}
process.once("SIGTERM", finishShutdown);
process.once("SIGINT", finishShutdown);
if (process.argv[2] === "--check-premium") {
  require("./.output/tools/check-premium.cjs");
} else if (process.argv[2] === "--check-editor-images") {
  require("./.output/tools/check-editor-images.cjs");
} else {
  import("./.output/server/index.mjs").catch((err) => {
    console.error("Failed to start:", err);
    process.exit(1);
  });
}
