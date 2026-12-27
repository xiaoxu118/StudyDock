!macro customInit
  ; Always install into the current user's writable Programs folder. The
  ; default UserProgramFiles known folder on some machines (e.g. D:\Programs)
  ; is not writable from a normal non-elevated Explorer launch.
  StrCpy $INSTDIR "$LOCALAPPDATA\Programs\xiaodaiban"
!macroend

; Avoid the stock "app cannot be closed" blocker: silently stop any running
; instance before installing/upgrading.
!macro customCheckAppRunning
  nsExec::Exec '"$SYSDIR\taskkill.exe" /IM "小待办.exe" /T'
  Pop $0
  Sleep 400
  nsExec::Exec '"$SYSDIR\taskkill.exe" /IM "小待办.exe" /F /T'
  Pop $0
  Sleep 300
!macroend

; Shortcuts carry --no-sandbox so the app also starts in Windows sessions where
; Chromium's sandbox cannot initialize.
!macro customInstall
  ${if} ${FileExists} "$newDesktopLink"
    CreateShortCut "$newDesktopLink" "$appExe" "--no-sandbox" "$appExe" 0 "" "" "${APP_DESCRIPTION}"
    ClearErrors
    WinShell::SetLnkAUMI "$newDesktopLink" "${APP_ID}"
  ${endif}
  ${if} ${FileExists} "$newStartMenuLink"
    CreateShortCut "$newStartMenuLink" "$appExe" "--no-sandbox" "$appExe" 0 "" "" "${APP_DESCRIPTION}"
    ClearErrors
    WinShell::SetLnkAUMI "$newStartMenuLink" "${APP_ID}"
  ${endif}
!macroend
