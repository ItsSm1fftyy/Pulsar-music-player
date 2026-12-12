package app.pulsar.player;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** Кнопки в уведомлении (на старых Android, где их не рисует сама система по сессии медиа). */
public class MediaActionReceiver extends BroadcastReceiver {

    @Override
    public void onReceive(Context ctx, Intent intent) {
        String a = intent.getStringExtra("action");
        if (a == null) return;
        PulsarMediaPlugin p = PulsarMediaPlugin.get();
        if (p == null) {   // приложения уже нет: убираем осиротевшее уведомление
            PlaybackService.shutdown(ctx);
            return;
        }
        if (a.equals("stop")) {   // уведомление смахнули (только на паузе)
            if (!p.playing()) PlaybackService.shutdown(ctx);
            return;
        }
        p.send(a, -1);
    }
}
