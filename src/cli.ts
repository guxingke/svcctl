#!/usr/bin/env bun
import { resolve, dirname } from "path";
import { homedir } from "os";
import {
  writeFileSync,
  chmodSync,
  readdirSync,
  unlinkSync,
  existsSync,
  readFileSync,
} from "fs";
import {
  loadConfig,
  label,
  plistDir,
  plistPath,
  LABEL_PREFIX,
  type Scope,
  type Service,
  type OneshotService,
} from "./config.ts";
import { generatePlist } from "./plist.ts";
import * as lctl from "./launchctl.ts";

const ROOT = dirname(dirname(resolve(import.meta.filename)));
const XDG_CONFIG_HOME = process.env.XDG_CONFIG_HOME || resolve(homedir(), ".config");
const USER_CONFIG_PATH = resolve(XDG_CONFIG_HOME, "svcctl", "services.yaml");
const LOCAL_CONFIG_PATH = resolve(ROOT, "services.yaml");
const CONFIG_PATH = process.env.SVCCTL_CONFIG
  ? resolve(process.env.SVCCTL_CONFIG)
  : existsSync(USER_CONFIG_PATH)
    ? USER_CONFIG_PATH
    : LOCAL_CONFIG_PATH;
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

type Action = "install" | "update" | "reload" | "skip";

interface PlanItem {
  svc: Service;
  lbl: string;
  plist: string;
  desiredXml: string;
  desiredWrapper: string | null;
  plistMissing: boolean;
  plistChanged: boolean;
  wrapperChanged: boolean;
  loaded: boolean;
  action: Action;
}

async function readPlistMaybe(path: string): Promise<string | null> {
  try {
    return readFileSync(path, "utf-8");
  } catch (e: any) {
    if (e.code === "ENOENT") return null;
    if (e.code === "EACCES") {
      const proc = Bun.spawn(["sudo", "cat", path], { stdout: "pipe" });
      const text = await new Response(proc.stdout).text();
      await proc.exited;
      return text;
    }
    throw e;
  }
}

function buildDesiredPlist(svc: Service): string {
  return generatePlist({
    label: label(svc.name),
    programArguments: programArgs(svc),
    keepAlive: svc.type === "daemon" ? svc.keep_alive : true,
    runAtLoad: svc.run_at_load,
    log: svc.log,
    env: {
      PATH: "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin",
      ...svc.env,
    },
    userName: svc.user,
  });
}

async function planSync(): Promise<PlanItem[]> {
  const services = loadConfig(CONFIG_PATH);
  const items: PlanItem[] = [];

  for (const svc of services) {
    const lbl = label(svc.name);
    const plist = plistPath(svc.name, svc.scope);
    const desiredXml = buildDesiredPlist(svc);
    const desiredWrapper = svc.type === "oneshot" ? generateWrapper(svc) : null;

    const currentXml = await readPlistMaybe(plist);
    const plistMissing = currentXml === null;
    const plistChanged = !plistMissing && currentXml !== desiredXml;

    let wrapperChanged = false;
    if (desiredWrapper !== null) {
      const wpath = wrapperPath(svc.name);
      const currentWrapper = existsSync(wpath)
        ? readFileSync(wpath, "utf-8")
        : null;
      wrapperChanged =
        currentWrapper === null || currentWrapper !== desiredWrapper;
    }

    const loaded = await lctl.isLoaded(lbl, svc.scope);

    let action: Action;
    if (plistMissing) action = "install";
    else if (plistChanged || wrapperChanged) action = loaded ? "reload" : "update";
    else action = "skip";

    items.push({
      svc, lbl, plist, desiredXml, desiredWrapper,
      plistMissing, plistChanged, wrapperChanged, loaded, action,
    });
  }

  return items;
}

function describeItem(item: PlanItem): string {
  const name = item.svc.name.padEnd(16);
  switch (item.action) {
    case "install":
      return `+ ${name} new        ${item.svc.run_at_load ? "bootstrap+start" : "plist only"}`;
    case "reload":
      return `↻ ${name} changed    reload (running)`;
    case "update":
      return `~ ${name} changed    plist only (stopped)`;
    case "skip":
      return `✓ ${name} unchanged`;
  }
}

