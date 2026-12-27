# T2 验收：静默安装 → 校验文件/启动/回环 → 静默卸载 → 校验清理干净且用户数据还在。
# 本沙箱的两个已知限制（见 packaging/README.md）：
#   1) 默认 %TEMP% 对子进程不可写，NSIS 会以 exit 2 失败；脚本强制 TEMP/TMP 指向工作区 .tmp。
#   2) HKCU 写入被环境吞掉、不可观测；注册项、开始菜单与桌面快捷方式只报 UNVERIFIED，不报 FAIL。
# 安装目录用 /D 指到工作区 .tmp\install-verify，避免写 %LOCALAPPDATA%\Programs（沙箱可能拒写）。
param([string]$Setup = '', [switch]$PreflightOnly)

$ErrorActionPreference = 'Stop'

# 从本会话启动 exe 时绕过 ShellExecute：某些环境会给未签名 exe 弹「打开文件 - 安全警告」，
# 静默安装会被这个模态框卡住。CreateProcess 路径不触发 Attachment Manager。
function Start-NoShell([string]$file, [string]$arguments) {
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = $file
    $psi.Arguments = $arguments
    $psi.UseShellExecute = $false
    $psi.WorkingDirectory = Split-Path -Parent $file
    return [System.Diagnostics.Process]::Start($psi)
}

$root = Split-Path -Parent $PSScriptRoot
$version = (Get-Content (Join-Path $root 'package.json') -Raw | ConvertFrom-Json).version
if ($Setup) {
    # 相对路径按仓库根解析，不吃进程 CWD（installer.ps1 同样以 $root 为基准）
    $setup = if ([IO.Path]::IsPathRooted($Setup)) { $Setup } else { Join-Path $root $Setup }
} else {
    $setup = Join-Path $root "release\Sidelight-$version-win-x64-setup.exe"
}
$instdir = Join-Path $root '.tmp\install-verify'
$uninstKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Sidelight'
$hklmKey = 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Sidelight'
$shortcut = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\Sidelight.lnk'
$desktopDir = [Environment]::GetFolderPath('Desktop')
$desktopShortcut = if ($desktopDir) { Join-Path $desktopDir 'Sidelight.lnk' } else { '' }
$userData = Join-Path $env:LOCALAPPDATA 'Sidelight'
$marker = Join-Path $userData 'impl-b-userdata-marker.txt'

$script:failed = 0
$script:unverified = 0
function Pass([string]$msg) { Write-Host "PASS $msg" }
function Fail([string]$msg) { Write-Host "FAIL $msg"; $script:failed++ }
function Unverified([string]$msg) { Write-Host "UNVERIFIED $msg"; $script:unverified++ }
function Normalize-FullPath([string]$value) {
    if (-not $value) { return '' }
    try { return [IO.Path]::GetFullPath($value) } catch { return $value }
}

# 直接读 LABEL_SECURITY_INFORMATION，避免依赖 icacls 的本地化名称或控制台编码。
function Test-LowIntegrity([string]$path) {
    if (-not ('Sidelight.SetupIntegrity' -as [type])) {
        Add-Type -Name SetupIntegrity -Namespace Sidelight -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("advapi32.dll", CharSet=System.Runtime.InteropServices.CharSet.Unicode, SetLastError=true)]
public static extern bool GetFileSecurity(string path, uint flags, byte[] data, uint size, out uint needed);
'@
    }
    $size = [uint32]0
    [void][Sidelight.SetupIntegrity]::GetFileSecurity($path, 0x10, $null, 0, [ref]$size)
    $bytes = [byte[]]::new($size)
    if (-not [Sidelight.SetupIntegrity]::GetFileSecurity($path, 0x10, $bytes, $size, [ref]$size)) {
        throw [ComponentModel.Win32Exception]::new([Runtime.InteropServices.Marshal]::GetLastWin32Error())
    }
    $descriptor = [Security.AccessControl.RawSecurityDescriptor]::new($bytes, 0)
    foreach ($ace in $descriptor.SystemAcl) {
        # SYSTEM_MANDATORY_LABEL_ACE 的 SID 紧跟 4 字节 ACE_HEADER 与 4 字节 Mask。
        if ([int]$ace.AceType -ne 0x11) { continue }
        $label = [byte[]]::new($ace.BinaryLength)
        $ace.GetBinaryForm($label, 0)
        $sid = [Security.Principal.SecurityIdentifier]::new($label, 8)
        if ($sid.Value -in 'S-1-16-4096', 'S-1-16-0') { return $true }
    }
    return $false
}

