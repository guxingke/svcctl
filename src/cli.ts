#!/usr/bin/env bun
import { resolve, dirname } from "path";
import { writeFileSync, chmodSync, readdirSync, unlinkSync, existsSync } from "fs";
import {
  loadConfig,
  label,
  plistPath,
  LABEL_PREFIX,
  PLIST_DIR,
  type Service,
  type OneshotService,
} from "./config.ts";
import { generatePlist } from "./plist.ts";
import * as lctl from "./launchctl.ts";

const ROOT = dirname(dirname(resolve(import.meta.filename)));
const CONFIG_PATH = resolve(ROOT, "services.yaml");
const WRAPPERS_DIR = resolve(ROOT, "wrappers");

// ── helpers ──

function wrapperPath(name: string): string {
  return resolve(WRAPPERS_DIR, `${name}.sh`);
}

const BASH = "/opt/homebrew/bin/bash";

function generateWrapper(svc: OneshotService): string {
  return [
    `#!${BASH}`,
    "set -e",
    svc.up,
    `trap '${svc.down}; exit 0' SIGTERM SIGINT`,
    "while true; do sleep 86400; done &",
    "wait $!",
    "",
  ].join("\n");
}

function programArgs(svc: Service): string[] {
  if (svc.type === "daemon") return svc.command;
  return [BASH, wrapperPath(svc.name)];
}

// ── commands ──

async function cmdSync() {
  const services = loadConfig(CONFIG_PATH);

  if (!existsSync(WRAPPERS_DIR)) {
    const { mkdirSync } = await import("fs");
    mkdirSync(WRAPPERS_DIR, { recursive: true });
  }

  for (const svc of services) {
    const lbl = label(svc.name);
    const plist = plistPath(svc.name);

    // generate wrapper for oneshot services
    if (svc.type === "oneshot") {
      const script = generateWrapper(svc);
      writeFileSync(wrapperPath(svc.name), script);
      chmodSync(wrapperPath(svc.name), 0o755);
    }

    // generate plist
    const xml = generatePlist({
      label: lbl,
      programArguments: programArgs(svc),
      keepAlive: svc.type === "daemon" ? svc.keep_alive : true,
      runAtLoad: svc.run_at_load,
      log: svc.log,
      env: {
        PATH: "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin",
        ...svc.env,
      },
    });

    // if running, stop first
    if (await lctl.isLoaded(lbl)) {
      console.log(`  ↻ unloading ${lbl}`);
      await lctl.bootout(lbl);
      while (await lctl.isLoaded(lbl)) {
        await Bun.sleep(200);
      }
    }

    // write plist to LaunchDaemons (needs sudo)
    const proc = Bun.spawn(["sudo", "tee", plist], {
      stdin: new Blob([xml]),
      stdout: "ignore",
    });
    await proc.exited;

    console.log(`  ✓ ${svc.name} synced`);
  }

  console.log("\ndone.");
}

async function cmdStatus() {
  const services = loadConfig(CONFIG_PATH);

  console.log("Service".padEnd(16) + "Status".padEnd(12) + "PID".padEnd(10) + "Exit".padEnd(8) + "Plist");
  console.log("─".repeat(72));

  for (const svc of services) {
    const lbl = label(svc.name);
    const st = await lctl.getStatus(lbl);
    const status = !st.loaded ? "unloaded" : st.pid ? "running" : "stopped";
    const pid = st.pid?.toString() ?? "-";
    const exit = st.lastExitCode?.toString() ?? "-";
    const plist = plistPath(svc.name);
    console.log(
      svc.name.padEnd(16) + status.padEnd(12) + pid.padEnd(10) + exit.padEnd(8) + plist,
    );
  }
}

async function cmdStart(name: string) {
  const lbl = label(name);
  const plist = plistPath(name);
  if (await lctl.isLoaded(lbl)) {
    console.log(`${name}: already running`);
    return;
  }
  await lctl.enable(lbl);
  await lctl.bootstrap(plist);
  console.log(`${name}: started`);
}

async function cmdStop(name: string) {
  const lbl = label(name);
  if (!(await lctl.isLoaded(lbl))) {
    console.log(`${name}: not running`);
    return;
  }
  await lctl.bootout(lbl);
  console.log(`${name}: stopped`);
}

async function cmdRestart(name: string) {
  await cmdStop(name);
  await cmdStart(name);
}

async function cmdLogs(name: string) {
  const services = loadConfig(CONFIG_PATH);
  const svc = services.find((s) => s.name === name);
  if (!svc) {
    console.error(`unknown service: ${name}`);
    process.exit(1);
  }
  if (!svc.log) {
    console.error(`${name}: no log path configured`);
    process.exit(1);
  }

  const { $ } = await import("bun");
  await $`sudo tail -f ${svc.log}`;
}

async function cmdClean() {
  const services = loadConfig(CONFIG_PATH);
  const knownLabels = new Set(services.map((s) => label(s.name)));

  const files = readdirSync(PLIST_DIR).filter(
    (f) => f.startsWith(`${LABEL_PREFIX}.`) && f.endsWith(".plist"),
  );

  let cleaned = 0;
  for (const file of files) {
    const lbl = file.replace(/\.plist$/, "");
    if (!knownLabels.has(lbl)) {
      const fullPath = `${PLIST_DIR}/${file}`;
      if (await lctl.isLoaded(lbl)) {
        await lctl.bootout(lbl);
      }
      const { $ } = await import("bun");
      await $`sudo rm ${fullPath}`.quiet();
      console.log(`  ✗ removed ${lbl}`);
      cleaned++;
    }
  }

  if (cleaned === 0) console.log("nothing to clean.");
  else console.log(`\ncleaned ${cleaned} service(s).`);
}

// ── main ──

const [cmd, arg] = process.argv.slice(2);

const USAGE = `usage: svcctl <command> [service]

commands:
  sync              generate plists (stops running services, use start to resume)
  status            show status of all services
  start <name>      bootstrap and start a service
  stop <name>       stop and unload a service
  restart <name>    restart a service
  logs <name>       tail service log
  clean             remove services not in config`;

switch (cmd) {
  case "sync":
    await cmdSync();
    break;
  case "status":
    await cmdStatus();
    break;
  case "start":
    if (!arg) { console.error("usage: svcctl start <name>"); process.exit(1); }
    await cmdStart(arg);
    break;
  case "stop":
    if (!arg) { console.error("usage: svcctl stop <name>"); process.exit(1); }
    await cmdStop(arg);
    break;
  case "restart":
    if (!arg) { console.error("usage: svcctl restart <name>"); process.exit(1); }
    await cmdRestart(arg);
    break;
  case "logs":
    if (!arg) { console.error("usage: svcctl logs <name>"); process.exit(1); }
    await cmdLogs(arg);
    break;
  case "clean":
    await cmdClean();
    break;
  default:
    console.log(USAGE);
    break;
}
