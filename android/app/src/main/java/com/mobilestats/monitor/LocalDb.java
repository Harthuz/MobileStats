package com.mobilestats.monitor;

import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import android.database.sqlite.SQLiteOpenHelper;

import java.util.ArrayList;
import java.util.List;

/**
 * Persistência local em SQLite. Eventos e checkpoint são gravados na mesma transação.
 * sync_status: 0 = pendente, 1 = confirmado pelo servidor,
 * 2 = rejeitado pelo servidor (não será reenviado).
 */
final class LocalDb extends SQLiteOpenHelper {

    static final int PENDING = 0;
    static final int SYNCED = 1;
    static final int REJECTED = 2;

    private static LocalDb instance;

    static synchronized LocalDb get(Context context) {
        if (instance == null) {
            instance = new LocalDb(context.getApplicationContext());
        }
        return instance;
    }

    private LocalDb(Context context) {
        super(context, "monitor.db", null, 1);
    }

    @Override
    public void onCreate(SQLiteDatabase db) {
        db.execSQL("CREATE TABLE events ("
                + "id INTEGER PRIMARY KEY AUTOINCREMENT,"
                + "event_id TEXT NOT NULL UNIQUE,"
                + "device_id TEXT NOT NULL,"
                + "package_name TEXT NOT NULL,"
                + "activity_class TEXT,"
                + "event_type TEXT NOT NULL,"
                + "timestamp_ms INTEGER NOT NULL,"
                + "sync_status INTEGER NOT NULL DEFAULT 0,"
                + "sync_note TEXT)");
        db.execSQL("CREATE INDEX events_pending ON events(sync_status, id)");
        db.execSQL("CREATE TABLE coverage ("
                + "id INTEGER PRIMARY KEY AUTOINCREMENT,"
                + "start_ms INTEGER NOT NULL,"
                + "end_ms INTEGER NOT NULL,"
                + "status TEXT NOT NULL,"
                + "sync_status INTEGER NOT NULL DEFAULT 0)");
        db.execSQL("CREATE INDEX coverage_pending ON coverage(sync_status, id)");
        db.execSQL("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
    }

    @Override
    public void onUpgrade(SQLiteDatabase db, int oldVersion, int newVersion) {
        // Versão 1: nada a migrar.
    }

    /** Insere um evento; retorna false se o event_id já existia (deduplicação local). */
    boolean insertEvent(String eventId, String deviceId, String pkg, String cls, String type, long tsMs) {
        ContentValues cv = new ContentValues();
        cv.put("event_id", eventId);
        cv.put("device_id", deviceId);
        cv.put("package_name", pkg);
        if (cls == null) {
            cv.putNull("activity_class");
        } else {
            cv.put("activity_class", cls);
        }
        cv.put("event_type", type);
        cv.put("timestamp_ms", tsMs);
        cv.put("sync_status", PENDING);
        return getWritableDatabase().insertWithOnConflict("events", null, cv,
                SQLiteDatabase.CONFLICT_IGNORE) != -1;
    }

    void insertCoverage(long startMs, long endMs, String status) {
        ContentValues cv = new ContentValues();
        cv.put("start_ms", startMs);
        cv.put("end_ms", endMs);
        cv.put("status", status);
        cv.put("sync_status", PENDING);
        getWritableDatabase().insert("coverage", null, cv);
    }

    List<EventRow> pendingEvents(int limit) {
        List<EventRow> out = new ArrayList<>();
        try (Cursor c = getReadableDatabase().rawQuery(
                "SELECT event_id, package_name, activity_class, event_type, timestamp_ms "
                        + "FROM events WHERE sync_status = ? ORDER BY id LIMIT ?",
                new String[]{String.valueOf(PENDING), String.valueOf(limit)})) {
            while (c.moveToNext()) {
                out.add(new EventRow(c.getString(0), c.getString(1),
                        c.isNull(2) ? null : c.getString(2), c.getString(3), c.getLong(4)));
            }
        }
        return out;
    }

    List<CoverageRow> pendingCoverage(int limit) {
        List<CoverageRow> out = new ArrayList<>();
        try (Cursor c = getReadableDatabase().rawQuery(
                "SELECT id, start_ms, end_ms, status FROM coverage WHERE sync_status = ? ORDER BY id LIMIT ?",
                new String[]{String.valueOf(PENDING), String.valueOf(limit)})) {
            while (c.moveToNext()) {
                out.add(new CoverageRow(c.getLong(0), c.getLong(1), c.getLong(2), c.getString(3)));
            }
        }
        return out;
    }

    /** Marca eventos como confirmados ou rejeitados. Só chamado após resposta do servidor. */
    void markEvents(List<String> eventIds, int status, String note) {
        SQLiteDatabase db = getWritableDatabase();
        db.beginTransaction();
        try {
            for (String id : eventIds) {
                ContentValues cv = new ContentValues();
                cv.put("sync_status", status);
                cv.put("sync_note", note);
                db.update("events", cv, "event_id = ?", new String[]{id});
            }
            db.setTransactionSuccessful();
        } finally {
            db.endTransaction();
        }
    }

    void markCoverage(List<Long> ids) {
        SQLiteDatabase db = getWritableDatabase();
        db.beginTransaction();
        try {
            for (Long id : ids) {
                ContentValues cv = new ContentValues();
                cv.put("sync_status", SYNCED);
                db.update("coverage", cv, "id = ?", new String[]{String.valueOf(id)});
            }
            db.setTransactionSuccessful();
        } finally {
            db.endTransaction();
        }
    }

    long count(String table, int status) {
        try (Cursor c = getReadableDatabase().rawQuery(
                "SELECT COUNT(*) FROM " + table + " WHERE sync_status = ?",
                new String[]{String.valueOf(status)})) {
            return c.moveToFirst() ? c.getLong(0) : 0L;
        }
    }

    long getMetaLong(String key, long fallback) {
        try (Cursor c = getReadableDatabase().rawQuery(
                "SELECT value FROM meta WHERE key = ?", new String[]{key})) {
            return c.moveToFirst() ? Long.parseLong(c.getString(0)) : fallback;
        }
    }

    void setMetaLong(String key, long value) {
        ContentValues cv = new ContentValues();
        cv.put("key", key);
        cv.put("value", String.valueOf(value));
        getWritableDatabase().insertWithOnConflict("meta", null, cv, SQLiteDatabase.CONFLICT_REPLACE);
    }

    static final class EventRow {
        final String eventId;
        final String pkg;
        final String cls;
        final String type;
        final long tsMs;

        EventRow(String eventId, String pkg, String cls, String type, long tsMs) {
            this.eventId = eventId;
            this.pkg = pkg;
            this.cls = cls;
            this.type = type;
            this.tsMs = tsMs;
        }
    }

    static final class CoverageRow {
        final long id;
        final long startMs;
        final long endMs;
        final String status;

        CoverageRow(long id, long startMs, long endMs, String status) {
            this.id = id;
            this.startMs = startMs;
            this.endMs = endMs;
            this.status = status;
        }
    }
}