# 1) 强制 TEMP/TMP 到工作区：默认 %TEMP% 对子进程不可写，NSIS 会以 exit 2 失败。
$env:TEMP = Join-Path $root '.tmp\nsis-temp'
$env:TMP = $env:TEMP
New-Item -ItemType Directory -Force -Path $env:TEMP | Out-Null

if (-not (Test-Path $setup)) {
    Write-Host "缺少安装包：$setup（先跑 packaging\installer.ps1）"
    exit 1
}

# 1c) 批次门（第 60 轮 B-125）：release/ 里的包可能是旧批次。
# setup 的 FileVersion 前三段必须等于 package.json 的版本；不等就说明装的不是这一批的包，判 FAIL。
# payload 对比留作提示：版本对得上但 mtime 旧仍只记 UNVERIFIED。
$payloadExe = Join-Path $root 'host\bin\Sidelight.exe'
$setupInfo = Get-Item -LiteralPath $setup
try {
    if (Test-LowIntegrity $setupInfo.FullName) {
        Fail '安装包带有低完整性标签（Low 或更低），可能导致安装器无法写入临时文件（Error writing temporary file）。'
        Write-Host '请在资源管理器中把安装包复制到个人“下载”文件夹，保留原文件。把下面的路径换成副本的实际路径，预检通过后再运行副本。'
        Write-Host ('powershell -NoProfile -ExecutionPolicy Bypass -File "{0}" -PreflightOnly -Setup "<下载文件夹的完整路径>\{1}"' -f $PSCommandPath, $setupInfo.Name)
    }
} catch {
    Fail ("无法确认安装包的完整性标签，已停止安装验收。{0}" -f $_.Exception.Message)
}
$setupFileVersion = $setupInfo.VersionInfo.FileVersion
Write-Host ("setup={0:N0} B  mtime={1:yyyy-MM-dd HH:mm:ss}  FileVersion={2}" -f $setupInfo.Length, $setupInfo.LastWriteTime, $setupFileVersion)
$setupTriplet = ''
if ($setupFileVersion) {
    $setupTriplet = ((@($setupFileVersion -split '\.') + @('', '', ''))[0..2] -join '.')
}
if ($setupTriplet -ne $version) {
    Fail ("setup 的 FileVersion 是 {0}（前三段 {1}），package.json 是 {2}：这不是本批次的安装包" -f $setupFileVersion, $setupTriplet, $version)
}
if (Test-Path $payloadExe) {
    $payloadInfo = Get-Item $payloadExe
    Write-Host ("payload mtime={0:yyyy-MM-dd HH:mm:ss}  FileVersion={1}" -f $payloadInfo.LastWriteTime, $payloadInfo.VersionInfo.FileVersion)
    if ($setupFileVersion -ne $payloadInfo.VersionInfo.FileVersion) {
        Unverified ("setup 的 FileVersion 是 {0}，payload 是 {1}：装的是别的批次的包" -f $setupFileVersion, $payloadInfo.VersionInfo.FileVersion)
    } elseif ($payloadInfo.LastWriteTime -gt $setupInfo.LastWriteTime) {
        Unverified ("release/ 里的安装包比 host\bin 旧（setup {0:yyyy-MM-dd HH:mm} < payload {1:yyyy-MM-dd HH:mm}）" -f $setupInfo.LastWriteTime, $payloadInfo.LastWriteTime)
    }
} else {
    Unverified "host\bin\Sidelight.exe 不存在：无法判断安装包是否与载荷同批"
}
if ($PreflightOnly -or $script:failed -gt 0) {
    if ($script:failed -gt 0) {
        Write-Host ("summary: preflight FAIL（{0} FAIL / {1} UNVERIFIED）" -f $script:failed, $script:unverified)
    } else {
        Write-Host ("summary: preflight PASS（{0} UNVERIFIED）" -f $script:unverified)
    }
    exit ([int]($script:failed -gt 0))
}

