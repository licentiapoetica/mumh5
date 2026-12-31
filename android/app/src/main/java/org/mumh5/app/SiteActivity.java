package org.mumh5.app;

import android.content.Intent;
import android.os.Bundle;
import android.view.View;
import android.widget.Button;
import android.widget.EditText;
import android.widget.TextView;
import androidx.appcompat.app.AppCompatActivity;
import java.io.IOException;

// Asks which mumh5 site the app opens: on the first start, from Settings > About and from the app
// icon's menu. A native screen, so it also works when the chosen site does not.
public class SiteActivity extends AppCompatActivity {
    private EditText address;
    private TextView error;
    private Button open;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_site);
        address = findViewById(R.id.site_address);
        error = findViewById(R.id.site_error);
        open = findViewById(R.id.site_open);
        String current = Site.get(this);
        if (current != null) {
            findViewById(R.id.site_switch_note).setVisibility(View.VISIBLE);
            if (savedInstanceState == null) {
                address.setText(current);
                address.setSelection(address.length());
            }
        }
        address.requestFocus();
        open.setOnClickListener(v -> submit());
        address.setOnEditorActionListener((v, action, event) -> {
            if (open.isEnabled()) submit();
            return true;
        });
    }

    private void submit() {
        String site = Site.parse(address.getText().toString(), BuildConfig.DEBUG);
        if (site == null) {
            show(R.string.site_invalid);
            return;
        }
        busy(true);
        new Thread(() -> {
            String opened = null;
            int problem = 0;
            try {
                opened = Site.check(site);
            } catch (Site.NotMumh5 e) {
                problem = R.string.site_not_mumh5;
            } catch (IOException | RuntimeException e) {
                problem = R.string.site_unreachable;
            }
            String result = opened;
            int text = problem;
            runOnUiThread(() -> {
                if (isFinishing() || isDestroyed()) return;
                busy(false);
                if (result == null) show(text);
                else use(result);
            });
        }).start();
    }

    private void use(String site) {
        boolean same = site.equals(Site.get(this));
        Site.set(this, site);
        // The same site keeps running underneath, with voice. Another one needs a new page and bridge.
        Intent main = new Intent(this, MainActivity.class);
        if (!same) main.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TASK);
        startActivity(main);
        finish();
    }

    private void busy(boolean on) {
        open.setEnabled(!on);
        open.setText(on ? R.string.site_checking : R.string.site_open);
        address.setEnabled(!on);
        if (on) error.setVisibility(View.GONE);
    }

    private void show(int text) {
        error.setText(text);
        error.setVisibility(View.VISIBLE);
        // Enter on a keyboard moves on to the button, and checking takes the focus from the field
        address.post(address::requestFocus);
    }
}
