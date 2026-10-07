import { $ } from "bun";
import type { Scope } from "./config.ts";

function domain(scope: Scope): string {
  return scope === "agent" ? `gui/${process.getuid!()}` : "system";
}

function target(lbl: string, scope: Scope): string {
  return `${domain(scope)}/${lbl}`;
}

// the system domain needs root; an agent lives in the current user's own gui domain
function launchctl(scope: Scope, args: string[]) {
  return scope === "agent" ? $`launchctl ${args}` : $`sudo launchctl ${args}`;
}

export async function isLoaded(lbl: string, scope: Scope): Promise<boolean> {
  const r = await launchctl(scope, ["print", target(lbl, scope)])
    .quiet()
    .nothrow();
  return r.exitCode === 0;
}

export async function bootstrap(plistFile: string, scope: Scope): Promise<void> {
  await launchctl(scope, ["bootstrap", domain(scope), plistFile]).quiet();
}

export async function bootout(lbl: string, scope: Scope): Promise<void> {
  await launchctl(scope, ["bootout", target(lbl, scope)]).quiet().nothrow();
}

export async function kickstart(lbl: string, scope: Scope): Promise<void> {
  await launchctl(scope, ["kickstart", "-k", target(lbl, scope)]).quiet();
}

export async function kill(lbl: string, scope: Scope): Promise<void> {
  await launchctl(scope, ["kill", "SIGTERM", target(lbl, scope)]).quiet().nothrow();
}

export async function disable(lbl: string, scope: Scope): Promise<void> {
  await launchctl(scope, ["disable", target(lbl, scope)]).quiet().nothrow();
}

export async function enable(lbl: string, scope: Scope): Promise<void> {
  await launchctl(scope, ["enable", target(lbl, scope)]).quiet().nothrow();
}

export interface ServiceStatus {
  loaded: boolean;
  pid: number | null;
  lastExitCode: number | null;
}

export async function getStatus(lbl: string, scope: Scope): Promise<ServiceStatus> {
  const r = await launchctl(scope, ["print", target(lbl, scope)])
    .quiet()
    .nothrow();

  if (r.exitCode !== 0) {
    return { loaded: false, pid: null, lastExitCode: null };
  }

  const out = r.stdout.toString();
  const pidMatch = out.match(/pid\s*=\s*(\d+)/);
  const exitMatch = out.match(/last exit code\s*=\s*(\d+)/);

  return {
    loaded: true,
    pid: pidMatch ? parseInt(pidMatch[1]!) : null,
    lastExitCode: exitMatch ? parseInt(exitMatch[1]!) : null,
  };
}
