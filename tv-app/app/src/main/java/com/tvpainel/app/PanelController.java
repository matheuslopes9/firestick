package com.tvpainel.app;

import android.content.Context;
import android.graphics.Color;
import android.os.Handler;
import android.os.Looper;
import android.view.View;
import android.webkit.CookieManager;
import android.widget.FrameLayout;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;

/**
 * Mostra as telas em rodízio. Cada tela tem um layout (tela cheia, lado a lado,
 * grade...) com um {@link PaneView} por espaço. Só usar na thread de UI.
 */
final class PanelController {

    interface WelcomePage {
        String html();
    }

    private static final int GAP_DP = 3;

    private final Context context;
    private final FrameLayout container;
    private final List<PaneView> panes = new ArrayList<>();
    private final WelcomePage welcomePage;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final Runnable rotateTask = this::rotateNext;
    private final Runnable reloadTask = this::periodicReload;
    private final Runnable renderTask = this::render;
    private final int gapPx;

    private PanelConfig config;
    private int index;
    private boolean paused;
    private boolean suspended;
    private PanelConfig.Screen override;

    PanelController(Context context, PanelConfig initialConfig, WelcomePage welcomePage) {
        this.context = context;
        this.config = initialConfig;
        this.welcomePage = welcomePage;
        this.gapPx = Math.round(GAP_DP * context.getResources().getDisplayMetrics().density);
        this.container = new FrameLayout(context);
        container.setBackgroundColor(Color.BLACK);
        container.addOnLayoutChangeListener((v, l, t, r, b, oldL, oldT, oldR, oldB) -> {
            if (r - l != oldR - oldL || b - t != oldB - oldT) {
                handler.post(renderTask); // fora do passe de layout atual
            }
        });
    }

    View view() {
        return container;
    }

    void start() {
        render();
        scheduleRotate();
        scheduleReload();
    }

    void apply(PanelConfig newConfig) {
        config = newConfig;
        index = 0;
        paused = false;
        override = null;
        start();
    }

    /** Mostra uma URL avulsa em tela cheia até alguém pedir para voltar ao rodízio. */
    void showUrl(String url) {
        override = PanelConfig.Screen.single(url);
        render();
        scheduleRotate();
    }

    void showScreen(int screenIndex) {
        if (screenIndex < 0 || screenIndex >= config.getScreens().size()) {
            throw new IllegalArgumentException("Tela " + (screenIndex + 1) + " não existe.");
        }
        override = null;
        index = screenIndex;
        render();
        scheduleRotate();
    }

    void resume() {
        override = null;
        paused = false;
        render();
        scheduleRotate();
    }

    void step(int delta) {
        int size = config.getScreens().size();
        if (size == 0) {
            return;
        }
        override = null;
        index = ((index + delta) % size + size) % size; // Math.floorMod exige API 24
        render();
        scheduleRotate();
    }

    void setPaused(boolean value) {
        paused = value;
        scheduleRotate();
    }

    boolean isPaused() {
        return paused;
    }

    /**
     * Enquanto a tela do PC está sendo exibida: timers parados, painéis escondidos e
     * pausados — o Firestick fica livre para decodificar o vídeo.
     */
    void setCastMode(boolean active) {
        suspended = active;
        container.setVisibility(active ? View.INVISIBLE : View.VISIBLE);
        for (PaneView pane : panes) {
            if (active) {
                pane.pause();
            } else {
                pane.resume();
            }
        }
        scheduleRotate();
        scheduleReload();
    }

    /** View do painel {@code index} da tela atual (para capturar a imagem). */
    View visiblePaneView(int index) {
        return visiblePane(index).view();
    }

    /** Aplica um comando do controle remoto. Pausa o rodízio para a tela não trocar no meio do login. */
    void applyInput(PaneInput input) {
        PaneView pane = visiblePane(input.pane);
        setPaused(true);
        switch (input.action) {
            case PaneInput.TAP:
                pane.jsTap(input.x, input.y); // normalmente o toque vem por prepareTap + TouchInjector
                break;
            case PaneInput.TEXT:
                pane.typeText(input.text);
                break;
            case PaneInput.KEY:
                pane.pressKey(input.keyCode, input.metaState);
                break;
            case PaneInput.SCROLL:
                pane.wheel(input.x, input.y, input.notches);
                break;
            case PaneInput.BACK:
                pane.goBack();
                break;
            case PaneInput.RELOAD:
                pane.reload();
                break;
            default:
                throw new IllegalArgumentException("Ação de controle desconhecida.");
        }
    }

    /** Pausa o rodízio e devolve o ponto de tela do toque no painel (para injeção real). */
    float[] prepareTap(PaneInput input) {
        PaneView pane = visiblePane(input.pane);
        setPaused(true);
        return pane.prepareTap(input.x, input.y);
    }

    /** Texto selecionado no painel (para o Ctrl+C do PC). Resultado chega na thread de UI. */
    void selectedText(int paneIndex, android.webkit.ValueCallback<String> callback) {
        visiblePane(paneIndex).selectedText(callback);
    }

