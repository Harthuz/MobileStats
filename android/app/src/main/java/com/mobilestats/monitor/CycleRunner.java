package com.mobilestats.monitor;

import android.content.Context;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;

/**
 * Uma rodada completa: coleta local e, se houver rede, sincronização.
 * Coleta e envio são separados: coleta mesmo offline.
 * Toda a execução ocorre fora da thread principal.
 */
final class CycleRunner {

    private static final Object LOCK = new Object();

    private CycleRunner() {
    }

    static void runAsync(Context ctx) {
        Context app = ctx.getApplicationContext();
        new Thread(() -> runBlocking(app), "mobilestats-cycle").start();
    }

    static void runBlocking(Context app) {
        synchronized (LOCK) {
            LocalDb db = LocalDb.get(app);
            UsageCollector.collect(app, db);
            if (!isOnline(app)) {
                AppConfig.recordSync(app, "Sem rede; eventos mantidos localmente.");
                return;
            }
            String err = SyncClient.syncAll(app, db);
            AppConfig.recordSync(app, err);
        }
    }

    static boolean isOnline(Context ctx) {
        ConnectivityManager cm = ctx.getSystemService(ConnectivityManager.class);
        Network network = cm.getActiveNetwork();
        if (network == null) {
            return false;
        }
        NetworkCapabilities caps = cm.getNetworkCapabilities(network);
        return caps != null && caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET);
    }
}
