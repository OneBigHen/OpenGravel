import { execFileSync } from "node:child_process";
import { copyFileSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const app = new URL("../ios/App/App/", import.meta.url);
const config = JSON.parse(readFileSync(new URL("capacitor.config.json", app), "utf8"));
const output = fileURLToPath(new URL("GeneratedInfo.plist", app));
copyFileSync(new URL("Info.plist", app), output);

// Use the synced deployment so forks and localhost builds work with the same
// configuration. WebKit expects just the hostname, without a scheme or port.
if (config.ios?.limitsNavigationsToAppBoundDomains) {
  const hostname = new URL(config.server.url).hostname;
  execFileSync("/usr/bin/plutil", [
    "-insert", "WKAppBoundDomains", "-json", JSON.stringify([hostname]), output,
  ]);
}
