import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildApp, WIN_LAUNCHER_PRELUDE } from '../scripts/build-app.mjs';
import { launchApp } from '../src/app-socket.mjs';

test('Windows package carries its own Node, installs with literal paths and retains the previous install', { skip: process.platform !== 'win32', timeout: 60_000 }, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cu-package-O'Brien-$literal-"));
  const previous = { LOCALAPPDATA: process.env.LOCALAPPDATA, APPDATA: process.env.APPDATA, CODEWHALE_CU_STATE_DIR: process.env.CODEWHALE_CU_STATE_DIR };
  Object.assign(process.env, { LOCALAPPDATA: path.join(dir, 'Local'), APPDATA: path.join(dir, 'Roaming'), CODEWHALE_CU_STATE_DIR: path.join(dir, 'state') });
  t.after(() => { for (const [key, value] of Object.entries(previous)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } fs.rmSync(dir, { recursive: true, force: true }); });
  const built = buildApp({ platform: 'windows', out: dir, nodeRuntime: process.execPath });
  assert.equal(fs.statSync(path.join(built.windows, 'node.exe')).size, fs.statSync(process.execPath).size);
  assert.ok(fs.readFileSync(path.join(built.windows, 'launch.ps1'), 'utf8').startsWith(WIN_LAUNCHER_PRELUDE), 'launcher restores the module path before anything else');
  const { installApp, removeApp } = await import('../scripts/install-app.mjs');
  const first = await installApp({ dist: dir, open: false });
  const marker = path.join(first.path, 'previous-build-marker'); fs.writeFileSync(marker, 'old build');
  const second = await installApp({ dist: dir, open: false });
  assert.equal(fs.readFileSync(path.join(second.backup, 'previous-build-marker'), 'utf8'), 'old build');
  assert.equal(fs.existsSync(path.join(second.path, 'previous-build-marker')), false);
  assert.equal(fs.existsSync(path.join(second.path, 'node-path')), false, 'bundled runtime wins over build-machine paths');
  const encoded = Buffer.from(`$s=(New-Object -ComObject WScript.Shell).CreateShortcut('${second.extras[0].replace(/'/g,"''")}'); @{ dir=$s.WorkingDirectory; args=$s.Arguments } | ConvertTo-Json -Compress`, 'utf16le').toString('base64');
  const shortcut = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {encoding:'utf8'});
  assert.equal(shortcut.status, 0, shortcut.stderr);
  const data = JSON.parse(shortcut.stdout); assert.equal(data.dir, second.path); assert.ok(data.args.includes(path.join(second.path, 'launch.ps1')));
  const agent = spawnSync(path.join(second.path,'node.exe'), [path.join(second.pluginRoot,'agent.mjs'), Buffer.from(JSON.stringify({tool:'platform'})).toString('base64')], {encoding:'utf8'});
  assert.equal(agent.status,0,agent.stderr); assert.equal(JSON.parse(agent.stdout).platform,'win32');
  removeApp();
  assert.equal(fs.existsSync(second.path),false);
  assert.ok(fs.existsSync(second.backup),'removing current app must preserve rollback backup');
});

// PowerShell 7 puts its own module folders first in PSModulePath. Through
// cmd.exe or Node, Windows PowerShell inherits them, finds a copy of
// Microsoft.PowerShell.Security it cannot load, and the launcher's signature
// check used to stop the script before the helper started.
test('Windows launcher checks signatures when started from a PowerShell 7 environment', { skip: process.platform !== 'win32', timeout: 60_000 }, t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cu-launcher-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const foreign = path.join(dir, 'pwsh7-modules');
  fs.mkdirSync(path.join(foreign, 'Microsoft.PowerShell.Security'), { recursive: true });
  fs.writeFileSync(path.join(foreign, 'Microsoft.PowerShell.Security', 'Microsoft.PowerShell.Security.psd1'),
    "@{ ModuleVersion = '7.0.0.0'; GUID = 'a94c8c7e-9810-47c0-b8af-65089c13a35a'; PowerShellVersion = '7.0'; CompatiblePSEditions = @('Core'); CmdletsToExport = @('Get-AuthenticodeSignature') }\n");
  const probe = "$ErrorActionPreference = 'Stop'\n(Get-AuthenticodeSignature -FilePath $MyInvocation.MyCommand.Path -ErrorAction Stop).Status\n";
  const run = (name, body) => {
    const script = path.join(dir, name);
    fs.writeFileSync(script, body);
    return spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script],
      { encoding: 'utf8', env: { ...process.env, PSModulePath: [foreign, process.env.PSModulePath].filter(Boolean).join(';') } });
  };
  const before = run('before.ps1', probe);
  assert.notEqual(before.status, 0, 'the inherited module path breaks the signature check on its own');
  assert.match(before.stdout + before.stderr, /Microsoft\.PowerShell\.Security/);
  const fixed = run('fixed.ps1', WIN_LAUNCHER_PRELUDE + probe + '"paths=$env:PSModulePath"\n"valid=$(Test-ValidSignature $MyInvocation.MyCommand.Path)"\n');
  assert.equal(fixed.status, 0, fixed.stdout + fixed.stderr);
  assert.match(fixed.stdout, /^NotSigned\r?$/m);
  assert.match(fixed.stdout, /^valid=False\r?$/m);
  assert.ok(!fixed.stdout.includes(foreign), 'the foreign module folder is gone from the path the helper inherits');
  // A signature that cannot be checked is treated as not valid rather than stopping the launcher.
  const unreadable = run('unreadable.ps1', WIN_LAUNCHER_PRELUDE + "$env:PSModulePath = '" + foreign.replace(/'/g, "''") + "'\n\"valid=$(Test-ValidSignature $MyInvocation.MyCommand.Path)\"\n");
  assert.equal(unreadable.status, 0, unreadable.stdout + unreadable.stderr);
  assert.match(unreadable.stdout, /^valid=False\r?$/m);
});

// Windows PowerShell spawned with detached: true has no console and exits 0
// without running its script, so the installer and MCP hosts launched nothing.
test('launchApp runs the Windows launcher script', { skip: process.platform !== 'win32', timeout: 60_000 }, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cu-launch-app-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  const marker = path.join(dir, 'launched');
  fs.writeFileSync(path.join(dir, 'launch.ps1'), "New-Item -ItemType File -Path (Join-Path (Split-Path -Parent $MyInvocation.MyCommand.Path) 'launched') | Out-Null\n");
  assert.ok(launchApp({ path: dir }), 'the launcher process starts');
  const deadline = Date.now() + 20_000;
  while (!fs.existsSync(marker) && Date.now() < deadline) await new Promise(r => setTimeout(r, 100));
  assert.ok(fs.existsSync(marker), 'launch.ps1 ran');
});
