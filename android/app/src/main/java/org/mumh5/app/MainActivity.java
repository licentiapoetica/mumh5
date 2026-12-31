package org.mumh5.app;

import android.app.AlertDialog;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.content.pm.ShortcutInfo;
import android.content.pm.ShortcutManager;
import android.graphics.drawable.Icon;
import android.net.Uri;
import android.os.Bundle;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebViewClient;
import com.getcapacitor.CapConfig;
import java.util.Collections;

public class MainActivity extends BridgeActivity {
    private String site;
    private AlertDialog failed;
    private boolean loadFailed;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        site = Site.get(this);
        if (site != null) {
            // Built here instead of read from capacitor.config.json, whose address is fixed. The bridge
            // takes only an origin as the server; a site in a folder is its start path.
            String path = Site.path(site);
            config = new CapConfig.Builder(this)
                .setServerUrl(Site.origin(site))
                .setStartPath(path.equals("/") ? null : path)
                .setLoggingEnabled((getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0)
                .create();
        }
        registerPlugin(VoicePlugin.class);
        registerPlugin(ShellPlugin.class);
        super.onCreate(savedInstanceState);
        addShortcut();
        if (site == null) {
            startActivity(new Intent(this, SiteActivity.class));
            finish();
            return;
        }
        if (bridge == null) return;  // no WebView on this device
        bridge.setWebViewClient(new Client(bridge));
        // By default the page's renderer drops to background priority once the screen is off, which
        // stops audio and timers. Keep it important; the foreground service keeps the process alive.
        bridge.getWebView().setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false);
    }

    // Without a site there is nothing to load yet
    @Override
    protected void load() {
        if (site != null) super.load();
    }

    // The way to another site when this one opens but has no button for it (an older mumh5)
    private void addShortcut() {
        ShortcutManager manager = getSystemService(ShortcutManager.class);
        if (manager == null) return;
        Intent open = new Intent(Intent.ACTION_VIEW, null, this, SiteActivity.class);
        try {
            manager.setDynamicShortcuts(Collections.singletonList(new ShortcutInfo.Builder(this, "site")
                .setShortLabel(getString(R.string.site_change))
                .setIcon(Icon.createWithResource(this, R.mipmap.ic_launcher))
                .setIntent(open)
                .build()));
        } catch (IllegalStateException ignored) { /* changed too often, or the user is locked: the old one stays */ }
    }

    // Back from the address screen without a choice: the page is still the WebView's error page
    @Override
    public void onResume() {
        super.onResume();
        if (loadFailed) showFailed();
    }

    private void showFailed() {
        loadFailed = true;
        if (isFinishing() || isDestroyed() || (failed != null && failed.isShowing())) return;
        failed = new AlertDialog.Builder(this)
            .setTitle(R.string.site_failed)
            .setMessage(getString(R.string.site_failed_text, Uri.parse(site).getAuthority()))
            .setPositiveButton(R.string.site_retry, (d, w) -> {
                loadFailed = false;
                bridge.getWebView().loadUrl(bridge.getAppUrl());
            })
            .setNegativeButton(R.string.site_change, (d, w) -> startActivity(new Intent(this, SiteActivity.class)))
            .setCancelable(false)
            .show();
    }

    // The page itself failing to load; its own requests are its business
    private class Client extends BridgeWebViewClient {
        Client(Bridge bridge) { super(bridge); }

        @Override
        public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
            super.onReceivedError(view, request, error);
            if (request.isForMainFrame()) showFailed();
        }

        @Override
        public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse response) {
            super.onReceivedHttpError(view, request, response);
            if (request.isForMainFrame()) showFailed();
        }
    }

    @Override
    public void onDestroy() {
        if (failed != null) failed.dismiss();
        // Voice lives in the page, so it ends with the WebView; the service would only keep its locks
        // and a notification whose buttons reach nothing.
        stopService(new Intent(this, VoiceService.class));
        super.onDestroy();
    }
}
