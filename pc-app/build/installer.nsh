; Instalador do TV Painel Controle (incluído pelo electron-builder, "nsis.include").
; Instala só para o usuário (sem administrador): assim o app se atualiza sozinho
; pelo GitHub Releases, sem a janela do UAC, mesmo sem ninguém no PC.
; Acrescenta ao assistente a página "Inicialização e rede" com duas opções:
;   - iniciar com o Windows: HKCU\...\Run "TV Painel Controle" = "<exe>" --autostart
;     (o mesmo nome e comando que o app usa em src/startup.js, para a aba Sistema enxergar);
;   - liberar a página de configuração pela rede no firewall do Windows (redes Domínio/Privada).
;     Só essa parte precisa de administrador: o Windows pergunta uma vez, na instalação.
; Numa atualização (--updated, feita pelo app) nada disso é mexido: vale o que já estava.

!define TVP_RUN_KEY "Software\Microsoft\Windows\CurrentVersion\Run"
!define TVP_RUN_NAME "TV Painel Controle"
!define TVP_FIREWALL_RULE "TV Painel Controle"

!ifndef BUILD_UNINSTALLER
  !include nsDialogs.nsh
  !include LogicLib.nsh
  Var TvpStartupBox
  Var TvpFirewallBox
  Var TvpStartup
  Var TvpFirewall
!endif

; Sem a página "para mim / para todos": sempre só para o usuário atual.
!macro customInstallMode
  StrCpy $isForceCurrentInstall "1"
!macroend

; A versão antiga (1.0.0) ficava em Arquivos de Programas, para todos os usuários. As duas juntas
; brigariam pelo atalho e pelo início com o Windows: o instalador remove a antiga sozinho.
; Precisa de administrador (é Arquivos de Programas): o Windows pergunta uma vez. Roda o
; desinstalador antigo em silêncio e limpa o que sobrar (pasta, atalhos de todos os usuários,
; registro). As configurações ficam em %APPDATA%\tv-painel-controle e não são tocadas.
!macro customInit
  ReadRegStr $0 HKLM "${INSTALL_REGISTRY_KEY}" InstallLocation
  ${If} $0 != ""
    MessageBox MB_OKCANCEL|MB_ICONINFORMATION "Há uma versão antiga do TV Painel Controle instalada para todos os usuários em:$\r$\n$0$\r$\n$\r$\nEla será removida (pasta, atalhos e registro) e a nova instalada no lugar. O Windows vai pedir permissão de administrador.$\r$\n$\r$\nSuas TVs, telas e senha ficam guardadas." /SD IDCANCEL IDOK tvpRemoveOld
    Quit
    tvpRemoveOld:
    ; O app antigo aberto travaria os arquivos.
    nsExec::Exec '"$SYSDIR\taskkill.exe" /F /T /IM "${APP_EXECUTABLE_FILENAME}"'
    Pop $1
    Sleep 1500
    ; "_?=" roda o desinstalador no lugar e espera; tem de ser o último parâmetro, sem aspas.
    ; Depois, tudo o que sobrar é apagado (inclusive se o desinstalador antigo nem existir mais).
    ; Trava: só apaga a pasta se ela for mesmo a do app (tem o .exe ou o desinstalador dele).
    StrCpy $2 ""
    ${If} ${FileExists} "$0\${APP_EXECUTABLE_FILENAME}"
    ${OrIf} ${FileExists} "$0\${UNINSTALL_FILENAME}"
      StrCpy $2 'rmdir /s /q "$0" & '
    ${EndIf}
    StrCpy $1 '/c ""$0\${UNINSTALL_FILENAME}" /S /allusers _?=$0& $2reg delete "HKLM\${INSTALL_REGISTRY_KEY}" /f /reg:64 & reg delete "HKLM\${INSTALL_REGISTRY_KEY}" /f /reg:32 & reg delete "HKLM\${UNINSTALL_REGISTRY_KEY}" /f /reg:64 & reg delete "HKLM\${UNINSTALL_REGISTRY_KEY}" /f /reg:32 & del /f /q "%ProgramData%\Microsoft\Windows\Start Menu\Programs\${SHORTCUT_NAME}.lnk" "%PUBLIC%\Desktop\${SHORTCUT_NAME}.lnk""'
    ExecShellWait "runas" "$SYSDIR\cmd.exe" $1 SW_HIDE
    ClearErrors
    ReadRegStr $1 HKLM "${INSTALL_REGISTRY_KEY}" InstallLocation
    ${If} $1 != ""
      MessageBox MB_OK|MB_ICONEXCLAMATION "Não foi possível remover a versão antiga (a permissão de administrador foi negada?).$\r$\n$\r$\nDesinstale-a em Configurações > Aplicativos > TV Painel Controle > Desinstalar e rode este instalador de novo." /SD IDOK
      Quit
    ${EndIf}
  ${EndIf}