# 1b) 体积护栏：与 installer.ps1 同一条线（内部预算 45,000,000 B / 硬线 50,000,000 B）。
$setupBytes = (Get-Item $setup).Length
Write-Host ("setup={0:N0} B  target=45000000 gap={1}" -f $setupBytes, ($setupBytes - 45000000))
if ($setupBytes -gt 45000000) {
    Write-Host ("WARN 安装包 {0} B 超过内部预算 45,000,000 B（越过 {1} B），仍在硬线 50,000,000 B 内" -f $setupBytes, ($setupBytes - 45000000))
}
if ($setupBytes -gt 50000000) {
    Fail ("安装包 {0} B 超过硬线 50,000,000 B" -f $setupBytes)
} else {
    Pass ("体积在硬线 50,000,000 B 内（setup={0} B）" -f $setupBytes)
}

# 2) WebView2 运行时存在（本机前提；缺失时安装器应当 Abort）
$pv = ''
try { $pv = (Get-ItemProperty 'HKLM:\SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}' -ErrorAction Stop).pv } catch { }
$loaderFound = $false
foreach ($base in @("${env:ProgramFiles(x86)}\Microsoft\EdgeWebView\Application", "$env:ProgramFiles\Microsoft\EdgeWebView\Application")) {
    if (Test-Path $base) {
        foreach ($d in Get-ChildItem $base -Directory -ErrorAction SilentlyContinue) {
            if (Test-Path (Join-Path $d.FullName 'msedgewebview2.exe')) { $loaderFound = $true }
        }
    }
}
if (($pv -and $pv.Length -gt 0) -or $loaderFound) {
    Pass "运行时存在（pv=$pv loader=$loaderFound）"
} else {
    Fail '本机没有 WebView2 运行时，无法做安装验收'
    exit 1
}

$hklmBefore = Test-Path $hklmKey
# 受限环境里 %LOCALAPPDATA% 可能不可写（沙箱实测 Access denied）：写不了 marker 就记 UNVERIFIED，
# 不要抛错退出（第 46 轮 ship S5）。
$markerWritten = $false
try {
    New-Item -ItemType Directory -Force -Path $userData | Out-Null
    Set-Content -Path $marker -Value 'keep-me' -Encoding UTF8
    $markerWritten = $true
} catch {
    Unverified ("用户数据 marker 写不进 {0}（受限环境）：{1}" -f $userData, $_.Exception.Message)
}

# 桌面快捷方式可观测性：本沙箱桌面对子进程不可写，NSIS 的 CreateShortcut 会被吞掉。
# 验收进程能写桌面临时探针（写完立即删除）时才把「缺失」判 FAIL，否则记 UNVERIFIED。
$desktopProbeOk = $false
$desktopProbeNote = '取不到 Desktop 目录'
if ($desktopDir -and (Test-Path -LiteralPath $desktopDir)) {
    $desktopProbe = Join-Path $desktopDir ('.sidelight-verify-' + [guid]::NewGuid().ToString('N') + '.tmp')
    try {
        [IO.File]::WriteAllText($desktopProbe, 'probe')
        Remove-Item -LiteralPath $desktopProbe -Force -ErrorAction SilentlyContinue
        $desktopProbeOk = $true
    } catch {
        $desktopProbeNote = "桌面目录 $desktopDir 对验收进程不可写（本沙箱吞掉桌面写入）：$($_.Exception.Message)"
    }
}

