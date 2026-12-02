$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$key = 'HKLM:\SOFTWARE\JLJLauncher\ApplicationSecurity'
$legacyKey = 'HKLM:\SOFTWARE\JLJLauncher\ChromeProtection'
$result = @{ state = 'unknown'; events = @(); approved = @(); rules = 0 }
$record = @{ approved = @() }
$serviceName = 'AppIDSvc'

function Get-Policy([switch]$Effective) {
    if ($Effective) { return [xml](Get-AppLockerPolicy -Effective -Xml) }
    return [xml](Get-AppLockerPolicy -Local -Xml)
}

function Get-Collections([xml]$Policy) {
    return @($Policy.SelectNodes('/AppLockerPolicy/RuleCollection') | Where-Object {
        $_.SelectNodes('./*').Count -or $_.EnforcementMode -in @('Enabled', 'AuditOnly')
    })
}

function Get-Fingerprint([xml]$Policy) {
    return (@(Get-Collections $Policy | ForEach-Object {
        $attributes = @($_.Attributes | ForEach-Object OuterXml | Sort-Object)
        $rules = @($_.SelectNodes('./*') | ForEach-Object OuterXml | Sort-Object)
        ($attributes + $rules) -join '|'
    } | Sort-Object) -join "`n")
}

function Save-Record {
    if (!(Test-Path -LiteralPath $key)) { New-Item -Path $key -Force | Out-Null }
    Set-ItemProperty -LiteralPath $key -Name State -Value ($record | ConvertTo-Json -Depth 20 -Compress)
}

function Add-Event($Operation) {
    $result.events += $Operation
}

function Set-Policy([xml]$Policy) {
    # Keep the input in a directory writable by administrators and SYSTEM only.
    $directory = Join-Path ([Environment]::GetFolderPath('Windows')) 'System32'
    $file = Join-Path $directory ('JLJ-AppLocker-' + [guid]::NewGuid() + '.xml')
    $stream = [IO.File]::Open($file, [IO.FileMode]::CreateNew)
    try {
        try { $Policy.Save($stream) } finally { $stream.Dispose() }
        Set-AppLockerPolicy -XmlPolicy $file
    } finally {
        Remove-Item -LiteralPath $file -Force
    }
}

function Get-ServiceConfig {
    $svc = Get-Service $serviceName
    return @{ start = [string]$svc.StartType; running = $svc.Status -eq 'Running' }
}

function Set-ServiceStart([string]$Mode) {
    if ([string](Get-Service $serviceName).StartType -eq $Mode) { return }
    $argument = @{ Automatic = 'auto'; Manual = 'demand'; Disabled = 'disabled' }[$Mode]
    & "$env:SystemRoot\System32\sc.exe" config $serviceName 'start=' $argument | Out-Null
    if ($LASTEXITCODE -ne 0 -or [string](Get-Service $serviceName).StartType -ne $Mode) {
        throw "Windows could not set Application Identity startup to $Mode."
    }
}

function Restore-Service($Config) {
    Set-ServiceStart $Config.start
    # AppIDSvc is protected and may refuse a stop. Its original startup setting still takes effect on reboot.
    $svc = Get-Service $serviceName
    if (!$Config.running -and $svc.Status -eq 'Running') {
        try { Stop-Service -InputObject $svc -ErrorAction Stop } catch {
            $result.serviceNotice = 'Application Identity remains running until restart.'
        }
    } elseif ($Config.running -and $svc.Status -ne 'Running') {
        Start-Service -InputObject $svc
        $svc.WaitForStatus('Running', [TimeSpan]::FromSeconds(15))
    }
}

function Read-Application([string]$Path) {
    if ($Path -notmatch '^[a-z]:\\[^\x00-\x1f*?"<>|:]+\.(exe|msi|ps1|bat|cmd|vbs|js)$') {
        throw 'Only absolute local executable, MSI, or script paths are supported.'
    }
    $file = Get-Item -LiteralPath $Path
    $drive = [IO.DriveInfo]::new($file.PSDrive.Root)
    if ($file.PSIsContainer -or $drive.DriveType -ne 'Fixed') { throw 'Select a file on a fixed local drive.' }
    for ($item = $file; $item; $item = $(if ($item -is [IO.FileInfo]) { $item.Directory } else { $item.Parent })) {
        if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Linked paths are unsupported.' }
    }
    $signature = Get-AuthenticodeSignature -LiteralPath $file.FullName
    return [pscustomobject]@{
        path = $file.FullName
        publisher = $signature.SignerCertificate.Subject
        signature = [string]$signature.Status
    }
}

