package com.primsius.companion;

import android.content.Context;
import android.content.SharedPreferences;
import android.os.Build;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;

import java.nio.charset.StandardCharsets;
import java.security.KeyStore;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/** Stores the session cookie encrypted with a non-exportable Android Keystore key. */
public final class SessionStore {
    private static final String PREFS = "primsius_companion_session";
    private static final String KEY_ALIAS = "primsius_companion_session_v1";
    private static final String TRANSFORMATION = "AES/GCM/NoPadding";
    private final SharedPreferences preferences;

    public SessionStore(Context context) {
        preferences = context.getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    public static final class Session {
        public final String endpoint;
        public final String cookieValue;
        public final String sessionId;

        Session(String endpoint, String cookieValue, String sessionId) {
            this.endpoint = endpoint;
            this.cookieValue = cookieValue;
            this.sessionId = sessionId;
        }
    }

    public void save(String endpoint, String cookieValue, String sessionId) throws Exception {
        Cipher cipher = Cipher.getInstance(TRANSFORMATION);
        cipher.init(Cipher.ENCRYPT_MODE, getOrCreateKey());
        byte[] encrypted = cipher.doFinal(cookieValue.getBytes(StandardCharsets.UTF_8));
        boolean stored = preferences.edit()
                .putString("endpoint", endpoint)
                .putString("session_id", sessionId)
                .putString("cookie_iv", Base64.encodeToString(cipher.getIV(), Base64.NO_WRAP))
                .putString("cookie_data", Base64.encodeToString(encrypted, Base64.NO_WRAP))
                .commit();
        if (!stored) throw new IllegalStateException("تعذر حفظ جلسة الاقتران بأمان.");
    }

    public Session load() {
        String endpoint = preferences.getString("endpoint", null);
        String sessionId = preferences.getString("session_id", null);
        String ivText = preferences.getString("cookie_iv", null);
        String encryptedText = preferences.getString("cookie_data", null);
        if (endpoint == null || sessionId == null || ivText == null || encryptedText == null) return null;
        try {
            Cipher cipher = Cipher.getInstance(TRANSFORMATION);
            cipher.init(Cipher.DECRYPT_MODE, getOrCreateKey(), new GCMParameterSpec(128, Base64.decode(ivText, Base64.DEFAULT)));
            String cookieValue = new String(cipher.doFinal(Base64.decode(encryptedText, Base64.DEFAULT)), StandardCharsets.UTF_8);
            if (!cookieValue.matches("[A-Za-z0-9_-]{43}")) throw new IllegalArgumentException("جلسة محفوظة غير صالحة.");
            return new Session(endpoint, cookieValue, sessionId);
        } catch (Exception error) {
            clear();
            return null;
        }
    }

    public void clear() {
        preferences.edit().clear().commit();
    }

    private SecretKey getOrCreateKey() throws Exception {
        KeyStore keyStore = KeyStore.getInstance("AndroidKeyStore");
        keyStore.load(null);
        java.security.Key existing = keyStore.getKey(KEY_ALIAS, null);
        if (existing instanceof SecretKey) return (SecretKey) existing;
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) throw new IllegalStateException("يتطلب التخزين الآمن Android 6 أو أحدث.");
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        generator.init(new KeyGenParameterSpec.Builder(KEY_ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setRandomizedEncryptionRequired(true)
                .build());
        return generator.generateKey();
    }
}
