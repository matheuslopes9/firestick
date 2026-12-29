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

## Download

A última versão fica sempre nestes links:

| O quê | Link |
|---|---|
| App do PC: **instalador** (recomendado, se atualiza sozinho) | [TV-Painel-Controle-Setup.exe](https://github.com/matheuslopes9/firestick/releases/latest/download/TV-Painel-Controle-Setup.exe) |
| App do PC: portátil (sem instalar, não se atualiza) | [TV-Painel-Controle.exe](https://github.com/matheuslopes9/firestick/releases/latest/download/TV-Painel-Controle.exe) |
| App Android: Fire TV, Android TV, TV box, tablet, celular (a partir da próxima release) | [TV-Painel-Android.apk](https://github.com/matheuslopes9/firestick/releases/latest/download/TV-Painel-Android.apk) |

Todas as versões e as novidades: <https://github.com/matheuslopes9/firestick/releases>.

## Instalação

### 1. App da TV (uma vez)

#### Pelo APK, em qualquer Android (5.1 ou mais novo)

1. Leve o `TV-Painel-Android.apk` ao aparelho (link de *Download*, pendrive…) e instale. O Android pede para liberar *fontes desconhecidas* na primeira vez.
2. Toque em **Abrir**. O Android não deixa nenhum app se abrir sozinho logo depois de instalado.
3. No Android 10 ou mais novo, o app pede a permissão que falta: **Ativar** → ligue *TV Painel* → volte. Reinicie o aparelho uma vez pelo menu dele, sem tirar da tomada: o Android demora a gravar a permissão e pode perdê-la num corte de energia logo em seguida. Daí em diante ele abre sozinho ao ligar o aparelho e depois de cada atualização.
4. Cadastre o **IP** e o **código** da tela no app do PC (aba **TVs**).

- **A chave da permissão aparece bloqueada (Android 15 ou mais novo):** *Configurações → Apps → TV Painel → ⋮ → Permitir configurações restritas*, e tente de novo.
- **Não abre ao ligar:** tire a senha de bloqueio de tela; em Xiaomi, Huawei e parecidos, libere também a *Inicialização automática* do app nas configurações.
- **O aparelho não tem a tela da permissão** (algumas TVs): use o `deploy-tv.ps1`, abaixo, que libera pelo PC.
- **"App não instalado" ao atualizar:** o app que está lá veio de uma release até a v1.5.0, cada uma com uma assinatura. Desinstale e instale de novo, uma vez (o código da TV muda).

#### Pelo PC, com ADB

Pré-requisito: no Firestick, **Configurações → Minha Fire TV → Opções do desenvolvedor → Depuração ADB = Ativada**.

```powershell
# Na raiz do projeto, em PowerShell
scripts\setup-toolchain.ps1     # baixa JDK 17 + Android SDK + Gradle em .toolchain\ (~700 MB)
scripts\build-tv.ps1            # roda os testes e gera o APK (apk\TV-Painel-Android.apk)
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

> **Vindo da versão 1.0.0 (instalada em *Arquivos de Programas*, para todos os usuários):** é só rodar o instalador novo. Ele avisa que achou a versão antiga e, com o OK (o Windows pede administrador uma vez), remove-a sozinho, com pasta, atalhos e registro, e instala a nova no lugar. As configurações ficam guardadas.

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
- **Login separado por monitor**: cada monitor (e cada TV pelo navegador) tem a própria sessão nos sites. Dá para abrir o mesmo site com um usuário diferente em cada um (ex.: o dashboard de cada setor). Para trocar o usuário de um, use *Controlar páginas da TV*, saia do site e entre com o outro login, sem afetar os demais. Ao atualizar para a 1.5.0, cada destino já existente começa com o login que estava em uso (cookies copiados uma vez). Sites que guardam o login fora dos cookies pedem para entrar de novo, uma vez. Remover um destino apaga o login dele.
- **O site avulso volta sozinho**: o que foi aberto com *Mostrar uma URL agora* num monitor ou numa TV pelo navegador fica guardado e reabre quando o app reinicia (atualização, PC religado). *Voltar ao rodízio/descanso*, trocar de tela ou enviar as telas esquece o link.

### 4b. TV pelo navegador (Smart TV sem instalar nada)

Qualquer Smart TV com navegador vira destino da **transmissão** e da **tela de descanso**, sem APK nem ADB.

1. No PC, aba **Sistema → TV pelo navegador**: confira que está *LIGADA* e veja o endereço (ex.: `http://10.100.1.20:8790`).
2. Na TV, abra o navegador (Samsung: *Internet*; LG: *Navegador da Web*) e digite esse endereço. A TV mostra um **código de 6 letras**.
3. No PC, aba **TVs** → *TV pelo navegador* → dê um nome, digite o código e clique em *Cadastrar*. A TV passa na hora para a tela de descanso.
4. Para transmitir, selecione a TV no topo e use a aba **Transmitir**, como na Fire TV.

Como funciona:

- O PC serve a página da TV num servidor próprio (porta **8790**, separada da página de configuração). Não tem senha: só entra a TV cujo código você digitar no PC. O código vale 10 minutos.
- A TV guarda um token no navegador e volta sozinha depois de desligar ou recarregar (desde que o navegador não apague os dados do site). Se apagar, aparece um código novo: em **TVs → Editar**, digite o código novo para parear de novo.
- Na TV, **OK** no controle põe em tela cheia (e liga o som, se o navegador tiver bloqueado o som automático).
- Ela mostra a tela de descanso (geral ou própria, aba **Telas**), a transmissão e um **site avulso**: *Mostrar uma URL agora* no painel **Agora na TV**, e *Voltar ao descanso* para fechar.
  - Site que deixa abrir dentro de outra página: a própria TV abre (iframe).
  - Site que bloqueia isso (`X-Frame-Options` / `frame-ancestors`, como muitos painéis, Google, Microsoft 365): o **PC controlador abre o site numa janela escondida, em 1920×1080, e transmite a imagem** para a TV. O login fica salvo no PC (mesma sessão dos painéis dos monitores), e *Controlar páginas da TV* funciona nesse site (clicar, digitar, fazer login). Se a TV recarregar a página, o vídeo volta sozinho. O PC controlador precisa ficar ligado com o app aberto.
- O **rodízio de sites** precisa do app da Fire TV ou de um monitor do PC.
- O navegador da TV precisa ter **WebRTC**. Em geral, Samsung (Tizen) e LG (webOS) de 2019 em diante. Sem WebRTC, a tela de código avisa: a tela de descanso funciona, mas a transmissão não.
- Fechar o navegador ou desligar a TV deixa ela *offline* no PC em cerca de 40 s.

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
- **Transmitir a tela do seu computador** (reuniões), para TVs **e monitores do PC controlador**: abra a página pelo endereço **https://** (mesma porta 8780, listado em **Sistema**), aba **Transmitir** → *Transmitir*. O navegador pergunta se envia a tela inteira, uma janela ou uma aba, e manda direto para a TV selecionada (Fire TV ou TV pelo navegador). Com um **monitor** selecionado, escolha *Tela deste computador* (a sua) ou *Tela do PC controlador* (espelhar um monitor/janela dele, como antes). O monitor volta sozinho ao rodízio quando você para. O navegador só libera a captura de tela em conexão segura, por isso o https. O certificado é próprio do PC controlador: na primeira vez aparece "Sua conexão não é particular" → **Avançado → Continuar para o site**, e você entra com a senha de novo. O certificado fica em `%APPDATA%\tv-painel-controle\https\` e é refeito se o IP do PC mudar.

> **Segurança:** a página usa HTTP sem criptografia, só dentro da rede da empresa. Use uma senha própria, e não a do Windows, e nunca exponha a porta 8780 à internet.

### 7. Tela de descanso (imagem quando não há telas)

Quando uma TV ou monitor não tem nenhuma tela no rodízio, em vez da tela padrão (*"Nenhuma tela configurada"* no monitor e IP/código na Fire TV) ele pode mostrar uma imagem: o logo da empresa, um aviso, uma foto…

- **Imagem geral**: aba **Sistema → Tela de descanso geral** → *Escolher imagem…*. Vale para todas as TVs e monitores que usam a geral (o padrão).
- **Por TV/monitor**: aba **Telas**, cartão *Tela de descanso*, para a TV selecionada no topo: **Usar a geral**, **Imagem própria** (escolha uma só para ela) ou **Tela padrão** (sem imagem).
- **Encaixe**: *Preencher* ocupa a tela toda (pode cortar as bordas) e *Imagem inteira* mostra tudo (pode sobrar faixa preta).

Qualquer imagem serve (JPG, PNG, WebP, GIF, BMP). O app reduz para Full HD (1920×1080, JPEG) antes de enviar. Vale na hora, sem precisar salvar as telas, e também funciona pela página web. Os monitores do PC trocam de imagem na hora. As Fire TVs recebem pela rede: se uma estiver desligada, ela recebe sozinha quando voltar a ficar online. A Fire TV precisa do app **1.1.0** ou mais novo. Com o app antigo, o PC avisa para atualizá-lo (`deploy-tv.ps1` ou o APK do Download). Com a imagem na tela, o botão **☰** do controle continua mostrando o IP e o código.

As imagens ficam em `%APPDATA%\tv-painel-controle\descanso\` (as trocadas são apagadas) e, na Fire TV, na pasta do app.

### 8. Iniciar com o Windows

Ligado pelo instalador ou, depois, na aba **Sistema** → *Abrir o TV Painel quando o Windows ligar*. A opção usa a entrada *TV Painel Controle* em `HKCU\Software\Microsoft\Windows\CurrentVersion\Run`, que também aparece no *Gerenciador de Tarefas → Aplicativos de inicialização*. Se ela for desativada por lá, a aba Sistema avisa; ligar de novo pela aba reativa.

### 9. Versões e atualização (GitHub Releases)

As versões são publicadas nas **Releases deste mesmo repositório** (público): o app do PC se atualiza por elas sem token, e qualquer pessoa baixa o `.exe` pelos links da seção *Download*. O GitHub Actions publica com o token automático dele: não há token nem secret para configurar.

**Lançar uma versão** (no PC de desenvolvimento; não precisa do `gh` nem de token):

```powershell
git add -A; git commit -m "feat: o que mudou"                    # 1. salve as mudanças no git
scripts\release-pc.ps1 -Bump minor -Notes "O que mudou"          # 2. sobe a versão, testa, cria a tag e envia
```

O `release-pc.ps1` sobe a versão (`patch`: `1.1.0` → `1.1.1`; `-Bump minor` → `1.2.0`; `-Bump major` → `2.0.0`), roda os testes, faz o commit e a tag `vX.Y.Z` (com as novidades na mensagem) e envia ao GitHub. A tag dispara o **GitHub Actions** (*Actions → Release*, uns 10 minutos), que:

1. roda os testes do app da TV e gera o APK;
2. roda os testes do app do PC e gera o instalador e o portátil;
3. publica a release `vX.Y.Z` (aba *Releases* deste repositório) com `TV-Painel-Controle-Setup.exe`, `TV-Painel-Controle.exe`, `TV-Painel-FireTV.apk` e o `latest.yml` (o arquivo que o app consulta).

Se o Actions falhar depois da tag enviada, corrija e rode de novo em *Actions → Release → Run workflow* informando a tag.

**No PC controlador:** o app procura versão nova sozinho (1 minuto depois de abrir e a cada 6 horas) e avisa na bandeja. Em **Sistema → Atualizações**, *Atualizar agora* baixa o instalador (o app confere o `sha512` publicado), fecha, instala em silêncio e abre de novo. Leva cerca de 1 minuto. Pela página web, ela recarrega sozinha quando o app volta e pede a senha de novo. A atualização mantém o *Iniciar com o Windows*, o firewall e todas as configurações.

- Só funciona no app instalado pelo instalador. O `npm start` e o portátil mostram *INDISPONÍVEL* (o portátil se atualiza baixando o novo pelo link).
- O endereço de onde baixar vem embutido no instalador. Pela página web não dá para trocá-lo.
- O app não instala versões mais antigas do que a instalada.
- **Vindo da versão 1.0.x (que pedia token):** se o token estiver cadastrado, ela já acha a versão nova. Senão, instale uma vez o `TV-Painel-Controle-Setup.exe` pelo link de *Download*, por cima: as configurações ficam e daí em diante ele atualiza sem token.
- **App da Fire TV:** a versão vai no `tv-app/app/build.gradle` (`versionCode` e `versionName`; suba os dois a cada mudança no app da TV). Para atualizar, instale o `TV-Painel-Android.apk` novo por cima. O `TV-Painel-FireTV.apk` é o mesmo arquivo, com o nome antigo.
- **Assinatura do APK:** o Actions assina com a chave do secret `TV_KEYSTORE_BASE64` (o `%USERPROFILE%\.android\debug.keystore` do PC de desenvolvimento, em base64). Sem o secret, o APK da release não atualiza por cima do já instalado. Guarde uma cópia dessa chave e nunca a coloque no repositório.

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
| POST | `/api/idle` | `{ "id": "<32 hex>", "fit": "cover", "data": "<JPEG em base64>" }` — tela de descanso (até 4 MB); `id` e `data` `null` voltam à tela padrão. O `/api/status` devolve `idle: { id, fit }` |

Outras ferramentas também podem mandar a TV mostrar algo. Por exemplo, um alerta do monitoramento pode chamar `/api/show`.

> **Segurança:** a API usa HTTP sem criptografia dentro da rede local. O código protege contra uso acidental ou casual, mas alguém capturando o tráfego da LAN consegue lê-lo. Mantenha a TV numa rede interna, nunca exposta à internet.

## Testes

```powershell
cd pc-app; npm test             # config, cliente HTTP, rodízio, página web, senha, inicialização, atualização, tela de descanso (node:test, com cobertura)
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
- **A TV pelo navegador não abre o endereço**: confira em **Sistema → TV pelo navegador** se está *LIGADA* e use o IP mostrado ali. Sem o instalador, libere a porta com
  `netsh advfirewall firewall add rule name="TV Painel Controle (TV pelo navegador)" dir=in action=allow protocol=TCP localport=8790 profile=domain,private`.
- **A TV pelo navegador fica com imagem preta ao transmitir**: o navegador daquela TV não decodifica o vídeo do WebRTC. Teste a qualidade *Fluido (720p)*. Se continuar, use o app numa Fire TV ligada à TV.
