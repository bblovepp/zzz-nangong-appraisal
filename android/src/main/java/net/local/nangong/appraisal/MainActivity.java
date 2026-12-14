package net.local.nangong.appraisal;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.WindowInsets;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.webkit.WebChromeClient;
import android.webkit.ValueCallback;
import android.widget.FrameLayout;
import android.widget.Toast;

public final class MainActivity extends Activity {
    private static final String CALCULATOR_URL = "file:///android_asset/index.html";
    private ValueCallback<Uri[]> picker;
    private static final int PICK_IMAGE = 220;

    @Override
    protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        if (request == PICK_IMAGE && picker != null) {
            Uri chosen = result == RESULT_OK && data != null ? data.getData() : null;
            if (chosen != null && !"content".equals(chosen.getScheme())) chosen = null;
            picker.onReceiveValue(chosen == null ? null : new Uri[]{chosen});
            picker = null;
        }
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        FrameLayout frame = new FrameLayout(this);
        frame.setBackgroundColor(getColor(R.color.header));
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            getWindow().setDecorFitsSystemWindows(false);
            frame.setOnApplyWindowInsetsListener((view, insets) -> {
                int types = WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout()
                        | WindowInsets.Type.ime();
                Insets edges = insets.getInsets(types);
                view.setPadding(edges.left, edges.top, edges.right, edges.bottom);
                return WindowInsets.CONSUMED;
            });
        }

        WebView calculator = new WebView(this);
        calculator.setBackgroundColor(getColor(R.color.surface));
        WebSettings settings = calculator.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false); // Bundled android_asset URLs remain available.
        settings.setAllowContentAccess(false);
        settings.setBlockNetworkLoads(true);
        settings.setUseWideViewPort(true);
        settings.setBuiltInZoomControls(true);
        settings.setDisplayZoomControls(false);
        calculator.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView webView, ValueCallback<Uri[]> callback,
                                             FileChooserParams params) {
                if (!CALCULATOR_URL.equals(webView.getUrl())) return false;
                if (picker != null) picker.onReceiveValue(null);
                picker = callback;
                Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT)
                        .addCategory(Intent.CATEGORY_OPENABLE).setType("image/*");
                try {
                    startActivityForResult(intent, PICK_IMAGE);
                } catch (ActivityNotFoundException e) {
                    picker.onReceiveValue(null);
                    picker = null;
                }
                return true;
            }
        });
        calculator.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (CALCULATOR_URL.equals(uri.toString())) return false;
                if (request.isForMainFrame() && request.hasGesture()
                        && "https".equals(uri.getScheme()) && "github.com".equals(uri.getHost())) {
                    Intent browser = new Intent(Intent.ACTION_VIEW, uri)
                            .addCategory(Intent.CATEGORY_BROWSABLE);
                    try {
                        startActivity(browser);
                    } catch (ActivityNotFoundException ignored) {
                        Toast.makeText(MainActivity.this, R.string.browser_unavailable,
                                Toast.LENGTH_SHORT).show();
                    }
                }
                return true;
            }
        });
        frame.addView(calculator, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        setContentView(frame);
        calculator.loadUrl(CALCULATOR_URL);
    }
}
