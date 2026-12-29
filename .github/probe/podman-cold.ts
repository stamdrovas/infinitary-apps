// Times real Podman's first question on a machine that never ran it, then with the page cache dropped,
// and when in it the folders of its store test exist.
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

async function once(kind: string) {
  const home = mkdtempSync(join(tmpdir(), "infinitary-home-"));
  const rt = mkdtempSync(join(tmpdir(), "rt-"));
  const env = { ...process.env, HOME: home, XDG_CONFIG_HOME: join(home, ".config"), XDG_CACHE_HOME: join(home, ".cache"), XDG_DATA_HOME: join(home, ".local/share"), XDG_RUNTIME_DIR: rt };
  const at = performance.now();
  const child = spawn("podman", ["info", "--format", "json"], { env, stdio: "ignore" });
  let first = 0, last = 0;
  const watch = setInterval(() => {
    try {
      if (!readdirSync(join(home, ".local/share/containers/storage/overlay")).some((n) => /^(compat|opaque|metacopy|merged|userxattr|idmapped)/.test(n))) return;
      last = performance.now() - at;
      first ||= last;
    } catch {}
  }, 1);
  const code = await new Promise((done) => child.once("close", done));
  clearInterval(watch);
  console.log(JSON.stringify({ kind, code, endedMs: Math.round(performance.now() - at), storeTestMs: [Math.round(first), Math.round(last)] }));
  rmSync(home, { recursive: true, force: true });
}
await once("first on this machine");
for (let n = 0; n < 6; n++) {
  execFileSync("sudo", ["sh", "-c", "sync; echo 3 > /proc/sys/vm/drop_caches"]);
  await once("page cache dropped");
}
for (let n = 0; n < 3; n++) await once("warm");
