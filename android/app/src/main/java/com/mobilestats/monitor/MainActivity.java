package com.mobilestats.monitor;

import android.app.Activity;
import android.graphics.Insets;
import android.os.Build;
import android.os.Bundle;
import android.view.WindowInsets;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.util.Collections;

/**
 * Tela única do aplicativo. A WebView só recebe arquivos dos assets, servidos em um
 * endereço fictício; qualquer outro endereço é recusado.
 */
public class MainActivity extends Activity {

    private static final String ORIGIN = "https://app.mobilestats.invalid/";

    private WebView webView;
    private Bridge bridge;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        webView = new WebView(this);
        webView.setBackgroundColor(getColor(R.color.page));
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true); // guarda os filtros escolhidos
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return !request.getUrl().toString().startsWith(ORIGIN);
            }

            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                return asset(request.getUrl().toString());
            }
        });
        bridge = new Bridge(this, webView);
        webView.addJavascriptInterface(bridge, "Android");

        // O Android 15+ desenha sob as barras do sistema: reserva esse espaço e o do teclado.
        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(getColor(R.color.surface));
        root.addView(webView);
        root.setOnApplyWindowInsetsListener((v, insets) -> {
            if (Build.VERSION.SDK_INT >= 30) {
                Insets i = insets.getInsets(WindowInsets.Type.systemBars()
                        | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                v.setPadding(i.left, i.top, i.right, i.bottom);
                return WindowInsets.CONSUMED;
            }
            return v.onApplyWindowInsets(insets);
        });
        root.setFitsSystemWindows(Build.VERSION.SDK_INT < 30);
        setContentView(root);
        webView.loadUrl(ORIGIN + "index.html");

        CollectionJobService.schedule(this);
    }

    private WebResourceResponse asset(String url) {
        String path = url.startsWith(ORIGIN) ? url.substring(ORIGIN.length()).split("[?#]")[0] : "";
        String mime = path.endsWith(".html") ? "text/html" : path.endsWith(".js") ? "text/javascript"
                : path.endsWith(".css") ? "text/css" : null;
        if (mime != null) {
            try {
                return new WebResourceResponse(mime, "utf-8", getAssets().open(path));
            } catch (IOException e) {
                // cai no 404 abaixo
            }
        }
        return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found",
                Collections.emptyMap(), new ByteArrayInputStream(new byte[0]));
    }

    @Override
    protected void onResume() {
        super.onResume();
        // Coleta e sincroniza também ao abrir o aplicativo.
        CycleRunner.runAsync(this);
    }

    @Override
    public void onBackPressed() {
        if (webView.canGoBack()) {
            webView.goBack();
        } else {
            super.onBackPressed();
        }
    }

    @Override
    protected void onDestroy() {
        bridge.close();
        webView.destroy();
        super.onDestroy();
    }
}
