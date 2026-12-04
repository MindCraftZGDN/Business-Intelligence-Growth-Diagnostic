$ErrorActionPreference = "Stop"

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$tempRoot = if ($env:RUNNER_TEMP) { $env:RUNNER_TEMP } else { [System.IO.Path]::GetTempPath() }
$parent = Join-Path $tempRoot ("bigo-private-workspace-windows-" + [guid]::NewGuid().ToString("N"))
$workspace = Join-Path $parent "pilot"
$aclTool = Join-Path $repoRoot "tools/harden-private-pilot-workspace.ps1"
$parentAclBefore = $null
$originalPSModulePath = $env:PSModulePath
$windowsPowerShellModules = Join-Path $env:SystemRoot "System32/WindowsPowerShell/v1.0/Modules"
if (-not (Test-Path -LiteralPath (Join-Path $windowsPowerShellModules "Microsoft.PowerShell.Security"))) {
    throw "Не найден системный Microsoft.PowerShell.Security для Windows PowerShell 5.1."
}
$env:PSModulePath = @($windowsPowerShellModules, $originalPSModulePath) -join [System.IO.Path]::PathSeparator
New-Item -ItemType Directory -Path $parent -Force | Out-Null
$parentAclBefore = (Get-Acl -LiteralPath $parent).Sddl

