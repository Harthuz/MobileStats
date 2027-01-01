package com.mobilestats.monitor;

import android.content.Context;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.TimeZone;

import javax.net.ssl.HttpsURLConnection;

/**
 * Envia eventos e cobertura em lotes de até 500 itens, com autenticação, timeout,
 * retry com backoff e confirmação do servidor. Itens só são marcados como enviados
 * depois que o servidor os confirma.
 */
final class SyncClient {

    static final int BATCH_SIZE = 500;
    private static final int MAX_ATTEMPTS = 3;
    private static final int CONNECT_TIMEOUT_MS = 15_000;
    private static final int READ_TIMEOUT_MS = 30_000;

    private SyncClient() {
    }

    /** Sincroniza tudo que está pendente. Retorna a mensagem de erro, ou null em caso de sucesso. */
    static String syncAll(Context ctx, LocalDb db) {
        String token;
        try {
            token = AppConfig.token(ctx);
        } catch (GeneralSecurityException e) {
            return "Não foi possível ler o token no Keystore.";
        }
        if (token == null) {
            return "Token não configurado.";
        }
        String base = AppConfig.endpoint(ctx);
        if (base.isEmpty()) {
            return "Servidor não configurado.";
        }
        String device = AppConfig.deviceId(ctx);
        String tz = TimeZone.getDefault().getID();
        try {
            String err = syncEvents(base, token, device, tz, db);
            if (err != null) {
                return err;
            }
            return syncCoverage(base, token, device, db);
        } catch (Exception e) {
            return "Erro na sincronização: " + e.getMessage();
        }
    }

    private static String syncEvents(String base, String token, String device, String tz, LocalDb db)
            throws Exception {
        while (true) {
            List<LocalDb.EventRow> batch = db.pendingEvents(BATCH_SIZE);
            if (batch.isEmpty()) {
                return null;
            }
            JSONArray events = new JSONArray();
            List<String> sentIds = new ArrayList<>();
            for (LocalDb.EventRow row : batch) {
                JSONObject o = new JSONObject();
                o.put("event_id", row.eventId);
                o.put("package_name", row.pkg);
                o.put("activity_class", row.cls == null ? JSONObject.NULL : row.cls);
                o.put("event_type", row.type);
                o.put("timestamp_utc", Instant.ofEpochMilli(row.tsMs).toString());
                events.put(o);
                sentIds.add(row.eventId);
            }
            JSONObject body = new JSONObject();
            body.put("device_id", device);
            body.put("timezone", tz);
            body.put("events", events);

            HttpResult r = postWithRetry(base + "/api/v1/usage/events", token, body.toString());
            if (r.code != 200) {
                return describeFailure(r);
            }
            JSONObject resp = new JSONObject(r.body);
            List<String> confirmed = new ArrayList<>();
            addAll(confirmed, resp.optJSONArray("accepted"));
            addAll(confirmed, resp.optJSONArray("duplicate"));
            List<String> rejected = new ArrayList<>();
            JSONArray rejectedArr = resp.optJSONArray("rejected");
            if (rejectedArr != null) {
                for (int i = 0; i < rejectedArr.length(); i++) {
                    JSONObject item = rejectedArr.getJSONObject(i);
                    rejected.add(item.optString("event_id"));
                    db.markEvents(List.of(item.optString("event_id")), LocalDb.REJECTED,
                            item.optString("reason", "rejeitado"));
                }
            }
            db.markEvents(confirmed, LocalDb.SYNCED, null);

            // Garante progresso: se o servidor não citou nenhum item do lote, para e informa.
            boolean acknowledged = false;
            for (String id : sentIds) {
                if (confirmed.contains(id) || rejected.contains(id)) {
                    acknowledged = true;
                    break;
                }
            }
            if (!acknowledged) {
                return "O servidor não confirmou os eventos do lote.";
            }
        }
    }

