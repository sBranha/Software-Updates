#define MyAppName "Camera Auto Upload"
#define MyAppVersion "1.0.11"
#define MyAppPublisher "Camera Auto Upload"
#define MyAppExeName "CameraAutoUpload.Windows.exe"

[Setup]
AppId={{6D32D9F0-9AB0-4FCB-A6E6-BF7E8D8DF22B}
AppName={#MyAppName}
AppVersion={#MyAppVersion}
AppPublisher={#MyAppPublisher}
DefaultDirName={autopf}\Camera Auto Upload
DefaultGroupName=Camera Auto Upload
DisableProgramGroupPage=yes
OutputDir=installer-output
OutputBaseFilename=CameraAutoUpload-Windows-Setup-{#MyAppVersion}
SetupIconFile=app.ico
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
PrivilegesRequired=admin
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
UninstallDisplayIcon={app}\{#MyAppExeName}
SetupLogging=yes
CloseApplications=yes
RestartApplications=no

[Tasks]
Name: "desktopicon"; Description: "Create a desktop shortcut"; GroupDescription: "Additional shortcuts:"; Flags: unchecked

[Files]
Source: "..\publish\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{autoprograms}\Camera Auto Upload"; Filename: "{app}\{#MyAppExeName}"; WorkingDir: "{app}"
Name: "{autodesktop}\Camera Auto Upload"; Filename: "{app}\{#MyAppExeName}"; WorkingDir: "{app}"; Tasks: desktopicon

[Run]
; 1.0.9: let the camera (FTP 2121) and the phone app (Phone Link TCP 2122 / UDP 2123) reach this PC on home/private networks.
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall delete rule name=""Camera Auto Upload"""; Flags: runhidden waituntilterminated
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall add rule name=""Camera Auto Upload"" dir=in action=allow program=""{app}\{#MyAppExeName}"" enable=yes profile=private,domain"; Flags: runhidden waituntilterminated
Filename: "{app}\{#MyAppExeName}"; Description: "Launch Camera Auto Upload"; Flags: nowait postinstall skipifsilent
; In-app updates install silently; reopen the app afterwards.
Filename: "{app}\{#MyAppExeName}"; Flags: nowait skipifnotsilent

[UninstallRun]
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall delete rule name=""Camera Auto Upload"""; Flags: runhidden waituntilterminated; RunOnceId: "RemoveFirewallRule"
