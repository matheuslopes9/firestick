# TV Painel

Transforma o Firestick numa tela de monitoramento e de apresentação:

- **Telas em rodízio**: páginas web (chamados, monitoramento das máquinas…) trocando sozinhas. Cada tela pode ser **dividida** (lado a lado, em cima/embaixo, 3 colunas, destaque + 2, grade 2×2), com URL e **zoom** próprios por painel.
- **Escala de monitor**: cada página é renderizada como num monitor Full HD (100%), em vez dos 960px que o Fire TV informa por padrão — nada fica gigante nem cortado.
- **Transmitir a tela do PC**: um clique no app do PC e a TV mostra sua tela (ou só uma janela), com ~200 ms de atraso. Ao parar, volta para os painéis.
- **Mostrar uma URL agora**: manda qualquer página para a TV na hora.

```
 PC (app Electron)                         Firestick (app Android)
┌────────────────────────┐   HTTP :8765   ┌──────────────────────────┐
│ TV Painel Controle     │ ─────────────▶ │ CommandServer (token)    │
│  • escolhe tela/janela │   comandos +   │  ├─ PanelController       │
│  • lista de painéis    │   sinalização  │  │   WebView em rodízio   │
│  • URL avulsa          │                │  └─ CastController        │
│                        │ ═════════════▶ │      WebView + WebRTC     │
└────────────────────────┘ vídeo WebRTC   └──────────────────────────┘
                           (direto, LAN)
```

Os painéis não dependem do PC: a TV guarda a lista e segue funcionando sozinha, inclusive depois de reiniciar.

## Instalação

### 1. App da TV (uma vez)

Pré-requisito: no Firestick, **Configurações → Minha Fire TV → Opções do desenvolvedor → Depuração ADB = Ativada**.

```powershell
# Na raiz do projeto, em PowerShell
scripts\setup-toolchain.ps1     # baixa JDK 17 + Android SDK + Gradle em .toolchain\ (~700 MB)
scripts\build-tv.ps1            # roda os testes e gera o APK
scripts\deploy-tv.ps1           # instala no Firestick (10.100.1.148) e mostra o código
```

Na primeira conexão aparece na TV **"Permitir depuração USB?"**: marque *Sempre permitir* e confirme no controle, depois rode o `deploy-tv.ps1` de novo.

### 2. App do PC

```powershell
cd pc-app
npm install
npm start                        # abre o TV Painel Controle
npm run dist                     # gera o instalador pc-app\dist\TV-Painel-Controle-Setup.exe (precisa do remote "origin" do GitHub)
npm run dist:portable            # (opcional) gera o portátil pc-app\dist\TV-Painel-Controle.exe
```

**No PC que controla as telas, use o instalador** `TV-Painel-Controle-Setup.exe`. Ele instala **só para o usuário** (em `%LOCALAPPDATA%\Programs\tv-painel-controle`), com atalho na área de trabalho e no menu Iniciar. Assim o app se atualiza sozinho, sem a janela de administrador (UAC). O assistente tem a página **Inicialização e rede**, com duas opções (as duas vêm marcadas):

- **Iniciar o TV Painel Controle junto com o Windows**: quando o PC liga ou reinicia, o app abre sozinho, direto na bandeja, religa os painéis dos monitores e a página de configuração pela rede.
- **Permitir configurar de outro computador da rede**: cria a regra *TV Painel Controle* no firewall do Windows (redes Domínio e Privada). É a única parte que pede administrador: o Windows pergunta uma vez, durante a instalação.

