package app.pulsar.player;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.graphics.drawable.Icon;
import android.media.AudioManager;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.util.Log;

/**
 * Служба воспроизведения: пока музыка играет, она «на переднем плане» с уведомлением,
 * и Android не закрывает приложение в фоне. На паузе уведомление остаётся, но его можно смахнуть.
 *
 * Пауза бывает и не по кнопке: между треками, на время звонка или голосового сообщения. Потом музыка продолжается сама,
 * уже из фона, а запустить службу заново оттуда Android не даёт. Без службы он (с Android 17) молча глушит звук:
 * трек «идёт», но его не слышно. Поэтому на паузе служба остаётся ещё KEEP_SERVICE_MS.
 */
public class PlaybackService extends Service {

    static final String CHANNEL = "playback";
    static final int NOTIFICATION_ID = 1;
    static final String ACTION = "app.pulsar.player.MEDIA";

    private static PlaybackService running;
    private static boolean foreground;
    private static PowerManager.WakeLock awake;

    private static final long KEEP_SERVICE_MS = 10 * 60_000;
    private static final long KEEP_AWAKE_MS = 10_000;   // между треками процессор тоже не должен уснуть
    // всё, что касается службы, — в главном потоке: команды страницы приходят из другого
    private static final Handler main = new Handler(Looper.getMainLooper());
    private static final Runnable letSleep = () -> { if (awake != null && awake.isHeld()) awake.release(); };
    private static final Runnable leave = PlaybackService::leaveForeground;

    private static void onMain(Runnable r) {
        if (Looper.myLooper() == Looper.getMainLooper()) r.run(); else main.post(r);
    }

    /** Пауза затянулась: дальше держать службу незачем. Во время звонка ждём, музыка после него продолжится сама. */
    private static void leaveForeground() {
        if (running == null || !foreground) return;
        if (running.getSystemService(AudioManager.class).getMode() != AudioManager.MODE_NORMAL) {
            main.postDelayed(leave, KEEP_SERVICE_MS);
            return;
        }
        running.stopForeground(STOP_FOREGROUND_DETACH);
        foreground = false;
    }

    private static void keepService(boolean playing) {
        main.removeCallbacks(leave);
        if (!playing && foreground) main.postDelayed(leave, KEEP_SERVICE_MS);
    }