function Get-ApplicationRule($Application) {
    if ($Application.signature -notin @('Valid', 'NotSigned')) {
        throw "Windows reports an untrusted signature: $($Application.signature)."
    }
    $before = (Get-FileHash -LiteralPath $Application.path).Hash
    $checked = Read-Application $Application.path
    if ($checked.signature -ne $Application.signature -or $checked.publisher -ne $Application.publisher) {
        throw 'The signature changed during approval.'
    }
    $info = Get-AppLockerFileInformation -Path $Application.path
    $type = 'Hash'
    if ($Application.signature -eq 'Valid' -and $info.Publisher) { $type = 'Publisher' }
    [xml]$generated = New-AppLockerPolicy -FileInformation $info -RuleType $type -User 'S-1-1-0' -Xml
    $rule = $generated.SelectSingleNode('/AppLockerPolicy/RuleCollection/*')
    if (!$rule -or $before -ne (Get-FileHash -LiteralPath $Application.path).Hash) {
        throw 'Windows could not verify a stable AppLocker identity for this file.'
    }
    $rule.SetAttribute('Description', 'Managed by JLJ Application Security approval')
    $condition = $rule.SelectSingleNode('Conditions/FilePublisherCondition')
    if ($condition) {
        foreach ($value in @($condition.PublisherName, $condition.ProductName, $condition.BinaryName)) {
            if (!$value -or $value.Contains('*') -or $value.Contains('?')) {
                throw 'This file does not expose a specific AppLocker publisher, product and binary identity.'
            }
        }
        $condition.BinaryVersionRange.SetAttribute('HighSection', '*')
    } elseif (!$rule.SelectSingleNode('Conditions/FileHashCondition')) {
        throw 'Windows did not return a publisher or file hash rule.'
    }
    return $rule
}

function Get-SteamCandidates {
    $steamRoots = @(foreach ($path in @('HKLM:\SOFTWARE\Valve\Steam', 'HKLM:\SOFTWARE\WOW6432Node\Valve\Steam')) {
        (Get-ItemProperty -LiteralPath $path -ErrorAction SilentlyContinue).InstallPath
    })
    $steamRoots += @($env:ProgramFiles, ${env:ProgramFiles(x86)}) | Where-Object { $_ } | ForEach-Object { Join-Path $_ 'Steam' }
    foreach ($root in @($steamRoots | Where-Object { $_ } | Sort-Object -Unique)) {
        Join-Path $root 'steam.exe'
        Join-Path $root 'bin\steamservice.exe'
        Join-Path $root 'bin\cef\cef.win7x64\steamwebhelper.exe'
    }
    if (${env:CommonProgramFiles(x86)}) {
        Join-Path ${env:CommonProgramFiles(x86)} 'Steam\steamservice.exe'
    }
}

function Get-DetectedApplications {
    $games = @($request.gameCandidates) + @(Get-SteamCandidates)
    $paths = @($request.launcherPath) + $games + @($request.applicationCandidates)
    foreach ($hive in @('HKLM:', 'HKCU:') + @(Get-ChildItem Registry::HKEY_USERS -ErrorAction SilentlyContinue |
        Where-Object PSChildName -Match '^S-1-5-21-[0-9-]+$' | ForEach-Object PSPath)) {
        foreach ($root in @('SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths',
                            'SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\App Paths')) {
            $paths += @(Get-ChildItem (Join-Path $hive $root) -ErrorAction SilentlyContinue |
                ForEach-Object { $_.GetValue('') })
        }
    }
    $paths += @(Get-Process -ErrorAction SilentlyContinue | ForEach-Object Path)
    foreach ($root in @($env:ProgramFiles, ${env:ProgramFiles(x86)}) | Where-Object { $_ }) {
        foreach ($relative in @('Steam\steam.exe', 'Steam\steamservice.exe', 'BraveSoftware\Brave-Browser\Application\brave.exe', 'Microsoft\Edge\Application\msedge.exe')) {
            $paths += Join-Path $root $relative
        }
    }
    foreach ($path in @($paths | Where-Object { $_ } | Select-Object -Unique -First 180)) {
        try {
            $app = Read-Application $path
            $app | Add-Member -NotePropertyName game -NotePropertyValue ($path -in $games)
            $app
        } catch { continue }
    }
}

function Add-Rule($Collection, [string]$Type, [string]$Name, [string]$Sid, [string]$Condition) {
    $rule = $Collection.OwnerDocument.CreateElement($Type)
    $rule.SetAttribute('Id', [guid]::NewGuid().ToString())
    $rule.SetAttribute('Name', $Name)
    $rule.SetAttribute('Description', 'Managed by JLJ Application Security')
    $rule.SetAttribute('UserOrGroupSid', $Sid)
    $rule.SetAttribute('Action', 'Allow')
    $rule.InnerXml = "<Conditions>$Condition</Conditions>"
    [void]$Collection.AppendChild($rule)
    return $rule
}