    /** Controle físico da TV em uso: os painéis voltam a aceitar o teclado virtual. */
    void releaseRemoteMode() {
        for (PaneView pane : panes) {
            pane.releaseRemoteMode();
        }
    }

    private PaneView visiblePane(int index) {
        PanelConfig.Screen screen = currentScreen();
        int count = screen == null ? 0 : screen.getPanes().size();
        if (index < 0 || index >= count || index >= panes.size()) {
            throw new IllegalArgumentException("O painel " + (char) ('A' + Math.max(0, index)) + " não está na tela agora.");
        }
        return panes.get(index);
    }

    void reload() {
        for (PaneView pane : panes) {
            if (pane.view().getVisibility() == View.VISIBLE) {
                pane.reload();
            }
        }
    }

    /** @return true se tratou o BACK (saiu da URL avulsa ou voltou página no painel em foco) */
    boolean goBack() {
        for (PaneView pane : panes) {
            if (pane.isFullscreen()) {
                return pane.goBack(); // primeiro sai da tela cheia da página
            }
        }
        if (override != null) {
            resume();
            return true;
        }
        for (PaneView pane : panes) {
            if (pane.hasFocus()) {
                return pane.goBack();
            }
        }
        return !panes.isEmpty() && panes.get(0).goBack();
    }

    JSONObject status() throws JSONException {
        PanelConfig.Screen screen = currentScreen();
        JSONArray urls = new JSONArray();
        if (screen != null) {
            for (PanelConfig.Pane pane : screen.getPanes()) {
                urls.put(pane.getUrl());
            }
        }
        return new JSONObject()
                .put("mode", override != null ? "url" : "panels")
                .put("paused", paused)
                .put("index", index)
                .put("screenCount", config.getScreens().size())
                .put("layout", screen == null ? JSONObject.NULL : screen.getLayout())
                .put("urls", urls)
                .put("config", config.toJson());
    }

    /** A tela de descanso mudou: se ela está à mostra (sem telas), redesenha. */
    void refreshWelcome() {
        if (currentScreen() == null) {
            render();
        }
    }

    void flushCookies() {
        CookieManager.getInstance().flush();
    }

    void destroy() {
        handler.removeCallbacksAndMessages(null);
        for (PaneView pane : panes) {
            pane.destroy();
        }
    }

    private PanelConfig.Screen currentScreen() {
        if (override != null) {
            return override;
        }
        List<PanelConfig.Screen> screens = config.getScreens();
        if (screens.isEmpty()) {
            return null;
        }
        return screens.get(Math.min(index, screens.size() - 1));
    }

    private void render() {
        PanelConfig.Screen screen = currentScreen();
        if (screen == null) {
            showWelcome();
            return;
        }
        int width = container.getWidth();
        int height = container.getHeight();
        if (width == 0 || height == 0) {
            return; // o listener de layout chama render() quando o tamanho existir
        }
        List<PanelConfig.Pane> paneConfigs = screen.getPanes();
        for (int i = 0; i < paneConfigs.size(); i++) {
            int[] box = Layouts.bounds(screen.getLayout(), i, width, height, gapPx);
            PaneView pane = paneAt(i);
            FrameLayout.LayoutParams params = new FrameLayout.LayoutParams(box[2], box[3]);
            params.leftMargin = box[0];
            params.topMargin = box[1];
            pane.view().setLayoutParams(params);
            pane.view().setVisibility(View.VISIBLE);
            PanelConfig.Pane paneConfig = paneConfigs.get(i);
            pane.show(paneConfig.getUrl(), paneConfig.effectiveZoom(), box[2]);
        }
        hidePanesFrom(paneConfigs.size());
    }

    private void showWelcome() {
        PaneView first = paneAt(0);
        first.view().setLayoutParams(new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        first.view().setVisibility(View.VISIBLE);
        first.showHtml(welcomePage.html());
        hidePanesFrom(1);
    }

    private PaneView paneAt(int position) {
        while (panes.size() <= position) {
            PaneView pane = new PaneView(context);
            panes.add(pane);
            container.addView(pane.view());
        }
        return panes.get(position);
    }

    private void hidePanesFrom(int first) {
        for (int i = first; i < panes.size(); i++) {
            panes.get(i).view().setVisibility(View.GONE);
            panes.get(i).clear();
        }
    }

    private void rotateNext() {
        step(1);
    }

    private void periodicReload() {
        reload();
        scheduleReload();
    }

    private void scheduleRotate() {
        handler.removeCallbacks(rotateTask);
        boolean rotating = !suspended && !paused && override == null && config.getScreens().size() > 1;
        if (rotating) {
            handler.postDelayed(rotateTask, config.getRotateSec() * 1000L);
        }
    }

    private void scheduleReload() {
        handler.removeCallbacks(reloadTask);
        if (!suspended && config.getReloadMin() > 0) {
            handler.postDelayed(reloadTask, config.getReloadMin() * 60_000L);
        }
    }
}
