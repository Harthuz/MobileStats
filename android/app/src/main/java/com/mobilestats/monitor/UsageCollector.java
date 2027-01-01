package com.mobilestats.monitor;

import android.app.AppOpsManager;
import android.app.usage.UsageEvents;
import android.app.usage.UsageStatsManager;
import android.content.Context;
import android.database.sqlite.SQLiteDatabase;
import android.os.Process;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.HashMap;
import java.util.Map;

/**
 * Coleta eventos do UsageStatsManager com queryEvents() e os grava no SQLite local.
 * Nunca interpreta falta de permissão como zero minutos: registra cobertura
 * 'no_permission' e uma mensagem de erro.
 */
final class UsageCollector {

    /** Reconsulta uma janela anterior ao checkpoint para recuperar eventos atrasados. */
    static final long OVERLAP_MS = 2 * 60_000L;
    /** Histórico pedido na primeira execução; o sistema pode ter menos. */
    static final long FIRST_RUN_MS = 7L * 24 * 60 * 60_000L;
    static final String CHECKPOINT_KEY = "checkpoint_ms";

    private UsageCollector() {
    }

    static boolean hasUsageAccess(Context ctx) {
        AppOpsManager ops = ctx.getSystemService(AppOpsManager.class);
        int mode = ops.unsafeCheckOpNoThrow(AppOpsManager.OPSTR_GET_USAGE_STATS,
                Process.myUid(), ctx.getPackageName());
        return mode == AppOpsManager.MODE_ALLOWED;
    }

    /** Executa uma coleta. Retorna a mensagem de erro, ou null em caso de sucesso. */
    static String collect(Context ctx, LocalDb db) {
        long now = System.currentTimeMillis();
        long checkpoint = db.getMetaLong(CHECKPOINT_KEY, 0L);

        if (!hasUsageAccess(ctx)) {
            db.insertCoverage(checkpoint == 0 ? now : checkpoint, now, "no_permission");
            String msg = "Permissão de acesso ao uso não concedida; nenhum dado coletado.";
            AppConfig.recordCollect(ctx, msg);
            return msg;
        }

        long start = checkpoint == 0 ? now - FIRST_RUN_MS : checkpoint - OVERLAP_MS;
        UsageStatsManager usm = ctx.getSystemService(UsageStatsManager.class);
        UsageEvents events;
        try {
            events = usm.queryEvents(start, now);
        } catch (SecurityException e) {
            db.insertCoverage(start, now, "no_permission");
            String msg = "Sistema negou a consulta de eventos: " + e.getMessage();
            AppConfig.recordCollect(ctx, msg);
            return msg;
        }
        if (events == null) {
            db.insertCoverage(start, now, "failure");
            String msg = "queryEvents retornou nulo.";
            AppConfig.recordCollect(ctx, msg);
            return msg;
        }

        String deviceId = AppConfig.deviceId(ctx);
        SQLiteDatabase sq = db.getWritableDatabase();
        sq.beginTransaction();
        try {
            Map<String, Integer> ordinals = new HashMap<>();
            long earliest = -1L;
            UsageEvents.Event ev = new UsageEvents.Event();
            while (events.hasNextEvent()) {
                events.getNextEvent(ev); // copia os campos agora: o objeto é reutilizado
                String type = typeName(ev.getEventType());
                if (type == null) {
                    continue;
                }
                long ts = ev.getTimeStamp();
                String pkg = ev.getPackageName() == null ? "" : ev.getPackageName();
                String cls = ev.getClassName();
                String base = deviceId + "|" + ts + "|" + pkg + "|" + (cls == null ? "" : cls) + "|" + type;
                int ordinal = ordinals.getOrDefault(base, 0) + 1;
                ordinals.put(base, ordinal);
                String eventId = sha256(base + "|" + ordinal);
                db.insertEvent(eventId, deviceId, pkg, cls, type, ts);
                if (earliest < 0 || ts < earliest) {
                    earliest = ts;
                }
            }

            // Primeira execução: a cobertura começa no evento mais antigo devolvido pelo sistema,
            // sem afirmar que o período anterior estava completo.
            long coverageStart = checkpoint == 0 ? (earliest >= 0 ? earliest : now) : start;
            db.insertCoverage(coverageStart, now, "ok");
            db.setMetaLong(CHECKPOINT_KEY, now);
            sq.setTransactionSuccessful();
        } catch (RuntimeException e) {
            String msg = "Falha ao gravar eventos: " + e.getMessage();
            AppConfig.recordCollect(ctx, msg);
            return msg;
        } finally {
            sq.endTransaction();
        }
        AppConfig.recordCollect(ctx, null);
        return null;
    }

    /** Converte o tipo do UsageEvents para o nome usado na API. */
    static String typeName(int type) {
        switch (type) {
            case UsageEvents.Event.MOVE_TO_FOREGROUND:
                return "ACTIVITY_RESUMED";
            case UsageEvents.Event.MOVE_TO_BACKGROUND:
                return "ACTIVITY_PAUSED";
            case UsageEvents.Event.ACTIVITY_STOPPED:
                return "ACTIVITY_STOPPED";
            case UsageEvents.Event.SCREEN_INTERACTIVE:
                return "SCREEN_INTERACTIVE";
            case UsageEvents.Event.SCREEN_NON_INTERACTIVE:
                return "SCREEN_NON_INTERACTIVE";
            case UsageEvents.Event.KEYGUARD_SHOWN:
                return "KEYGUARD_SHOWN";
            case UsageEvents.Event.KEYGUARD_HIDDEN:
                return "KEYGUARD_HIDDEN";
            case UsageEvents.Event.DEVICE_SHUTDOWN:
                return "DEVICE_SHUTDOWN";
            case UsageEvents.Event.DEVICE_STARTUP:
                return "DEVICE_STARTUP";
            default:
                return null; // os demais eventos não são coletados
        }
    }

    static String sha256(String text) {
        try {
            byte[] digest = MessageDigest.getInstance("SHA-256").digest(text.getBytes(StandardCharsets.UTF_8));
            StringBuilder sb = new StringBuilder(digest.length * 2);
            for (byte b : digest) {
                sb.append(String.format("%02x", b));
            }
            return sb.toString();
        } catch (java.security.NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }
}
