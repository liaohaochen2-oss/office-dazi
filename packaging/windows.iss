[Setup]
AppName=办公搭子
AppVersion=4.0.0
AppId=OfficeDazi.Desktop
DefaultDirName={localappdata}\Programs\OfficeDazi
DefaultGroupName=办公搭子
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
DisableProgramGroupPage=yes
DisableWelcomePage=no
Compression=lzma2/fast
SolidCompression=yes
OutputDir=..\dist
OutputBaseFilename=OfficeDazi-4.0.0-Windows-x64
UninstallDisplayName=办公搭子 4.0
WizardStyle=modern
[Files]
Source: "..\dist\app\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs
[Icons]
Name: "{group}\办公搭子"; Filename: "{app}\Start-Windows.cmd"; WorkingDir: "{app}"
Name: "{userdesktop}\办公搭子"; Filename: "{app}\Start-Windows.cmd"; WorkingDir: "{app}"
[Run]
Filename: "{app}\Start-Windows.cmd"; WorkingDir: "{app}"; Description: "启动办公搭子"; Flags: postinstall nowait skipifsilent shellexec
