package app.pulsar.player;

import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeWebViewClient;
import java.io.File;
import java.io.FileInputStream;
import java.io.FilterInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Отдаёт файлы из папки данных приложения (Android/data/…/files) по адресу https://localhost/_media/<путь>
 * для &lt;audio&gt;, &lt;img&gt;, CSS и fetch. Адрес того же происхождения, что и страница,
 * поэтому Web Audio (эквалайзер) работает со звуком.
 *
 * Range (перемотка): WebView сам пропускает в потоке первые байты запрошенного диапазона,
 * поэтому поток отдаётся с начала файла и обрезается по концу диапазона, а мы ставим 206 и Content-Range.
 * Content-Length тоже ставит WebView: свой заголовок дал бы двойной («N, N») и ломал файлы с moov в конце.
 */
public class MediaWebViewClient extends BridgeWebViewClient {

    private static final String PREFIX = "/_media/";
    private static final Pattern RANGE = Pattern.compile("bytes=(\\d*)-(\\d*)");

    private final Bridge bridge;
    private final File root;
    private final String rootPath;

    public MediaWebViewClient(Bridge bridge, File root) {
        super(bridge);
        this.bridge = bridge;
        this.root = root;
        String p;
        try {
            p = root.getCanonicalPath();
        } catch (IOException e) {
            p = root.getAbsolutePath();
        }
        this.rootPath = p + File.separator;
    }

    @Override
    public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
        String path = request.getUrl().getEncodedPath();
        String host = request.getUrl().getHost();
        if (path != null && path.startsWith(PREFIX) && host != null && host.equals(bridge.getHost())) {
            return serve(request, path.substring(PREFIX.length()));
        }
        return super.shouldInterceptRequest(view, request);
    }

    private WebResourceResponse serve(WebResourceRequest request, String encoded) {
        Map<String, String> headers = new HashMap<>();
        headers.put("Cache-Control", "no-cache");
        headers.put("Accept-Ranges", "bytes");
        File file;
        try {
            String rel = URLDecoder.decode(encoded.replace("+", "%2B"), StandardCharsets.UTF_8.name());
            for (String part : rel.split("/")) {
                if (part.equals("..")) return error(403, "Forbidden", headers);
            }
            file = new File(root, rel);
            if (!file.getCanonicalPath().startsWith(rootPath)) return error(403, "Forbidden", headers);
        } catch (Exception e) {
            return error(400, "Bad Request", headers);
        }
        if (!file.isFile()) return error(404, "Not Found", headers);

        long size = file.length();
        String mime = mimeOf(file.getName());
        String range = null;
        for (Map.Entry<String, String> h : request.getRequestHeaders().entrySet()) {
            if (h.getKey().equalsIgnoreCase("Range")) range = h.getValue();
        }
        try {
            if (range == null) {
                return new WebResourceResponse(mime, null, 200, "OK", headers, new FileInputStream(file));
            }
            Matcher m = RANGE.matcher(range.trim());
            if (!m.matches() || (m.group(1).isEmpty() && m.group(2).isEmpty())) {
                return new WebResourceResponse(mime, null, 200, "OK", headers, new FileInputStream(file));
            }
            long start, end;
            if (m.group(1).isEmpty()) {          // bytes=-N: последние N байт
                long n = Long.parseLong(m.group(2));
                start = Math.max(0, size - n);
                end = size - 1;
            } else {
                start = Long.parseLong(m.group(1));
                end = m.group(2).isEmpty() ? size - 1 : Math.min(Long.parseLong(m.group(2)), size - 1);
            }
            if (start >= size || start > end) {
                headers.put("Content-Range", "bytes */" + size);
                return error(416, "Range Not Satisfiable", headers);
            }
            headers.put("Content-Range", "bytes " + start + "-" + end + "/" + size);
            // с начала файла: до start байты пропустит сам WebView
            return new WebResourceResponse(mime, null, 206, "Partial Content", headers, new Limited(new FileInputStream(file), end + 1));
        } catch (IOException | NumberFormatException e) {
            return error(500, "Server Error", headers);
        }
    }

    private static WebResourceResponse error(int code, String reason, Map<String, String> headers) {
        return new WebResourceResponse("text/plain", "utf-8", code, reason, headers, new java.io.ByteArrayInputStream(new byte[0]));
    }

    static String mimeOf(String name) {
        String n = name.toLowerCase(Locale.ROOT);
        int dot = n.lastIndexOf('.');
        String ext = dot >= 0 ? n.substring(dot + 1) : "";
        switch (ext) {
            case "mp3": return "audio/mpeg";
            case "m4a": case "mp4": return "audio/mp4";
            case "aac": return "audio/aac";
            case "flac": return "audio/flac";
            case "ogg": case "oga": case "opus": return "audio/ogg";
            case "wav": return "audio/wav";
            case "webm": return "audio/webm";
            case "jpg": case "jpeg": return "image/jpeg";
            case "png": return "image/png";
            case "gif": return "image/gif";
            case "webp": return "image/webp";
            case "json": return "application/json";
            case "txt": case "lrc": return "text/plain";
            default: return "application/octet-stream";
        }
    }

    /** Поток, который отдаёт не больше заданного числа байт. */
    private static final class Limited extends FilterInputStream {
        private long left;

        Limited(InputStream in, long left) {
            super(in);
            this.left = left;
        }

        @Override
        public int read() throws IOException {
            if (left <= 0) return -1;
            int b = super.read();
            if (b >= 0) left--;
            return b;
        }

        @Override
        public int read(byte[] buf, int off, int len) throws IOException {
            if (left <= 0) return -1;
            int n = super.read(buf, off, (int) Math.min(len, left));
            if (n > 0) left -= n;
            return n;
        }

        @Override
        public long skip(long n) throws IOException {
            long s = super.skip(Math.min(n, left));
            left -= s;
            return s;
        }

        @Override
        public int available() throws IOException {
            return (int) Math.min(super.available(), left);
        }
    }
}
