package com.tvpainel.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.util.Log;

/** Abre o TV Painel quando o aparelho liga e reabre depois que o app é atualizado. */
public final class BootReceiver extends BroadcastReceiver {

    private static final String TAG = "BootReceiver";

    /** Alguns aparelhos (HTC e TV boxes) avisam o "início rápido" só por esta ação. */
    private static final String QUICKBOOT = "android.intent.action.QUICKBOOT_POWERON";

    @Override
    public void onReceive(Context context, Intent intent) {
        String action = intent.getAction();
        if (!Intent.ACTION_BOOT_COMPLETED.equals(action)
                && !Intent.ACTION_MY_PACKAGE_REPLACED.equals(action)
                && !QUICKBOOT.equals(action)) {
            return;
        }
        try {
            Intent launch = new Intent(context, MainActivity.class)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            context.startActivity(launch);
        } catch (RuntimeException e) {
            Log.e(TAG, "Não foi possível abrir o app (" + action + ")", e);
        }
    }
}
