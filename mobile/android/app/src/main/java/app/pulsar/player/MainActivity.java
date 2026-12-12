package app.pulsar.player;

import android.os.Bundle;
import android.os.SystemClock;
import androidx.activity.EdgeToEdge;
import androidx.core.splashscreen.SplashScreen;
import com.getcapacitor.BridgeActivity;
import java.io.File;

public class MainActivity extends BridgeActivity {

    // Интерфейс отрисован (сообщает страница через PulsarMedia.ready). До этого держим заставку с логотипом,
    // иначе после неё на полсекунды виден пустой экран, пока WebView грузит страницу. Не дольше 3 секунд.
    static volatile boolean uiReady = false;
    private static final long SPLASH_MAX_MS = 3000;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        SplashScreen splash = SplashScreen.installSplashScreen(this);
        uiReady = false;
        final long t0 = SystemClock.uptimeMillis();
        splash.setKeepOnScreenCondition(() -> !uiReady && SystemClock.uptimeMillis() - t0 < SPLASH_MAX_MS);
        registerPlugin(PulsarMediaPlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        // файлы музыки, обложек и фона — по адресу /_media/… с поддержкой перемотки
        File data = getExternalFilesDir(null);
        if (data == null) data = getFilesDir();
        bridge.setWebViewClient(new MediaWebViewClient(bridge, data));
    }
}