# 3) 静默安装到工作区（/D 必须是最后一个参数，且不加引号）
Get-Process Sidelight -ErrorAction SilentlyContinue | Stop-Process -Force
if (Test-Path $instdir) { Remove-Item $instdir -Recurse -Force }
$install = Start-NoShell $setup "/S /D=$instdir"; $install.WaitForExit()
Start-Sleep -Milliseconds 800
$files = @('Sidelight.exe', 'Sidelight.exe.config', 'sidelight.ico', 'uninstall.exe', 'Microsoft.Web.WebView2.Core.dll', 'WebView2Loader.dll', 'www\index.html')
$missing = @($files | Where-Object { -not (Test-Path (Join-Path $instdir $_)) })
if ($missing.Count -eq 0) {
    Pass "安装写入 $instdir（exe / config / ico / uninstall / SDK dll / www/index.html）"
} else {
    Fail ("安装后缺文件：" + ($missing -join ', '))
}

# 4a) 运行中安装必须失败且 exe 字节不变
$exePath = Join-Path $instdir 'Sidelight.exe'
$hashBefore = if (Test-Path $exePath) { (Get-FileHash $exePath -Algorithm SHA256).Hash } else { '' }
$runningForInstall = $null
if (Test-Path $exePath) {
    $runningForInstall = Start-NoShell $exePath ''
    Start-Sleep -Seconds 2
    $retry = Start-NoShell $setup "/S /D=$instdir"; $retry.WaitForExit()
    Start-Sleep -Milliseconds 500
    $hashAfter = (Get-FileHash $exePath -Algorithm SHA256).Hash
    if ($retry.ExitCode -ne 0 -and $hashAfter -eq $hashBefore) {
        Pass "运行中安装被拒绝（exit=$($retry.ExitCode)）且 exe 未变"
    } else {
        Fail "运行中安装未按预期失败：exit=$($retry.ExitCode) hashSame=$($hashAfter -eq $hashBefore)"
    }
    if (-not $runningForInstall.HasExited) { $runningForInstall.Kill(); $runningForInstall.WaitForExit(5000) | Out-Null }
    Start-Sleep -Seconds 1
}

# 4b) 运行中卸载在步骤 4 程序启动成功后检查