As configurações (TVs, telas, ajustes, senha da página web) ficam em `%APPDATA%\tv-painel-controle\`. Elas continuam lá ao reinstalar ou atualizar, e o desinstalador não as apaga. As versões novas chegam pela aba **Sistema → Atualizações** (veja a seção 8).

> **Vindo da versão 1.0.0 (instalada em *Arquivos de Programas*, para todos os usuários):** desinstale essa uma vez em *Configurações → Aplicativos → TV Painel Controle* e rode o instalador novo. O instalador avisa se encontrar a antiga. As configurações ficam guardadas.

O **portátil** (`TV-Painel-Controle.exe`) é um arquivo só, sem instalar, bom para levar a outro PC. Ele usa as mesmas configurações.

- **Minimizar** manda o app para a **bandeja** (ao lado do relógio). Clique no ícone para abrir. O menu do ícone tem *Parar transmissão* e *Sair*. A transmissão continua com o app minimizado.
- Abrir o `.exe` com o app já aberto só traz a janela de volta. Isso leva uns segundos, porque o `.exe` se descompacta antes; pela bandeja é instantâneo.
- Se o `npm run dist` falhar com *"Cannot create symbolic link"*, extraia o pacote `winCodeSign` do cache do electron-builder em `winCodeSign-2.6.0` sem a pasta `darwin`.

### 3. Várias TVs

Cada TV recebe o app com `scripts\deploy-tv.ps1 -TvIp <IP>`, e cada uma tem o próprio código. No app do PC, aba **TVs**: cadastre nome, IP e código.

**Onde ver o código de uma TV:** ao terminar, o `deploy-tv.ps1` mostra o código em amarelo. Na própria TV, ele aparece no canto da tela na primeira abertura, e o botão **☰ (Menu)** do controle mostra de novo o IP e o código. O `deploy-tv.ps1` roda no PC de desenvolvimento (precisa do ADB e da `.toolchain`). O cadastro da TV pode ser feito depois, de qualquer lugar, pela página web do PC controlador. A faixa **Controlando**, no topo, escolhe a TV. **Telas**, **Transmitir** e o **controle remoto** valem para a TV escolhida, e cada TV tem o próprio rodízio. Exemplo: Recepção mostrando chamados, Sala técnica mostrando o monitoramento.

### 4. Monitores do PC (HDMI, VGA, DVI, DisplayPort)

Qualquer tela ligada neste PC também vira um painel. Na aba **TVs**, escolha *Monitor do PC* e clique no monitor (cada um aparece com o tipo de ligação, a resolução e a posição; *Identificar monitores* mostra o número em cada tela). O app abre as telas em tela cheia naquele monitor, com o mesmo rodízio, controle remoto e *Mostrar uma URL agora* da Fire TV. Os logins ficam salvos no PC.

- **Telas**: o monitor mostra as páginas sozinho, sem espelhar nada.
- **Transmitir**: com um monitor selecionado, o botão vira *Espelhar no monitor* e mostra nele a tela ou janela escolhida.
- *Desligar painel* (no cartão do monitor) libera o monitor sem apagar o cadastro. Fechar o app fecha os painéis.

### 5. Ajuste da tela (horizontal e vertical)

No painel **Agora na TV**, abra *Ajuste da tela* e arraste **Horizontal** e **Vertical** (80% a 110%). Diminua se a TV corta as bordas e aumente se sobra borda preta. Enquanto você ajusta, aparece uma moldura azul: ela deve encostar nas bordas da TV. O ajuste fica salvo em cada TV ou monitor e vale também para a transmissão.

### 6. Configurar de outro computador (página web)

Com o app aberto, o PC controlador serve a mesma interface pela rede, em `http://<IP-do-PC>:8780`, para configurar sem ir até ele nem usar AnyDesk.

1. No PC controlador, aba **Sistema** → *Criar a senha de acesso* (mínimo 6 caracteres). A aba mostra os endereços para abrir, com o botão *Copiar*.
2. Em qualquer computador ou celular da rede, abra o endereço e entre com a senha.
3. Tudo funciona igual ao app: **Telas**, **TVs**, **Ajuste da tela**, **controle remoto** das páginas (Ctrl+V cola o texto do *seu* computador) e *Espelhar no monitor* nos monitores do PC controlador.

**Endereço personalizado (DNS), opcional.** Fica em branco por padrão. Se a equipe criar no DNS da empresa um nome para o PC controlador (registro A, por exemplo `paineis.empresa.local` → IP do PC), informe esse nome em **Sistema → Endereço personalizado (DNS)** e clique em *Salvar*. A página passa a abrir em `http://paineis.empresa.local:8780`, e esse endereço aparece primeiro na lista. *Limpar* remove o nome. Pode colar o endereço inteiro (`http://…:8780/`): o app guarda só o nome. Por segurança a página só abre pelo IP, pelo nome do PC no Windows ou pelo nome cadastrado aqui. Qualquer outro nome recebe o aviso para cadastrá-lo.

