#ifndef AppStage
  #error AppStage must point to the deployed Windows build
#endif
[Setup]
AppId={{17D4DA2C-4100-43CA-80C0-B0F16649267B}
AppName=SVG-X Native Development
AppVersion=1.4.0
AppPublisher=SVG-X
DefaultDirName={localappdata}\Programs\SVG-X Native Development
DefaultGroupName=SVG-X Native Development
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
UninstallDisplayIcon={app}\svgx-native-prototype.exe
SetupIconFile=..\..\..\src-tauri\icons\icon.ico
DisableProgramGroupPage=yes

[Files]
Source: "{#AppStage}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{group}\SVG-X Native Development"; Filename: "{app}\svgx-native-prototype.exe"
Name: "{group}\Uninstall SVG-X Native Development"; Filename: "{uninstallexe}"