async function applyItem(item: PlanItem) {
  if (item.desiredWrapper !== null) {
    const wpath = wrapperPath(item.svc.name);
    writeFileSync(wpath, item.desiredWrapper);
    chmodSync(wpath, 0o755);
  }

  const scope = item.svc.scope;

  if (item.action === "reload") {
    await lctl.bootout(item.lbl, scope);
    while (await lctl.isLoaded(item.lbl, scope)) {
      await Bun.sleep(200);
    }
  }

  if (scope === "agent") {
    writeFileSync(item.plist, item.desiredXml);
  } else {
    const proc = Bun.spawn(["sudo", "tee", item.plist], {
      stdin: new Blob([item.desiredXml]),
      stdout: "ignore",
    });
    await proc.exited;
  }

  if (item.action === "install" && item.svc.run_at_load) {
    await lctl.enable(item.lbl, scope);
    await lctl.bootstrap(item.plist, scope);
  } else if (item.action === "reload") {
    await lctl.bootstrap(item.plist, scope);
  }
}

async function cmdSync() {
  if (!existsSync(WRAPPERS_DIR)) {
    const { mkdirSync } = await import("fs");
    mkdirSync(WRAPPERS_DIR, { recursive: true });
  }

  const plan = await planSync();
  const counts = { install: 0, update: 0, reload: 0, skip: 0 };
  for (const i of plan) counts[i.action]++;

  console.log(
    `plan: ${counts.install} new, ${counts.update + counts.reload} changed (${counts.reload} running), ${counts.skip} unchanged`,
  );
  console.log();
  for (const item of plan) console.log("  " + describeItem(item));
  console.log();

  const todo = plan.filter((i) => i.action !== "skip");
  if (todo.length === 0) {
    console.log("nothing to do.");
    return;
  }

  console.log("applying...");
  for (const item of todo) {
    await applyItem(item);
    const verb =
      item.action === "install" ? "installed"
      : item.action === "reload" ? "reloaded"
      : "updated";
    console.log(`  ✓ ${item.svc.name} ${verb}`);
  }

  console.log("\ndone.");
}

async function cmdStatus() {
  const services = loadConfig(CONFIG_PATH);

  console.log("Service".padEnd(16) + "Status".padEnd(12) + "PID".padEnd(10) + "Exit".padEnd(8) + "Plist");
  console.log("─".repeat(72));

  for (const svc of services) {
    const lbl = label(svc.name);
    const st = await lctl.getStatus(lbl, svc.scope);
    const status = !st.loaded ? "unloaded" : st.pid ? "running" : "stopped";
    const pid = st.pid?.toString() ?? "-";
    const exit = st.lastExitCode?.toString() ?? "-";
    const plist = plistPath(svc.name, svc.scope);
    console.log(
      svc.name.padEnd(16) + status.padEnd(12) + pid.padEnd(10) + exit.padEnd(8) + plist,
    );
  }
}

// services missing from the config fall back to the system scope
function scopeOf(name: string): Scope {
  return loadConfig(CONFIG_PATH).find((s) => s.name === name)?.scope ?? "system";
}

async function cmdStart(name: string) {
  const scope = scopeOf(name);
  const lbl = label(name);
  const plist = plistPath(name, scope);
  if (await lctl.isLoaded(lbl, scope)) {
    console.log(`${name}: already running`);
    return;
  }
  await lctl.enable(lbl, scope);
  await lctl.bootstrap(plist, scope);
  console.log(`${name}: started`);
}

async function cmdStop(name: string) {
  const scope = scopeOf(name);
  const lbl = label(name);
  if (!(await lctl.isLoaded(lbl, scope))) {
    console.log(`${name}: not running`);
    return;
  }
  await lctl.bootout(lbl, scope);
  console.log(`${name}: stopped`);
}

