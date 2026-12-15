package app.canvassheet;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.os.Bundle;
import android.provider.OpenableColumns;
import android.util.Base64;
import android.view.ViewGroup;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;

/**
 * 壳层很薄：用自定义域名 http://app.local 拦截请求读 assets，
 * 这样页面是 http 源，ES module、fetch、localStorage 都能正常工作，
 * 不会踩 file:// 的跨源限制。
 *
 * 文件关联：AndroidManifest 声明了 xlsx/xls/csv 的 ACTION_VIEW，
 * 外部打开的文件先拷到缓存目录，再通过 http://app.local/__opened/ 交给页面导入。
 */
public class MainActivity extends Activity {
    private static final String HOST = "app.local";
    private static final String START_URL = "http://" + HOST + "/index.html";
    private static final String OPENED_PREFIX = "/__opened/";
    private static final int REQUEST_OPEN_FILE = 1001;
    private static final int REQUEST_SAVE_FILE = 1002;
    private static final long MAX_OPEN_BYTES = 50L * 1024 * 1024;

    private WebView webView;
    private ValueCallback<Uri[]> fileCallback;
    private byte[] pendingBytes;
    private String pendingMime = "application/octet-stream";

    // 页面就绪后把待打开文件的元数据 push 给 window.__canvasSheetOpenFile
    private boolean pageReady = false;
    private String pendingOpenJson = null;
    private String openedMime = "application/octet-stream";

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        webView = new WebView(this);
        webView.setLayoutParams(new ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT));

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowContentAccess(true);
        settings.setAllowFileAccess(false);
        settings.setSupportZoom(false);
        settings.setBuiltInZoomControls(false);
        settings.setDisplayZoomControls(false);
        settings.setMediaPlaybackRequiresUserGesture(true);

        webView.setBackgroundColor(0xFFF8FAFA);
        webView.setWebViewClient(new AssetClient());
        webView.setWebChromeClient(new PickerClient());
        webView.addJavascriptInterface(new Bridge(), "AndroidHost");

        setContentView(webView);
        webView.loadUrl(START_URL);
        handleViewIntent(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleViewIntent(intent);
    }

    @Override
    protected void onDestroy() {
        if (webView != null) {
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }

    // ---------- 本地资源 ----------

    private static String mimeOf(String path) {
        String lower = path.toLowerCase();
        if (lower.endsWith(".html") || lower.endsWith(".htm")) return "text/html";
        if (lower.endsWith(".css")) return "text/css";
        if (lower.endsWith(".js") || lower.endsWith(".mjs")) return "text/javascript";
        if (lower.endsWith(".json")) return "application/json";
        if (lower.endsWith(".svg")) return "image/svg+xml";
        if (lower.endsWith(".png")) return "image/png";
        if (lower.endsWith(".woff2")) return "font/woff2";
        if (lower.endsWith(".csv")) return "text/csv";
        if (lower.endsWith(".xlsx")) return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
        if (lower.endsWith(".xls")) return "application/vnd.ms-excel";
        return "application/octet-stream";
    }

    private class AssetClient extends WebViewClient {
        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            Uri uri = request.getUrl();
            if (uri == null || !HOST.equals(uri.getHost())) return null;
            String path = uri.getPath();
            if (path == null || path.isEmpty() || "/".equals(path)) path = "/index.html";
            if (path.startsWith("/")) path = path.substring(1);
            if (path.startsWith("__opened/")) {
                return serveOpened(path.substring("__opened/".length()));
            }
            if (path.contains("..")) return notFound();
            try {
                InputStream stream = getAssets().open("www/" + path);
                return new WebResourceResponse(mimeOf(path), "utf-8", 200, "OK", null, stream);
            } catch (IOException error) {
                return notFound();
            }
        }

        private WebResourceResponse serveOpened(String token) {
            if (token.isEmpty() || token.contains("/") || token.contains("..")) return notFound();
            File file = new File(new File(getCacheDir(), "opened"), token);
            if (!file.isFile()) return notFound();
            try {
                String mime = openedMime == null || openedMime.isEmpty() ? "application/octet-stream" : openedMime;
                return new WebResourceResponse(mime, "utf-8", 200, "OK", null, new FileInputStream(file));
            } catch (IOException error) {
                return notFound();
            }
        }

        private WebResourceResponse notFound() {
            return new WebResourceResponse(
                    "text/plain", "utf-8", 404, "Not Found", null,
                    new ByteArrayInputStream(new byte[0]));
        }
    }

    // ---------- 文件关联：ACTION_VIEW 传入的 xlsx / xls / csv ----------

    private void handleViewIntent(final Intent intent) {
        if (intent == null || !Intent.ACTION_VIEW.equals(intent.getAction())) return;
        final Uri uri = intent.getData();
        if (uri == null) return;
        final String type = intent.getType();
        new Thread(new Runnable() {
            @Override
            public void run() {
                try {
                    String name = displayNameOf(uri);
                    String mime = type;
                    if (mime == null || mime.isEmpty()) {
                        try {
                            mime = getContentResolver().getType(uri);
                        } catch (Exception ignored) {
                            mime = null;
                        }
                    }
                    if (mime == null || mime.isEmpty()) mime = mimeOf(name);

                    File dir = new File(getCacheDir(), "opened");
                    if (!dir.isDirectory() && !dir.mkdirs()) {
                        throw new IOException("无法创建缓存目录");
                    }
                    File[] stale = dir.listFiles();
                    if (stale != null) {
                        for (File old : stale) old.delete();
                    }
                    String token = "f" + System.currentTimeMillis();
                    File target = new File(dir, token);
                    InputStream input = getContentResolver().openInputStream(uri);
                    if (input == null) throw new IOException("无法读取文件");
                    long total = 0;
                    try (InputStream in = input; OutputStream out = new FileOutputStream(target)) {
                        byte[] buffer = new byte[16384];
                        int read;
                        while ((read = in.read(buffer)) != -1) {
                            total += read;
                            if (total > MAX_OPEN_BYTES) {
                                throw new IOException("文件超过 50MB");
                            }
                            out.write(buffer, 0, read);
                        }
                    } catch (IOException error) {
                        target.delete();
                        throw error;
                    }

                    openedMime = mime;
                    JSONObject payload = new JSONObject();
                    payload.put("name", name);
                    payload.put("mime", mime);
                    payload.put("url", "http://" + HOST + OPENED_PREFIX + token);
                    deliverOpenFile(payload.toString());
                } catch (Exception error) {
                    toast("打开失败：" + error.getMessage());
                }
            }
        }).start();
    }

    private String displayNameOf(Uri uri) {
        if ("content".equals(uri.getScheme())) {
            try (Cursor cursor = getContentResolver().query(
                    uri, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null)) {
                if (cursor != null && cursor.moveToFirst()) {
                    int index = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                    if (index >= 0) {
                        String name = cursor.getString(index);
                        if (name != null && !name.isEmpty()) return name;
                    }
                }
            } catch (Exception ignored) {
                // 查询失败就退回路径末段
            }
        }
        String last = uri.getLastPathSegment();
        if (last != null && !last.isEmpty()) {
            int slash = last.lastIndexOf('/');
            return slash >= 0 ? last.substring(slash + 1) : last;
        }
        return "workbook.xlsx";
    }

    private void deliverOpenFile(final String json) {
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                pendingOpenJson = json;
                flushPendingOpenFile();
            }
        });
    }

    private void flushPendingOpenFile() {
        if (!pageReady || pendingOpenJson == null || webView == null) return;
        String json = pendingOpenJson;
        pendingOpenJson = null;
        String script = "window.__canvasSheetOpenFile && window.__canvasSheetOpenFile(" + json + ")";
        webView.evaluateJavascript(script, null);
    }

    // ---------- 打开文件：把系统选择器结果交给 WebView ----------

    private class PickerClient extends WebChromeClient {
        @Override
        public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
            if (fileCallback != null) fileCallback.onReceiveValue(null);
            fileCallback = callback;
            Intent intent = params.createIntent();
            intent.addCategory(Intent.CATEGORY_OPENABLE);
            try {
                startActivityForResult(intent, REQUEST_OPEN_FILE);
                return true;
            } catch (Exception error) {
                fileCallback = null;
                toast("没有可用的文件选择器");
                return false;
            }
        }
    }

    // ---------- 保存文件：ACTION_CREATE_DOCUMENT，不需要存储权限 ----------

    private class Bridge {
        @JavascriptInterface
        public String platform() {
            return "android";
        }

        @JavascriptInterface
        public void appReady() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    pageReady = true;
                    flushPendingOpenFile();
                }
            });
        }

        @JavascriptInterface
        public void saveFile(final String fileName, final String mimeType, final String base64) {
            if (base64 == null) return;
            try {
                pendingBytes = Base64.decode(base64, Base64.DEFAULT);
            } catch (IllegalArgumentException error) {
                toast("保存失败：文件内容无法解码");
                return;
            }
            pendingMime = mimeType == null || mimeType.isEmpty()
                    ? "application/octet-stream" : mimeType;
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
                    intent.addCategory(Intent.CATEGORY_OPENABLE);
                    intent.setType(pendingMime);
                    intent.putExtra(Intent.EXTRA_TITLE, fileName == null ? "workbook.xlsx" : fileName);
                    try {
                        startActivityForResult(intent, REQUEST_SAVE_FILE);
                    } catch (Exception error) {
                        pendingBytes = null;
                        toast("没有可用的保存位置");
                    }
                }
            });
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == REQUEST_OPEN_FILE) {
            ValueCallback<Uri[]> callback = fileCallback;
            fileCallback = null;
            if (callback != null) {
                callback.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(resultCode, data));
            }
            return;
        }
        if (requestCode == REQUEST_SAVE_FILE) {
            byte[] bytes = pendingBytes;
            pendingBytes = null;
            if (resultCode == RESULT_OK && data != null && data.getData() != null && bytes != null) {
                writeTo(data.getData(), bytes);
            } else {
                notifyWeb("canceled");
            }
        }
    }

    private void writeTo(Uri uri, byte[] bytes) {
        OutputStream output = null;
        try {
            output = getContentResolver().openOutputStream(uri);
            if (output == null) throw new IOException("无法打开目标文件");
            output.write(bytes);
            output.flush();
            toast("已保存");
            notifyWeb("saved");
        } catch (IOException error) {
            toast("保存失败：" + error.getMessage());
            notifyWeb("failed");
        } finally {
            if (output != null) {
                try {
                    output.close();
                } catch (IOException ignored) {
                    // 关闭失败不影响已写入的内容
                }
            }
        }
    }

    // 把保存结果回传给页面，让页面上的提示与真实结果一致
    private void notifyWeb(final String result) {
        if (webView == null) return;
        webView.post(new Runnable() {
            @Override
            public void run() {
                String script = "window.__canvasSheetSaveResult && window.__canvasSheetSaveResult('"
                        + result + "')";
                webView.evaluateJavascript(script, null);
            }
        });
    }

    private void toast(final String message) {
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                Toast.makeText(MainActivity.this, message, Toast.LENGTH_SHORT).show();
            }
        });
    }
}
