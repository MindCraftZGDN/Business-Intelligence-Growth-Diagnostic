[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [ValidateNotNullOrEmpty()]
    [string]$WorkspacePath,

    [switch]$Apply
)

$ErrorActionPreference = "Stop"
Set-StrictMode -Version Latest
Import-Module Microsoft.PowerShell.Security -ErrorAction Stop

function Get-WorkspaceObjects {
    param([Parameter(Mandatory = $true)][string]$Path)

    $rootItem = Get-Item -LiteralPath $Path -Force -ErrorAction Stop
    if (-not $rootItem.PSIsContainer) {
        throw "Путь workspace должен указывать на существующую папку."
    }

    $objects = New-Object System.Collections.Generic.List[System.IO.FileSystemInfo]
    $objects.Add($rootItem)
    $pendingDirectories = New-Object System.Collections.Generic.Stack[string]
    $pendingDirectories.Push($rootItem.FullName)

    # Enumerate one directory at a time. Never recurse through a reparse point.
    while ($pendingDirectories.Count -gt 0) {
        $currentDirectory = $pendingDirectories.Pop()
        $children = @(Get-ChildItem -LiteralPath $currentDirectory -Force -ErrorAction Stop)
        foreach ($item in $children) {
            if (($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) {
                throw "Reparse point, symlink или junction запрещён внутри workspace: $($item.FullName)"
            }
            $objects.Add($item)
            if ($item.PSIsContainer) {
                $pendingDirectories.Push($item.FullName)
            }
        }
    }

    return ,$objects.ToArray()
}

function Assert-NoHardLinks {
    param([Parameter(Mandatory = $true)][object[]]$Objects)

    if ($null -eq ("BigoAclNative.NativeMethods" -as [type])) {
        Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;

namespace BigoAclNative {
    [StructLayout(LayoutKind.Sequential)]
    public struct ByHandleFileInformation {
        public uint FileAttributes;
        public System.Runtime.InteropServices.ComTypes.FILETIME CreationTime;
        public System.Runtime.InteropServices.ComTypes.FILETIME LastAccessTime;
        public System.Runtime.InteropServices.ComTypes.FILETIME LastWriteTime;
        public uint VolumeSerialNumber;
        public uint FileSizeHigh;
        public uint FileSizeLow;
        public uint NumberOfLinks;
        public uint FileIndexHigh;
        public uint FileIndexLow;
    }

    public static class NativeMethods {
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        public static extern SafeFileHandle CreateFile(
            string fileName, uint desiredAccess, uint shareMode, IntPtr securityAttributes,
            uint creationDisposition, uint flagsAndAttributes, IntPtr templateFile);

        [DllImport("kernel32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool GetFileInformationByHandle(
            SafeFileHandle handle, out ByHandleFileInformation information);
    }
}
'@
    }

    foreach ($item in $Objects) {
        if ($item.PSIsContainer) {
            continue
        }

        $handle = [BigoAclNative.NativeMethods]::CreateFile(
            $item.FullName,
            0x80,
            7,
            [IntPtr]::Zero,
            3,
            0x02000000,
            [IntPtr]::Zero
        )
        if ($handle.IsInvalid) {
            $nativeError = [System.Runtime.InteropServices.Marshal]::GetLastWin32Error()
            $handle.Dispose()
            throw "Не удалось безопасно проверить NTFS hard links: $($item.FullName), Win32=$nativeError"
        }

        try {
            $information = New-Object BigoAclNative.ByHandleFileInformation
            if (-not [BigoAclNative.NativeMethods]::GetFileInformationByHandle($handle, [ref]$information)) {
                $nativeError = [System.Runtime.InteropServices.Marshal]::GetLastWin32Error()
                throw "Не удалось получить сведения NTFS file handle: $($item.FullName), Win32=$nativeError"
            }
            if ($information.NumberOfLinks -ne 1) {
                throw "Файл имеет $($information.NumberOfLinks) hard links; безопасное изменение ACL отклонено: $($item.FullName)"
            }
        }
        finally {
            $handle.Dispose()
        }
    }
}

function Get-AclFindings {
    param(
        [Parameter(Mandatory = $true)][object[]]$Objects,
        [Parameter(Mandatory = $true)][string]$WorkspaceFullPath,
        [Parameter(Mandatory = $true)][System.Security.Principal.SecurityIdentifier]$CurrentSid,
        [Parameter(Mandatory = $true)][string[]]$AllowedSids
    )

    $findings = New-Object System.Collections.Generic.List[string]
    foreach ($item in $Objects) {
        $acl = Get-Acl -LiteralPath $item.FullName -ErrorAction Stop
        $objectLabel = $item.FullName
        if ($item.FullName -ieq $WorkspaceFullPath -and -not $acl.AreAccessRulesProtected) {
            $findings.Add("$objectLabel : DACL корневой папки всё ещё наследуется от родителя.")
        }

        $ownerSid = $acl.GetOwner([System.Security.Principal.SecurityIdentifier]).Value
        if ($ownerSid -ne $CurrentSid.Value) {
            $findings.Add("$objectLabel : владелец ACL не является текущим пользователем ($ownerSid).")
        }

        $rules = @($acl.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier]))
        if ($rules.Count -ne $AllowedSids.Count) {
            $findings.Add("$objectLabel : ожидалось ровно $($AllowedSids.Count) ACE, обнаружено $($rules.Count).")
        }

        $seen = @{}
        foreach ($rule in $rules) {
            $sid = $rule.IdentityReference.Value
            if ($sid -notin $AllowedSids) {
                $findings.Add("$objectLabel : запрещённый субъект ACL $($sid).")
                continue
            }
            if ($seen.ContainsKey($sid)) {
                $findings.Add("$objectLabel : повторная ACE для $($sid).")
            }
            $seen[$sid] = $true

            if ($rule.AccessControlType -ne [System.Security.AccessControl.AccessControlType]::Allow) {
                $findings.Add("$objectLabel : обнаружена запрещающая ACE для $($sid).")
            }
            if ($rule.FileSystemRights -ne [System.Security.AccessControl.FileSystemRights]::FullControl) {
                $findings.Add("$objectLabel : ACE для $sid не равна FullControl.")
            }

            $expectedInheritance = [System.Security.AccessControl.InheritanceFlags]::None
            if ($item.PSIsContainer) {
                $expectedInheritance = [System.Security.AccessControl.InheritanceFlags]::ContainerInherit -bor [System.Security.AccessControl.InheritanceFlags]::ObjectInherit
            }
            if ($rule.InheritanceFlags -ne $expectedInheritance) {
                $findings.Add("$objectLabel : неверные inheritance flags для $($sid).")
            }
            if ($rule.PropagationFlags -ne [System.Security.AccessControl.PropagationFlags]::None) {
                $findings.Add("$objectLabel : обнаружены неожиданные propagation flags для $($sid).")
            }
        }

        foreach ($sid in $AllowedSids) {
            if (-not $seen.ContainsKey($sid)) {
                $findings.Add("$objectLabel : отсутствует FullControl ACE для $($sid).")
            }
        }
    }

    return ,$findings
}