!macroend

!macro customPageAfterChangeDir
  Page custom TvpOptionsPageCreate TvpOptionsPageLeave

  Function TvpOptionsPageCreate
    ${If} ${isUpdated}
      Abort
    ${EndIf}
    !insertmacro MUI_HEADER_TEXT "Inicialização e rede" "Como o TV Painel Controle deve funcionar neste PC."
    nsDialogs::Create 1018
    Pop $0
    ${If} $0 == error
      Abort
    ${EndIf}

    ${NSD_CreateLabel} 0 0 100% 20u "Este PC vai controlar as telas da empresa. Recomendado deixar as duas opções marcadas."
    Pop $0

    ${NSD_CreateCheckbox} 0 28u 100% 12u "Iniciar o TV Painel Controle junto com o Windows"
    Pop $TvpStartupBox
    ${NSD_CreateLabel} 14u 42u 95% 20u "Quando o PC ligar ou reiniciar, o app abre sozinho na bandeja (ao lado do relógio) e religa os painéis. As configurações ficam salvas."
    Pop $0

    ${NSD_CreateCheckbox} 0 70u 100% 12u "Permitir configurar de outro computador da rede (libera no firewall)"
    Pop $TvpFirewallBox
    ${NSD_CreateLabel} 14u 84u 95% 36u "A página de configuração fica em http://IP-deste-PC:8780 e é protegida por senha (crie a senha na aba Sistema do app). O Windows vai pedir permissão de administrador só para liberar o firewall."
    Pop $0

    ; Vazio = primeira vez (marcado); depois guarda a escolha se a pessoa voltar à página.
    ${If} $TvpStartup != ${BST_UNCHECKED}
      ${NSD_Check} $TvpStartupBox
    ${EndIf}
    ${If} $TvpFirewall != ${BST_UNCHECKED}
      ${NSD_Check} $TvpFirewallBox
    ${EndIf}

    nsDialogs::Show
  FunctionEnd

  Function TvpOptionsPageLeave
    ${NSD_GetState} $TvpStartupBox $TvpStartup
    ${NSD_GetState} $TvpFirewallBox $TvpFirewall
  FunctionEnd
!macroend

!macro customInstall
  ; Atualização automática: mantém o que a pessoa escolheu (inclusive na aba Sistema).
  ${ifNot} ${isUpdated}
    ${If} $TvpStartup != ${BST_UNCHECKED}
      WriteRegStr HKCU "${TVP_RUN_KEY}" "${TVP_RUN_NAME}" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" --autostart'
    ${Else}
      DeleteRegValue HKCU "${TVP_RUN_KEY}" "${TVP_RUN_NAME}"
    ${EndIf}

    ; Firewall pede administrador: só com a página visível (alguém para aceitar o UAC).
    ; Recria a regra porque o caminho do .exe pode ter mudado (ex.: saiu de Arquivos de Programas).
    ${IfNot} ${Silent}
    ${AndIf} $TvpFirewall != ${BST_UNCHECKED}
      ExecShellWait "runas" "$SYSDIR\cmd.exe" '/c netsh advfirewall firewall delete rule name="${TVP_FIREWALL_RULE}" & netsh advfirewall firewall add rule name="${TVP_FIREWALL_RULE}" dir=in action=allow program="$INSTDIR\${APP_EXECUTABLE_FILENAME}" protocol=TCP enable=yes profile=domain,private' SW_HIDE
    ${EndIf}
  ${endIf}
!macroend

!macro customUnInstall
  ; Numa atualização o instalador novo continua de onde estava; só limpa na desinstalação de verdade.
  ${ifNot} ${isUpdated}
    DeleteRegValue HKCU "${TVP_RUN_KEY}" "${TVP_RUN_NAME}"
    ${IfNot} ${Silent}
      ExecShellWait "runas" "$SYSDIR\netsh.exe" 'advfirewall firewall delete rule name="${TVP_FIREWALL_RULE}"' SW_HIDE
    ${EndIf}
  ${endIf}
!macroend
