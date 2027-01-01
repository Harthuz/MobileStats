package com.mobilestats.monitor;

import android.app.job.JobInfo;
import android.app.job.JobParameters;
import android.app.job.JobScheduler;
import android.app.job.JobService;
import android.content.ComponentName;
import android.content.Context;

/**
 * Job periódico (15 minutos, o mínimo do JobScheduler), persistido para sobreviver
 * a reinicializações. O sistema pode atrasar a execução.
 */
public class CollectionJobService extends JobService {

    static final int JOB_ID = 4201;
    static final long PERIOD_MS = 15 * 60_000L;

    static void schedule(Context ctx) {
        JobScheduler scheduler = ctx.getSystemService(JobScheduler.class);
        JobInfo info = new JobInfo.Builder(JOB_ID, new ComponentName(ctx, CollectionJobService.class))
                .setPeriodic(PERIOD_MS)
                .setPersisted(true)
                .build();
        scheduler.schedule(info); // substitui o job anterior com o mesmo ID
    }

    @Override
    public boolean onStartJob(JobParameters params) {
        Context app = getApplicationContext();
        new Thread(() -> {
            try {
                CycleRunner.runBlocking(app);
            } finally {
                jobFinished(params, false);
            }
        }, "mobilestats-job").start();
        return true; // trabalho em andamento na thread própria
    }

    @Override
    public boolean onStopJob(JobParameters params) {
        return true; // o sistema deve reagendar
    }
}
