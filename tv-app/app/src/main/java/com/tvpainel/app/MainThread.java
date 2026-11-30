package com.tvpainel.app;

import android.os.Handler;
import android.os.Looper;

import java.util.concurrent.Callable;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.concurrent.atomic.AtomicReference;

/** Executa trabalho na thread de UI a partir das threads do servidor HTTP. */
final class MainThread {

    private static final Handler HANDLER = new Handler(Looper.getMainLooper());

    private MainThread() {
    }

    static void post(Runnable task) {
        HANDLER.post(task);
    }

    /** Roda {@code task} na UI e espera o resultado (ou lança a exceção original). */
    static <T> T call(Callable<T> task, long timeoutMs) throws Exception {
        if (Looper.myLooper() == Looper.getMainLooper()) {
            return task.call();
        }
        AtomicReference<T> result = new AtomicReference<>();
        AtomicReference<Exception> failure = new AtomicReference<>();
        CountDownLatch done = new CountDownLatch(1);
        HANDLER.post(() -> {
            try {
                result.set(task.call());
            } catch (Exception e) {
                failure.set(e);
            } finally {
                done.countDown();
            }
        });
        if (!done.await(timeoutMs, TimeUnit.MILLISECONDS)) {
            throw new TimeoutException("A TV demorou para responder.");
        }
        if (failure.get() != null) {
            throw failure.get();
        }
        return result.get();
    }
}