    /**
     * Пока играет музыка, процессор не засыпает при выключенном экране: звук считает страница, и следующий трек
     * включает тоже она. На паузе (через KEEP_AWAKE_MS) и при остановке отпускаем, чтобы не тратить батарею.
     */
    private static void keepAwake(Context ctx, boolean on) {
        if (awake == null) {
            if (!on) return;
            awake = ctx.getSystemService(PowerManager.class).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "VelvetNeedle:playback");
            awake.setReferenceCounted(false);
        }
        main.removeCallbacks(letSleep);
        if (!on) main.postDelayed(letSleep, KEEP_AWAKE_MS);
        else if (!awake.isHeld()) awake.acquire();
    }

    /** Обновить уведомление; запустить службу, если музыка заиграла. */
    static void refresh(Context ctx, boolean playing) { onMain(() -> show(ctx, playing)); }

    private static void show(Context ctx, boolean playing) {
        Notification n = build(ctx, playing);
        if (n == null) return;
        keepAwake(ctx, playing);
        if (playing && (running == null || !foreground)) {
            try {
                ctx.startForegroundService(new Intent(ctx, PlaybackService.class));
            } catch (Exception e) {   // Android запрещает запуск из фона: просто показываем уведомление
                Log.w("Velvet Needle", "foreground service not started", e);
                // звука всё равно не будет: честная пауза, а с кнопки в уведомлении музыка включится как обычно
                if (Build.VERSION.SDK_INT >= 37) PulsarMediaPlugin.get().send("pause", -1);
            }
        }
        keepService(playing);
        ctx.getSystemService(NotificationManager.class).notify(NOTIFICATION_ID, n);
    }

    static void shutdown(Context ctx) { onMain(() -> close(ctx)); }

    private static void close(Context ctx) {
        main.removeCallbacks(leave);
        main.removeCallbacks(letSleep);
        letSleep.run();
        if (running != null) {
            running.stopForeground(STOP_FOREGROUND_REMOVE);
            running.stopSelf();
        }
        foreground = false;
        ctx.getSystemService(NotificationManager.class).cancel(NOTIFICATION_ID);
    }

    @Override
    public void onCreate() {
        super.onCreate();
        running = this;
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        Notification n = build(this, true);
        if (n == null) {
            // плеер ещё не готов (процесс перезапущен системой): уведомление обязательно, сразу закрываемся
            n = new Notification.Builder(this, ensureChannel(this)).setSmallIcon(R.drawable.ic_stat_pulsar).setContentTitle("Velvet Needle").build();
            startAsForeground(n);
            stopForeground(STOP_FOREGROUND_REMOVE);
            stopSelf();
            return START_NOT_STICKY;
        }
        startAsForeground(n);
        PulsarMediaPlugin p = PulsarMediaPlugin.get();
        keepService(p == null || p.playing());   // могли нажать паузу, пока служба запускалась
        return START_NOT_STICKY;
    }

    private void startAsForeground(Notification n) {
        if (Build.VERSION.SDK_INT >= 29) startForeground(NOTIFICATION_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
        else startForeground(NOTIFICATION_ID, n);
        foreground = true;
    }

    @Override
    public void onTimeout(int startId, int fgsType) {   // Android 15+: ограничение времени не для mediaPlayback, но на всякий случай
        stopForeground(STOP_FOREGROUND_DETACH);
        foreground = false;
    }

    @Override
    public void onDestroy() {
        if (running == this) running = null;
        foreground = false;
        super.onDestroy();
    }

    @Override
    public void onTaskRemoved(Intent rootIntent) {
        // приложение смахнули из недавних: WebView закрыт, музыки больше нет
        shutdown(this);
        super.onTaskRemoved(rootIntent);
    }

    @Override
    public IBinder onBind(Intent intent) { return null; }

    static String ensureChannel(Context ctx) {
        NotificationManager nm = ctx.getSystemService(NotificationManager.class);
        {   // создаётся каждый раз: так название канала меняется вместе с языком системы
            NotificationChannel ch = new NotificationChannel(CHANNEL, ctx.getString(R.string.channel_name), NotificationManager.IMPORTANCE_LOW);
            ch.setDescription(ctx.getString(R.string.channel_desc));
            ch.setShowBadge(false);
            nm.createNotificationChannel(ch);
        }
        return CHANNEL;
    }

    private static PendingIntent action(Context ctx, String name, int code) {
        Intent i = new Intent(ctx, MediaActionReceiver.class).setAction(ACTION).putExtra("action", name);
        return PendingIntent.getBroadcast(ctx, code, i, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    static Notification build(Context ctx, boolean playing) {
        PulsarMediaPlugin p = PulsarMediaPlugin.get();
        if (p == null) return null;
        Intent open = new Intent(ctx, MainActivity.class).setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent content = PendingIntent.getActivity(ctx, 0, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        Notification.Builder b = new Notification.Builder(ctx, ensureChannel(ctx))
            .setSmallIcon(R.drawable.ic_stat_pulsar)
            .setContentTitle(p.title())
            .setContentText(p.artist())
            .setLargeIcon(p.art())
            .setContentIntent(content)
            .setDeleteIntent(action(ctx, "stop", 4))
            .setVisibility(Notification.VISIBILITY_PUBLIC)
            .setOnlyAlertOnce(true)
            .setShowWhen(false)
            .setOngoing(playing)
            .setCategory(Notification.CATEGORY_TRANSPORT)
            .addAction(new Notification.Action.Builder(Icon.createWithResource(ctx, R.drawable.ic_prev), ctx.getString(R.string.act_prev), action(ctx, "prev", 1)).build())
            .addAction(playing
                ? new Notification.Action.Builder(Icon.createWithResource(ctx, R.drawable.ic_pause), ctx.getString(R.string.act_pause), action(ctx, "pause", 2)).build()
                : new Notification.Action.Builder(Icon.createWithResource(ctx, R.drawable.ic_play), ctx.getString(R.string.act_play), action(ctx, "play", 2)).build())
            .addAction(new Notification.Action.Builder(Icon.createWithResource(ctx, R.drawable.ic_next), ctx.getString(R.string.act_next), action(ctx, "next", 3)).build())
            .setStyle(new Notification.MediaStyle().setMediaSession(p.token()).setShowActionsInCompactView(0, 1, 2));
        if (Build.VERSION.SDK_INT >= 31) b.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE);
        return b.build();
    }
}
