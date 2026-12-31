package org.mumh5.app;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.PowerManager;
import android.provider.MediaStore;
import android.util.Base64;
import android.widget.Toast;
import androidx.lifecycle.Lifecycle;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.io.IOException;
import java.io.OutputStream;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;

// What a browser does that the WebView does not: saving files (it ignores download links) and
// system notifications (it has no Notification API). The page checks Capacitor.PluginHeaders for
// these methods, since the site can be newer than the installed app.
@CapacitorPlugin(name = "Shell", permissions = {
    @Permission(strings = { Manifest.permission.POST_NOTIFICATIONS }, alias = "notifications")
})
public class ShellPlugin extends Plugin {
    private static final String POKE_CHANNEL = "pokes";
    private static final int POKE_ID = 2;  // 1 is the voice service

    // The screen that asks for the site's address. The page can only open it, never set the address.
    @PluginMethod
    public void chooseSite(PluginCall call) {
        getActivity().startActivity(new Intent(getContext(), SiteActivity.class));
        call.resolve();
    }

    private static class Saving {
        final Uri uri;
        final OutputStream out;
        Saving(Uri uri, OutputStream out) { this.uri = uri; this.out = out; }
    }

    // Plugin methods run one at a time on Capacitor's plugin thread, in the order the page calls them
    private final Map<String, Saving> saving = new HashMap<>();

    // A file in Downloads, written in pieces: begin, write (base64), then finish or abort. It stays
    // hidden from other apps until finish.
    @PluginMethod
    public void saveBegin(PluginCall call) {
        if (Build.VERSION.SDK_INT < 29) {
            call.reject("saving needs Android 10");
            return;
        }
        String name = call.getString("name", "file");
        String mime = call.getString("mime", "application/octet-stream");
        ContentValues v = new ContentValues();
        v.put(MediaStore.Downloads.DISPLAY_NAME, name);
        v.put(MediaStore.Downloads.MIME_TYPE, mime);
        v.put(MediaStore.Downloads.IS_PENDING, 1);
        ContentResolver resolver = getContext().getContentResolver();
        Uri uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, v);
        if (uri == null) {
            call.reject("could not create the file");
            return;
        }
        try {
            OutputStream out = resolver.openOutputStream(uri);
            if (out == null) throw new IOException("no output stream");
            String id = UUID.randomUUID().toString();
            saving.put(id, new Saving(uri, out));
            JSObject res = new JSObject();
            res.put("id", id);
            call.resolve(res);
        } catch (IOException | RuntimeException e) {
            resolver.delete(uri, null, null);
            call.reject(e.getMessage());
        }
    }

    @PluginMethod
    public void saveWrite(PluginCall call) {
        Saving s = saving.get(call.getString("id", ""));
        if (s == null) {
            call.reject("no such file");
            return;
        }
        try {
            s.out.write(Base64.decode(call.getString("data", ""), Base64.DEFAULT));
            call.resolve();
        } catch (IOException | IllegalArgumentException e) {
            drop(s);
            saving.remove(call.getString("id", ""));
            call.reject(e.getMessage());
        }
    }

    // Resolves with the name the file got (Android adds " (1)" and the like when it exists). With
    // toast, shows it with {file} replaced by that name.
    @PluginMethod
    public void saveFinish(PluginCall call) {
        String id = call.getString("id", "");
        Saving s = saving.remove(id);
        if (s == null) {
            call.reject("no such file");
            return;
        }
        ContentResolver resolver = getContext().getContentResolver();
        try {
            s.out.close();
            ContentValues v = new ContentValues();
            v.put(MediaStore.Downloads.IS_PENDING, 0);
            resolver.update(s.uri, v, null, null);
        } catch (IOException | RuntimeException e) {
            drop(s);
            call.reject(e.getMessage());
            return;
        }
        String name = call.getString("name", "");
        try (Cursor c = resolver.query(s.uri, new String[] { MediaStore.Downloads.DISPLAY_NAME }, null, null, null)) {
            if (c != null && c.moveToFirst()) name = c.getString(0);
        } catch (RuntimeException ignored) { /* keep the name we asked for */ }
        String toast = call.getString("toast");
        if (toast != null) {
            String text = toast.replace("{file}", name);
            getActivity().runOnUiThread(() -> Toast.makeText(getContext(), text, Toast.LENGTH_LONG).show());
        }
        JSObject res = new JSObject();
        res.put("name", name);
        call.resolve(res);
    }

    @PluginMethod
    public void saveAbort(PluginCall call) {
        Saving s = saving.remove(call.getString("id", ""));
        if (s != null) drop(s);
        call.resolve();
    }

    private void drop(Saving s) {
        try { s.out.close(); } catch (IOException ignored) { /* deleted below anyway */ }
        try { getContext().getContentResolver().delete(s.uri, null, null); } catch (RuntimeException ignored) { /* gone already */ }
    }

    @Override
    protected void handleOnDestroy() {
        for (Saving s : saving.values()) drop(s);
        saving.clear();
        super.handleOnDestroy();
    }

    // "granted", "denied" or "default" (not asked yet), as the web's Notification.permission
    private String notifyState() {
        if (getContext().getSystemService(NotificationManager.class).areNotificationsEnabled()) return "granted";
        if (Build.VERSION.SDK_INT >= 33 && getPermissionState("notifications") == PermissionState.PROMPT) return "default";
        return "denied";
    }

    private void resolveNotifyState(PluginCall call) {
        JSObject res = new JSObject();
        res.put("permission", notifyState());
        call.resolve(res);
    }

    @PluginMethod
    public void notifyPermission(PluginCall call) {
        resolveNotifyState(call);
    }

    // Asks only while the answer is "default", as a browser does
    @PluginMethod
    public void askNotify(PluginCall call) {
        if (Build.VERSION.SDK_INT >= 33 && "default".equals(notifyState())) {
            requestPermissionForAlias("notifications", call, "askedNotify");
            return;
        }
        resolveNotifyState(call);
    }

    @PermissionCallback
    private void askedNotify(PluginCall call) {
        resolveNotifyState(call);
    }

    // A poke, unless the app is in front of you (the page cannot tell: during voice it is kept
    // "visible", and document.hasFocus() stays true in the background). Silent, since the page
    // plays the poke sound; one at a time, a new one replaces it.
    @PluginMethod
    public void notifyPoke(PluginCall call) {
        boolean inFront = getActivity().getLifecycle().getCurrentState().isAtLeast(Lifecycle.State.RESUMED)
            && getContext().getSystemService(PowerManager.class).isInteractive();
        if (inFront || !"granted".equals(notifyState())) {
            call.resolve();
            return;
        }
        NotificationManager manager = getContext().getSystemService(NotificationManager.class);
        NotificationChannel channel = new NotificationChannel(POKE_CHANNEL, call.getString("channel", "Pokes"), NotificationManager.IMPORTANCE_HIGH);
        channel.setSound(null, null);
        manager.createNotificationChannel(channel);
        Intent open = new Intent(getContext(), MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent tap = PendingIntent.getActivity(getContext(), POKE_ID, open, PendingIntent.FLAG_IMMUTABLE);
        Notification n = new Notification.Builder(getContext(), POKE_CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_voice)
            .setContentTitle(call.getString("title", ""))
            .setContentText(call.getString("body", ""))
            .setStyle(new Notification.BigTextStyle().bigText(call.getString("body", "")))
            .setCategory(Notification.CATEGORY_MESSAGE)
            .setContentIntent(tap)
            .setAutoCancel(true)
            .build();
        manager.notify(POKE_ID, n);
        call.resolve();
    }
}
