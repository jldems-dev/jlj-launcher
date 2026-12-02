const assert = require("node:assert/strict");
const { test } = require("node:test");
const { readFileSync } = require("node:fs");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { createApplicationSecurity, validateApplicationSecurityRequest } =
  require("../src/main/services/applicationSecurityService");

test("owner IPC shows the enforcement dialog and requires an affirmative response", async () => {
  const vm = require("node:vm");
  const path = require("node:path");
  const { pathToFileURL } = require("node:url");
  const source = readFileSync(require.resolve("../src/main/ipc/registerIpcHandlers"), "utf8");
  const root = path.resolve(__dirname, "..");
  const module = { exports: {} };
  const handles = new Map();
  const calls = [];
  let answer = 0;
  const frame = { url: pathToFileURL(path.join(root, "index.html")).href };
  const contents = { mainFrame: frame, isDestroyed: () => false, on() {} };
  const window = { webContents: contents };
  vm.runInNewContext(source, {
    module,
    process,
    require(id) {
      if (id === "electron") return {
        app: { getAppPath: () => root },
        dialog: { async showMessageBox(parent, options) {
          assert.equal(parent, window);
          assert.equal(options.cancelId, 0);
          calls.push("confirmation");
          return { response: answer };
        } },
      };
      if (id.endsWith("applicationSecurityService")) return {
        validateApplicationSecurityRequest,
        createApplicationSecurity: () => ({ run(action) { calls.push(action); } }),
      };
      if (id.endsWith("discordService")) return { createDiscordService: () => ({}) };
      if (id.endsWith("driveAccessPolicyService")) return {};
      if (id.endsWith("systemActivityService")) return {};
      return require(id);
    },
  });
  module.exports.registerIpcHandlers({
    ipcMain: { handle(key, listener) { handles.set(key, listener); }, on() {} },
    store: { verifyOwner: async () => true },
    getMainWindow: () => window,
  });
  const event = { sender: contents, senderFrame: frame };
  const protect = handles.get("application-security:run");
  await assert.rejects(protect(event, "enable"), /Owner login required/);
  await handles.get("db-verify-owner")(event, "owner", "fixture");
  assert.equal((await protect(event, "enable")).cancelled, true);
  assert.deepEqual(calls, ["confirmation"]);
  answer = 1;
  await protect(event, "enable");
  assert.deepEqual(calls, ["confirmation", "confirmation", "enable"]);
});

const config = { execution: true, portable: true, msi: true, games: true, startup: true };

