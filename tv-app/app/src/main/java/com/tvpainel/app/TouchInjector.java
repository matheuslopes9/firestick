package com.tvpainel.app;

import android.app.Instrumentation;
import android.os.SystemClock;
import android.view.InputDevice;
import android.view.MotionEvent;

/**
 * Toque "de verdade" na janela do próprio app, pelo mesmo caminho de um dedo na tela.
 * Eventos montados à mão e entregues direto à WebView são ignorados pelo Chromium
 * (o foco não muda); injetados pela janela, funcionam — inclusive dentro de iframes.
 */
final class TouchInjector {

    private static final long PRESS_MS = 50L;

    private TouchInjector() {
    }

    /**
     * Toca nas coordenadas de tela informadas. Bloqueia; NÃO chamar na thread de UI.
     *
     * @throws SecurityException se o sistema recusar a injeção (ex.: janela sem foco)
     */
    static void tap(float screenX, float screenY) throws InterruptedException {
        Instrumentation instrumentation = new Instrumentation();
        long downTime = SystemClock.uptimeMillis();
        send(instrumentation, downTime, downTime, MotionEvent.ACTION_DOWN, screenX, screenY);
        Thread.sleep(PRESS_MS);
        send(instrumentation, downTime, SystemClock.uptimeMillis(), MotionEvent.ACTION_UP, screenX, screenY);
    }

    private static void send(Instrumentation instrumentation, long downTime, long eventTime,
                             int action, float x, float y) {
        MotionEvent event = MotionEvent.obtain(downTime, eventTime, action, x, y, 0);
        event.setSource(InputDevice.SOURCE_TOUCHSCREEN);
        try {
            instrumentation.sendPointerSync(event);
        } finally {
            event.recycle();
        }
    }
}
