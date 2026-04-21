import { $ } from "bun";

const DOMAIN = "system";

function target(lbl: string): string {
  return `${DOMAIN}/${lbl}`;
}

export async function isLoaded(lbl: string): Promise<boolean> {
  const r = await $`sudo launchctl print ${target(lbl)}`
    .quiet()
    .nothrow();
  return r.exitCode === 0;
}

export async function bootstrap(plistFile: string): Promise<void> {
  await $`sudo launchctl bootstrap ${DOMAIN} ${plistFile}`.quiet();
}

export async function bootout(lbl: string): Promise<void> {
  await $`sudo launchctl bootout ${target(lbl)}`.quiet().nothrow();
}

export async function kickstart(lbl: string): Promise<void> {
  await $`sudo launchctl kickstart -k ${target(lbl)}`.quiet();
}

export async function kill(lbl: string): Promise<void> {
  await $`sudo launchctl kill SIGTERM ${target(lbl)}`.quiet().nothrow();
}

export async function disable(lbl: string): Promise<void> {
  await $`sudo launchctl disable ${target(lbl)}`.quiet().nothrow();
}

export async function enable(lbl: string): Promise<void> {
  await $`sudo launchctl enable ${target(lbl)}`.quiet().nothrow();
}

export interface ServiceStatus {
  loaded: boolean;
  pid: number | null;
  lastExitCode: number | null;
}

export async function getStatus(lbl: string): Promise<ServiceStatus> {
  const r = await $`sudo launchctl print ${target(lbl)}`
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
