package com.mobilestats.monitor;

import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;

import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.security.GeneralSecurityException;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/**
 * Cifra o token do dispositivo com uma chave AES guardada no Android Keystore.
 * O texto cifrado é guardado em SharedPreferences;
 * a chave nunca sai do Keystore.
 */
final class TokenVault {

    private static final String KEYSTORE = "AndroidKeyStore";
    private static final String ALIAS = "mobilestats_token_v1";
    private static final String TRANSFORMATION = "AES/GCM/NoPadding";

    private TokenVault() {
    }

    static String encrypt(String plain) throws GeneralSecurityException {
        Cipher cipher = Cipher.getInstance(TRANSFORMATION);
        cipher.init(Cipher.ENCRYPT_MODE, key());
        byte[] cipherText = cipher.doFinal(plain.getBytes(StandardCharsets.UTF_8));
        return Base64.encodeToString(cipher.getIV(), Base64.NO_WRAP) + ":"
                + Base64.encodeToString(cipherText, Base64.NO_WRAP);
    }

    static String decrypt(String stored) throws GeneralSecurityException {
        String[] parts = stored.split(":", 2);
        if (parts.length != 2) {
            throw new GeneralSecurityException("formato de token inválido");
        }
        Cipher cipher = Cipher.getInstance(TRANSFORMATION);
        cipher.init(Cipher.DECRYPT_MODE, key(),
                new GCMParameterSpec(128, Base64.decode(parts[0], Base64.NO_WRAP)));
        byte[] plain = cipher.doFinal(Base64.decode(parts[1], Base64.NO_WRAP));
        return new String(plain, StandardCharsets.UTF_8);
    }

    private static SecretKey key() throws GeneralSecurityException {
        try {
            KeyStore keyStore = KeyStore.getInstance(KEYSTORE);
            keyStore.load(null);
            if (!keyStore.containsAlias(ALIAS)) {
                KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE);
                generator.init(new KeyGenParameterSpec.Builder(ALIAS,
                        KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                        .setKeySize(256)
                        .build());
                generator.generateKey();
            }
            return (SecretKey) keyStore.getKey(ALIAS, null);
        } catch (java.io.IOException | java.security.cert.CertificateException e) {
            throw new GeneralSecurityException("falha ao acessar o Keystore", e);
        }
    }
}
