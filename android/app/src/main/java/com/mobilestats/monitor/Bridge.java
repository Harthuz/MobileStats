package com.mobilestats.monitor;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.provider.Settings;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;

import org.json.JSONObject;

import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.regex.Pattern;

/**
 * Ponte JavaScript ↔ Java. Expõe somente configuração, status e consultas à API.
 * Rede e coleta ficam no Java; o token nunca volta para o JavaScript.
 */
final class Bridge {

    private static final Pattern DEVICE_ID = Pattern.compile("[A-Za-z0-9_-]{1,100}");

    private final Activity activity;
    private final WebView webView;
    private final ExecutorService network = Executors.newFixedThreadPool(3);

    Bridge(Activity activity, WebView webView) {
        this.activity = activity;
        this.webView = webView;
    }

    @JavascriptInterface
    public String getStatus() {
        Context ctx = activity;
        try {
            LocalDb db = LocalDb.get(ctx);
            JSONObject o = new JSONObject();
            o.put("permission", UsageCollector.hasUsageAccess(ctx));
            o.put("endpoint", AppConfig.endpoint(ctx));
            o.put("deviceId", AppConfig.deviceId(ctx));
            o.put("tokenConfigured", AppConfig.hasToken(ctx));
            o.put("version", activity.getPackageManager()
                    .getPackageInfo(activity.getPackageName(), 0).versionName);
            o.put("timezone", java.util.TimeZone.getDefault().getID());
            o.put("lastCollectAt", AppConfig.lastCollectAt(ctx));
            o.put("lastCollectError", AppConfig.lastCollectError(ctx) == null ? JSONObject.NULL : AppConfig.lastCollectError(ctx));
            o.put("lastSyncAt", AppConfig.lastSyncAt(ctx));
            o.put("lastSyncError", AppConfig.lastSyncError(ctx) == null ? JSONObject.NULL : AppConfig.lastSyncError(ctx));
            o.put("pendingEvents", db.count("events", LocalDb.PENDING));
            o.put("pendingCoverage", db.count("coverage", LocalDb.PENDING));
            o.put("rejectedEvents", db.count("events", LocalDb.REJECTED));
            return o.toString();
        } catch (Exception e) {
            return "{\"error\":\"" + String.valueOf(e.getMessage()).replace("\"", "'") + "\"}";
        }
    }

    /** Retorna "" em caso de sucesso ou a mensagem de erro para exibir ao usuário. */
    @JavascriptInterface
    public String saveConfig(String endpoint, String deviceId, String token) {
        String url = endpoint == null ? "" : endpoint.trim().replaceAll("/+$", "");
        String device = deviceId == null ? "" : deviceId.trim();
        if (!url.startsWith("https://")) {
            return "O endpoint precisa começar com https://";
        }
        if (!DEVICE_ID.matcher(device).matches()) {
            return "ID do dispositivo inválido (use letras, números, _ ou -).";
        }
        try {
            AppConfig.save(activity, url, device, token == null ? null : token.trim());
            return "";
        } catch (Exception e) {
            return "Não foi possível salvar a configuração: " + e.getMessage();
        }
    }

    /**
     * Consulta a API de análise com o token do dispositivo e responde em window.onApi.
     * O destino é sempre o servidor configurado; a página só escolhe o caminho.
     */
    @JavascriptInterface
    public void request(int id, String method, String path, String body) {
        network.execute(() -> {
            long savedAt = 0;
            int code = -1;
            String text;
            try {
                String base = AppConfig.endpoint(activity);
                String token = AppConfig.token(activity);
                if (base.isEmpty() || token == null) {
                    text = "Configure o servidor e o token em Ajustes.";
                } else if (!"GET".equals(method) && !"PATCH".equals(method)) {
                    text = "Método não permitido.";
                } else {
                    String url = base + "/api/v1/" + path;
                    SyncClient.HttpResult r = SyncClient.request(method, url, token, body);
                    code = r.code;
                    text = r.body;
                    if ("GET".equals(method)) {
                        if (code == 200) {
                            ResponseCache.put(activity, url, text);
                        } else if (code < 0 || code >= 500) {
                            ResponseCache.Entry saved = ResponseCache.get(activity, url);
                            if (saved != null) {
                                code = 200;
                                text = saved.body;
                                savedAt = saved.savedAt;
                            }
                        }
                    }
                    if (code < 0) {
                        text = "Sem conexão com o servidor. Confira se o Tailscale está ligado no celular"
                                + " e se o computador está ativo.";
                    }
                }
            } catch (Exception e) {
                text = "Falha na consulta: " + e.getMessage();
            }
            String js = "window.onApi(" + id + "," + code + "," + JSONObject.quote(text) + "," + savedAt + ")";
            activity.runOnUiThread(() -> {
                if (!activity.isDestroyed()) {
                    webView.evaluateJavascript(js, null);
                }
            });
        });
    }

    void close() {
        network.shutdownNow();
    }

    @JavascriptInterface
    public void openUsageAccess() {
        activity.runOnUiThread(() ->
                activity.startActivity(new Intent(Settings.ACTION_USAGE_ACCESS_SETTINGS)));
    }

    @JavascriptInterface
    public void syncNow() {
        CycleRunner.runAsync(activity);
    }
}
