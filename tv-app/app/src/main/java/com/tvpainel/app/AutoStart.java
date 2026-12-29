package com.tvpainel.app;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import android.util.Log;

/**
 * Permissão "Sobrepor a outros apps": sem ela, o Android 10+ não deixa o app abrir
 * sozinho ao ligar nem voltar para a frente quando o PC manda. Só o usuário pode
 * concedê-la (ou o adb, no deploy-tv.ps1); aqui o app leva até a tela certa.
 */
final class AutoStart {

    private static final String TAG = "AutoStart";

    private AutoStart() {
    }

    static boolean needsPermission(Context context) {
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && !Settings.canDrawOverlays(context);
    }

    /** @return false se o aparelho não tem essa tela de ajustes (algumas TVs). */
    static boolean openSettings(Activity activity) {
        Uri self = Uri.parse("package:" + activity.getPackageName());
        return open(activity, new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, self))
                || open(activity, new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION));
    }

    private static boolean open(Activity activity, Intent intent) {
        try {
            activity.startActivity(intent);
            return true;
        } catch (ActivityNotFoundException | SecurityException e) {
            Log.w(TAG, "Tela de permissão indisponível", e);
            return false;
        }
    }
}
