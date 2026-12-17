$ErrorActionPreference = 'Stop'
$script:firewallCreated=$null
function Get-NetFirewallRule { param($Name,$ErrorAction) }
function Remove-NetFirewallRule { param([Parameter(ValueFromPipeline=$true)]$InputObject) }
function New-NetFirewallRule {
 param($Name,$DisplayName,$Direction,$Action,$Enabled,$Profile,$Protocol,$LocalPort,$LocalAddress,$RemoteAddress,$Program,$EdgeTraversalPolicy,$InterfaceAlias)
 $script:firewallCreated=$PSBoundParameters
}
$root = Split-Path $PSScriptRoot -Parent
foreach ($file in (Get-ChildItem (Join-Path $root 'scripts') -Filter '*.ps1')) {
    $tokens = $null; $parseErrors = $null
    [void][System.Management.Automation.Language.Parser]::ParseFile($file.FullName, [ref]$tokens, [ref]$parseErrors)
    if ($parseErrors.Count) { throw "Invalid PowerShell syntax in $($file.Name): $parseErrors" }
}
. (Join-Path $root 'scripts\service-config.ps1')
$networkTest=Join-Path ([IO.Path]::GetTempPath()) ('wdb-network-'+[guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $networkTest | Out-Null
try {
 Set-WdbInstallationFirewall -DataDirectory $networkTest -ListenAddress '0.0.0.0' -Port 18766 -NodePath 'C:\Program Files\wdb\runtime\node.exe'
 $defaultAddresses=@('LocalSubnet','10.0.0.0/8','172.16.0.0/12','192.168.0.0/16')
 if(@(Compare-Object $defaultAddresses @($script:firewallCreated.RemoteAddress)).Count -or $script:firewallCreated.LocalAddress -ne 'Any' -or $script:firewallCreated.LocalPort -ne 18766 -or $script:firewallCreated.Program -ne 'C:\Program Files\wdb\runtime\node.exe' -or $script:firewallCreated.Protocol -ne 'TCP' -or $script:firewallCreated.EdgeTraversalPolicy -ne 'Block'){throw 'Fresh installation must scope the service runtime/port to private networks and LocalSubnet'}
 # A legacy installation without an explicit network.json adopts the current
 # default during upgrade/repair, with the selected runtime and service port.
 Set-WdbInstallationFirewall -DataDirectory $networkTest -ListenAddress '0.0.0.0' -Port 18800 -NodePath 'C:\Program Files\nodejs\node.exe'
 if(@(Compare-Object $defaultAddresses @($script:firewallCreated.RemoteAddress)).Count -or $script:firewallCreated.LocalPort -ne 18800 -or $script:firewallCreated.Program -ne 'C:\Program Files\nodejs\node.exe'){throw 'Default upgrade/repair must adopt private-network access and runtime binding'}
 $script:firewallCreated=$null
 Set-WdbInstallationFirewall -DataDirectory $networkTest -ListenAddress '127.0.0.1' -Port 18766 -NodePath 'node.exe'
 if($script:firewallCreated){throw 'Localhost must not create an inbound rule'}
 @{mode='Lan';localAddress='192.168.1.10';remoteAddress=@('192.168.1.20');interfaceAlias='Ethernet'} | ConvertTo-Json | Set-Content (Join-Path $networkTest 'network.json')
 Set-WdbInstallationFirewall -DataDirectory $networkTest -ListenAddress '0.0.0.0' -Port 18766 -NodePath 'C:\Program Files\nodejs\node.exe'
 if($script:firewallCreated.LocalAddress -ne '192.168.1.10' -or $script:firewallCreated.RemoteAddress[0] -ne '192.168.1.20' -or $script:firewallCreated.Program -ne 'C:\Program Files\nodejs\node.exe' -or $script:firewallCreated.InterfaceAlias -ne 'Ethernet'){throw 'Upgrade must preserve scope while rebinding runtime'}
 $script:firewallCreated=$null
 @{mode='Localhost'} | ConvertTo-Json | Set-Content (Join-Path $networkTest 'network.json')
 Set-WdbInstallationFirewall -DataDirectory $networkTest -ListenAddress '0.0.0.0' -Port 18766 -NodePath 'node.exe'
 if($script:firewallCreated){throw 'Explicit Localhost policy must not be widened during repair'}
} finally {
 Remove-Item -LiteralPath (Join-Path $networkTest 'network.json') -ErrorAction SilentlyContinue
 Remove-Item -LiteralPath $networkTest
}
$script:wdbTestPath = 'old-path'
$script:wdbTestResult = 0
$script:wdbTestMismatch = $false
$script:wdbTestCall = $null
function Get-CimInstance { param($ClassName,$Filter,$ErrorAction) return [pscustomobject]@{ Name='WdbService'; PathName=$script:wdbTestPath } }
function Invoke-CimMethod {
    param($InputObject,$MethodName,$Arguments,$ErrorAction)
    $script:wdbTestCall = @{InputObject=$InputObject;Method=$MethodName;Arguments=$Arguments}
    if ($script:wdbTestResult -eq 0 -and !$script:wdbTestMismatch) { $script:wdbTestPath=$Arguments.PathName }
    return [pscustomobject]@{ReturnValue=$script:wdbTestResult}
}
$expected = '"C:\Program Files\wdb\native\WdbServiceHost.exe" --node "C:\Program Files\wdb\runtime\node.exe" --script "C:\Program Files\wdb\src\server.js" --data-dir "C:\test data\wdb" --port 18766'
Set-WdbServiceConfiguration -BinaryPath $expected
if ($script:wdbTestCall.Method -cne 'Change' -or $script:wdbTestCall.Arguments.PathName -cne $expected -or $script:wdbTestCall.Arguments.StartMode -cne 'Automatic') { throw 'The structured service command line or startup mode was altered.' }
$script:wdbTestResult=2
$denied=$false
try { Set-WdbServiceConfiguration -BinaryPath $expected } catch { if ($_.Exception.Message -match 'returned 2') { $denied=$true } else { throw } }
if (!$denied) { throw 'Nonzero Windows service result must fail installation.' }
$script:wdbTestResult=0; $script:wdbTestMismatch=$true; $script:wdbTestPath='wrong-path'
$mismatch=$false
try { Set-WdbServiceConfiguration -BinaryPath $expected } catch { if ($_.Exception.Message -match 'verification failed') { $mismatch=$true } else { throw } }
if (!$mismatch) { throw 'Service readback mismatch must fail installation.' }
Write-Output 'PASS: script syntax, quoted command line, provider failure, readback verification'