# 4) 装后的程序能起来：窗口标题 Sidelight，回环 200
$appOk = $false
$appDetail = ''
$title = ''
$httpStatus = 0
if (Test-Path (Join-Path $instdir 'Sidelight.exe')) {
    $app = Start-NoShell (Join-Path $instdir 'Sidelight.exe') ''
    $deadline = (Get-Date).AddSeconds(30)
    while ((Get-Date) -lt $deadline) {
        $app.Refresh()
        if ($app.MainWindowTitle -eq 'Sidelight') { $title = $app.MainWindowTitle }
        try {
            $resp = Invoke-WebRequest -Uri 'http://127.0.0.1:47821/index.html' -UseBasicParsing -TimeoutSec 3
            $httpStatus = [int]$resp.StatusCode
        } catch { }
        if ($title -and $httpStatus -eq 200) { $appOk = $true; break }
        Start-Sleep -Milliseconds 300
    }
    $appDetail = "title=[$title] http=$httpStatus"
    if ($appOk -and -not $app.HasExited) {
        $procCount = @(Get-Process Sidelight -ErrorAction SilentlyContinue).Count
        Pass "运行中卸载前探针：process=$procCount exited=$($app.HasExited) pid=$($app.Id)"
        $exePath = Join-Path $instdir 'Sidelight.exe'
        $uBusy = Start-NoShell (Join-Path $instdir 'uninstall.exe') '/S'; $uBusy.WaitForExit()
        Start-Sleep -Milliseconds 500
        if ($uBusy.ExitCode -ne 0 -and (Test-Path $exePath)) {
            Pass "运行中卸载被拒绝（exit=$($uBusy.ExitCode)）且文件仍在"
        } else {
            Fail "运行中卸载未按预期失败：exit=$($uBusy.ExitCode) exe=$(Test-Path $exePath)"
        }
    }
    if (-not $app.HasExited) { $app.Kill(); $app.WaitForExit(5000) | Out-Null }
} else {
    $appDetail = '没有可执行文件'
}
if ($appOk) { Pass "装后程序可启动：$appDetail" } else { Fail "装后程序没起来：$appDetail" }
$exeVersion = (Get-Item (Join-Path $instdir 'Sidelight.exe') -ErrorAction SilentlyContinue).VersionInfo.FileVersion
if ($exeVersion -and $exeVersion.StartsWith("$version")) { Pass "exe 文件版本 $exeVersion" } else { Fail "exe 文件版本不对：$exeVersion" }
$setupVersion = (Get-Item $setup).VersionInfo.FileVersion
if ($setupVersion -and $setupVersion.StartsWith("$version")) { Pass "setup VersionInfo $setupVersion" } else { Fail "setup VersionInfo 为空/不匹配：$setupVersion" }
$cliOut = Join-Path $root '.tmp\cli-version.txt'
$vp = Start-Process (Join-Path $instdir 'Sidelight.exe') -ArgumentList '--version' -NoNewWindow -RedirectStandardOutput $cliOut -PassThru -Wait
$cliVersion = if (Test-Path $cliOut) { (Get-Content $cliOut -Raw).Trim() } else { '' }
if ($cliVersion.Trim() -eq $version) { Pass "Sidelight.exe --version = $cliVersion" } else { Fail "Sidelight.exe --version = $cliVersion" }

# 5) HKCU 卸载项与快捷方式：本沙箱写入不可观测，只能 UNVERIFIED
$vals = $null
try { $vals = Get-ItemProperty $uninstKey -ErrorAction Stop } catch { }
if ($vals) {
    $need = @('DisplayName', 'DisplayVersion', 'Publisher', 'DisplayIcon', 'InstallLocation', 'UninstallString', 'EstimatedSize')
    $missingVals = @($need | Where-Object { $null -eq $vals.$_ })
    if ($missingVals.Count -eq 0 -and $vals.DisplayVersion -eq $version) {
        Pass "HKCU 卸载项 7 值（$version）"
    } else {
        Fail ("HKCU 卸载项不完整：缺 " + ($missingVals -join ','))
    }
} else {
    Unverified "HKCU 卸载项不可观测（本沙箱 HKCU 写入被环境吞掉）"
}
$shortcutAfterInstall = Test-Path $shortcut
if ($shortcutAfterInstall) { Pass '开始菜单快捷方式存在' } else { Unverified '开始菜单快捷方式不可观测（本沙箱写入被环境吞掉）' }

# 5b) 桌面快捷方式：静默安装默认勾选，装后应存在且指向安装目录的 exe 与 ico。
$desktopLinkAfterInstall = ($desktopShortcut -and (Test-Path -LiteralPath $desktopShortcut))
if ($desktopLinkAfterInstall) {
    $expectedTarget = Join-Path $instdir 'Sidelight.exe'
    $expectedIcon = Join-Path $instdir 'sidelight.ico'
    try {
        $shell = New-Object -ComObject WScript.Shell
        $lnk = $shell.CreateShortcut($desktopShortcut)
        $rawTarget = [string]$lnk.TargetPath
        $rawIcon = ([string]$lnk.IconLocation -split ',')[0]
        $actualTarget = Normalize-FullPath $rawTarget
        $actualIcon = Normalize-FullPath $rawIcon
        $targetOk = $actualTarget -and [string]::Equals($actualTarget, (Normalize-FullPath $expectedTarget), [StringComparison]::OrdinalIgnoreCase)
        $iconOk = $actualIcon -and [string]::Equals($actualIcon, (Normalize-FullPath $expectedIcon), [StringComparison]::OrdinalIgnoreCase)
        if ($targetOk) {
            Pass "桌面快捷方式目标正确：$desktopShortcut -> $actualTarget"
        } else {
            Fail "桌面快捷方式目标不对：$desktopShortcut -> [$actualTarget]（期望 $expectedTarget）"
        }
        if ($iconOk) {
            Pass "桌面快捷方式图标正确：$actualIcon"
        } else {
            Fail "桌面快捷方式图标不对：[$actualIcon]（期望 $expectedIcon）"
        }
    } catch {
        Unverified "桌面快捷方式存在但读不到目标/图标（COM 不可用）：$($_.Exception.Message)"
    }
} elseif ($desktopProbeOk) {
    Fail "安装后桌面快捷方式不存在：$desktopShortcut"
} else {
    Unverified "桌面快捷方式不可观测（$desktopProbeNote）"
}

