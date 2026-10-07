import { readFileSync } from "fs";
import { homedir } from "os";
import { resolve } from "path";
import { parse } from "yaml";

export const LABEL_PREFIX = "dev.svcctl";
export const PLIST_DIR = "/Library/LaunchDaemons";
export const AGENT_PLIST_DIR = resolve(homedir(), "Library/LaunchAgents");

// system: LaunchDaemon in the system domain (needs sudo)
// agent: LaunchAgent in the current user's gui domain (runs inside the login session)
export type Scope = "system" | "agent";

export interface DaemonService {
  type: "daemon";
  name: string;
  scope: Scope;
  command: string[];
  keep_alive: boolean;
  run_at_load: boolean;
  log?: string;
  env?: Record<string, string>;
  user?: string;
}

export interface OneshotService {
  type: "oneshot";
  name: string;
  scope: Scope;
  up: string;
  down: string;
  run_at_load: boolean;
  log?: string;
  env?: Record<string, string>;
  user?: string;
}

export type Service = DaemonService | OneshotService;

export function label(name: string): string {
  return `${LABEL_PREFIX}.${name}`;
}

export function plistDir(scope: Scope): string {
  return scope === "agent" ? AGENT_PLIST_DIR : PLIST_DIR;
}

export function plistPath(name: string, scope: Scope): string {
  return `${plistDir(scope)}/${label(name)}.plist`;
}

interface RawService {
  scope?: string;
  command?: string;
  up?: string;
  down?: string;
  keep_alive?: boolean;
  run_at_load?: boolean;
  log?: string;
  env?: Record<string, string>;
  user?: string;
}

interface RawConfig {
  services: Record<string, RawService>;
}

function parseScope(name: string, cfg: RawService): Scope {
  const scope = cfg.scope ?? "system";
  if (scope !== "system" && scope !== "agent") {
    throw new Error(`Service "${name}": scope must be "system" or "agent"`);
  }
  if (scope === "agent" && cfg.user) {
    throw new Error(`Service "${name}": "user" is not supported with scope "agent" (agents run as the current user)`);
  }
  return scope;
}

export function loadConfig(configPath: string): Service[] {
  const content = readFileSync(configPath, "utf-8");
  const raw = parse(content) as RawConfig;

  if (!raw.services) {
    throw new Error("services.yaml: missing 'services' key");
  }

  return Object.entries(raw.services).map(([name, cfg]) => {
    const scope = parseScope(name, cfg);
    if (cfg.command) {
      return {
        type: "daemon" as const,
        name,
        scope,
        command: cfg.command.split(/\s+/),
        keep_alive: cfg.keep_alive ?? true,
        run_at_load: cfg.run_at_load ?? true,
        log: cfg.log,
        env: cfg.env,
        user: cfg.user,
      };
    }
    if (cfg.up && cfg.down) {
      return {
        type: "oneshot" as const,
        name,
        scope,
        up: cfg.up,
        down: cfg.down,
        run_at_load: cfg.run_at_load ?? true,
        log: cfg.log,
        env: cfg.env,
        user: cfg.user,
      };
    }
    throw new Error(`Service "${name}": must have "command" or both "up"+"down"`);
  });
}