async function cmdRestart(name: string) {
  const scope = scopeOf(name);
  const lbl = label(name);
  if (await lctl.isLoaded(lbl, scope)) {
    await lctl.kickstart(lbl, scope);
    console.log(`${name}: restarted`);
  } else {
    await cmdStart(name);
  }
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

  const tail = ["tail", "-f", svc.log];
  const proc = Bun.spawn(svc.scope === "agent" ? tail : ["sudo", ...tail], {
    stdout: "pipe",
  });
  const reader = proc.stdout.getReader();
  const decoder = new TextDecoder();
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    process.stdout.write(decoder.decode(value).replaceAll("\r", "\n"));
  }
}

async function cmdClean() {
  const services = loadConfig(CONFIG_PATH);

  let cleaned = 0;
  for (const scope of ["system", "agent"] as const) {
    // a label is only known in the scope it is configured for,
    // so moving a service to another scope removes the old plist
    const knownLabels = new Set(
      services.filter((s) => s.scope === scope).map((s) => label(s.name)),
    );
    const dir = plistDir(scope);
    if (!existsSync(dir)) continue;

    const files = readdirSync(dir).filter(
      (f) => f.startsWith(`${LABEL_PREFIX}.`) && f.endsWith(".plist"),
    );

    for (const file of files) {
      const lbl = file.replace(/\.plist$/, "");
      if (!knownLabels.has(lbl)) {
        const fullPath = `${dir}/${file}`;
        if (await lctl.isLoaded(lbl, scope)) {
          await lctl.bootout(lbl, scope);
        }
        if (scope === "agent") {
          unlinkSync(fullPath);
        } else {
          const { $ } = await import("bun");
          await $`sudo rm ${fullPath}`.quiet();
        }
        console.log(`  ✗ removed ${lbl} (${scope})`);
        cleaned++;
      }
    }
  }

  if (cleaned === 0) console.log("nothing to clean.");
  else console.log(`\ncleaned ${cleaned} service(s).`);
}

// ── main ──

const [cmd, arg] = process.argv.slice(2);

const USAGE = `usage: svcctl <command> [service]

commands:
  sync              diff config vs system, install/update/reload as needed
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
  case "_services":
    loadConfig(CONFIG_PATH).forEach((s) => console.log(s.name));
    break;
  case "_running": {
    const svcs = loadConfig(CONFIG_PATH);
    for (const svc of svcs) {
      if (await lctl.isLoaded(label(svc.name), svc.scope)) console.log(svc.name);
    }
    break;
  }
  case "_stopped": {
    const svcs = loadConfig(CONFIG_PATH);
    for (const svc of svcs) {
      if (!(await lctl.isLoaded(label(svc.name), svc.scope))) console.log(svc.name);
    }
    break;
  }
  case "_completion":
    if (arg === "zsh") {
      const svcctl = `bun run ${resolve(ROOT, "src/cli.ts")}`;
      console.log(
`_svcctl() {
  local -a commands
  commands=(
    'sync:diff config vs system, install/update/reload as needed'
    'status:show status of all services'
    'start:bootstrap and start a service'
    'stop:stop and unload a service'
    'restart:restart a service'
    'logs:tail service log'
    'clean:remove services not in config'
  )

  if (( CURRENT == 2 )); then
    _describe -t commands 'svcctl command' commands
    return
  fi

  case \${words[2]} in
    start)
      local -a stopped
      stopped=(\${(f)"$(${svcctl} _stopped 2>/dev/null)"})
      [[ -n "\${stopped[*]}" ]] && _describe -t services 'stopped service' stopped
      ;;
    stop|restart)
      local -a running
      running=(\${(f)"$(${svcctl} _running 2>/dev/null)"})
      [[ -n "\${running[*]}" ]] && _describe -t services 'running service' running
      ;;
    logs)
      local -a all
      all=(\${(f)"$(${svcctl} _services 2>/dev/null)"})
      [[ -n "\${all[*]}" ]] && _describe -t services 'service' all
      ;;
  esac
}
compdef _svcctl svcctl`);
    } else {
      console.error("supported: zsh");
    }
    break;
  default:
    console.log(USAGE);
    break;
}
