package org.mumh5.app;

import android.content.Intent;
import android.os.Bundle;
import android.webkit.WebView;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(VoicePlugin.class);
        registerPlugin(ShellPlugin.class);
        super.onCreate(savedInstanceState);
        // By default the page's renderer drops to background priority once the screen is off, which
        // stops audio and timers. Keep it important; the foreground service keeps the process alive.
        getBridge().getWebView().setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false);
    }

    @Override
    public void onDestroy() {
        // Voice lives in the page, so it ends with the WebView; the service would only keep its locks
        // and a notification whose buttons reach nothing.
        stopService(new Intent(this, VoiceService.class));
        super.onDestroy();
    }
}
