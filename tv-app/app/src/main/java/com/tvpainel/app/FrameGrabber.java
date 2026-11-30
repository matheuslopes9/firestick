package com.tvpainel.app;

import android.app.Activity;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Rect;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.util.Base64;
import android.view.PixelCopy;
import android.view.View;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;

/** Tira uma "foto" de um painel para o controle remoto do PC (JPEG em base64). */
final class FrameGrabber {

    private static final int MAX_WIDTH = 1280;
    private static final int JPEG_QUALITY = 72;
    private static final long COPY_TIMEOUT_MS = 3_000L;

    private FrameGrabber() {
    }

    /** Chamar fora da thread de UI (bloqueia esperando a cópia). */
    static JSONObject capture(Activity activity, View view) throws Exception {
        Bitmap full = copy(activity, view);
        if (full == null) {
            throw new TvException("Não foi possível capturar a imagem do painel.");
        }
        Bitmap frame = downscale(full);
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        frame.compress(Bitmap.CompressFormat.JPEG, JPEG_QUALITY, out);
        JSONObject json = new JSONObject()
                .put("mime", "image/jpeg")
                .put("width", frame.getWidth())
                .put("height", frame.getHeight())
                .put("data", Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP));
        frame.recycle();
        if (frame != full) {
            full.recycle();
        }
        return json;
    }

    private static Bitmap copy(Activity activity, View view) throws Exception {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Bitmap copied = pixelCopy(activity, view);
            if (copied != null) {
                return copied;
            }
        }
        return MainThread.call(() -> drawToBitmap(view), COPY_TIMEOUT_MS);
    }

    /** PixelCopy (API 26+) lê o que está de fato na tela, inclusive conteúdo acelerado por GPU. */
    private static Bitmap pixelCopy(Activity activity, View view) throws InterruptedException {
        AtomicReference<Bitmap> target = new AtomicReference<>();
        AtomicInteger result = new AtomicInteger(-1);
        CountDownLatch done = new CountDownLatch(1);
        Handler main = new Handler(Looper.getMainLooper());
        main.post(() -> {
            int width = view.getWidth();
            int height = view.getHeight();
            if (width == 0 || height == 0) {
                done.countDown();
                return;
            }
            int[] location = new int[2];
            view.getLocationInWindow(location);
            Bitmap bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888);
            target.set(bitmap);
            Rect source = new Rect(location[0], location[1], location[0] + width, location[1] + height);
            try {
                PixelCopy.request(activity.getWindow(), source, bitmap, code -> {
                    result.set(code);
                    done.countDown();
                }, main);
            } catch (IllegalArgumentException e) {
                done.countDown();
            }
        });
        boolean finished = done.await(COPY_TIMEOUT_MS, TimeUnit.MILLISECONDS);
        if (!finished || result.get() != PixelCopy.SUCCESS) {
            return null;
        }
        return target.get();
    }

    private static Bitmap drawToBitmap(View view) {
        if (view.getWidth() == 0 || view.getHeight() == 0) {
            return null;
        }
        Bitmap bitmap = Bitmap.createBitmap(view.getWidth(), view.getHeight(), Bitmap.Config.ARGB_8888);
        view.draw(new Canvas(bitmap));
        return bitmap;
    }

    private static Bitmap downscale(Bitmap source) {
        if (source.getWidth() <= MAX_WIDTH) {
            return source;
        }
        int height = Math.round(source.getHeight() * (MAX_WIDTH / (float) source.getWidth()));
        return Bitmap.createScaledBitmap(source, MAX_WIDTH, height, true);
    }
}