    private static String syncCoverage(String base, String token, String device, LocalDb db) throws Exception {
        while (true) {
            List<LocalDb.CoverageRow> batch = db.pendingCoverage(BATCH_SIZE);
            if (batch.isEmpty()) {
                return null;
            }
            JSONArray periods = new JSONArray();
            List<Long> ids = new ArrayList<>();
            for (LocalDb.CoverageRow row : batch) {
                JSONObject o = new JSONObject();
                o.put("start_at", Instant.ofEpochMilli(row.startMs).toString());
                o.put("end_at", Instant.ofEpochMilli(row.endMs).toString());
                o.put("status", row.status);
                periods.put(o);
                ids.add(row.id);
            }
            JSONObject body = new JSONObject();
            body.put("device_id", device);
            body.put("periods", periods);

            HttpResult r = postWithRetry(base + "/api/v1/usage/coverage", token, body.toString());
            if (r.code != 200) {
                return describeFailure(r);
            }
            db.markCoverage(ids);
        }
    }

    private static void addAll(List<String> out, JSONArray arr) throws Exception {
        if (arr == null) {
            return;
        }
        for (int i = 0; i < arr.length(); i++) {
            out.add(arr.getString(i));
        }
    }

    private static String describeFailure(HttpResult r) {
        if (r.code == 401 || r.code == 403) {
            return "Servidor recusou o token (HTTP " + r.code + ").";
        }
        if (r.code < 0) {
            return "Falha de rede: " + r.body;
        }
        return "Servidor respondeu HTTP " + r.code + ".";
    }

    /** Tenta até MAX_ATTEMPTS vezes em erro de rede ou 5xx, com backoff exponencial. */
    private static HttpResult postWithRetry(String url, String token, String json) throws InterruptedException {
        HttpResult last = null;
        for (int attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
            last = request("POST", url, token, json);
            if (last.code == 200 || (last.code >= 400 && last.code < 500)) {
                return last;
            }
            if (attempt < MAX_ATTEMPTS) {
                Thread.sleep(2000L << (attempt - 1));
            }
        }
        return last;
    }

    /** Uma requisição HTTPS autenticada. json nulo ou vazio = sem corpo. code < 0 = falha de rede. */
    static HttpResult request(String method, String url, String token, String json) {
        HttpURLConnection conn = null;
        try {
            conn = (HttpURLConnection) new URL(url).openConnection();
            if (!(conn instanceof HttpsURLConnection)) {
                return new HttpResult(-1, "apenas HTTPS é permitido");
            }
            // Validação de certificado permanece a padrão do Android; nada é desabilitado.
            conn.setRequestMethod(method);
            conn.setConnectTimeout(CONNECT_TIMEOUT_MS);
            conn.setReadTimeout(READ_TIMEOUT_MS);
            conn.setRequestProperty("Authorization", "Bearer " + token);
            conn.setRequestProperty("Content-Type", "application/json; charset=utf-8");
            if (json != null && !json.isEmpty()) {
                conn.setDoOutput(true);
                try (OutputStream out = conn.getOutputStream()) {
                    out.write(json.getBytes(StandardCharsets.UTF_8));
                }
            }
            int code = conn.getResponseCode();
            InputStream in = code >= 400 ? conn.getErrorStream() : conn.getInputStream();
            String body = in == null ? "" : readAll(in);
            return new HttpResult(code, body);
        } catch (IOException e) {
            return new HttpResult(-1, e.getClass().getSimpleName() + ": " + e.getMessage());
        } finally {
            if (conn != null) {
                conn.disconnect();
            }
        }
    }

    private static String readAll(InputStream in) throws IOException {
        try (InputStream src = in) {
            ByteArrayOutputStream buf = new ByteArrayOutputStream();
            byte[] chunk = new byte[4096];
            int n;
            while ((n = src.read(chunk)) != -1) {
                buf.write(chunk, 0, n);
            }
            return buf.toString(StandardCharsets.UTF_8.name());
        }
    }

    static final class HttpResult {
        final int code;
        final String body;

        HttpResult(int code, String body) {
            this.code = code;
            this.body = body;
        }
    }
}
