package com.tvpainel.app;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.graphics.Color;
import android.graphics.drawable.GradientDrawable;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.util.Base64;
import android.util.Log;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.View;
import android.view.WindowManager;
import android.widget.FrameLayout;
import android.widget.TextView;

import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.RandomAccessFile;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;

import fi.iki.elonen.NanoHTTPD;

/** Tela única do app: painéis web + receptor de transmissão + servidor de comandos. */
public final class MainActivity extends Activity implements ApiRouter.Handler, CastController.Listener {

    private static final String TAG = "MainActivity";
    private static final long INFO_VISIBLE_MS = 20_000L;
    private static final long MESSAGE_VISIBLE_MS = 3_000L;
    private static final long UI_TIMEOUT_MS = 5_000L;
    private static final long GUIDE_VISIBLE_MS = 8_000L;
    private static final int GUIDE_COLOR = Color.rgb(63, 116, 255);
    private static final String IDLE_FILE = "descanso.jpg";

    private final Handler handler = new Handler(Looper.getMainLooper());
    private final Runnable hideInfo = this::hideOverlay;
    private final Runnable hideGuide = this::hideFitGuide;

    private ConfigStore store;
    private PanelController panels;
    private CastController cast;
    private CommandServer server;
    private TextView infoOverlay;
    private FitLayout stage;
    private FrameLayout fitGuide;
    private TextView fitGuideText;
    private String token;
    private String serverError;
    private AlertDialog autoStartDialog;
    private boolean awaitingAutoStart;
    private volatile boolean castActive;
    private volatile boolean foreground;
    /** Página da tela de descanso já montada (com a imagem em data: URL); null = tela padrão. */
    private volatile String idleHtml;
    private volatile String idleId;
    private volatile String idleFit = ApiRouter.IDLE_COVER;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON
                | WindowManager.LayoutParams.FLAG_FULLSCREEN
                | WindowManager.LayoutParams.FLAG_DRAWS_SYSTEM_BAR_BACKGROUNDS);
        // Sem isto, em celulares fica uma faixa preta sobre a página onde estava a barra de navegação.
        getWindow().setNavigationBarColor(Color.TRANSPARENT);

        store = new ConfigStore(this);
        token = store.getOrCreateToken();
        loadIdle();
        panels = new PanelController(this, store.loadConfig(), this::welcomeHtml);
        cast = new CastController(this, this);
        infoOverlay = buildOverlay();

        // Painéis e transmissão ficam no "palco", que aplica o ajuste horizontal/vertical.
        stage = new FitLayout(this);
        stage.setFit(store.loadFit());
        stage.addView(panels.view(), matchParent());
        stage.addView(cast.view(), matchParent());
        fitGuide = buildFitGuide();
        stage.addView(fitGuide, matchParent());

        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.BLACK);
        root.addView(stage, matchParent());
        FrameLayout.LayoutParams overlayParams = new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.WRAP_CONTENT, FrameLayout.LayoutParams.WRAP_CONTENT,
                Gravity.TOP | Gravity.END);
        overlayParams.setMargins(0, dp(16), dp(16), 0);
        root.addView(infoOverlay, overlayParams);
        cast.view().setVisibility(View.GONE);
        setContentView(root);

        startServer();
        panels.start();
        showInfo();
        if (!store.isAutoStartDeclined()) {
            offerAutoStart();
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        foreground = true;
        if (awaitingAutoStart) {
            awaitingAutoStart = false;
            if (AutoStart.needsPermission(this)) {
                showInfo();
            } else {
                showMessage("Tudo pronto: o TV Painel abre sozinho ao ligar");
            }
        }
    }

    /** Celulares e tablets: esconde também a barra de navegação (volta a sumir após o uso). */
    @Override
    @SuppressWarnings("deprecation")
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) {
            getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                    | View.SYSTEM_UI_FLAG_FULLSCREEN
                    | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                    | View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                    | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                    | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION);
        }
    }

    @Override
    protected void onPause() {
        foreground = false;
        panels.flushCookies();
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        handler.removeCallbacksAndMessages(null);
        if (autoStartDialog != null) {
            autoStartDialog.dismiss();
        }
        if (server != null) {
            server.stop();
        }
        cast.destroy();
        panels.destroy();
        super.onDestroy();
    }

    // ---- Controle remoto -------------------------------------------------------------------

    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        // Só teclas do controle físico passam por aqui (as do PC vão direto à WebView):
        // quem está na frente da TV volta a ter o teclado virtual.
        if (event.getAction() == KeyEvent.ACTION_DOWN) {
            panels.releaseRemoteMode();
        }
        int code = event.getKeyCode();
        if (!isAppKey(code)) {
            return super.dispatchKeyEvent(event);
        }
        if (event.getAction() == KeyEvent.ACTION_DOWN && event.getRepeatCount() == 0) {
            handleAppKey(code);
        }
        return true;
    }

    private static boolean isAppKey(int code) {
        return code == KeyEvent.KEYCODE_MENU
                || code == KeyEvent.KEYCODE_MEDIA_FAST_FORWARD
                || code == KeyEvent.KEYCODE_MEDIA_REWIND
                || code == KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE
                || code == KeyEvent.KEYCODE_BACK;
    }

    private void handleAppKey(int code) {
        switch (code) {
            case KeyEvent.KEYCODE_MENU:
                showInfo();
                offerAutoStart();
                break;
            case KeyEvent.KEYCODE_MEDIA_FAST_FORWARD:
                panels.step(1);
                break;
            case KeyEvent.KEYCODE_MEDIA_REWIND:
                panels.step(-1);
                break;
            case KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE: {
                boolean pause = !panels.isPaused();
                panels.setPaused(pause);
                showMessage(pause ? "Rodízio pausado" : "Rodízio retomado");
                break;
            }
            case KeyEvent.KEYCODE_BACK:
                handleBack();
                break;
            default:
                break;
        }
    }

    /** BACK nunca fecha o app (modo quiosque); use o botão Home para sair. */
    private void handleBack() {
        if (castActive) {
            cast.stop();
            return;
        }
        if (!panels.goBack()) {
            showInfo();
        }
    }

    // ---- API (chamada pelas threads do servidor HTTP) --------------------------------------

    @Override
    public JSONObject status() throws Exception {
        return MainThread.call(() -> {
            JSONObject json = panels.status();
            json.put("casting", castActive);
            JSONObject castStats = cast.latestStats();
            json.put("castStats", castActive && castStats != null ? castStats : JSONObject.NULL);
            json.put("ip", NetUtil.localIpv4());
            json.put("display", stage.getFit().toJson());
            json.put("version", BuildConfig.VERSION_NAME);
            json.put("idle", new JSONObject()
                    .put("id", idleId == null ? JSONObject.NULL : idleId)
                    .put("fit", idleFit));
            return json;
        }, UI_TIMEOUT_MS);
    }

    @Override
    public void applyConfig(PanelConfig config) throws Exception {
        MainThread.call(() -> {
            store.saveConfig(config);
            panels.apply(config);
            bringToFront();
            int count = config.getScreens().size();
            showMessage("Telas atualizadas (" + count + (count == 1 ? " tela)" : " telas)"));
            return null;
        }, UI_TIMEOUT_MS);
    }

    @Override
    public void showUrl(String url) throws Exception {
        MainThread.call(() -> {
            if (castActive) {
                cast.stop();
            }
            panels.showUrl(url);
            bringToFront();
            return null;
        }, UI_TIMEOUT_MS);
    }

    @Override
    public void resume() throws Exception {
        MainThread.call(() -> {
            panels.resume();
            return null;
        }, UI_TIMEOUT_MS);
    }

    @Override
    public void reload() throws Exception {
        MainThread.call(() -> {
            panels.reload();
            return null;
        }, UI_TIMEOUT_MS);
    }

    @Override
    public void step(int delta) throws Exception {
        MainThread.call(() -> {
            panels.step(delta);
            return null;
        }, UI_TIMEOUT_MS);
    }

    @Override
    public void setPaused(boolean paused) throws Exception {
        MainThread.call(() -> {
            panels.setPaused(paused);
            showMessage(paused ? "Rodízio pausado" : "Rodízio retomado");
            return null;
        }, UI_TIMEOUT_MS);
    }

    @Override
    public void showScreen(int index) throws Exception {
        MainThread.call(() -> {
            if (castActive) {
                cast.stop();
            }
            panels.showScreen(index);
            bringToFront();
            return null;
        }, UI_TIMEOUT_MS);
    }

    @Override
    public JSONObject paneFrame(int pane) throws Exception {
        View view = MainThread.call(() -> panels.visiblePaneView(pane), UI_TIMEOUT_MS);
        return FrameGrabber.capture(this, view);
    }

    @Override
    public void paneInput(PaneInput input) throws Exception {
        if (PaneInput.TAP.equals(input.action) && tapLikeAFinger(input)) {
            return;
        }
        MainThread.call(() -> {
            boolean wasPaused = panels.isPaused();
            panels.applyInput(input);
            if (!wasPaused) {
                showMessage("Rodízio pausado — controle pelo PC");
            }
            return null;
        }, UI_TIMEOUT_MS);
    }

    /**
     * Toque real (injetado na janela, como um dedo). Roda na thread do servidor.
     *
     * @return false se o sistema recusou — aí o chamador usa o toque por JavaScript
     */
    private boolean tapLikeAFinger(PaneInput input) throws Exception {
        float[] point = MainThread.call(() -> {
            boolean wasPaused = panels.isPaused();
            float[] screenPoint = panels.prepareTap(input);
            if (!wasPaused) {
                showMessage("Rodízio pausado — controle pelo PC");
            }
            return screenPoint;
        }, UI_TIMEOUT_MS);
        try {
            TouchInjector.tap(point[0], point[1]);
            return true;
        } catch (SecurityException e) {
            Log.w(TAG, "Injeção de toque recusada; usando clique por JavaScript", e);
            return false;
        }
    }

    @Override
    public JSONObject paneCopy(int pane) throws Exception {
        CountDownLatch done = new CountDownLatch(1);
        AtomicReference<String> text = new AtomicReference<>("");
        MainThread.call(() -> {
            panels.selectedText(pane, value -> {
                text.set(value);
                done.countDown();
            });
            return null;
        }, UI_TIMEOUT_MS);
        if (!done.await(UI_TIMEOUT_MS, TimeUnit.MILLISECONDS)) {
            throw new TvException("A TV não respondeu ao copiar.");
        }
        return new JSONObject().put("text", text.get());
    }

    @Override
    public String acceptCastOffer(String sdp) throws Exception {
        MainThread.post(this::bringToFront);
        return cast.acceptOffer(sdp);
    }

    @Override
    public void stopCast() {
        cast.stop();
    }

    @Override
    public DisplayFit displayFit() throws Exception {
        return MainThread.call(() -> stage.getFit(), UI_TIMEOUT_MS);
    }

    @Override
    public void applyDisplayFit(DisplayFit fit, boolean showGuide) throws Exception {
        MainThread.call(() -> {
            store.saveFit(fit);
            stage.setFit(fit);
            if (showGuide) {
                showFitGuide(fit);
            } else {
                hideFitGuide();
            }
            return null;
        }, UI_TIMEOUT_MS);
    }

    @Override
    public void applyIdle(String id, String fit, String base64) throws Exception {
        // Decodifica e grava aqui, na thread do servidor: a UI só troca a página.
        File file = new File(getFilesDir(), IDLE_FILE);
        String html = null;
        if (id == null) {
            if (file.exists() && !file.delete()) {
                Log.w(TAG, "Não foi possível apagar a imagem de descanso antiga");
            }
        } else {
            byte[] bytes;
            try {
                bytes = Base64.decode(base64, Base64.DEFAULT);
            } catch (IllegalArgumentException e) {
                throw new IllegalArgumentException("Imagem em base64 inválida.");
            }
            if (!isJpeg(bytes)) {
                throw new IllegalArgumentException("A imagem precisa ser JPEG.");
            }
            writeAtomically(file, bytes);
            html = idlePage(Base64.encodeToString(bytes, Base64.NO_WRAP), fit);
        }
        store.saveIdle(id, fit);
        idleId = id;
        idleFit = fit;
        idleHtml = html;
        MainThread.call(() -> {
            panels.refreshWelcome();
            return null;
        }, UI_TIMEOUT_MS);
    }

    @Override
    public void onCastActive(boolean active) {
        castActive = active;
        cast.view().setVisibility(active ? View.VISIBLE : View.GONE);
        panels.setCastMode(active);
    }

    // ---- Auxiliares --------------------------------------------------------------------------

    private void startServer() {
        ApiRouter router = new ApiRouter(token, this, BuildConfig.VERSION_NAME, System::currentTimeMillis);
        server = new CommandServer(CommandServer.PORT, router);
        try {
            server.start(NanoHTTPD.SOCKET_READ_TIMEOUT, true);
        } catch (IOException e) {
            Log.e(TAG, "Não foi possível abrir a porta " + CommandServer.PORT, e);
            serverError = "ERRO: porta " + CommandServer.PORT + " ocupada — controle pelo PC indisponível";
            server = null;
        }
    }

    /** Traz o app para frente se alguém saiu dele (exige SYSTEM_ALERT_WINDOW via adb no Android 10+). */
    private void bringToFront() {
        if (foreground) {
            return;
        }
        Intent intent = new Intent(this, MainActivity.class)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_REORDER_TO_FRONT);
        startActivity(intent);
    }

    /** Leva o usuário à permissão que faz o app abrir sozinho; não faz nada se já está liberada. */
    private void offerAutoStart() {
        if (!AutoStart.needsPermission(this) || (autoStartDialog != null && autoStartDialog.isShowing())) {
            return;
        }
        autoStartDialog = new AlertDialog.Builder(this, android.R.style.Theme_Material_Dialog_Alert)
                .setTitle("Abrir sozinho ao ligar")
                .setMessage("Falta só uma permissão para o TV Painel abrir sozinho quando o aparelho ligar"
                        + " e quando o PC mandar algo.\n\nNa próxima tela, escolha \"TV Painel\" na lista, ligue a chave"
                        + " e volte para cá.")
                .setPositiveButton("Ativar", (dialog, which) -> {
                    store.saveAutoStartDeclined(false);
                    awaitingAutoStart = AutoStart.openSettings(this);
                    if (!awaitingAutoStart) {
                        // Sem a tela de ajustes, perguntar de novo a cada abertura não ajuda.
                        store.saveAutoStartDeclined(true);
                        showOverlay("Este aparelho não tem essa tela de ajustes: libere pelo PC com deploy-tv.ps1",
                                INFO_VISIBLE_MS);
                    }
                })
                .setNegativeButton("Agora não", (dialog, which) -> store.saveAutoStartDeclined(true))
                .create();
        autoStartDialog.show();
        autoStartDialog.getButton(AlertDialog.BUTTON_POSITIVE).requestFocus();
    }

    private String infoText() {
        String base = "TV Painel  •  " + NetUtil.localIpv4() + ":" + CommandServer.PORT
                + "  •  Código " + token;
        if (AutoStart.needsPermission(this)) {
            base += "\nAbertura automática desligada: toque aqui ou aperte ☰ para ativar";
        }
        return serverError == null ? base : base + "\n" + serverError;
    }

    private void showInfo() {
        showOverlay(infoText(), INFO_VISIBLE_MS);
    }

    private void showMessage(String text) {
        showOverlay(text, MESSAGE_VISIBLE_MS);
    }

    private void hideOverlay() {
        infoOverlay.setVisibility(View.GONE);
    }

    private void showOverlay(String text, long durationMs) {
        infoOverlay.setText(text);
        infoOverlay.setVisibility(View.VISIBLE);
        handler.removeCallbacks(hideInfo);
        handler.postDelayed(hideInfo, durationMs);
    }

    /** Carrega a imagem salva; se o arquivo sumiu, volta à tela padrão (o PC reenvia). */
    private void loadIdle() {
        String id = store.loadIdleId();
        idleFit = store.loadIdleFit();
        File file = new File(getFilesDir(), IDLE_FILE);
        if (id == null || !file.isFile()) {
            idleId = null;
            idleHtml = null;
            return;
        }
        try (RandomAccessFile input = new RandomAccessFile(file, "r")) {
            byte[] bytes = new byte[(int) input.length()];
            input.readFully(bytes);
            idleHtml = idlePage(Base64.encodeToString(bytes, Base64.NO_WRAP), idleFit);
            idleId = id;
        } catch (IOException e) {
            Log.w(TAG, "Imagem de descanso ilegível; usando a tela padrão", e);
            idleId = null;
            idleHtml = null;
        }
    }

    private static boolean isJpeg(byte[] bytes) {
        return bytes.length > 3 && (bytes[0] & 0xFF) == 0xFF && (bytes[1] & 0xFF) == 0xD8 && (bytes[2] & 0xFF) == 0xFF;
    }

    private static void writeAtomically(File file, byte[] bytes) throws IOException {
        File tmp = new File(file.getPath() + ".tmp");
        try (FileOutputStream output = new FileOutputStream(tmp)) {
            output.write(bytes);
            output.getFD().sync();
        }
        if (!tmp.renameTo(file)) {
            throw new IOException("Não foi possível salvar a imagem de descanso.");
        }
    }

    /** base64 já validado (só A-Z a-z 0-9 + / =) e fit é cover/contain: nada vira HTML. */
    private static String idlePage(String base64, String fit) {
        String objectFit = ApiRouter.IDLE_CONTAIN.equals(fit) ? "contain" : "cover";
        return "<!doctype html><html><head><meta charset='utf-8'>"
                + "<meta name='viewport' content='width=device-width,initial-scale=1'><style>"
                + "html,body{margin:0;height:100%;background:#000;overflow:hidden}"
                + "img{display:block;width:100vw;height:100vh;object-fit:" + objectFit + "}"
                + "</style></head><body><img alt='' src='data:image/jpeg;base64," + base64 + "'></body></html>";
    }

    private String welcomeHtml() {
        String idle = idleHtml;
        if (idle != null) {
            return idle;
        }
        return "<!doctype html><html><head><meta charset='utf-8'>"
                + "<meta name='viewport' content='width=device-width,initial-scale=1'><style>"
                + "body{margin:0;height:100vh;display:flex;align-items:center;justify-content:center;"
                + "background:radial-gradient(circle at 30% 20%,#1a2433,#0b0e13 70%);color:#e7edf5;"
                + "font-family:sans-serif;text-align:center}"
                + "svg{width:21vw;height:auto;flex:none;margin-right:4.5vw}"
                + "h1{color:#4f8cff;font-size:4.2vw;margin:0 0 2vw;letter-spacing:-.05vw}"
                + "p{font-size:1.9vw;margin:.8vw;color:#a9b4c3}"
                + "b{color:#fff;font-size:2.4vw;letter-spacing:.2vw}</style></head><body>"
                + PaneView.readAsset(this, "logo.svg") + "<div>"
                + "<h1>TV Painel pronta</h1>"
                + "<p>Abra o app <b>TV Painel Controle</b> no PC e informe:</p>"
                + "<p>IP <b>" + NetUtil.localIpv4() + "</b> &nbsp; Porta <b>" + CommandServer.PORT + "</b></p>"
                + "<p>Código <b>" + token + "</b></p>"
                + "<p style='opacity:.6;margin-top:3vw'>☰ ou Voltar mostra o código • ⏪ ⏩ trocam a tela"
                + " • ⏯ pausa o rodízio</p>"
                + "</div></body></html>";
    }

    /** Moldura azul na borda da área visível: ajuste até ela encostar nas bordas da TV. */
    private FrameLayout buildFitGuide() {
        FrameLayout guide = new FrameLayout(this);
        GradientDrawable border = new GradientDrawable();
        border.setColor(Color.TRANSPARENT);
        border.setStroke(dp(6), GUIDE_COLOR);
        guide.setBackground(border);
        fitGuideText = new TextView(this);
        fitGuideText.setTextColor(Color.WHITE);
        fitGuideText.setTextSize(TypedValue.COMPLEX_UNIT_SP, 22);
        fitGuideText.setGravity(Gravity.CENTER);
        fitGuideText.setBackgroundColor(Color.argb(220, 15, 23, 42));
        fitGuideText.setPadding(dp(24), dp(14), dp(24), dp(14));
        guide.addView(fitGuideText, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.WRAP_CONTENT, FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.CENTER));
        guide.setVisibility(View.GONE);
        return guide;
    }

    private void showFitGuide(DisplayFit fit) {
        fitGuideText.setText("Ajuste da tela\nHorizontal " + fit.horizontal + "%  •  Vertical " + fit.vertical
                + "%\nA moldura azul deve encostar nas bordas da TV");
        fitGuide.setVisibility(View.VISIBLE);
        fitGuide.bringToFront();
        handler.removeCallbacks(hideGuide);
        handler.postDelayed(hideGuide, GUIDE_VISIBLE_MS);
    }

    private void hideFitGuide() {
        handler.removeCallbacks(hideGuide);
        fitGuide.setVisibility(View.GONE);
    }

    private TextView buildOverlay() {
        TextView view = new TextView(this);
        view.setTextColor(Color.WHITE);
        view.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16);
        view.setBackgroundColor(Color.argb(200, 15, 23, 42));
        view.setPadding(dp(16), dp(10), dp(16), dp(10));
        view.setVisibility(View.GONE);
        view.setOnClickListener(v -> offerAutoStart());
        view.setFocusable(false); // o controle remoto continua indo para as páginas
        return view;
    }

    private static FrameLayout.LayoutParams matchParent() {
        return new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT);
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }
}
