import { readFileSync } from "fs";
import { parse } from "yaml";

export const LABEL_PREFIX = "dev.svcctl";
export const PLIST_DIR = "/Library/LaunchDaemons";

export interface DaemonService {
  type: "daemon";
  name: string;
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

export function plistPath(name: string): string {
  return `${PLIST_DIR}/${label(name)}.plist`;
}

interface RawService {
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

export function loadConfig(configPath: string): Service[] {
  const content = readFileSync(configPath, "utf-8");
  const raw = parse(content) as RawConfig;

  if (!raw.services) {
    throw new Error("services.yaml: missing 'services' key");
  }

  return Object.entries(raw.services).map(([name, cfg]) => {
    if (cfg.command) {
      return {
        type: "daemon" as const,
        name,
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
