package com.mobilestats.monitor;

import android.content.Context;
import android.content.SharedPreferences;

import java.security.GeneralSecurityException;

/** Configuração e status persistidos em SharedPreferences. O token fica cifrado (TokenVault). */
final class AppConfig {

    static final String DEFAULT_ENDPOINT = "";
    static final String DEFAULT_DEVICE_ID = "phone-01";

    private static final String PREFS = "mobilestats";

    private AppConfig() {
    }

    private static SharedPreferences prefs(Context c) {
        return c.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    static String endpoint(Context c) {
        return prefs(c).getString("endpoint", DEFAULT_ENDPOINT);
    }

    static String deviceId(Context c) {
        return prefs(c).getString("device_id", DEFAULT_DEVICE_ID);
    }

    static boolean hasToken(Context c) {
        return prefs(c).contains("token_enc");
    }

    static String token(Context c) throws GeneralSecurityException {
        String stored = prefs(c).getString("token_enc", null);
        return stored == null ? null : TokenVault.decrypt(stored);
    }

    /** Salva a configuração. Um token nulo ou vazio mantém o token já salvo. */
    static void save(Context c, String endpoint, String deviceId, String token) throws GeneralSecurityException {
        SharedPreferences.Editor editor = prefs(c).edit()
                .putString("endpoint", endpoint)
                .putString("device_id", deviceId);
        if (token != null && !token.isEmpty()) {
            editor.putString("token_enc", TokenVault.encrypt(token));
        }
        editor.apply();
    }

    static void recordCollect(Context c, String error) {
        prefs(c).edit()
                .putLong("last_collect_at", System.currentTimeMillis())
                .putString("last_collect_error", error)
                .apply();
    }

    static void recordSync(Context c, String error) {
        SharedPreferences.Editor editor = prefs(c).edit()
                .putString("last_sync_error", error);
        if (error == null) {
            editor.putLong("last_sync_at", System.currentTimeMillis());
        }
        editor.apply();
    }

    static long lastCollectAt(Context c) {
        return prefs(c).getLong("last_collect_at", 0L);
    }

    static String lastCollectError(Context c) {
        return prefs(c).getString("last_collect_error", null);
    }

    static long lastSyncAt(Context c) {
        return prefs(c).getLong("last_sync_at", 0L);
    }

    static String lastSyncError(Context c) {
        return prefs(c).getString("last_sync_error", null);
    }
}
