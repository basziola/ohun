; Ohùn for Windows - installer script (built on the Mac by "Make Windows Installer.command").
; Installs for the current user only (no admin password), into %LOCALAPPDATA%\Programs\Ohun.

Unicode true
SetCompressor /SOLID lzma
RequestExecutionLevel user

!ifndef VERSION
  !define VERSION "0.0.0"
!endif
!ifndef STAGE
  !error "STAGE (folder with the app files) not given"
!endif
!ifndef OUTFILE
  !define OUTFILE "Ohun-Windows-Setup.exe"
!endif

Name "Ohùn"
OutFile "${OUTFILE}"
InstallDir "$LOCALAPPDATA\Programs\Ohun"
BrandingText "Ohùn ${VERSION}"
VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "Ohun"
VIAddVersionKey "FileDescription" "Ohun installer"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "ProductVersion" "${VERSION}"
VIAddVersionKey "CompanyName" "Ilemotion"
VIAddVersionKey "LegalCopyright" "Free. Made by Ilemotion."

!include "MUI2.nsh"
!define MUI_ICON "${STAGE}\resources\app\ohun.ico"
!define MUI_UNICON "${STAGE}\resources\app\ohun.ico"
!define MUI_WELCOMEPAGE_TITLE "Ohùn ${VERSION}"
!define MUI_WELCOMEPAGE_TEXT "A house for every sound you own: search every sound at once, compare them side by side, and drag just the part you need into Premiere, After Effects or any app.$\r$\n$\r$\nOhùn installs just for you (no admin password needed). Your sounds never leave your computer.$\r$\n$\r$\nClick Install to continue."
!define MUI_FINISHPAGE_RUN "$INSTDIR\Ohun.exe"
!define MUI_FINISHPAGE_RUN_TEXT "Open Ohùn now"

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

!define UNINST_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\Ohun"

!macro StopRunningOhun
  nsExec::Exec 'taskkill /IM Ohun.exe /F'
  Pop $0
  Sleep 800
!macroend

Section "Ohun" SecMain
  !insertmacro StopRunningOhun
  SetOutPath "$INSTDIR"
  RMDir /r "$INSTDIR\resources"
  RMDir /r "$INSTDIR\locales"
  File /r "${STAGE}\*.*"

  CreateShortcut "$SMPROGRAMS\Ohùn.lnk" "$INSTDIR\Ohun.exe" "" "$INSTDIR\resources\app\ohun.ico" 0 SW_SHOWNORMAL "" "A house for every sound you own"
  CreateShortcut "$DESKTOP\Ohùn.lnk" "$INSTDIR\Ohun.exe" "" "$INSTDIR\resources\app\ohun.ico" 0 SW_SHOWNORMAL "" "A house for every sound you own"

  ; .ohun shared projects open in Ohùn when double-clicked
  WriteRegStr HKCU "Software\Classes\.ohun" "" "Ohun.Project"
  WriteRegStr HKCU "Software\Classes\Ohun.Project" "" "Ohùn shared project"
  WriteRegStr HKCU "Software\Classes\Ohun.Project\DefaultIcon" "" "$INSTDIR\resources\app\ohun.ico"
  WriteRegStr HKCU "Software\Classes\Ohun.Project\shell\open\command" "" '"$INSTDIR\Ohun.exe" "%1"'
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'

  WriteUninstaller "$INSTDIR\Uninstall Ohun.exe"
  WriteRegStr HKCU "${UNINST_KEY}" "DisplayName" "Ohùn"
  WriteRegStr HKCU "${UNINST_KEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${UNINST_KEY}" "Publisher" "Ilemotion"
  WriteRegStr HKCU "${UNINST_KEY}" "DisplayIcon" "$INSTDIR\resources\app\ohun.ico"
  WriteRegStr HKCU "${UNINST_KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNINST_KEY}" "UninstallString" '"$INSTDIR\Uninstall Ohun.exe"'
  WriteRegDWORD HKCU "${UNINST_KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINST_KEY}" "NoRepair" 1
SectionEnd

Section "Uninstall"
  !insertmacro StopRunningOhun
  Delete "$SMPROGRAMS\Ohùn.lnk"
  Delete "$DESKTOP\Ohùn.lnk"
  DeleteRegKey HKCU "Software\Classes\.ohun"
  DeleteRegKey HKCU "Software\Classes\Ohun.Project"
  DeleteRegKey HKCU "${UNINST_KEY}"
  RMDir /r "$INSTDIR"
  ; Your sounds, Music\Ohun Clips and Music\Ohun Library are kept.
SectionEnd