function New-AuditPolicy([xml]$Base, $Config) {
    $types = @()
    if ($Config.execution -or $Config.portable) { $types += @('Exe', 'Script', 'Appx') }
    if ($Config.msi) { $types += 'Msi' }
    [xml]$policy = $Base.OuterXml
    foreach ($type in $types) {
        $old = $policy.SelectSingleNode("/AppLockerPolicy/RuleCollection[@Type='$type']")
        if ($old -and ($old.SelectNodes('./*').Count -or $old.EnforcementMode -in @('Enabled', 'AuditOnly'))) {
            throw "The $type collection is already managed in Windows."
        }
        if ($old) { [void]$old.ParentNode.RemoveChild($old) }
        $collection = $policy.CreateElement('RuleCollection')
        $collection.SetAttribute('Type', $type)
        $collection.SetAttribute('EnforcementMode', 'AuditOnly')
        [void]$policy.DocumentElement.AppendChild($collection)
        foreach ($sid in @('S-1-5-32-544', 'S-1-5-18', 'S-1-5-19', 'S-1-5-20')) {
            if ($type -eq 'Appx') {
                $rule = Add-Rule $collection FilePublisherRule 'Windows administrator and service accounts' $sid '<FilePublisherCondition PublisherName="*" ProductName="*" BinaryName="*"><BinaryVersionRange LowSection="0.0.0.0" HighSection="*" /></FilePublisherCondition>'
            } elseif ($type -eq 'Msi') {
                $rule = Add-Rule $collection FilePathRule 'Windows administrator and service accounts' $sid '<FilePathCondition Path="*.*" />'
            } else {
                $rule = Add-Rule $collection FilePathRule 'Windows administrator and service accounts' $sid '<FilePathCondition Path="*" />'
            }
        }
        if ($type -eq 'Msi') {
            [void](Add-Rule $collection FilePathRule 'Windows Installer protected cache' 'S-1-1-0' '<FilePathCondition Path="%WINDIR%\Installer\*" />')
        }
        if ($type -eq 'Exe') {
            $windowsRule = Get-ApplicationRule (Read-Application (Join-Path $env:SystemRoot 'explorer.exe'))
            $condition = $windowsRule.SelectSingleNode('Conditions/FilePublisherCondition')
            if (!$condition -or $condition.PublisherName -notmatch 'O=MICROSOFT CORPORATION(?:,|$)') {
                throw 'Windows Explorer does not expose a verified Microsoft Windows publisher rule.'
            }
            $condition.SetAttribute('BinaryName', '*')
            $condition.BinaryVersionRange.SetAttribute('LowSection', '0.0.0.0')
            [void](Add-Rule $collection FilePublisherRule 'Microsoft Windows operating system' 'S-1-1-0' $condition.OuterXml)
        }
        if ($type -eq 'Appx') {
            $packages = Get-AppxPackage -AllUsers | Where-Object {
                $_.Publisher -match '^CN=Microsoft (?:Windows|Corporation)(?:,|$)' -and
                ($_.SignatureKind -in @('System', 'Store')) -and
                ($_.NonRemovable -or $_.IsFramework -or $_.SignatureKind -eq 'System')
            } | Sort-Object Name, Publisher -Unique
            foreach ($package in $packages) {
                $publisher = [Security.SecurityElement]::Escape($package.Publisher)
                $name = [Security.SecurityElement]::Escape($package.Name)
                $condition = "<FilePublisherCondition PublisherName=`"$publisher`" ProductName=`"$name`" BinaryName=`"*`"><BinaryVersionRange LowSection=`"0.0.0.0`" HighSection=`"*`" /></FilePublisherCondition>"
                [void](Add-Rule $collection FilePublisherRule $package.Name 'S-1-1-0' $condition)
            }
        }
        $seen = @{}
        foreach ($app in @($record.approved)) {
            if (!$app -or $app.type -ne $type -or ($app.game -and !$Config.games)) { continue }
            if ($type -eq 'Exe' -and $app.path -eq $request.launcherPath -and (Test-ProtectedLauncherLocation)) {
                $launcher = Assert-LauncherInstall
                $filePath = [Security.SecurityElement]::Escape($launcher.path)
                $rule = Add-Rule $collection FilePathRule 'JLJ Launcher installation' 'S-1-1-0' "<FilePathCondition Path=`"$filePath`" />"
                $rule.SetAttribute('Description', 'Managed by JLJ Application Security approval')
                continue
            }
            [xml]$approvedRule = $app.rule
            $conditions = $approvedRule.DocumentElement.SelectSingleNode('Conditions')
            if ($seen.ContainsKey($conditions.OuterXml)) { continue }
            $seen[$conditions.OuterXml] = $true
            [void]$collection.AppendChild($policy.ImportNode($approvedRule.DocumentElement, $true))
        }
        if ($type -eq 'Exe' -and $Config.games) {
            foreach ($path in @(Get-SteamCandidates)) {
                if (!$path -or !(Test-Path -LiteralPath $path -PathType Leaf)) { continue }
                $steam = Read-Application $path
                if ($steam.signature -ne 'Valid' -or $steam.publisher -notmatch 'O=Valve (?:Corp\.?|Corporation)(?:,|$)') { continue }
                $rule = Get-ApplicationRule $steam
                $binary = $rule.SelectSingleNode('Conditions/FilePublisherCondition')
                if (!$binary -or $binary.BinaryName -notin @('STEAM.EXE', 'STEAMSERVICE.EXE', 'STEAMWEBHELPER.EXE')) { continue }
                $conditions = $rule.SelectSingleNode('Conditions')
                if ($seen.ContainsKey($conditions.OuterXml)) { continue }
                $seen[$conditions.OuterXml] = $true
                [void]$collection.AppendChild($policy.ImportNode($rule, $true))
            }
        }
    }
    return @{ policy = $policy; types = $types }
}

function Register-StartupCheck([string]$TaskName) {
    $collections = ${function:Get-Collections}.ToString()
    $fingerprint = ${function:Get-Fingerprint}.ToString()
    # Bind each scheduled check to its own policy record so retired tasks cannot report stale results.
    $check = "function Get-Collections { $collections }; function Get-Fingerprint { $fingerprint }; " +
        "`$taskName = '$TaskName'; " + {
        $ErrorActionPreference = 'Stop'
        $key = 'HKLM:\SOFTWARE\JLJLauncher\ApplicationSecurity'
        $saved = (Get-ItemProperty -LiteralPath $key -ErrorAction SilentlyContinue).State
        if (!$saved) { return }
        $record = $saved | ConvertFrom-Json
        if (!$record -or ($record.task -ne $taskName -and $record.journal.createdTask -ne $taskName)) { return }
        $health = ''
        try {
            if ($record.journal) { throw 'An Application Security policy change was interrupted.' }
            if (!$record.config.startup -or !$record.expected) { return }
            if ((Get-Service AppIDSvc).StartType -ne 'Automatic') {
                throw 'Application Identity is no longer configured to start automatically.'
            }
            (Get-Service AppIDSvc).WaitForStatus('Running', [TimeSpan]::FromSeconds(45))
            $expected = Get-Fingerprint ([xml]$record.expected)
            if ((Get-Fingerprint ([xml](Get-AppLockerPolicy -Local -Xml))) -cne $expected -or
                (Get-Fingerprint ([xml](Get-AppLockerPolicy -Effective -Xml))) -cne $expected) {
                throw 'The Windows AppLocker policy changed since the last JLJ synchronization.'
            }
            if ($record.mode -eq 'enforced' -and (Get-Service AppLockerFltr).Status -ne 'Running') {
                throw 'The Windows AppLocker filter driver is stopped.'
            }
        } catch {
            $health = 'Startup verification failed. ' + $_.Exception.Message
        }
        Set-ItemProperty -LiteralPath $key -Name StartupHealth -Value $health
    }.ToString()
    $encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($check))
    $command = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
    $action = New-ScheduledTaskAction -Execute $command -Argument "-NoProfile -NonInteractive -EncodedCommand $encoded"
    $trigger = New-ScheduledTaskTrigger -AtStartup
    $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
    Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings -User 'SYSTEM' -RunLevel Highest | Out-Null
}

function Remove-StartupCheck([string]$TaskName) {
    if ($TaskName -and (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue)) {
        Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
    }
}

function Assert-Policy([xml]$Desired) {
    $fingerprint = Get-Fingerprint $Desired
    if ((Get-Fingerprint (Get-Policy)) -cne $fingerprint -or
        (Get-Fingerprint (Get-Policy -Effective)) -cne $fingerprint) {
        throw 'Windows did not confirm both the local and effective AppLocker policy.'
    }
}

function Repair-InterruptedChange {
    $journal = $record.journal
    if (!$journal) { return }
    $actual = Get-Fingerprint (Get-Policy)
    if ($actual -cne (Get-Fingerprint ([xml]$journal.before)) -and
        $actual -cne (Get-Fingerprint ([xml]$journal.after))) {
        throw 'Policy changed during the last operation. Use the recovery procedure to reconcile the saved policy.'
    }
    if ((Get-Fingerprint (Get-Policy -Effective)) -cne $actual) {
        throw 'Local and effective AppLocker policy differ. Review the Windows policy before recovering.'
    }
    if ($actual -cne (Get-Fingerprint ([xml]$journal.before))) { Set-Policy ([xml]$journal.before) }
    Assert-Policy ([xml]$journal.before)
    Restore-Service $journal.service
    Remove-StartupCheck $journal.createdTask
    $record.Remove('journal')
    Save-Record
    Add-Event 'policy restored'
}

function Apply-Change([xml]$Before, [xml]$Desired, $Next, [switch]$Disable) {
    Assert-Policy $Before
    $record.journal = @{ before = $Before.OuterXml; after = $Desired.OuterXml; service = Get-ServiceConfig }
    $oldTask = $record.task
    if (!$Disable -and $Next.config.startup -and (!$oldTask -or !(Get-ScheduledTask -TaskName $oldTask -ErrorAction SilentlyContinue))) {
        $Next.task = 'JLJ-AppLocker-' + [guid]::NewGuid()
        $record.journal.createdTask = $Next.task
    } elseif ($Disable -or !$Next.config.startup) {
        $Next.Remove('task')
    }
    Save-Record
    Add-Event 'policy backup created'
    try {
        if ($record.journal.createdTask) { Register-StartupCheck $record.journal.createdTask }
        if (!$Disable) {
            if ($Next.config.startup) { Set-ServiceStart 'Automatic' }
            elseif ((Get-Service $serviceName).StartType -eq 'Disabled') { Set-ServiceStart 'Manual' }
            elseif ($record.config.startup) {
                $mode = $record.service.start
                if ($mode -eq 'Disabled') { $mode = 'Manual' }
                Set-ServiceStart $mode
            }
            $svc = Get-Service $serviceName
            if ($svc.Status -ne 'Running') {
                Start-Service -InputObject $svc
                $svc.WaitForStatus('Running', [TimeSpan]::FromSeconds(15))
            }
        }
        Assert-Policy $Before
        Set-Policy $Desired
        Assert-Policy $Desired
        if ($Disable -and $record.service) {
            if ($record.appliedService -and (Get-ServiceConfig).start -ne $record.appliedService.start) {
                $result.serviceNotice = 'Application Identity startup was changed outside JLJ and was preserved.'
            } else {
                Restore-Service $record.service
            }
        }
        if (!$Disable) {
            if ((Get-Service $serviceName).Status -ne 'Running') { throw 'Application Identity stopped.' }
            if ($Next.mode -eq 'enforced' -and (Get-Service AppLockerFltr -ErrorAction SilentlyContinue).Status -ne 'Running') {
                throw 'Windows AppLocker filter driver is not running.'
            }
            $Next.appliedService = Get-ServiceConfig
        }
        $Next.sync = (Get-Date).ToUniversalTime().ToString('o')
        if (Test-Path -LiteralPath $key) {
            Set-ItemProperty -LiteralPath $key -Name StartupHealth -Value '' -ErrorAction SilentlyContinue
        }
        Set-ItemProperty -LiteralPath $key -Name State -Value ($Next | ConvertTo-Json -Depth 20 -Compress)
        foreach ($name in @($record.Keys)) { $record.Remove($name) }
        foreach ($name in $Next.Keys) { $record[$name] = $Next[$name] }
    } catch {
        $message = $_.Exception.Message
        try { Repair-InterruptedChange } catch { throw "$message Rollback needs administrator attention: $($_.Exception.Message)" }
        throw $message
    }
    if ($oldTask -and $oldTask -ne $Next.task) {
        try { Remove-StartupCheck $oldTask } catch {
            $result.serviceNotice = 'Windows could not remove the retired JLJ startup check.'
        }
    }
}

function Get-Baseline([xml]$Local, [xml]$Expected, [xml]$Baseline, $Types) {
    [xml]$restored = $Local.OuterXml
    foreach ($type in $Types) {
        $selector = "/AppLockerPolicy/RuleCollection[@Type='$type']"
        $present = $restored.SelectSingleNode($selector)
        $managed = $Expected.SelectSingleNode($selector)
        if (!$present -or !$managed) { throw "The managed $type collection has changed in Windows." }
        [xml]$currentType = "<AppLockerPolicy>$($present.OuterXml)</AppLockerPolicy>"
        [xml]$expectedType = "<AppLockerPolicy>$($managed.OuterXml)</AppLockerPolicy>"
        if ((Get-Fingerprint $currentType) -cne (Get-Fingerprint $expectedType)) {
            throw "The managed $type collection has changed in Windows. Review the backup before restoring."
        }
        [void]$restored.DocumentElement.RemoveChild($present)
        $original = $Baseline.SelectSingleNode($selector)
        if ($original) { [void]$restored.DocumentElement.AppendChild($restored.ImportNode($original, $true)) }
    }
    return $restored
}

function Get-Compatibility {
    $os = Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion'
    $result.windows = "$($os.EditionID) $($os.CurrentBuildNumber).$($os.UBR)"
    # March 2023 cumulative update for 22H2 or newer, or Windows 11.
    $build = [int]$os.CurrentBuildNumber
    if (($build -lt 22000 -and ($build -ne 19045 -or [int]$os.UBR -lt 2728)) -or
        @(Get-Command Get-AppLockerPolicy, Set-AppLockerPolicy, Get-AppLockerFileInformation, New-AppLockerPolicy -ErrorAction SilentlyContinue).Count -ne 4 -or
        !(Get-Service $serviceName -ErrorAction SilentlyContinue)) {
        return 'A serviced Windows 10 22H2 or Windows 11 installation with AppLocker is required.'
    }
    $mdm = @(Get-ChildItem 'HKLM:\SOFTWARE\Microsoft\Enrollments' -ErrorAction SilentlyContinue |
        Where-Object { $_.GetValue('DiscoveryServiceFullURL') -and $_.GetValue('EnrollmentState') -eq 1 })
    if ((Get-CimInstance Win32_ComputerSystem).PartOfDomain -or $mdm.Count) {
        return 'AppLocker on this PC is managed through Windows domain or device management.'
    }
}

function Read-Status {
    $result.sync = $record.sync
    $result.startupHealth = (Get-ItemProperty -LiteralPath $key -ErrorAction SilentlyContinue).StartupHealth
    $result.lastError = $record.lastError
    $result.config = $record.config
    $result.managed = [bool]($record.expected -or $record.journal)
    $result.service = [string](Get-Service $serviceName -ErrorAction SilentlyContinue).Status
    $result.approved = @($record.approved | Select-Object path, publisher, signature, type, game)
    $result.rules = 0
    $result.needsAudit = [bool]$record.needsAudit
    if ($record.journal) { throw 'The previous policy change was interrupted. Refresh Status with administrator access to recover.' }
    $effective = Get-Policy -Effective
    $result.rules = $effective.SelectNodes('//RuleCollection/*[@Description="Managed by JLJ Application Security approval"]').Count
    $result.policy = (@(Get-Collections $effective | ForEach-Object { "$($_.Type): $($_.EnforcementMode)" }) -join ', ')
    if (!$result.policy) { $result.policy = 'No configured collections' }
    if (!$record.expected) {
        $result.state = 'disabled'
        return
    }
    Assert-Policy ([xml]$record.expected)
    if ($result.service -ne 'Running') { throw 'Application Identity is stopped.' }
    if ($record.config.startup -and (Get-Service $serviceName).StartType -ne 'Automatic') {
        throw 'Application Identity startup changed in Windows.'
    }
    if ($record.config.startup -and $admin -and
        (!$record.task -or !(Get-ScheduledTask -TaskName $record.task -ErrorAction SilentlyContinue))) {
        throw 'The JLJ Windows startup check is missing.'
    }
    if ($record.mode -eq 'enforced' -and (Get-Service AppLockerFltr -ErrorAction SilentlyContinue).Status -ne 'Running') {
        throw 'Windows AppLocker filter driver is not running.'
    }
    $result.state = $record.mode
}

function Test-ProtectedLauncherLocation {
    $roots = @($env:ProgramFiles, ${env:ProgramFiles(x86)}) | Where-Object {
        $_ -and $request.launcherPath -and $request.launcherPath.StartsWith($_ + '\', [StringComparison]::OrdinalIgnoreCase)
    }
    return [bool]($request.packaged -and $roots)
}

function Assert-LauncherInstall {
    if (!(Test-ProtectedLauncherLocation)) {
        throw 'Executable enforcement requires a packaged launcher installed by an administrator under Program Files.'
    }
    $launcher = Read-Application $request.launcherPath
    $trusted = @('S-1-5-18', 'S-1-5-32-544', 'S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464')
    $modification = [int][Security.AccessControl.FileSystemRights]'WriteData, AppendData, WriteExtendedAttributes, WriteAttributes, Delete, DeleteSubdirectoriesAndFiles, ChangePermissions, TakeOwnership'
    $modification = $modification -bor 0x50000000 # GENERIC_WRITE and GENERIC_ALL
    $root = Get-Item -LiteralPath (Split-Path $launcher.path)
    $directories = [Collections.Generic.Stack[IO.DirectoryInfo]]::new()
    $directories.Push($root)
    while ($directories.Count) {
        $directory = $directories.Pop()
        Assert-ProtectedInstallItem $directory $trusted $modification
        foreach ($item in Get-ChildItem -LiteralPath $directory.FullName -Force) {
            if ($item.PSIsContainer) {
                $directories.Push($item)
            } else {
                Assert-ProtectedInstallItem $item $trusted $modification
            }
        }
    }
    for ($directory = $root.Parent; $directory -and $directory.Parent; $directory = $directory.Parent) {
        Assert-ProtectedInstallItem $directory $trusted $modification
    }
    return $launcher
}

function Assert-ProtectedInstallItem($Item, $Trusted, $Modification) {
    $path = $Item.FullName
    if ($Item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
        throw "The launcher installation contains a linked path: $path"
    }
    $acl = Get-Acl -LiteralPath $path
    $owner = $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value
    $writable = @($acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]) | Where-Object {
        $_.AccessControlType -eq 'Allow' -and ($_.FileSystemRights -band $Modification) -and
        $_.IdentityReference.Value -notin ($Trusted + 'S-1-3-0')
    })
    if ($owner -notin $Trusted -or $writable.Count) {
        throw "The launcher installation allows non-administrator writes: $path"
    }
}

