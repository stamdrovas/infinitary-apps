// Makes machines from the app's default image and logs how long each step of a start takes, with the machine's own serial console.
import { readFileSync, writeFileSync } from "node:fs";
import net from "node:net";
import { randomUUID } from "node:crypto";
const W = new URL("../worker-environments/", import.meta.url);
const file = new URL("drivers/windows/hyperv.ts", W);
let s = readFileSync(file, "utf8");
const edit = (a, b) => { if (s.split(a).length !== 2) throw new Error("no " + a); s = s.replace(a, () => b); };
edit("Set-VM -VM $vm -Notes", "Set-VMComPort -VM $vm -Number 1 -Path \"\\\\\\\\.\\\\pipe\\\\$($given.name)\"\nSet-VM -VM $vm -Notes");
edit("      const { code, stderr } = await this.#run(name, more, \"root\", \"exit 0\");\n", `      const { code, stderr, stdout } = await this.#run(name, more, "root", "exit 0");
      if (look === 60) await globalThis.hostLook(async () => (await this.#ssh(name, more, ["sh", "-c", globalThis.DIAG])).stdout);
      if (code === 0) console.log("DIAG " + look, (await this.#ssh(name, more, ["sh", "-c", globalThis.DIAG])).stdout);
      globalThis.saw?.(name, code, (stderr + stdout).trim().split("\\n").at(-1), await (look % 40 === 0 ? this.#state(more.vm) : ""));
`);
edit("    await this.#turnOn(more.vm);\n    const deadline", "    globalThis.turnedOn?.(name);\n    await this.#turnOn(more.vm);\n    const deadline");
writeFileSync(file, s);
globalThis.DIAG = `exec 2>&1; ip -4 addr show eth0; ip route; networkctl --no-pager; resolvectl --no-pager dns; timeout 10 getent hosts deb.debian.org; timeout 5 bash -c 'echo >/dev/tcp/1.1.1.1/443' && echo REACHES; timeout 15 bash -c 'echo >/dev/tcp/deb.debian.org/443' && echo REACHES BY NAME`;
const { execFileSync } = await import("node:child_process");
const ps = (c) => { try { return execFileSync("powershell.exe", ["-NoProfile", "-Command", c], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, PSModulePath: "" } }); } catch (e) { return "PS FAILED " + e.stdout + e.stderr; } };
globalThis.hostLook = async (guest) => {
  const pause = (s) => new Promise((r) => setTimeout(r, s * 1000));
  console.log("GUEST", await guest());
  console.log("HOST", ps(`Get-Service DHCPServer | fl Name,Status; Get-DhcpServerv4Binding | fl; Get-DhcpServerv4Scope | fl; Get-DhcpServerv4Statistics | fl; Get-DhcpServerv4Lease -ScopeId 192.168.77.0 | fl; Get-NetIPAddress -InterfaceAlias 'vEthernet (nat)' | fl IPAddress,AddressState; Get-NetFirewallRule -DisplayGroup 'DHCP Server*' | ft DisplayName,Enabled,Profile,Action -Auto; Get-NetFirewallProfile | ft Name,Enabled,DefaultInboundAction; Get-NetConnectionProfile | fl; Get-WinEvent -MaxEvents 15 -FilterHashtable @{LogName='System';ProviderName='Microsoft-Windows-DHCP-Server'} | fl TimeCreated,Id,Message; Get-NetNat | fl; Get-NetUDPEndpoint -LocalPort 67 | fl LocalAddress,OwningProcess; Get-Content C:\\Windows\\System32\\dhcp\\DhcpSrvLog-*.log -Tail 20`));
  console.log("RESTART", ps("Restart-Service DHCPServer; Get-DhcpServerv4Binding | fl")); await pause(20);
  console.log("GUEST AFTER RESTART", await guest());
  console.log("HOST AFTER", ps("Get-DhcpServerv4Statistics | fl; Get-DhcpServerv4Lease -ScopeId 192.168.77.0 | fl"));
  console.log("FIREWALL OFF", ps("Set-NetFirewallProfile -All -Enabled False")); await pause(20);
  console.log("GUEST AFTER FIREWALL", await guest());
  console.log("HOST AFTER", ps("Get-DhcpServerv4Statistics | fl"));
};
const { HyperV } = await import(file);
const runtime = new HyperV(process.env.WORKENV_DRIVER_STATE + "\\hyperv", new URL("drivers/windows/guest/", W));
const from = new Map(), last = new Map(), consoles = new Map();
const at = (n) => ((Date.now() - from.get(n)) / 1000).toFixed(1);
globalThis.turnedOn = (n) => {
  from.set(n, Date.now()); consoles.set(n, "");
  const listen = () => { const c = net.connect("\\\\.\\pipe\\" + n); let open = false;
    c.on("connect", () => (open = true)); c.on("data", (d) => consoles.set(n, consoles.get(n) + String(d).replace(/\n/g, `\n[${at(n)}] `)));
    c.on("error", () => {}); c.on("close", () => { if (from.has(n)) setTimeout(listen, 200); }); };
  listen();
};
globalThis.saw = (n, code, said, state) => { const k = code + " " + said; if (last.get(n) !== k || (state && state !== "Running")) { last.set(n, k); console.log(n.slice(8, 14), at(n), k, state); } };
const until = 0; let bad = 0; const took = [];
async function one() {
  const name = "workenv-" + randomUUID().replaceAll("-", "");
  const t0 = Date.now();
  try {
    await runtime.create({ name, labels: { probe: "1" }, image: "docker.io/library/node:24-bookworm", arch: "amd64", cpus: 1, memoryMiB: 4096, network: "open", mounts: [], env: {}, script: "while :; do sleep 60; done", args: [] });
    const made = Date.now();
    await runtime.start(name);
    took.push((Date.now() - made) / 1000);
    console.log(name.slice(8, 14), "made", (made - t0) / 1000, "started", took.at(-1));
  } catch (e) {
    bad++; console.log(name.slice(8, 14), "FAILED", e.message, "\n" + (consoles.get(name) ?? "").slice(-9000));
  }
  if (took.length === 1 && !bad) console.log((consoles.get(name) ?? "").slice(-9000));
  from.delete(name);
  await runtime.remove(name).catch((e) => console.log("remove", e.message));
}
await one();
await Promise.all([1, 2].map(async () => { while (Date.now() < until) await one(); }));
console.log(`starts ${took.length} failed ${bad} times ${took.map(Math.round).sort((a, b) => a - b).join(" ")}`);
process.exit(0);