function Set-RestrictedAcl {
    param(
        [Parameter(Mandatory = $true)][System.IO.FileSystemInfo]$Item,
        [Parameter(Mandatory = $true)][System.Security.Principal.SecurityIdentifier]$CurrentSid,
        [Parameter(Mandatory = $true)][string[]]$AllowedSids
    )

    $acl = Get-Acl -LiteralPath $Item.FullName -ErrorAction Stop

    # Remove inherited and explicit ACEs before adding the deliberately small allow-list.
    $acl.SetAccessRuleProtection($true, $false)
    $existingRules = @($acl.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier]))
    foreach ($existingRule in $existingRules) {
        [void]$acl.RemoveAccessRuleSpecific($existingRule)
    }

    $acl.SetOwner($CurrentSid)
    $inheritance = [System.Security.AccessControl.InheritanceFlags]::None
    if ($Item.PSIsContainer) {
        $inheritance = [System.Security.AccessControl.InheritanceFlags]::ContainerInherit -bor [System.Security.AccessControl.InheritanceFlags]::ObjectInherit
    }

    foreach ($sidText in $AllowedSids) {
        $sid = [System.Security.Principal.SecurityIdentifier]::new($sidText)
        $rule = [System.Security.AccessControl.FileSystemAccessRule]::new(
            $sid,
            [System.Security.AccessControl.FileSystemRights]::FullControl,
            $inheritance,
            [System.Security.AccessControl.PropagationFlags]::None,
            [System.Security.AccessControl.AccessControlType]::Allow
        )
        [void]$acl.AddAccessRule($rule)
    }

    Set-Acl -LiteralPath $Item.FullName -AclObject $acl -ErrorAction Stop
}