async function runPolicyFixture(fixture) {
  const source = readFileSync(require.resolve("../src/main/services/applicationSecurity.ps1"), "utf8");
  const entryPoint = source.search(/^# Application Security entry point\r?$/m);
  assert.ok(entryPoint >= 0, "The PowerShell helper must mark its entry point");
  const definitions = source.slice(0, entryPoint);
  const run = promisify(execFile)("powershell.exe", [
    "-NoProfile", "-NonInteractive", "-Command", "& ([ScriptBlock]::Create([Console]::In.ReadToEnd()))",
  ]);
  run.child.stdin.end(definitions + fixture);
  const { stdout, stderr } = await run;
  assert.equal(stderr.trim(), "", "Unexpected diagnostics from the policy fixture");
  return JSON.parse(stdout);
}

test("validates requests without accepting policy XML or renderer-supplied confirmation", () => {
  assert.deepEqual(validateApplicationSecurityRequest("audit", config), config);
  assert.throws(() => validateApplicationSecurityRequest("audit", { ...config, xml: "<AppLockerPolicy />" }));
  assert.throws(() => validateApplicationSecurityRequest("approve", { path: "\\\\server\\share\\game.exe" }));
  assert.throws(() => validateApplicationSecurityRequest("approve", { path: "C:\\game.exe:alternate" }));
  assert.throws(() => validateApplicationSecurityRequest("enable", { confirmed: true }));
  assert.deepEqual(validateApplicationSecurityRequest("approve", { path: "D:\\Games\\game.exe" }), {
    path: "D:\\Games\\game.exe", game: false,
  });
});

test("uses Windows results for state and records backup and failure details", async () => {
  const log = [];
  let finish;
  const service = createApplicationSecurity({
    platform: "win32",
    audit: (entry) => log.push(entry),
    runner: ({ request, allowElevation, scriptPath }) => {
      assert.equal(allowElevation, true);
      assert.match(scriptPath, /applicationSecurity\.ps1$/);
      assert.deepEqual(request, {
        action: "audit", ...config, launcherPath: undefined, packaged: false,
        gameCandidates: undefined, applicationCandidates: undefined,
      });
      return new Promise((resolve) => { finish = resolve; });
    },
  });
  const pending = service.run("audit", config);
  await assert.rejects(service.run("disable"), /already running/);
  finish({ state: "error", machine: "machine-1", detail: "Rolled back", events: ["policy backup created", "policy restored"] });
  assert.deepEqual(await pending, { state: "error", detail: "Rolled back" });
  assert.deepEqual(log.map(({ operation, machine, result }) => [operation, machine, result]), [
    ["policy backup created", "machine-1", "success"],
    ["policy restored", "machine-1", "success"],
    ["enforcement error", "machine-1", "error"],
  ]);
});

test("builds an audit allowlist, rejects collection collisions, and preserves unrelated policy during restore", {
  skip: process.platform !== "win32",
}, async () => {
  const fixture = String.raw`
function Read-Application($Path) { @{ path = $Path; publisher = 'Microsoft'; signature = 'Valid' } }
function Get-ApplicationRule($Application) {
    return ([xml]'<FilePublisherRule><Conditions><FilePublisherCondition PublisherName="O=MICROSOFT CORPORATION, C=US" ProductName="WINDOWS" BinaryName="EXPLORER.EXE"><BinaryVersionRange LowSection="1.0.0.0" HighSection="*" /></FilePublisherCondition></Conditions></FilePublisherRule>').DocumentElement
}
function Get-AppxPackage { @() }
[xml]$base = '<AppLockerPolicy Version="1"><RuleCollection Type="Dll" EnforcementMode="AuditOnly"><FilePathRule Id="unrelated" /></RuleCollection></AppLockerPolicy>'
$config = @{ execution = $true; portable = $true; msi = $true; games = $false }
$record.approved = @(@{ type = 'Exe'; path = 'D:\game.exe'; rule = '<FileHashRule Id="approved" UserOrGroupSid="S-1-1-0" Action="Allow"><Conditions><FileHashCondition /></Conditions></FileHashRule>' })
$created = New-AuditPolicy $base $config
$exe = $created.policy.SelectSingleNode('//RuleCollection[@Type="Exe"]')
[xml]$changed = $created.policy.OuterXml
$changed.SelectSingleNode('//FilePathRule[@Id="unrelated"]').SetAttribute('Name', 'Unrelated administrator change')
$restored = Get-Baseline $changed $created.policy $base $created.types
$collisionRejected = $false
try { New-AuditPolicy $created.policy $config | Out-Null } catch { $collisionRejected = $true }
$changed.SelectSingleNode('//RuleCollection[@Type="Exe"]').SetAttribute('EnforcementMode', 'Enabled')
$driftRejected = $false
try { Get-Baseline $changed $created.policy $base $created.types | Out-Null } catch { $driftRejected = $true }
@{
  modes = @($created.policy.SelectNodes('//RuleCollection') | ForEach-Object EnforcementMode)
  everyoneWildcard = $exe.SelectNodes('FilePathRule[@UserOrGroupSid="S-1-1-0"]').Count
  hasApprovedHash = [bool]$exe.SelectSingleNode('FileHashRule[@Id="approved"]')
  retainedName = $restored.SelectSingleNode('//FilePathRule[@Id="unrelated"]').Name
  restoredTypes = @($restored.SelectNodes('//RuleCollection') | ForEach-Object Type)
  collisionRejected = $collisionRejected
  driftRejected = $driftRejected
} | ConvertTo-Json -Compress
`;
  assert.deepEqual(await runPolicyFixture(fixture), {
    modes: ["AuditOnly", "AuditOnly", "AuditOnly", "AuditOnly", "AuditOnly"],
    everyoneWildcard: 0,
    hasApprovedHash: true,
    retainedName: "Unrelated administrator change",
    restoredTypes: ["Dll"],
    collisionRejected: true,
    driftRejected: true,
  });
});

test("rolls back a failed enforcement and keeps the administrator's previous service configuration", {
  skip: process.platform !== "win32",
}, async () => {
  const fixture = String.raw`
$script:current = [xml]'<AppLockerPolicy Version="1"><RuleCollection Type="Msi" EnforcementMode="AuditOnly"><FilePathRule Id="managed" /></RuleCollection></AppLockerPolicy>'
[xml]$desired = $current.OuterXml
$desired.DocumentElement.RuleCollection.EnforcementMode = 'Enabled'
$record.mode = 'audit'
$record.config = @{ startup = $false }
$record.expected = $current.OuterXml
$script:serviceRestored = $false
function Get-Policy([switch]$Effective) { $script:current }
function Set-Policy([xml]$Policy) { $script:current = $Policy }
function Get-ServiceConfig { @{ start = 'Manual'; running = $true } }
function Get-Service($Name) {
    if ($Name -eq 'AppIDSvc') { return @{ StartType = 'Manual'; Status = 'Running' } }
    return @{ StartType = 'Manual'; Status = 'Stopped' }
}
function Restore-Service($Config) { $script:serviceRestored = $Config.start -eq 'Manual' -and $Config.running }
function Save-Record {}
$next = $record.Clone()
$next.mode = 'enforced'
$message = ''
try { Apply-Change $current $desired $next } catch { $message = $_.Exception.Message }
@{
  failure = $message
  mode = $current.DocumentElement.RuleCollection.EnforcementMode
  serviceRestored = $serviceRestored
  journalCleared = !$record.journal
  events = $result.events
} | ConvertTo-Json -Compress
`;
  assert.deepEqual(await runPolicyFixture(fixture), {
    failure: "Windows AppLocker filter driver is not running.",
    mode: "AuditOnly",
    serviceRestored: true,
    journalCleared: true,
    events: ["policy backup created", "policy restored"],
  });
});

test("constructs a fixed Startup health check that reads policy without rewriting it", {
  skip: process.platform !== "win32",
}, async () => {
  const fixture = String.raw`
function New-ScheduledTaskAction($Execute, $Argument) {
    $bytes = [Convert]::FromBase64String(($Argument -split ' ')[-1])
    $payload = [Text.Encoding]::Unicode.GetString($bytes)
    [void][ScriptBlock]::Create($payload)
    @{ host = Split-Path $Execute -Leaf; comparesPolicy = $payload.Contains('Get-Fingerprint');
       reportsHealth = $payload.Contains('StartupHealth'); changesPolicy = $payload.Contains('Set-AppLockerPolicy');
       checksStartup = $payload.Contains("'Automatic'"); checksTaskName = $payload.Contains('$record.task -ne $taskName') }
}
function New-ScheduledTaskTrigger([switch]$AtStartup) { [bool]$AtStartup }
function New-ScheduledTaskSettingsSet {}
function Register-ScheduledTask($TaskName, $Action, $Trigger, $Settings, $User, $RunLevel) {
    $script:task = @{ name = $TaskName; action = $Action; atStartup = $Trigger; account = $User }
}
Register-StartupCheck 'JLJ-AppLocker-test'
$task | ConvertTo-Json -Depth 5 -Compress
`;
  assert.deepEqual(await runPolicyFixture(fixture), {
    name: "JLJ-AppLocker-test",
    atStartup: true,
    account: "SYSTEM",
    action: {
      host: "powershell.exe", comparesPolicy: true, reportsHealth: true, changesPolicy: false,
      checksStartup: true, checksTaskName: true,
    },
  });
});

test("rejects writable launcher dependencies and linked install items", {
  skip: process.platform !== "win32",
}, async () => {
  const fixture = String.raw`
$trusted = @('S-1-5-32-544')
$item = @{ FullName = 'C:\Program Files\JLJ\resources\app\startup.js'; Attributes = 0 }
$script:rights = 0x10000000
function Get-Acl {
    $acl = [pscustomobject]@{}
    $acl | Add-Member ScriptMethod GetOwner { @{ Value = 'S-1-5-32-544' } }
    $acl | Add-Member ScriptMethod GetAccessRules {
        @{ AccessControlType = 'Allow'; FileSystemRights = $script:rights; IdentityReference = @{ Value = 'S-1-5-32-545' } }
    }
    return $acl
}
$writable = $false
try { Assert-ProtectedInstallItem $item $trusted 0x50000002 } catch { $writable = $_.Exception.Message -like '*non-administrator writes*' }
$script:rights = 1
Assert-ProtectedInstallItem $item $trusted 0x50000002
$item.Attributes = [IO.FileAttributes]::ReparsePoint
$linked = $false
try { Assert-ProtectedInstallItem $item $trusted 0x50000002 } catch { $linked = $_.Exception.Message -like '*linked path*' }
@{ writable = $writable; linked = $linked } | ConvertTo-Json -Compress
`;
  assert.deepEqual(await runPolicyFixture(fixture), { writable: true, linked: true });
});

test("reads Windows policy when optional registry values have not been created", {
  skip: process.platform !== "win32",
}, async () => {
  const fixture = String.raw`
function Get-ItemProperty { [pscustomobject]@{ State = '{}' } }
function Get-ItemPropertyValue { throw 'The registry value does not exist.' }
function Get-Service { @{ Status = 'Stopped' } }
function Get-Policy([switch]$Effective) {
    [xml]'<AppLockerPolicy Version="1"><RuleCollection Type="Exe" EnforcementMode="NotConfigured" /></AppLockerPolicy>'
}
Read-Status
@{ state = $result.state; startupHealth = $result.startupHealth; policy = $result.policy;
   steamCandidates = @(Get-SteamCandidates).Count } | ConvertTo-Json -Compress
`;
  const result = await runPolicyFixture(fixture);
  assert.equal(result.state, "disabled");
  assert.equal(result.startupHealth, null);
  assert.equal(result.policy, "No configured collections");
  assert.ok(result.steamCandidates > 0);
});