Como funciona:

- Cada navegador escolhe a TV que controla, sem trocar a de quem está no app.
- Trocar a senha derruba as sessões abertas. A sessão dura 12 h sem uso e cai quando o app reinicia.
- Depois de 5 senhas erradas, o acesso daquele computador espera de 1 a 15 minutos.
- Ligar ou desligar a página e trocar a porta só pode ser feito no próprio PC controlador. Pela rede, trocar a senha pede a senha atual.
- Pela página web não dá para *transmitir a tela do seu computador* para a Fire TV. Para isso, use o app.

> **Segurança:** a página usa HTTP sem criptografia, só dentro da rede da empresa. Use uma senha própria, e não a do Windows, e nunca exponha a porta 8780 à internet.

### 7. Iniciar com o Windows

Ligado pelo instalador ou, depois, na aba **Sistema** → *Abrir o TV Painel quando o Windows ligar*. A opção usa a entrada *TV Painel Controle* em `HKCU\Software\Microsoft\Windows\CurrentVersion\Run`, que também aparece no *Gerenciador de Tarefas → Aplicativos de inicialização*. Se ela for desativada por lá, a aba Sistema avisa; ligar de novo pela aba reativa.

### 8. Atualizar o app do PC (GitHub Releases)

O código fica num repositório **privado** no GitHub. Cada versão publicada lá vira uma *release* com o instalador, e o PC controlador baixa e instala pela aba **Sistema → Atualizações**, também pela página web.

**Publicar uma versão** (no PC de desenvolvimento, com `gh auth login` feito uma vez):

```powershell
git add -A; git commit -m "fix: o que mudou"      # 1. salve as mudanças no git
scripts\release-pc.ps1 -Notes "O que mudou"       # 2. sobe a versão, testa, envia e publica
```

O `release-pc.ps1` sobe a versão (`1.0.1` → `1.0.2`; `-Bump minor` ou `-Bump major` para saltos maiores), roda os testes, faz commit e tag `vX.Y.Z`, envia ao GitHub e publica a release com o instalador e o `latest.yml` (o arquivo que o app consulta).

**No PC controlador (uma vez):** crie no GitHub um *fine-grained token* (*Settings → Developer settings → Personal access tokens → Fine-grained tokens*), só para este repositório, com a permissão **Contents: Read-only** e validade longa. Cole o token em **Sistema → Atualizações → Token do GitHub** e clique em *Salvar*. O token fica cifrado pelo Windows (DPAPI) no `sistema.json` e nunca volta para a tela.

**Atualizar:** *Procurar atualização* mostra a versão nova e as novidades. *Atualizar agora* baixa o instalador (o app confere o `sha512` publicado), fecha, instala em silêncio e abre de novo. Leva cerca de 1 minuto. Pela página web, ela recarrega sozinha quando o app volta e pede a senha de novo. A atualização mantém o *Iniciar com o Windows* e o firewall como estavam.

- Só funciona no app instalado pelo instalador. O `npm start` e o portátil mostram *INDISPONÍVEL*.
- O endereço de onde baixar vem embutido no instalador. Pela página web só dá para informar o token, nunca trocar o repositório.
- O app não instala versões mais antigas do que a instalada.

## Uso

| Onde | O quê |
|---|---|
| App do PC → **Transmitir** | escolha a tela/janela, marque "Levar o som" se quiser, clique em Transmitir. Clique de novo para parar. |
| App do PC → **Telas** | escolha o layout de cada tela, preencha a URL e o zoom de cada painel → *Salvar e enviar para a TV*. *Mostrar agora* coloca aquela tela no ar. |
| App do PC → **Agora na TV** (lateral) | espelho do que está na TV + ⏮ ⏯ ⏭ ⟳ para controlar o rodízio. |
| App do PC → **Mostrar uma URL agora** | exibe uma página avulsa; *Voltar ao rodízio* retorna. |
| Controle da TV ☰ | mostra IP e código |
| Controle ⏪ ⏩ | painel anterior / próximo |
| Controle ⏯ | pausa/retoma o rodízio (útil para fazer login numa página) |
| Controle ⟲ (voltar) | encerra a transmissão / sai da URL avulsa |

