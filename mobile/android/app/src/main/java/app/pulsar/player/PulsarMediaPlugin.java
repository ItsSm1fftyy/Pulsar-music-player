package app.pulsar.player;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.media.AudioManager;
import android.media.MediaMetadata;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.os.Build;
import android.os.SystemClock;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;

/**
 * Связь плеера в WebView с Android: сессия медиа (экран блокировки, гарнитура, часы, авто),
 * уведомление с кнопками и служба, которая не даёт системе закрыть приложение, пока играет музыка.
 *
 * JS → update({ title, artist, album, artwork: 'covers/1.jpg', duration, position, playing, rate }), stop()
 * Android → событие 'action' { action: play | pause | next | prev | seek | stop, position }
 */
@CapacitorPlugin(name = "PulsarMedia")
public class PulsarMediaPlugin extends Plugin {

    private static PulsarMediaPlugin instance;

    private MediaSession session;
    private String title = "", artist = "", album = "", artPath = null;
    private Bitmap art;
    private double duration = 0, position = 0, rate = 1;
    private boolean playing = false, active = false;
    private BroadcastReceiver noisy;

    static PulsarMediaPlugin get() { return instance; }

    @Override
    public void load() {
        instance = this;
        session = new MediaSession(getContext(), "Velvet Needle");
        session.setCallback(new MediaSession.Callback() {
            @Override public void onPlay() { send("play", -1); }
            @Override public void onPause() { send("pause", -1); }
            @Override public void onSkipToNext() { send("next", -1); }
            @Override public void onSkipToPrevious() { send("prev", -1); }
            @Override public void onStop() { send("pause", -1); }
            @Override public void onSeekTo(long ms) { send("seek", ms / 1000.0); }
            @Override public void onFastForward() { send("seek", position + 10); }
            @Override public void onRewind() { send("seek", Math.max(0, position - 10)); }
        });
        Intent open = new Intent(getContext(), MainActivity.class).setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
        session.setSessionActivity(android.app.PendingIntent.getActivity(getContext(), 0, open,
            android.app.PendingIntent.FLAG_IMMUTABLE | android.app.PendingIntent.FLAG_UPDATE_CURRENT));

        // Наушники выдернули или отключилась гарнитура: ставим на паузу, как все плееры
        noisy = new BroadcastReceiver() {
            @Override public void onReceive(Context c, Intent i) { if (playing) send("pause", -1); }
        };
        IntentFilter f = new IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY);
        if (Build.VERSION.SDK_INT >= 33) getContext().registerReceiver(noisy, f, Context.RECEIVER_NOT_EXPORTED);
        else getContext().registerReceiver(noisy, f);
    }

    /** Кнопка в уведомлении или на гарнитуре → в плеер. */
    void send(String action, double pos) {
        JSObject d = new JSObject();
        d.put("action", action);
        if (pos >= 0) d.put("position", pos);
        notifyListeners("action", d, true);
    }

    MediaSession.Token token() { return session.getSessionToken(); }
    String title() { return title; }
    String artist() { return artist; }
    Bitmap art() { return art; }
    boolean playing() { return playing; }

    // страница отрисовала интерфейс: можно убирать заставку
    @PluginMethod
    public void ready(PluginCall call) {
        MainActivity.uiReady = true;
        call.resolve();
    }

    @PluginMethod
    public void update(PluginCall call) {
        title = call.getString("title", title);
        artist = call.getString("artist", artist);
        album = call.getString("album", album);
        duration = call.getDouble("duration", duration);
        position = call.getDouble("position", position);
        rate = call.getDouble("rate", rate);
        playing = call.getBoolean("playing", playing);
        if (call.getData().has("artwork")) {
            String p = call.getString("artwork", null);
            if (p == null || p.isEmpty()) { artPath = null; art = null; }
            else if (!p.equals(artPath)) { artPath = p; art = loadArt(p); }
        }

        MediaMetadata.Builder md = new MediaMetadata.Builder()
            .putString(MediaMetadata.METADATA_KEY_TITLE, title)
            .putString(MediaMetadata.METADATA_KEY_ARTIST, artist)
            .putString(MediaMetadata.METADATA_KEY_ALBUM, album)
            .putLong(MediaMetadata.METADATA_KEY_DURATION, (long) (duration * 1000));
        if (art != null) md.putBitmap(MediaMetadata.METADATA_KEY_ALBUM_ART, art);
        session.setMetadata(md.build());

        long actions = PlaybackState.ACTION_PLAY | PlaybackState.ACTION_PAUSE | PlaybackState.ACTION_PLAY_PAUSE
            | PlaybackState.ACTION_SKIP_TO_NEXT | PlaybackState.ACTION_SKIP_TO_PREVIOUS | PlaybackState.ACTION_SEEK_TO
            | PlaybackState.ACTION_STOP | PlaybackState.ACTION_FAST_FORWARD | PlaybackState.ACTION_REWIND;
        session.setPlaybackState(new PlaybackState.Builder()
            .setActions(actions)
            .setState(playing ? PlaybackState.STATE_PLAYING : PlaybackState.STATE_PAUSED, (long) (position * 1000),
                playing ? (float) rate : 0f, SystemClock.elapsedRealtime())
            .build());
        if (!active) { session.setActive(true); active = true; }

        PlaybackService.refresh(getContext(), playing);
        call.resolve();
    }

    @PluginMethod
    public void stop(PluginCall call) {
        playing = false;
        if (active) { session.setActive(false); active = false; }
        PlaybackService.shutdown(getContext());
        call.resolve();
    }

    private Bitmap loadArt(String rel) {
        File base = getContext().getExternalFilesDir(null);
        if (base == null || rel.contains("..")) return null;
        File f = new File(base, rel);
        if (!f.isFile()) return null;
        try {
            BitmapFactory.Options o = new BitmapFactory.Options();
            o.inJustDecodeBounds = true;
            BitmapFactory.decodeFile(f.getPath(), o);
            int s = 1;
            while (Math.max(o.outWidth, o.outHeight) / (s * 2) >= 512) s *= 2;
            o = new BitmapFactory.Options();
            o.inSampleSize = s;
            return BitmapFactory.decodeFile(f.getPath(), o);
        } catch (Throwable e) {
            return null;
        }
    }

    @Override
    protected void handleOnDestroy() {
        PlaybackService.shutdown(getContext());
        try { getContext().unregisterReceiver(noisy); } catch (Exception e) { /* уже снят */ }
        session.release();
        if (instance == this) instance = null;
    }
}
