package com.primsius.companion;

import java.net.URI;
import java.net.URISyntaxException;
import java.util.regex.Pattern;

/** Pure-Java validation shared by the native UI and local unit tests. */
public final class CompanionProtocol {
    private static final Pattern IPV4 = Pattern.compile("^(?:0|[1-9][0-9]{0,2})(?:\\.(?:0|[1-9][0-9]{0,2})){3}$");
    private static final Pattern TEXT = Pattern.compile("[\\p{L}\\p{N} .,!?_-]{1,240}");

    private CompanionProtocol() {}

    public static final class Endpoint {
        public final URI uri;
        public final String origin;
        public final String host;
        public final int port;

        private Endpoint(URI uri, String origin, String host, int port) {
            this.uri = uri;
            this.origin = origin;
            this.host = host;
            this.port = port;
        }
    }

    public static Endpoint parseEndpoint(String raw) {
        if (raw == null || raw.trim().isEmpty()) throw new IllegalArgumentException("أدخل عنوان Primsius المحلي عبر HTTPS.");
        final URI uri;
        try {
            uri = new URI(raw.trim());
        } catch (URISyntaxException error) {
            throw new IllegalArgumentException("عنوان الخادم غير صالح.");
        }
        if (!"https".equalsIgnoreCase(uri.getScheme()) || uri.getHost() == null
                || uri.getRawUserInfo() != null || uri.getRawQuery() != null || uri.getRawFragment() != null
                || !(uri.getRawPath() == null || uri.getRawPath().isEmpty() || "/".equals(uri.getRawPath()))) {
            throw new IllegalArgumentException("استخدم عنوان HTTPS مباشرًا بلا مسار أو بيانات دخول.");
        }
        String host = uri.getHost();
        if (!isPrivateIpv4(host)) throw new IllegalArgumentException("استخدم عنوان IPv4 خاصًا على الشبكة المحلية، مثل 192.168.1.20.");
        int port = uri.getPort() < 0 ? 443 : uri.getPort();
        if (port < 1 || port > 65535) throw new IllegalArgumentException("منفذ HTTPS غير صالح.");
        String origin = "https://" + host + (uri.getPort() < 0 ? "" : ":" + port);
        try {
            return new Endpoint(new URI(origin), origin, host, port);
        } catch (URISyntaxException impossible) {
            throw new IllegalArgumentException("عنوان الخادم غير صالح.");
        }
    }

    public static boolean isPrivateIpv4(String host) {
        if (host == null || !IPV4.matcher(host).matches()) return false;
        String[] fields = host.split("\\.");
        int[] octets = new int[4];
        for (int i = 0; i < fields.length; i++) {
            try { octets[i] = Integer.parseInt(fields[i]); }
            catch (NumberFormatException error) { return false; }
            if (octets[i] < 0 || octets[i] > 255) return false;
        }
        int a = octets[0], b = octets[1];
        if (a == 10 || (a == 172 && b >= 16 && b <= 31) || (a == 192 && b == 168)) return true;
        return a == 169 && b == 254;
    }

    public static int coordinate(String value, String label) {
        if (value == null || !value.trim().matches("[0-9]{1,5}")) throw new IllegalArgumentException("أدخل قيمة صحيحة للإحداثي " + label + ".");
        int number;
        try { number = Integer.parseInt(value.trim()); }
        catch (NumberFormatException error) { throw new IllegalArgumentException("الإحداثي خارج النطاق."); }
        if (number < 0 || number > 32767) throw new IllegalArgumentException("الإحداثي يجب أن يكون بين 0 و32767.");
        return number;
    }

    public static String validateText(String value) {
        if (value == null || !TEXT.matcher(value).matches()) {
            throw new IllegalArgumentException("النص يجب أن يكون من 1 إلى 240 حرفًا، وبلا رموز أو أوامر.");
        }
        return value;
    }
}