try {
    & node (Join-Path $repoRoot "tools/init-private-pilot-workspace.js") $workspace
    if ($LASTEXITCODE -ne 0) {
        throw "Генератор приватного workspace завершился с кодом $LASTEXITCODE."
    }

    $readmePath = Join-Path $workspace "README.md"
    $readme = [System.IO.File]::ReadAllText($readmePath)
    $fence = [string]([char]96) * 3
    $fenceLines = @(
        $readme -split "\r?\n" |
            Where-Object { $_.StartsWith($fence, [System.StringComparison]::Ordinal) }
    )
    if ($fenceLines.Count -ne 14) {
        throw "Ожидалось 14 строк Markdown fences, получено $($fenceLines.Count)."
    }

    $powershellPattern = "(?ms)^" + [regex]::Escape($fence) + "powershell\r?\n(.*?)^" +
        [regex]::Escape($fence) + "\s*$"
    $powershellBlocks = [regex]::Matches($readme, $powershellPattern)
    if ($powershellBlocks.Count -ne 4) {
        throw "Ожидалось четыре PowerShell-блока, получено $($powershellBlocks.Count)."
    }

    foreach ($block in $powershellBlocks) {
        $tokens = $null
        $parseErrors = $null
        [void][System.Management.Automation.Language.Parser]::ParseInput(
            $block.Groups[1].Value,
            [ref]$tokens,
            [ref]$parseErrors
        )
        if (@($parseErrors).Count -gt 0) {
            $messages = ($parseErrors | ForEach-Object { $_.Message }) -join "; "
            throw "Ошибка синтаксиса в сгенерированной PowerShell-инструкции: $messages"
        }
    }

    foreach ($required in @(
        "TRUSTED_MANIFEST_SHA256",
        "TRUSTED_CUSTODY_SHA256",
        "diagnostic",
        "prioritization",
        "pilot-evidence-manifest.js",
        "run-frozen-assessment-comparison.js",
        "harden-private-pilot-workspace.ps1",
        "NTFS DACL",
        "SYSTEM"
    )) {
        if (-not $readme.Contains($required)) {
            throw "В README отсутствует обязательный элемент: $required"
        }
    }


    $aclTokens = $null
    $aclParseErrors = $null
    [void][System.Management.Automation.Language.Parser]::ParseFile($aclTool, [ref]$aclTokens, [ref]$aclParseErrors)
    if (@($aclParseErrors).Count -gt 0) {
        $messages = ($aclParseErrors | ForEach-Object { $_.Message }) -join "; "
        throw "Ошибка синтаксиса в NTFS ACL tool: $messages"
    }

    # The generator must harden the workspace automatically and leave the parent ACL untouched.
    $auditResult = & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $aclTool -WorkspacePath $workspace
    if ($LASTEXITCODE -ne 0) {
        throw "Автоматически применённый NTFS ACL не прошёл read-only аудит."
    }

    # The audit must detect a broad Everyone ACE without changing permissions itself.
    $workspaceAcl = Get-Acl -LiteralPath $workspace
    $everyoneSid = [System.Security.Principal.SecurityIdentifier]::new("S-1-1-0")
    $broadRule = [System.Security.AccessControl.FileSystemAccessRule]::new(
        $everyoneSid,
        [System.Security.AccessControl.FileSystemRights]::ReadAndExecute,
        [System.Security.AccessControl.InheritanceFlags]::ContainerInherit -bor [System.Security.AccessControl.InheritanceFlags]::ObjectInherit,
        [System.Security.AccessControl.PropagationFlags]::None,
        [System.Security.AccessControl.AccessControlType]::Allow
    )
    [void]$workspaceAcl.AddAccessRule($broadRule)
    Set-Acl -LiteralPath $workspace -AclObject $workspaceAcl
    $tamperedSddlBeforeAudit = (Get-Acl -LiteralPath $workspace).Sddl
    & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $aclTool -WorkspacePath $workspace
    if ($LASTEXITCODE -eq 0) {
        throw "NTFS ACL audit пропустил тестовую Everyone ACE."
    }
    $tamperedSddlAfterAudit = (Get-Acl -LiteralPath $workspace).Sddl
    if ($tamperedSddlAfterAudit -ne $tamperedSddlBeforeAudit) {
        throw "Read-only аудит неожиданно изменил NTFS ACL."
    }

    # Re-apply the allow-list and verify that it removes the injected broad ACE.
    & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $aclTool -WorkspacePath $workspace -Apply
    if ($LASTEXITCODE -ne 0) {
        throw "Не удалось повторно применить NTFS ACL."
    }
    & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $aclTool -WorkspacePath $workspace
    if ($LASTEXITCODE -ne 0) {
        throw "Повторный аудит NTFS ACL не пройден."
    }

    # A hard link to a file outside the workspace must be detected before any ACL change.
    $outsideHardLinkTarget = Join-Path $parent "outside-hardlink-target.txt"
    [System.IO.File]::WriteAllText($outsideHardLinkTarget, "external target")
    $externalAclBefore = (Get-Acl -LiteralPath $outsideHardLinkTarget).Sddl
    $hardLinkPath = Join-Path $workspace "pack/hardlink-probe.txt"
    & cmd.exe /c "mklink /H `"$hardLinkPath`" `"$outsideHardLinkTarget`""
    if ($LASTEXITCODE -ne 0) {
        throw "Не удалось создать тестовый NTFS hard link."
    }
    & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $aclTool -WorkspacePath $workspace -Apply
    $hardLinkExitCode = $LASTEXITCODE
    Remove-Item -LiteralPath $hardLinkPath -Force
    if ($hardLinkExitCode -eq 0) {
        throw "NTFS ACL tool не обнаружил hard link на файл вне workspace."
    }
    $externalAclAfter = (Get-Acl -LiteralPath $outsideHardLinkTarget).Sddl
    if ($externalAclAfter -ne $externalAclBefore) {
        throw "ACL внешнего hard-link target изменился после отказа."
    }
    & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $aclTool -WorkspacePath $workspace
    if ($LASTEXITCODE -ne 0) {
        throw "ACL workspace изменился после отказа обрабатывать hard link."
    }
    # The helper must refuse to change permissions under the public repository.
    & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $aclTool -WorkspacePath $repoRoot -Apply
    if ($LASTEXITCODE -eq 0) {
        throw "NTFS ACL tool согласился изменить ACL публичного репозитория."
    }

    # A junction inside the workspace must be detected before ACL mutation starts.
    $junctionPath = Join-Path $workspace "pack/acl-reparse-probe"
    New-Item -ItemType Junction -Path $junctionPath -Target $parent | Out-Null
    & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $aclTool -WorkspacePath $workspace -Apply
    $junctionExitCode = $LASTEXITCODE
    Remove-Item -LiteralPath $junctionPath -Force
    if ($junctionExitCode -eq 0) {
        throw "NTFS ACL tool не обнаружил junction внутри workspace."
    }
    & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $aclTool -WorkspacePath $workspace
    if ($LASTEXITCODE -ne 0) {
        throw "ACL изменились после отказа обрабатывать junction."
    }

    $parentAclAfter = (Get-Acl -LiteralPath $parent).Sddl
    if ($parentAclAfter -ne $parentAclBefore) {
        throw "NTFS ACL tool неожиданно изменил ACL родительского каталога."
    }
    foreach ($relative in @(
        "admin",
        "pack",
        "submissions/assessor-a",
        "submissions/assessor-b",
        "reports",
        ".gitignore"
    )) {
        if (-not (Test-Path -LiteralPath (Join-Path $workspace $relative))) {
            throw "Генератор не создал ожидаемый путь: $relative"
        }
    }

    $evidencePath = Join-Path $workspace "pack/E01.csv"
    $utf8NoBom = [System.Text.UTF8Encoding]::new($false)
    $fixture = "metric,value" + [Environment]::NewLine + "response_time,42" + [Environment]::NewLine
    [System.IO.File]::WriteAllText($evidencePath, $fixture, $utf8NoBom)

    $originalBigoRepo = $env:BIGO_REPO
    try {
        $env:BIGO_REPO = $repoRoot
        Push-Location $workspace
        try {
            & node "$env:BIGO_REPO\tools\pilot-evidence-manifest.js" create pack\evidence-manifest.json pack\evidence-register.csv pack\E01.csv
            if ($LASTEXITCODE -ne 0) {
                throw "PowerShell-команда создания evidence manifest завершилась с кодом $LASTEXITCODE."
            }

            $trustedHash = (Get-FileHash -LiteralPath "pack\evidence-manifest.json" -Algorithm SHA256).Hash.ToLowerInvariant()
            & node "$env:BIGO_REPO\tools\pilot-evidence-manifest.js" verify pack\evidence-manifest.json $trustedHash
            if ($LASTEXITCODE -ne 0) {
                throw "PowerShell-команда проверки evidence manifest завершилась с кодом $LASTEXITCODE."
            }
        }
        finally {
            Pop-Location
        }
    }
    finally {
        if ($null -eq $originalBigoRepo) {
            Remove-Item Env:BIGO_REPO -ErrorAction SilentlyContinue
        }
        else {
            $env:BIGO_REPO = $originalBigoRepo
        }
    }

    Write-Host "Windows private workspace checks passed."
}
finally {
    if ($null -eq $originalPSModulePath) {
        Remove-Item Env:PSModulePath -ErrorAction SilentlyContinue
    }
    else {
        $env:PSModulePath = $originalPSModulePath
    }
    if (Test-Path -LiteralPath $parent) {
        Remove-Item -LiteralPath $parent -Recurse -Force
    }
}