try {
    if (-not [System.IO.Path]::IsPathRooted($WorkspacePath)) {
        throw "Укажите абсолютный путь к workspace."
    }

    $workspaceFullPath = [System.IO.Path]::GetFullPath($WorkspacePath).TrimEnd('\', '/')
    $repoRoot = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot "..")).TrimEnd('\', '/')
    $repoPrefix = $repoRoot + [System.IO.Path]::DirectorySeparatorChar
    if ([string]::Equals($workspaceFullPath, $repoRoot, [System.StringComparison]::OrdinalIgnoreCase) -or
        $workspaceFullPath.StartsWith($repoPrefix, [System.StringComparison]::OrdinalIgnoreCase)) {
        throw "Отказ: нельзя изменять ACL клона публичного репозитория BI&GO."
    }

    if ($workspaceFullPath -notmatch '^[A-Za-z]:\\') {
        throw "Поддерживается только локальный путь на томе NTFS; UNC и сетевые пути не принимаются."
    }

    $driveLetter = $workspaceFullPath.Substring(0, 1)
    $volume = Get-Volume -DriveLetter $driveLetter -ErrorAction Stop | Select-Object -First 1
    if ($null -eq $volume -or $volume.FileSystem -ne "NTFS") {
        $fileSystem = if ($null -eq $volume) { "не определена" } else { $volume.FileSystem }
        throw "Workspace должен находиться на локальном томе NTFS. Обнаружена файловая система: $($fileSystem)."
    }

    if (-not (Test-Path -LiteralPath $workspaceFullPath -PathType Container)) {
        throw "Папка workspace не существует: $workspaceFullPath"
    }

    # Reject reparse-point ancestors too: the visible path must not redirect elsewhere.
    $cursor = Get-Item -LiteralPath $workspaceFullPath -Force -ErrorAction Stop
    while ($null -ne $cursor) {
        if (($cursor.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) {
            throw "Reparse point в пути workspace или его родителях запрещён: $($cursor.FullName)"
        }
        $cursor = $cursor.Parent
    }

    $objects = Get-WorkspaceObjects -Path $workspaceFullPath
    Assert-NoHardLinks -Objects $objects
    $identity = [System.Security.Principal.WindowsIdentity]::GetCurrent()
    try {
        $currentSid = $identity.User
        if ($null -eq $currentSid) {
            throw "Не удалось определить SID текущего пользователя Windows."
        }
        $allowedSids = @($currentSid.Value, "S-1-5-18", "S-1-5-32-544") | Select-Object -Unique

        if ($Apply) {
            # Keep the root first so future files inherit the restricted allow-list.
            # Existing descendants are then individually normalised.
            foreach ($item in $objects) {
                Set-RestrictedAcl -Item $item -CurrentSid $currentSid -AllowedSids $allowedSids
            }
        }

        $findings = Get-AclFindings -Objects $objects -WorkspaceFullPath $workspaceFullPath -CurrentSid $currentSid -AllowedSids $allowedSids

        if ($findings.Count -gt 0) {
            foreach ($finding in $findings) {
                [Console]::Error.WriteLine("FAIL: " + $finding)
            }
            if ($Apply) {
                [Console]::Error.WriteLine("ACL могли быть изменены частично. Закройте workspace и повторите команду -Apply после исправления причины.")
            }
            else {
                [Console]::Error.WriteLine("Аудит не пройден. Для применения ограниченного ACL запустите скрипт с параметром -Apply.")
            }
            exit 1
        }

        $mode = if ($Apply) { "применены и проверены" } else { "проверены" }
        Write-Host "NTFS ACL $($mode)."
        Write-Host "Объектов: $($objects.Count)."
        Write-Host "Разрешены только текущий пользователь, SYSTEM и локальная группа Administrators."
        Write-Host "Это не шифрование и не защита от локальных администраторов, SYSTEM или компрометации текущей учётной записи."
        exit 0
    }
    finally {
        if ($null -ne $identity) {
            $identity.Dispose()
        }
    }
}
catch {
    [Console]::Error.WriteLine("Ошибка проверки NTFS ACL: " + $_.Exception.Message)
    exit 1
}
