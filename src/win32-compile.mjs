import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";

export function findWinCsc() {
  const root = process.env.SystemRoot || process.env.WINDIR || "C:\\Windows";
  const candidates = [
    path.join(root, "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe"),
    path.join(root, "Microsoft.NET", "Framework", "v4.0.30319", "csc.exe"),
  ];
  for (const csc of candidates) {
    if (fs.existsSync(csc)) {
      return { csc, frameworkDir: path.dirname(csc) };
    }
  }
  return null;
}

export function compileCSharp({ source, output, target = "exe", icon, uia = false }) {
  const compiler = findWinCsc();
  if (!compiler) {
    throw new Error("Microsoft .NET Framework 4.x csc.exe was not found on this Windows machine");
  }
  fs.mkdirSync(path.dirname(output), { recursive: true });
  const wpfDir = path.join(compiler.frameworkDir, "WPF");
  const refs = [
    "System.Windows.Forms.dll",
    "System.Drawing.dll",
    "System.Web.Extensions.dll",
  ];
  if (uia) {
    refs.push(
      path.join(wpfDir, "UIAutomationClient.dll"),
      path.join(wpfDir, "UIAutomationTypes.dll"),
      path.join(wpfDir, "WindowsBase.dll"),
    );
  }
  const args = [
    "/nologo",
    "/optimize+",
    "/codepage:65001",
    "/utf8output",
    `/target:${target}`,
    `/out:${output}`,
    ...(icon && fs.existsSync(icon) ? [`/win32icon:${icon}`] : []),
    ...refs.map((r) => `/r:${r}`),
    source,
  ];
  const res = spawnSync(compiler.csc, args, { encoding: "utf8", windowsHide: true, timeout: 60_000 });
  if (res.status !== 0 || !fs.existsSync(output)) {
    const detail = ((res.stderr || "") + "\n" + (res.stdout || "")).trim();
    throw new Error(`csc.exe failed compiling ${path.basename(source)} (exit ${res.status}): ${detail.slice(0, 1200)}`);
  }
  return output;
}

export function sourceHash(file) {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex").slice(0, 16);
}