# Application Security entry point
function Invoke-ApplicationSecurity {
    $ProgressPreference = 'SilentlyContinue'
    try {
        $result.machine = Get-ItemPropertyValue -LiteralPath 'HKLM:\SOFTWARE\Microsoft\Cryptography' -Name MachineGuid -ErrorAction SilentlyContinue
        $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
        $admin = ([Security.Principal.WindowsPrincipal]::new($identity)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
        if ($request.action -ne 'status' -and !$admin) {
            $result.state = 'needsElevation'
            $result.elevationSid = $identity.User.Value
            return
        }
        $result.service = [string](Get-Service $serviceName -ErrorAction SilentlyContinue).Status
        try {
            $unsupported = Get-Compatibility
            $result.compatibility = if ($unsupported) { $unsupported } else { 'Compatible' }
        } catch {
            $result.compatibility = 'Windows management scope could not be verified. ' + $_.Exception.Message
            if ($admin -and $request.action -ne 'disable') { throw }
        }
        $stored = (Get-ItemProperty -LiteralPath $key -ErrorAction SilentlyContinue).State
        if ($stored) {
            foreach ($property in ($stored | ConvertFrom-Json).PSObject.Properties) { $record[$property.Name] = $property.Value }
        }
        if ($request.action -eq 'status' -and !$admin) {
            try { Read-Status } catch {
                $result.state = 'needsElevation'
                $result.detail = $_.Exception.Message
            }
            $legacy = (Get-ItemProperty -LiteralPath $legacyKey -ErrorAction SilentlyContinue).State
            if (!$record.expected -and !$record.legacyRestored -and $legacy -and ($legacy | ConvertFrom-Json).expected) {
                $result.managed = $true
                $result.state = 'legacy'
                $result.detail = 'Disable the previous Chrome policy to restore its backup before starting Application Security.'
            }
            $result.elevationSid = $identity.User.Value
            if ($unsupported) { $result.state = 'unsupported'; $result.detail = $unsupported }
            return
        }
        $mutex = [Threading.Mutex]::new($false, 'Global\JLJLauncherApplicationSecurity')
        try { $ownsMutex = $mutex.WaitOne(0) } catch [Threading.AbandonedMutexException] { $ownsMutex = $true }
        if (!$ownsMutex) { throw 'Another Application Security operation is running.' }
        # Re-read the journal after acquiring the machine-wide lock.
        $record = @{ approved = @() }
        $stored = (Get-ItemProperty -LiteralPath $key -ErrorAction SilentlyContinue).State
        if ($stored) {
            foreach ($property in ($stored | ConvertFrom-Json).PSObject.Properties) { $record[$property.Name] = $property.Value }
        }
        if ($unsupported -and $request.action -ne 'disable') {
            $result.state = 'unsupported'
            $result.detail = $unsupported
        } else {
            Repair-InterruptedChange
            $local = Get-Policy
            $legacy = (Get-ItemProperty -LiteralPath $legacyKey -ErrorAction SilentlyContinue).State
            if ($legacy) { $legacy = $legacy | ConvertFrom-Json }
            $legacyActive = !$record.expected -and !$record.legacyRestored -and [bool]$legacy.expected
            $result.managed = [bool]($record.expected -or $legacyActive)
            switch ($request.action) {
                'detect' { $result.detected = @(Get-DetectedApplications) }
                { $_ -in @('approve', 'remove') } {
                    if ($record.mode -eq 'enforced') { throw 'Disable protection before editing approved applications.' }
                    if ($request.action -eq 'approve') {
                        $app = Read-Application $request.path
                        $rule = Get-ApplicationRule $app
                        $record.approved = @($record.approved | Where-Object path -ne $app.path) + @(
                            @{ path = $app.path; publisher = $app.publisher; signature = $app.signature
                               rule = $rule.OuterXml; type = $rule.ParentNode.Type
                               game = [bool]$request.game -and $app.path -ne $request.launcherPath }
                        )
                        Add-Event 'application approved'
                    } else {
                        $record.approved = @($record.approved | Where-Object path -ne $request.path)
                        Add-Event 'application removed'
                    }
                    $record.needsAudit = [bool]$record.expected
                    Save-Record
                }
                'audit' {
                    if ($legacyActive) { throw 'Select Disable Protection to restore the previous Chrome policy before starting Application Security audit.' }
                    if ($record.mode -eq 'enforced') { throw 'Disable enforcement before creating a new audit policy.' }
                    $baseline = $local
                    if ($record.expected) {
                        Assert-Policy ([xml]$record.expected)
                        $baseline = Get-Baseline $local ([xml]$record.expected) ([xml]$record.baseline) $record.types
                    }
                    if ((Get-Collections $baseline).Count -and (Get-Service $serviceName).Status -ne 'Running') {
                        throw 'Existing AppLocker rules are present while Application Identity is stopped. Review those rules in Windows before starting the service.'
                    }
                    $config = $request | Select-Object execution, msi, portable, games, startup
                    $nextPolicy = New-AuditPolicy $baseline $config
                    $next = $record.Clone()
                    if (!$record.expected) { $next.service = Get-ServiceConfig; $next.baseline = $baseline.OuterXml }
                    $next.expected = $nextPolicy.policy.OuterXml
                    $next.types = $nextPolicy.types
                    $next.config = $config
                    $next.mode = 'audit'
                    $next.needsAudit = $false
                    Apply-Change $local $nextPolicy.policy $next
                    Add-Event 'audit started'
                }
                'enable' {
                    if ($record.mode -ne 'audit' -or $record.needsAudit) { throw 'Start a fresh audit with the current approvals before enforcing.' }
                    Assert-Policy ([xml]$record.expected)
                    if ('Exe' -in $record.types) {
                        $installedLauncher = Assert-LauncherInstall
                        $launcherRule = ([xml]$record.expected).SelectSingleNode("//RuleCollection[@Type='Exe']/FilePathRule[@Name='JLJ Launcher installation']/Conditions/FilePathCondition")
                        if (!$launcherRule -or $launcherRule.Path -ne $installedLauncher.path) {
                            throw 'Approve the protected launcher installation and start a fresh audit before enforcing.'
                        }
                    }
                    [xml]$desired = $record.expected
                    foreach ($collection in (Get-Collections $desired)) {
                        # Enforcing scripts can constrain the existing in-memory PowerShell helper used for recovery.
                        if ($collection.Type -in $record.types -and $collection.Type -ne 'Script') {
                            $collection.EnforcementMode = 'Enabled'
                        }
                    }
                    $next = $record.Clone()
                    $next.mode = 'enforced'
                    $next.expected = $desired.OuterXml
                    Apply-Change $local $desired $next
                    Add-Event 'protection enabled'
                    Add-Event 'enforcement completed'
                }
                'disable' {
                    if ($record.expected -or $legacyActive) {
                        if ($legacyActive) {
                            if ($legacy.pending) { throw 'The previous Chrome policy has an incomplete transaction. Use the recovery procedure.' }
                            Assert-Policy ([xml]$legacy.expected)
                            [xml]$desired = $legacy.backup
                        } else {
                            $desired = Get-Baseline $local ([xml]$record.expected) ([xml]$record.baseline) $record.types
                        }
                        $next = @{ approved = $record.approved; legacyRestored = $true }
                        Apply-Change $local $desired $next -Disable
                        $legacyActive = $false
                        Add-Event 'policy restored'
                        Add-Event 'protection disabled'
                    }
                }
            }
            Read-Status
            if ($legacyActive) {
                $result.managed = $true
                $result.state = 'legacy'
                $result.detail = 'Disable the previous Chrome policy to restore its backup before starting Application Security.'
            }
        }
    } catch {
        $result.state = 'error'
        $result.detail = $_.Exception.Message
        if ($ownsMutex -and $request.action -ne 'detect') {
            $record.lastError = $result.detail
            $result.lastError = $record.lastError
            try { Save-Record } catch { $result.detail += " Windows could not save the error: $($_.Exception.Message)" }
        }
    } finally {
        if ($ownsMutex) { $mutex.ReleaseMutex() }
        if ($mutex) { $mutex.Dispose() }
    }
}

# Keep the process output reserved for the response, including on early return.
Invoke-ApplicationSecurity 3>&1 4>&1 5>&1 6>&1 | ForEach-Object {
    [Console]::Error.WriteLine([string]$_)
}
[Console]::Out.WriteLine(($result | ConvertTo-Json -Depth 10 -Compress))
