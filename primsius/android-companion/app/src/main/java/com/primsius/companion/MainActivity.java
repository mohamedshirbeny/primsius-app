package com.primsius.companion;

import android.app.Activity;
import android.app.AlertDialog;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.text.InputType;
import android.view.View;
import android.view.ViewGroup;
import android.widget.ArrayAdapter;
import android.widget.Button;
import android.widget.EditText;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.Spinner;
import android.widget.TextView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import javax.net.ssl.HttpsURLConnection;

/** A small, deliberately bounded client for an already-secured Primsius server. */
public final class MainActivity extends Activity {
    private final ExecutorService io = Executors.newSingleThreadExecutor();
    private final Handler main = new Handler(Looper.getMainLooper());
    private SessionStore sessionStore;
    private SessionStore.Session session;
    private LinearLayout page;
    private LinearLayout pairingCard;
    private LinearLayout controlsCard;
    private EditText endpointInput;
    private EditText codeInput;
    private EditText xInput;
    private EditText yInput;
    private EditText textInput;
    private TextView statusText;
    private TextView permissionText;
    private Spinner deviceSpinner;
    private Button pairButton;
    private Button tapButton;
    private Button typeButton;
    private Button captureButton;
    private Button refreshButton;
    private Button forgetButton;
    private boolean controlEnabled;
    private boolean captureEnabled;
    private boolean busy;
    private final List<Device> devices = new ArrayList<>();

    private static final class Device {
        final String serial;
        final String model;
        Device(String serial, String model) { this.serial = serial; this.model = model; }
        @Override public String toString() { return model + " · " + serial; }
    }

