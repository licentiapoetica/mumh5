package org.mumh5.app;

import android.content.Context;
import android.content.SharedPreferences;
import com.getcapacitor.CapConfig;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.IDN;
import java.net.MalformedURLException;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Locale;
import org.json.JSONException;
import org.json.JSONObject;

// The address of the mumh5 site this app opens. Always ends with a slash, since the page asks for
// api/ relative to it.
final class Site {
    private static final String CONFIG = "api/config";
    private static final int MAX_CONFIG = 1024 * 1024;

    // Reached something, but not a mumh5 site
    static class NotMumh5 extends IOException {}

    private Site() {}

    private static SharedPreferences prefs(Context context) {
        return context.getSharedPreferences("site", Context.MODE_PRIVATE);
    }

    // The chosen site, else the one the app was built for (MUMH5_APP_URL), else null
    static String get(Context context) {
        String chosen = prefs(context).getString("url", null);
        if (chosen != null) return chosen;
        String built = CapConfig.loadDefault(context).getServerUrl();
        return built == null ? null : parse(built, BuildConfig.DEBUG);
    }

    static void set(Context context, String url) {
        prefs(context).edit().putString("url", url).commit();  // the next activity reads it at once
    }

    static String origin(String site) {
        return site.substring(0, site.indexOf('/', site.indexOf("://") + 3));
    }

    static String path(String site) {
        return site.substring(origin(site).length());
    }

    // What someone typed as an address, or null. Only https, since the page gets no microphone
    // otherwise; debug builds also take http on this device (a gateway behind adb reverse).
    static String parse(String text, boolean debug) {
        String s = text.trim();
        if (s.isEmpty() || s.matches("(?s).*\\s.*")) return null;
        if (!s.contains("://")) s = "https://" + s;
        URL url;
        String host;
        try {
            url = new URL(s);
            if (url.getUserInfo() != null) return null;
            host = url.getHost();
            if (!host.startsWith("[")) host = IDN.toASCII(host, IDN.USE_STD3_ASCII_RULES);
        } catch (MalformedURLException | IllegalArgumentException e) {
            return null;
        }
        host = host.toLowerCase(Locale.ROOT);
        if (host.isEmpty()) return null;
        String scheme = url.getProtocol().toLowerCase(Locale.ROOT);
        boolean local = host.equals("localhost") || host.equals("127.0.0.1");
        if (!scheme.equals("https") && !(debug && local && scheme.equals("http"))) return null;
        int port = url.getPort();
        if (port > 65535 || port == 0) return null;
        String path = url.getPath();
        if (path.endsWith("/index.html")) path = path.substring(0, path.length() - "index.html".length());
        if (!path.endsWith("/")) path += "/";
        return scheme + "://" + host + (port == -1 || port == url.getDefaultPort() ? "" : ":" + port) + path;
    }

    // Asks the gateway behind the site for its settings, which nothing else answers this way. Returns
    // the address to open, which differs after a redirect (www, for example). Not for the main thread.
    static String check(String site) throws IOException {
        HttpURLConnection c = (HttpURLConnection) new URL(site + CONFIG).openConnection();
        try {
            c.setConnectTimeout(10000);
            c.setReadTimeout(10000);
            c.setUseCaches(false);
            c.setRequestProperty("Accept", "application/json");
            if (c.getResponseCode() != 200) throw new NotMumh5();
            JSONObject config = new JSONObject(read(c.getInputStream()));
            if (config.optJSONArray("servers") == null || !config.has("any")) throw new NotMumh5();
            String end = c.getURL().toString();
            if (!end.endsWith("/" + CONFIG)) throw new NotMumh5();
            String opened = parse(end.substring(0, end.length() - CONFIG.length()), BuildConfig.DEBUG);
            if (opened == null) throw new NotMumh5();
            return opened;
        } catch (JSONException e) {
            throw new NotMumh5();
        } finally {
            c.disconnect();
        }
    }

    private static String read(InputStream in) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] piece = new byte[8192];
        for (int n; (n = in.read(piece)) != -1; ) {
            out.write(piece, 0, n);
            if (out.size() > MAX_CONFIG) throw new NotMumh5();
        }
        return new String(out.toByteArray(), StandardCharsets.UTF_8);
    }
}