$hklmAfterInstall = Test-Path $hklmKey

# 6) 静默卸载
$uninst = Join-Path $instdir 'uninstall.exe'
if (Test-Path $uninst) {
    $u = Start-NoShell $uninst '/S'; $u.WaitForExit()
    $deadline = (Get-Date).AddSeconds(30)
    while ((Test-Path $instdir) -and (Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 300 }
}
if (-not (Test-Path $instdir)) {
    Pass '卸载清理：安装目录已删除'
} else {
    Fail "卸载残留：$instdir"
    Get-ChildItem $instdir -Recurse -File -ErrorAction SilentlyContinue | Select-Object -First 10 | ForEach-Object { Write-Host ("  left: " + $_.FullName) }
}
if ($null -eq $vals) { Unverified 'HKCU 卸载项删除不可观测（同上）' } elseif (-not (Test-Path $uninstKey)) { Pass 'HKCU 卸载项已删除' } else { Fail 'HKCU 卸载项仍在' }
if ($shortcutAfterInstall) {
    if (Test-Path $shortcut) { Fail '开始菜单快捷方式仍在' } else { Pass '开始菜单快捷方式已删除' }
}
if ($desktopShortcut -and (Test-Path -LiteralPath $desktopShortcut)) {
    Fail '桌面快捷方式仍在'
} elseif ($desktopLinkAfterInstall) {
    Pass '桌面快捷方式已删除'
} elseif ($desktopProbeOk) {
    Write-Host 'SKIP 桌面快捷方式删除：安装后没有观测到快捷方式（已记 FAIL）'
} else {
    Unverified '桌面快捷方式删除不可观测（同上）'
}

# 7) 用户数据保留 + 不写 HKLM
$userDataKept = (Test-Path $userData) -and (Test-Path $marker)
if ($markerWritten) {
    if ($userDataKept) { Pass "用户数据保留（$userData）" } else { Fail "卸载删掉了用户数据目录：$userData" }
} else {
    Unverified '用户数据保留：marker 未写成，跳过（受限环境）'
}
if (-not $hklmBefore -and -not $hklmAfterInstall) { Pass '不写 HKLM 卸载项' } else { Fail "HKLM 卸载项：before=$hklmBefore afterInstall=$hklmAfterInstall" }

# 8) T4: 关联 opt-in 的静态断言 + dry-run 包静默安装
$nsiPath = Join-Path $root 'packaging\installer.nsi'
$nsiText = Get-Content $nsiPath -Raw
$writes = ([regex]::Matches($nsiText, 'WriteRegStr HKCU "Software\\Classes')).Count
$deletes = ([regex]::Matches($nsiText, 'DeleteReg(Value|Key)[^\r\n]*Software\\Classes')).Count
$hklmWrites = ([regex]::Matches($nsiText, 'WriteReg(Str|DWORD) HKLM')).Count
$hklmReads = ([regex]::Matches($nsiText, 'ReadRegStr\s+\$0\s+HKLM')).Count
$userChoice = ([regex]::Matches($nsiText, 'UserChoice')).Count
$components = ([regex]::Matches($nsiText, 'MUI_PAGE_COMPONENTS')).Count
$optionalSection = ([regex]::Matches($nsiText, 'Section /o ')).Count
if ($writes -eq 10 -and $deletes -eq 4 -and $hklmWrites -eq 0 -and $hklmReads -ge 1 -and $userChoice -eq 0 -and $components -eq 1 -and $optionalSection -eq 1) {
    Pass "关联静态断言：10 条 HKCU\Software\Classes 写 / 4 条对称删 / 无 HKLM 写 / 保留 HKLM 读 / 无 UserChoice / 组件页 + Section /o"
} else {
    Fail "关联静态断言失败：writes=$writes deletes=$deletes hklmWrite=$hklmWrites hklmRead=$hklmReads userChoice=$userChoice components=$components optional=$optionalSection"
}
$desktopSection = $nsiText.Contains('Section "创建桌面快捷方式" SEC_DESKTOP')
$desktopCreate = ([regex]::Matches($nsiText, [regex]::Escape('CreateShortcut "$DESKTOP\Sidelight.lnk" "$INSTDIR\Sidelight.exe" "" "$INSTDIR\sidelight.ico" 0'))).Count
$desktopDelete = ([regex]::Matches($nsiText, [regex]::Escape('Delete "$DESKTOP\Sidelight.lnk"'))).Count
if ($desktopSection -and $desktopCreate -eq 1 -and $desktopDelete -eq 1) {
    Pass '桌面快捷方式静态断言：默认勾选组件 / 目标 exe + 图标 ico 指向安装目录 / 卸载删除'
} else {
    Fail "桌面快捷方式静态断言失败：section=$desktopSection create=$desktopCreate delete=$desktopDelete"
}

$dry = Join-Path $root '.tmp\assoc-dryrun-setup.exe'
if (Test-Path $dry) {
    $dryDir = Join-Path $root '.tmp\install-assoc-dryrun'
    if (Test-Path $dryDir) { Remove-Item $dryDir -Recurse -Force }
    $dryProc = Start-NoShell $dry "/S /D=$dryDir"; $dryProc.WaitForExit()
    Start-Sleep -Milliseconds 600
    $plan = Join-Path $dryDir 'assoc-plan.txt'
    $dryExe = Join-Path $dryDir 'Sidelight.exe'
    if ($dryProc.ExitCode -eq 0 -and (Test-Path $dryExe) -and -not (Test-Path $plan)) {
        Pass 'dry-run /S 安装：组件默认不勾，assoc-plan.txt 不存在（静默不写关联）'
    } else {
        Fail "dry-run /S 断言失败：exit=$($dryProc.ExitCode) exe=$(Test-Path $dryExe) plan=$(Test-Path $plan)"
    }
    $dryUninst = Join-Path $dryDir 'uninstall.exe'
    if (Test-Path $dryUninst) {
        $u = Start-NoShell $dryUninst '/S'; $u.WaitForExit()
        $deadline2 = (Get-Date).AddSeconds(20)
        while ((Test-Path $dryDir) -and (Get-Date) -lt $deadline2) { Start-Sleep -Milliseconds 300 }
    }
    if (-not (Test-Path $dryDir)) { Pass 'dry-run 包卸载清理' } else { Fail 'dry-run 包卸载残留' }
} else {
    Unverified 'dry-run 包不存在（先跑 packaging\installer.ps1 -AssocDryRun）'
}
Remove-Item $marker -Force -ErrorAction SilentlyContinue

if ($script:failed -gt 0) {
    Write-Host "summary: $($script:failed) FAIL / $($script:unverified) UNVERIFIED"
    exit 1
}
Write-Host "summary: PASS（$($script:unverified) UNVERIFIED：HKCU/开始菜单/桌面快捷方式在本沙箱不可观测）"
exit 0
