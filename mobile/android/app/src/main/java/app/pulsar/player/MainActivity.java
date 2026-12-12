package app.pulsar.player;

import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;
import java.io.File;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(PulsarMediaPlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        // файлы музыки, обложек и фона — по адресу /_media/… с поддержкой перемотки
        File data = getExternalFilesDir(null);
        if (data == null) data = getFilesDir();
        bridge.setWebViewClient(new MediaWebViewClient(bridge, data));
    }
}
