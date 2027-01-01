package com.mobilestats.monitor;

import android.content.Context;

import java.io.File;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;

/** Última resposta de cada consulta, para abrir os gráficos sem conexão. O Android limpa o cacheDir. */
final class ResponseCache {

    private ResponseCache() {
    }

    private static File file(Context ctx, String url) {
        File dir = new File(ctx.getCacheDir(), "api");
        dir.mkdirs();
        return new File(dir, UsageCollector.sha256(url));
    }

    static void put(Context ctx, String url, String body) {
        try {
            File target = file(ctx, url);
            File tmp = new File(target.getPath() + "." + Thread.currentThread().getId());
            Files.write(tmp.toPath(), body.getBytes(StandardCharsets.UTF_8));
            tmp.renameTo(target);
        } catch (IOException e) {
            // A cópia local é opcional: a resposta do servidor já foi entregue.
        }
    }

    static Entry get(Context ctx, String url) {
        File f = file(ctx, url);
        try {
            return f.exists()
                    ? new Entry(new String(Files.readAllBytes(f.toPath()), StandardCharsets.UTF_8), f.lastModified())
                    : null;
        } catch (IOException e) {
            return null;
        }
    }

    static final class Entry {
        final String body;
        final long savedAt;

        Entry(String body, long savedAt) {
            this.body = body;
            this.savedAt = savedAt;
        }
    }
}