**Login nos painéis:** a TV guarda os cookies. Pause o rodízio (⏯), faça o login uma vez com o controle e retome.

## API da TV (porta 8765)

Todas as rotas, exceto `/api/ping`, exigem o cabeçalho `X-TV-Token: <código>`. Depois de 10 códigos errados, a TV bloqueia por 1 minuto. Respostas no formato `{ "ok": true, "data": … }` ou `{ "ok": false, "error": "…" }`.

| Método | Rota | Corpo |
|---|---|---|
| GET | `/api/ping` | — |
| GET | `/api/status` | — |
| POST | `/api/panels` | `{ "screens": [{ "layout": "cols-2", "panes": [{ "url": "https://…", "zoom": 100 }, …] }], "rotateSec": 60, "reloadMin": 0 }` |
| POST | `/api/show` | `{ "url": "https://…" }` |
| POST | `/api/screen` | `{ "index": 0 }` — põe a tela N no ar |
| POST | `/api/step` | `{ "delta": 1 }` — próxima (`-1` = anterior) |
| POST | `/api/pause` | `{ "paused": true }` |
| POST | `/api/resume` · `/api/reload` · `/api/cast/stop` | `{}` |
| POST | `/api/cast/offer` | `{ "sdp": "v=0…" }` → `{ "sdp": "<answer>" }` |
| POST | `/api/display` | `{ "horizontal": 96, "vertical": 95, "guide": true }` — ajuste da imagem (80–110%); `guide` mostra a moldura |

Outras ferramentas também podem mandar a TV mostrar algo. Por exemplo, um alerta do monitoramento pode chamar `/api/show`.

> **Segurança:** a API usa HTTP sem criptografia dentro da rede local. O código protege contra uso acidental ou casual, mas alguém capturando o tráfego da LAN consegue lê-lo. Mantenha a TV numa rede interna, nunca exposta à internet.

## Testes

```powershell
cd pc-app; npm test             # config, cliente HTTP, rodízio, página web, senha, inicialização, atualização (node:test, com cobertura)
scripts\build-tv.ps1            # inclui os testes JUnit do app da TV
```

## Problemas comuns

- **"TV offline" no app do PC**: confira o IP e se o app está aberto na TV (ícone *TV Painel* em Apps).
- **Página do painel aparece pequena ou grande**: ajuste o zoom daquele painel. 100% equivale a um monitor Full HD; 125–150% deixa o texto maior (bom para painéis divididos vistos de longe).

Layouts válidos: `full`, `cols-2`, `rows-2`, `cols-3`, `main-2`, `grid-4` (1, 2, 2, 3, 3 e 4 painéis).
- **HTTPS com certificado interno (autoassinado)**: a página não abre. Use `http://` ou um certificado confiável.
- **A TV entra em descanso de tela**: o app mantém a tela ligada. Se ainda assim apagar, rode
  `.toolchain\android-sdk\platform-tools\adb.exe -s 10.100.1.148:5555 shell settings put secure screensaver_enabled 0`.
- **Horários errados nas páginas (3 h adiantados)**: o fuso da TV está em GMT. O `deploy-tv.ps1` já ajusta para `America/Sao_Paulo`; numa TV já instalada rode
  `.toolchain\android-sdk\platform-tools\adb.exe -s <IP>:5555 shell service call alarm 3 s16 America/Sao_Paulo` e reinicie o app da TV.
- **A página web não abre de outro computador**: confira se o app está aberto no PC controlador e se a aba **Sistema** mostra *LIGADA*. A rede do PC precisa estar como **Privada** ou **Domínio** (*Configurações → Rede e Internet → Propriedades*). Sem o instalador, libere no firewall com
  `netsh advfirewall firewall add rule name="TV Painel Controle" dir=in action=allow protocol=TCP localport=8780 profile=domain,private` (PowerShell como administrador).
- **Esqueci a senha da página web**: no PC controlador, aba **Sistema** → crie outra (no próprio PC não pede a atual).
- **Transmissão não conecta**: PC e TV precisam se alcançar por UDP na rede local. Firewalls entre VLANs podem bloquear.
