function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export function generatePlist(opts: {
  label: string;
  programArguments: string[];
  keepAlive: boolean;
  runAtLoad: boolean;
  log?: string;
  env?: Record<string, string>;
  userName?: string;
}): string {
  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    "<dict>",
    "  <key>Label</key>",
    `  <string>${esc(opts.label)}</string>`,
    "  <key>ProgramArguments</key>",
    "  <array>",
    ...opts.programArguments.map((a) => `    <string>${esc(a)}</string>`),
    "  </array>",
    "  <key>RunAtLoad</key>",
    `  <${opts.runAtLoad}/>`,
    "  <key>KeepAlive</key>",
    `  <${opts.keepAlive}/>`,
  ];

  if (opts.userName) {
    lines.push(
      "  <key>UserName</key>",
      `  <string>${esc(opts.userName)}</string>`,
    );
  }

  if (opts.log) {
    lines.push(
      "  <key>StandardOutPath</key>",
      `  <string>${esc(opts.log)}</string>`,
      "  <key>StandardErrorPath</key>",
      `  <string>${esc(opts.log)}</string>`,
    );
  }

  if (opts.env && Object.keys(opts.env).length > 0) {
    lines.push("  <key>EnvironmentVariables</key>", "  <dict>");
    for (const [k, v] of Object.entries(opts.env)) {
      lines.push(
        `    <key>${esc(k)}</key>`,
        `    <string>${esc(v)}</string>`,
      );
    }
    lines.push("  </dict>");
  }

  lines.push("</dict>", "</plist>", "");
  return lines.join("\n");
}