    private static final class HttpResult {
        final int status;
        final String body;
        final String setCookie;
        HttpResult(int status, String body, String setCookie) { this.status = status; this.body = body; this.setCookie = setCookie; }
    }

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        sessionStore = new SessionStore(this);
        buildUi();
        session = sessionStore.load();
        renderSessionState();
        if (session != null) refreshStatus();
    }

    @Override protected void onDestroy() {
        io.shutdownNow();
        super.onDestroy();
    }

    private void buildUi() {
        ScrollView scroll = new ScrollView(this);
        scroll.setFillViewport(true);
        page = new LinearLayout(this);
        page.setOrientation(LinearLayout.VERTICAL);
        page.setPadding(dp(18), dp(22), dp(18), dp(28));
        page.setBackgroundColor(0xFFF4F6F8);
        scroll.addView(page);
        setContentView(scroll);

        TextView title = text("Primsius Companion", 25, true);
        page.addView(title, params(-1, -2, 0, 0, 0, 4));
        TextView subtitle = text("تحكم محدود من الهاتف إلى خادم Primsius المحلي. كل نقرة أو نص أو لقطة شاشة تحتاج موافقة منفصلة.", 15, false);
        page.addView(subtitle, params(-1, -2, 0, 0, 0, 14));

        pairingCard = card();
        page.addView(pairingCard, params(-1, -2, 0, 0, 0, 12));
        pairingCard.addView(text("اقتران آمن", 19, true));
        pairingCard.addView(text("أدخل عنوان HTTPS الخاص بالخادم ورمز الاقتران لمرة واحدة الظاهر في الطرفية. يجب أن تثق Android بشهادة الخادم.", 14, false), params(-1, -2, 0, 6, 0, 8));
        endpointInput = input("https://192.168.1.20:5116", InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        pairingCard.addView(endpointInput, params(-1, -2, 0, 0, 0, 8));
        codeInput = input("رمز الاقتران المؤقت", InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD);
        pairingCard.addView(codeInput, params(-1, -2, 0, 0, 0, 8));
        pairButton = button("اقتران بهذا الخادم");
        pairingCard.addView(pairButton);
        pairButton.setOnClickListener(v -> pair());

        controlsCard = card();
        page.addView(controlsCard, params(-1, -2, 0, 0, 0, 12));
        controlsCard.addView(text("حالة الأجهزة", 19, true));
        statusText = text("غير متصل", 14, false);
        controlsCard.addView(statusText, params(-1, -2, 0, 6, 0, 6));
        permissionText = text("", 14, false);
        controlsCard.addView(permissionText, params(-1, -2, 0, 0, 0, 8));
        deviceSpinner = new Spinner(this);
        controlsCard.addView(deviceSpinner, params(-1, -2, 0, 0, 0, 8));

        TextView bounds = text("الإجراءات المسموحة هنا: نقرة واحدة بإحداثيات محدودة، أو كتابة نص بسيط حتى 240 حرفًا. لا توجد أوامر shell أو تشغيل تطبيقات أو ماكرو.", 14, false);
        controlsCard.addView(bounds, params(-1, -2, 0, 2, 0, 8));
        LinearLayout coords = new LinearLayout(this);
        coords.setOrientation(LinearLayout.HORIZONTAL);
        xInput = input("X", InputType.TYPE_CLASS_NUMBER);
        yInput = input("Y", InputType.TYPE_CLASS_NUMBER);
        coords.addView(xInput, new LinearLayout.LayoutParams(0, dp(52), 1));
        coords.addView(yInput, new LinearLayout.LayoutParams(0, dp(52), 1));
        controlsCard.addView(coords, params(-1, -2, 0, 0, 0, 8));
        tapButton = button("طلب نقرة واحدة");
        controlsCard.addView(tapButton, params(-1, -2, 0, 0, 0, 8));
        tapButton.setOnClickListener(v -> requestTap());
        textInput = input("نص بسيط (حد أقصى 240 حرفًا)", InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_MULTI_LINE);
        controlsCard.addView(textInput, params(-1, -2, 0, 0, 0, 8));
        typeButton = button("طلب كتابة النص");
        controlsCard.addView(typeButton, params(-1, -2, 0, 0, 0, 8));
        typeButton.setOnClickListener(v -> requestText());
        captureButton = button("طلب لقطة شاشة");
        controlsCard.addView(captureButton, params(-1, -2, 0, 0, 0, 8));
        captureButton.setOnClickListener(v -> requestCapture());
        refreshButton = button("تحديث الحالة");
        controlsCard.addView(refreshButton, params(-1, -2, 0, 0, 0, 8));
        refreshButton.setOnClickListener(v -> refreshStatus());
        forgetButton = button("إلغاء اقتران هذا التطبيق");
        controlsCard.addView(forgetButton);
        forgetButton.setOnClickListener(v -> confirmRevoke());

        TextView privacy = text("الجلسة تُحفظ مشفّرة بمفتاح Android Keystore. الاتصال يقبل HTTPS إلى IPv4 خاص فقط ويعتمد تحقق الشهادة المعتاد في Android؛ لا يوجد تجاوز لتحذير الشهادة.", 13, false);
        page.addView(privacy, params(-1, -2, 0, 8, 0, 0));
        renderSessionState();
    }

    private void pair() {
        final CompanionProtocol.Endpoint endpoint;
        try { endpoint = CompanionProtocol.parseEndpoint(endpointInput.getText().toString()); }
        catch (Exception error) { showError(error.getMessage()); return; }
        String code = codeInput.getText().toString().trim();
        if (!code.matches("(?i)(?:[a-f0-9]{4}-?){4}")) {
            showError("أدخل رمز الطرفية المكوّن من 16 خانة سداسية عشرية.");
            return;
        }
        code = code.replace("-", "").toUpperCase();
        final String pairingCode = code;
        setBusy(true, "جارٍ الاقتران عبر HTTPS…");
        runAsync(() -> {
            HttpResult response = request(endpoint, "/api/pairing/claim", "POST",
                    new JSONObject().put("code", pairingCode).put("deviceName", "Primsius Android companion"), null);
            requireSuccess(response);
            String token = extractCookieToken(response.setCookie);
            JSONObject body = new JSONObject(response.body);
            String sessionId = body.getJSONObject("session").getString("id");
            sessionStore.save(endpoint.origin, token, sessionId);
            return new SessionStore.Session(endpoint.origin, token, sessionId);
        }, result -> {
            session = result;
            codeInput.setText("");
            renderSessionState();
            refreshStatus();
        });
    }

    private void refreshStatus() {
        if (session == null) return;
        setBusy(true, "جارٍ قراءة حالة ADB والصلاحيات…");
        runAsync(() -> {
            JSONObject response = api("/api/device/mobile/status", "GET", null);
            JSONObject mobile = response.optJSONObject("mobile");
            if (mobile == null) throw new IllegalStateException("استجابة حالة الجهاز غير مكتملة.");
            return mobile;
        }, this::applyStatus);
    }

    private void applyStatus(JSONObject mobile) {
        devices.clear();
        JSONArray list = mobile.optJSONArray("devices");
        if (list != null) {
            for (int i = 0; i < list.length(); i++) {
                JSONObject item = list.optJSONObject(i);
                if (item == null) continue;
                String serial = item.optString("serial", "");
                if (!serial.matches("[A-Za-z0-9._:-]{1,128}")) continue;
                devices.add(new Device(serial, item.optString("model", "Android")));
            }
        }
        ArrayAdapter<Device> adapter = new ArrayAdapter<>(this, android.R.layout.simple_spinner_item, devices);
        adapter.setDropDownViewResource(android.R.layout.simple_spinner_dropdown_item);
        deviceSpinner.setAdapter(adapter);
        busy = false;
        boolean available = mobile.optBoolean("available", false);
        boolean control = mobile.optJSONObject("permissions") != null && mobile.optJSONObject("permissions").optBoolean("control", false);
        boolean capture = mobile.optJSONObject("permissions") != null && mobile.optJSONObject("permissions").optBoolean("screenCapture", false);
        controlEnabled = control;
        captureEnabled = capture;
        String message = mobile.optString("message", "");
        statusText.setText(available
                ? (devices.isEmpty() ? "ADB متاح، ولا يوجد جهاز مفوّض متصل الآن." : "متصل: " + devices.size() + " جهاز Android")
                : (message.isEmpty() ? "ADB غير متاح على الكمبيوتر المضيف." : message));
        permissionText.setText("التحكم: " + (control ? "مفعّل" : "مغلق") + " · التقاط الشاشة: " + (capture ? "مفعّل" : "مغلق")
                + (control || capture ? "\nيمكن تغيير الصلاحيات من لوحة Primsius على الكمبيوتر؛ التطبيق لا يفعّلها." : "\nفعّل الصلاحية المطلوبة من لوحة Primsius على الكمبيوتر؛ التطبيق لا يفعّلها."));
        boolean hasDevice = !devices.isEmpty();
        setBusy(false, null);
    }

    private void requestTap() {
        if (!requireActionReady()) return;
        final int x, y;
        try {
            x = CompanionProtocol.coordinate(xInput.getText().toString(), "X");
            y = CompanionProtocol.coordinate(yInput.getText().toString(), "Y");
        } catch (Exception error) { showError(error.getMessage()); return; }
        JSONObject action = new JSONObject();
        try { action.put("type", "tap").put("x", x).put("y", y); }
        catch (Exception ignored) { return; }
        String serial = selectedSerial();
        requestActionApproval(serial, action, "نقرة واحدة على الجهاز " + serial + " عند الإحداثيين X=" + x + " وY=" + y + ".");
    }

    private void requestText() {
        if (!requireActionReady()) return;
        final String value;
        try { value = CompanionProtocol.validateText(textInput.getText().toString()); }
        catch (Exception error) { showError(error.getMessage()); return; }
        JSONObject action = new JSONObject();
        try { action.put("type", "text").put("text", value); }
        catch (Exception ignored) { return; }
        String serial = selectedSerial();
        requestActionApproval(serial, action, "كتابة النص التالي حرفيًا على الجهاز " + serial + ":\n\n" + value);
    }

    private void requestActionApproval(String serial, JSONObject action, String summary) {
        setBusy(true, "جارٍ طلب موافقة أحادية الاستخدام…");
        runAsync(() -> {
            JSONObject approval = api("/api/device/mobile/input/approval", "POST",
                    new JSONObject().put("serial", serial).put("action", action));
            return approval.getString("approvalToken");
        }, token -> {
            setBusy(false, null);
            new AlertDialog.Builder(this)
                    .setTitle("تأكيد إجراء Android")
                    .setMessage(summary + "\n\nلن يُرسل الإجراء إلا إذا ضغطت تنفيذ الآن. الموافقة مؤقتة ولمرة واحدة.")
                    .setNegativeButton("إلغاء", (dialog, which) -> { })
                    .setPositiveButton("تنفيذ الآن", (dialog, which) -> executeAction(serial, action, token))
                    .show();
        });
    }

    private void executeAction(String serial, JSONObject action, String token) {
        setBusy(true, "جارٍ تنفيذ الإجراء الذي أكّدته…");
        runAsync(() -> api("/api/device/mobile/input", "POST",
                new JSONObject().put("serial", serial).put("action", action).put("approvalToken", token)), result -> {
            setBusy(false, "تم تنفيذ الإجراء المؤكد.");
            refreshStatus();
        });
    }

    private void requestCapture() {
        if (!requireActionReady()) return;
        String serial = selectedSerial();
        setBusy(true, "جارٍ طلب موافقة التقاط الشاشة…");
        runAsync(() -> {
            JSONObject approval = api("/api/device/mobile/screen-capture/approval", "POST", new JSONObject().put("serial", serial));
            return approval.getString("approvalToken");
        }, token -> {
            setBusy(false, null);
            new AlertDialog.Builder(this)
                    .setTitle("تأكيد لقطة شاشة")
                    .setMessage("سيُلتقط محتوى الشاشة الحالي من " + serial + " ويُعرض داخل هذا التطبيق فقط. لن يُرسل إلى مزود ذكاء اصطناعي. هل تريد المتابعة؟")
                    .setNegativeButton("إلغاء", (dialog, which) -> { })
                    .setPositiveButton("التقاط الآن", (dialog, which) -> capture(serial, token))
                    .show();
        });
    }

    private void capture(String serial, String token) {
        setBusy(true, "جارٍ التقاط الشاشة بعد تأكيدك…");
        runAsync(() -> {
            JSONObject response = api("/api/device/mobile/screen-capture", "POST",
                    new JSONObject().put("serial", serial).put("approvalToken", token));
            String mime = response.optString("mimeType", "");
            if (!"image/png".equals(mime)) throw new IllegalStateException("استجابة لقطة الشاشة ليست PNG.");
            String encoded = response.getString("data");
            if (encoded.length() > 6 * 1024 * 1024) throw new IllegalStateException("حجم الصورة أكبر من الحد المحلي.");
            byte[] bytes = android.util.Base64.decode(encoded, android.util.Base64.DEFAULT);
            BitmapFactory.Options bounds = new BitmapFactory.Options();
            bounds.inJustDecodeBounds = true;
            BitmapFactory.decodeByteArray(bytes, 0, bytes.length, bounds);
            if (bounds.outWidth < 1 || bounds.outHeight < 1) throw new IllegalStateException("أبعاد لقطة الشاشة غير صالحة.");
            int sample = 1;
            while (Math.max(bounds.outWidth / sample, bounds.outHeight / sample) > 1600) sample *= 2;
            BitmapFactory.Options decodeOptions = new BitmapFactory.Options();
            decodeOptions.inSampleSize = sample;
            Bitmap bitmap = BitmapFactory.decodeByteArray(bytes, 0, bytes.length, decodeOptions);
            if (bitmap == null) throw new IllegalStateException("تعذر فك صورة الشاشة.");
            return bitmap;
        }, bitmap -> {
            setBusy(false, "عُرضت اللقطة داخل التطبيق فقط.");
            ImageView image = new ImageView(this);
            image.setImageBitmap(bitmap);
            image.setAdjustViewBounds(true);
            image.setMaxHeight(dp(520));
            ScrollView container = new ScrollView(this);
            container.addView(image);
            new AlertDialog.Builder(this).setTitle("لقطة شاشة Android")
                    .setView(container).setPositiveButton("إغلاق", (dialog, which) -> bitmap.recycle()).show();
        });
    }

    private boolean requireActionReady() {
        if (busy || session == null || devices.isEmpty()) {
            showError("تحقق من الاقتران واتصال جهاز Android أولًا.");
            return false;
        }
        return true;
    }

    private String selectedSerial() {
        Object item = deviceSpinner.getSelectedItem();
        return item instanceof Device ? ((Device) item).serial : "";
    }

    private void confirmRevoke() {
        if (session == null) return;
        new AlertDialog.Builder(this)
                .setTitle("إلغاء الاقتران")
                .setMessage("سيُبطل هذا التطبيق جلسة Primsius الحالية على الخادم ويمسح بياناتها المشفّرة من الهاتف. هل تتابع؟")
                .setNegativeButton("إبقاء الاقتران", (dialog, which) -> { })
                .setPositiveButton("إلغاء الاقتران", (dialog, which) -> revokeSession())
                .show();
    }

    private void revokeSession() {
        setBusy(true, "جارٍ إبطال جلسة هذا التطبيق…");
        runAsync(() -> api("/api/pairing/revoke", "POST", new JSONObject().put("sessionId", session.sessionId)), response -> {
            sessionStore.clear();
            session = null;
            devices.clear();
            renderSessionState();
            setBusy(false, "أُبطلت الجلسة ومُسحت بياناتها من الهاتف.");
        });
    }

    private JSONObject api(String path, String method, JSONObject body) throws Exception {
        if (session == null) throw new IllegalStateException("هذا التطبيق غير مقترن.");
        CompanionProtocol.Endpoint endpoint = CompanionProtocol.parseEndpoint(session.endpoint);
        HttpResult result = request(endpoint, path, method, body, session.cookieValue);
        requireSuccess(result);
        return result.body.isEmpty() ? new JSONObject() : new JSONObject(result.body);
    }

    private HttpResult request(CompanionProtocol.Endpoint endpoint, String path, String method, JSONObject body, String cookie) throws Exception {
        URL url = new URL(endpoint.origin + path);
        HttpURLConnection connection = (HttpURLConnection) url.openConnection();
        connection.setInstanceFollowRedirects(false);
        connection.setConnectTimeout(8000);
        connection.setReadTimeout(12000);
        connection.setRequestMethod(method);
        connection.setRequestProperty("Accept", "application/json");
        connection.setRequestProperty("Origin", endpoint.origin);
        connection.setRequestProperty("Cache-Control", "no-store");
        if (cookie != null) connection.setRequestProperty("Cookie", "__Host-primsius_session=" + cookie);
        if (body != null) {
            connection.setDoOutput(true);
            connection.setRequestProperty("Content-Type", "application/json; charset=utf-8");
            byte[] bytes = body.toString().getBytes(StandardCharsets.UTF_8);
            connection.setFixedLengthStreamingMode(bytes.length);
            try (OutputStream output = connection.getOutputStream()) { output.write(bytes); }
        }
        int code = connection.getResponseCode();
        InputStream stream = code >= 400 ? connection.getErrorStream() : connection.getInputStream();
        String text = stream == null ? "" : new String(readBounded(stream, 6 * 1024 * 1024), StandardCharsets.UTF_8);
        String setCookie = connection.getHeaderField("Set-Cookie");
        connection.disconnect();
        return new HttpResult(code, text, setCookie);
    }

    private static byte[] readBounded(InputStream input, int maxBytes) throws Exception {
        try (InputStream in = input; ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            byte[] buffer = new byte[8192];
            int count;
            while ((count = in.read(buffer)) != -1) {
                if (out.size() + count > maxBytes) throw new IllegalStateException("استجابة الخادم تجاوزت الحجم المسموح.");
                out.write(buffer, 0, count);
            }
            return out.toByteArray();
        }
    }

    private static void requireSuccess(HttpResult response) throws Exception {
        if (response.status >= 200 && response.status < 300) return;
        String message = "فشل طلب Primsius (HTTP " + response.status + ").";
        try { message = new JSONObject(response.body).optString("error", message); }
        catch (Exception ignored) { }
        throw new IllegalStateException(message);
    }

    private static String extractCookieToken(String setCookie) {
        if (setCookie == null) throw new IllegalStateException("لم يُرجع الخادم جلسة اقتران آمنة.");
        Matcher matcher = Pattern.compile("^__Host-primsius_session=([A-Za-z0-9_-]{43})(?:;|$)").matcher(setCookie);
        if (!matcher.find()) throw new IllegalStateException("صيغة جلسة الخادم غير متوقعة.");
        return matcher.group(1);
    }

    private <T> void runAsync(ThrowingSupplier<T> work, Success<T> success) {
        io.execute(() -> {
            try {
                T value = work.get();
                main.post(() -> { if (!isFinishing()) success.accept(value); });
            } catch (Exception error) {
                main.post(() -> {
                    if (isFinishing()) return;
                    setBusy(false, null);
                    showError(error.getMessage() == null ? "تعذر الاتصال بخادم Primsius." : error.getMessage());
                });
            }
        });
    }

    private interface ThrowingSupplier<T> { T get() throws Exception; }
    private interface Success<T> { void accept(T value); }

    private void renderSessionState() {
        boolean paired = session != null;
        pairingCard.setVisibility(paired ? View.GONE : View.VISIBLE);
        controlsCard.setVisibility(paired ? View.VISIBLE : View.GONE);
        if (paired) endpointInput.setText(session.endpoint);
        if (!paired) statusText.setText("غير متصل؛ أكمل الاقتران عبر HTTPS.");
    }

    private void setBusy(boolean value, String message) {
        busy = value;
        if (message != null && statusText != null) statusText.setText(message);
        if (pairButton != null) pairButton.setEnabled(!value);
        if (refreshButton != null) refreshButton.setEnabled(!value && session != null);
        if (forgetButton != null) forgetButton.setEnabled(!value && session != null);
        boolean hasDevice = !devices.isEmpty();
        if (tapButton != null) tapButton.setEnabled(!value && controlEnabled && hasDevice);
        if (typeButton != null) typeButton.setEnabled(!value && controlEnabled && hasDevice);
        if (captureButton != null) captureButton.setEnabled(!value && captureEnabled && hasDevice);
        if (deviceSpinner != null) deviceSpinner.setEnabled(!value && hasDevice);
    }

    private void showError(String message) {
        new AlertDialog.Builder(this).setTitle("تعذر إكمال الطلب")
                .setMessage(message == null ? "حدث خطأ غير متوقع." : message)
                .setPositiveButton("حسنًا", null).show();
    }

    private LinearLayout card() {
        LinearLayout layout = new LinearLayout(this);
        layout.setOrientation(LinearLayout.VERTICAL);
        layout.setPadding(dp(16), dp(16), dp(16), dp(16));
        layout.setBackgroundColor(0xFFFFFFFF);
        return layout;
    }

    private EditText input(String hint, int inputType) {
        EditText field = new EditText(this);
        field.setSingleLine(inputType != (InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_MULTI_LINE));
        field.setInputType(inputType);
        field.setHint(hint);
        field.setTextSize(15);
        field.setPadding(dp(12), dp(8), dp(12), dp(8));
        return field;
    }

    private TextView text(String value, int size, boolean bold) {
        TextView view = new TextView(this);
        view.setText(value);
        view.setTextSize(size);
        view.setTextColor(0xFF18212B);
        if (bold) view.setTypeface(null, android.graphics.Typeface.BOLD);
        return view;
    }

    private Button button(String label) {
        Button button = new Button(this);
        button.setText(label);
        return button;
    }

    private LinearLayout.LayoutParams params(int width, int height, int left, int top, int right, int bottom) {
        LinearLayout.LayoutParams result = new LinearLayout.LayoutParams(width, height);
        result.setMargins(dp(left), dp(top), dp(right), dp(bottom));
        return result;
    }

    private int dp(int value) { return Math.round(value * getResources().getDisplayMetrics().density); }
}
