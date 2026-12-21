//! Mobile secret store behind core's `SecretStore`: Keychain on iOS, Android Keystore on
//! Android. Desktop keeps `KeyringCredentialStore` and `KeyringSecretStore`.

use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use acornd_core::credentials::SecretStore;

#[cfg(target_os = "android")]
use android as platform;
#[cfg(target_os = "ios")]
use ios as platform;

/// One platform store, serialised so file-backed secrets on Android do not race.
#[derive(Clone)]
pub struct MobileSecretStore {
    path: PathBuf,
    lock: Arc<Mutex<()>>,
}

impl MobileSecretStore {
    pub fn new(path: impl Into<PathBuf>) -> Self {
        Self {
            path: path.into(),
            lock: Arc::new(Mutex::new(())),
        }
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, ()> {
        self.lock
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

impl SecretStore for MobileSecretStore {
    fn get(&self, key: &str) -> Result<Option<String>, String> {
        if key.is_empty() {
            return Err("secret store: a key is required".to_string());
        }
        let _guard = self.lock();
        platform::get(&self.path, key)
    }

    fn set(&self, key: &str, value: &str) -> Result<(), String> {
        if key.is_empty() {
            return Err("secret store: a key is required".to_string());
        }
        let _guard = self.lock();
        platform::set(&self.path, key, value)
    }

    fn delete(&self, key: &str) -> Result<(), String> {
        if key.is_empty() {
            return Err("secret store: a key is required".to_string());
        }
        let _guard = self.lock();
        platform::delete(&self.path, key)
    }
}

/// iOS Keychain through the Security framework already present in the locked dependency set.
///
/// Device audit: confirm entries are readable after app restart, remain scoped to this app's
/// access group, are removed on uninstall, and survive lock/unlock without an unexpected
/// authentication prompt (default accessibility is the protected-data default).
#[cfg(target_os = "ios")]
mod ios {
    use std::path::Path;

    use security_framework::passwords::{
        delete_generic_password, generic_password, set_generic_password, PasswordOptions,
    };
    use security_framework_sys::base::errSecItemNotFound;

    const SERVICE: &str = "dev.acornd.console.secrets";

    pub(super) fn get(_path: &Path, key: &str) -> Result<Option<String>, String> {
        match generic_password(PasswordOptions::new_generic_password(SERVICE, key)) {
            Ok(bytes) => String::from_utf8(bytes)
                .map(Some)
                .map_err(|_| "keychain: stored secret is not UTF-8".to_string()),
            Err(error) if error.code() == errSecItemNotFound => Ok(None),
            Err(error) => Err(format!("keychain: {error}")),
        }
    }

    pub(super) fn set(_path: &Path, key: &str, value: &str) -> Result<(), String> {
        set_generic_password(SERVICE, key, value.as_bytes())
            .map_err(|error| format!("keychain: {error}"))
    }

    pub(super) fn delete(_path: &Path, key: &str) -> Result<(), String> {
        match delete_generic_password(SERVICE, key) {
            Ok(()) => Ok(()),
            Err(error) if error.code() == errSecItemNotFound => Ok(()),
            Err(error) => Err(format!("keychain: {error}")),
        }
    }
}

/// Android Keystore: one AES/GCM key in `AndroidKeyStore` encrypts each value, and the
/// ciphertext lives in a private JSON file under the app config folder.
///
/// Device audit: confirm the alias is generated and survives app restart, encryption and
/// decryption work on the target API level, the file stays inside app-private storage,
/// clearing app data removes the entries, and Keystore exceptions surface as sentences.
#[cfg(target_os = "android")]
mod android {
    use std::collections::BTreeMap;
    use std::fs;
    use std::path::Path;

    use jni::objects::{JByteArray, JObject, JObjectArray, JString, JValue};
    use jni::{jni_sig, jni_str, Env};

    use crate::android_jni::{jni_error, with_env};

    const ALIAS: &str = "acornd-secrets-v1";

    pub(super) fn get(path: &Path, key: &str) -> Result<Option<String>, String> {
        let entries = read_store(path)?;
        let Some(blob) = entries.get(key) else {
            return Ok(None);
        };
        decrypt_value(blob).map(Some)
    }

    pub(super) fn set(path: &Path, key: &str, value: &str) -> Result<(), String> {
        let mut entries = read_store(path)?;
        let blob = encrypt_value(value)?;
        entries.insert(key.to_string(), blob);
        write_store(path, &entries)
    }

    pub(super) fn delete(path: &Path, key: &str) -> Result<(), String> {
        let mut entries = read_store(path)?;
        if entries.remove(key).is_some() {
            write_store(path, &entries)?;
        }
        Ok(())
    }

    fn string_array<'local>(
        env: &mut Env<'local>,
        values: &[&str],
    ) -> Result<JObjectArray<'local, JString<'local>>, String> {
        let array = JObjectArray::<JString>::new(env, values.len(), &JString::default())
            .map_err(jni_error)?;
        for (index, value) in values.iter().enumerate() {
            let string = env.new_string(*value).map_err(jni_error)?;
            array.set_element(env, index, &string).map_err(jni_error)?;
        }
        Ok(array)
    }

    fn key<'local>(env: &mut Env<'local>) -> Result<JObject<'local>, String> {
        let alias = env.new_string(ALIAS).map_err(jni_error)?;
        let provider = env.new_string("AndroidKeyStore").map_err(jni_error)?;
        let store = env
            .call_static_method(
                jni_str!("java/security/KeyStore"),
                jni_str!("getInstance"),
                jni_sig!("(Ljava/lang/String;)Ljava/security/KeyStore;"),
                &[JValue::Object(&provider)],
            )
            .map_err(jni_error)?
            .l()
            .map_err(jni_error)?;
        let null = JObject::null();
        env.call_method(
            &store,
            jni_str!("load"),
            jni_sig!("(Ljava/io/InputStream;[C)V"),
            &[JValue::Object(&null), JValue::Object(&null)],
        )
        .map_err(jni_error)?;
        let has_alias = env
            .call_method(
                &store,
                jni_str!("containsAlias"),
                jni_sig!("(Ljava/lang/String;)Z"),
                &[JValue::Object(&alias)],
            )
            .map_err(jni_error)?
            .z()
            .map_err(jni_error)?;
        if has_alias {
            return env
                .call_method(
                    &store,
                    jni_str!("getKey"),
                    jni_sig!("(Ljava/lang/String;[C)Ljava/security/Key;"),
                    &[JValue::Object(&alias), JValue::Object(&null)],
                )
                .map_err(jni_error)?
                .l()
                .map_err(jni_error);
        }
        let aes = env.new_string("AES").map_err(jni_error)?;
        let generator = env
            .call_static_method(
                jni_str!("javax/crypto/KeyGenerator"),
                jni_str!("getInstance"),
                jni_sig!("(Ljava/lang/String;Ljava/lang/String;)Ljavax/crypto/KeyGenerator;"),
                &[JValue::Object(&aes), JValue::Object(&provider)],
            )
            .map_err(jni_error)?
            .l()
            .map_err(jni_error)?;
        let modes = string_array(env, &["GCM"])?;
        let paddings = string_array(env, &["NoPadding"])?;
        let builder = env
            .new_object(
                jni_str!("android/security/keystore/KeyGenParameterSpec$Builder"),
                jni_sig!("(Ljava/lang/String;I)V"),
                &[JValue::Object(&alias), JValue::Int(3)],
            )
            .map_err(jni_error)?;
        let builder = env
            .call_method(
                &builder,
                jni_str!("setBlockModes"),
                jni_sig!(
                    "([Ljava/lang/String;)Landroid/security/keystore/KeyGenParameterSpec$Builder;"
                ),
                &[JValue::Object(&modes)],
            )
            .map_err(jni_error)?
            .l()
            .map_err(jni_error)?;
        let builder = env
            .call_method(
                &builder,
                jni_str!("setEncryptionPaddings"),
                jni_sig!(
                    "([Ljava/lang/String;)Landroid/security/keystore/KeyGenParameterSpec$Builder;"
                ),
                &[JValue::Object(&paddings)],
            )
            .map_err(jni_error)?
            .l()
            .map_err(jni_error)?;
        let spec = env
            .call_method(
                &builder,
                jni_str!("build"),
                jni_sig!("()Landroid/security/keystore/KeyGenParameterSpec;"),
                &[],
            )
            .map_err(jni_error)?
            .l()
            .map_err(jni_error)?;
        env.call_method(
            &generator,
            jni_str!("init"),
            jni_sig!("(Ljava/security/spec/AlgorithmParameterSpec;)V"),
            &[JValue::Object(&spec)],
        )
        .map_err(jni_error)?;
        env.call_method(
            &generator,
            jni_str!("generateKey"),
            jni_sig!("()Ljavax/crypto/SecretKey;"),
            &[],
        )
        .map_err(jni_error)?
        .l()
        .map_err(jni_error)
    }

    fn encrypt_value(value: &str) -> Result<String, String> {
        with_env(|env| {
            let key = key(env)?;
            let transformation = env.new_string("AES/GCM/NoPadding").map_err(jni_error)?;
            let cipher = env
                .call_static_method(
                    jni_str!("javax/crypto/Cipher"),
                    jni_str!("getInstance"),
                    jni_sig!("(Ljava/lang/String;)Ljavax/crypto/Cipher;"),
                    &[JValue::Object(&transformation)],
                )
                .map_err(jni_error)?
                .l()
                .map_err(jni_error)?;
            env.call_method(
                &cipher,
                jni_str!("init"),
                jni_sig!("(ILjava/security/Key;)V"),
                &[JValue::Int(1), JValue::Object(&key)],
            )
            .map_err(jni_error)?;
            let iv = env
                .call_method(&cipher, jni_str!("getIV"), jni_sig!("()[B"), &[])
                .map_err(jni_error)?
                .l()
                .map_err(jni_error)?;
            let iv = env.cast_local::<JByteArray>(iv).map_err(jni_error)?;
            let iv = env.convert_byte_array(&iv).map_err(jni_error)?;
            let plain = env
                .byte_array_from_slice(value.as_bytes())
                .map_err(jni_error)?;
            let encrypted = env
                .call_method(
                    &cipher,
                    jni_str!("doFinal"),
                    jni_sig!("([B)[B"),
                    &[JValue::Object(&plain)],
                )
                .map_err(jni_error)?
                .l()
                .map_err(jni_error)?;
            let encrypted = env.cast_local::<JByteArray>(encrypted).map_err(jni_error)?;
            let encrypted = env.convert_byte_array(&encrypted).map_err(jni_error)?;
            Ok(format!("v1:{}:{}", hex_encode(&iv), hex_encode(&encrypted)))
        })
    }

    fn decrypt_value(blob: &str) -> Result<String, String> {
        let rest = blob
            .strip_prefix("v1:")
            .ok_or_else(|| "android secrets: unknown secret format".to_string())?;
        let (iv, encrypted) = rest
            .split_once(':')
            .ok_or_else(|| "android secrets: malformed secret".to_string())?;
        let iv = hex_decode(iv)?;
        let encrypted = hex_decode(encrypted)?;
        with_env(|env| {
            let key = key(env)?;
            let transformation = env.new_string("AES/GCM/NoPadding").map_err(jni_error)?;
            let cipher = env
                .call_static_method(
                    jni_str!("javax/crypto/Cipher"),
                    jni_str!("getInstance"),
                    jni_sig!("(Ljava/lang/String;)Ljavax/crypto/Cipher;"),
                    &[JValue::Object(&transformation)],
                )
                .map_err(jni_error)?
                .l()
                .map_err(jni_error)?;
            let iv_array = env.byte_array_from_slice(&iv).map_err(jni_error)?;
            let spec = env
                .new_object(
                    jni_str!("javax/crypto/spec/GCMParameterSpec"),
                    jni_sig!("(I[B)V"),
                    &[JValue::Int(128), JValue::Object(&iv_array)],
                )
                .map_err(jni_error)?;
            env.call_method(
                &cipher,
                jni_str!("init"),
                jni_sig!("(ILjava/security/Key;Ljava/security/spec/AlgorithmParameterSpec;)V"),
                &[JValue::Int(2), JValue::Object(&key), JValue::Object(&spec)],
            )
            .map_err(jni_error)?;
            let encrypted = env.byte_array_from_slice(&encrypted).map_err(jni_error)?;
            let plain = env
                .call_method(
                    &cipher,
                    jni_str!("doFinal"),
                    jni_sig!("([B)[B"),
                    &[JValue::Object(&encrypted)],
                )
                .map_err(jni_error)?
                .l()
                .map_err(jni_error)?;
            let plain = env.cast_local::<JByteArray>(plain).map_err(jni_error)?;
            let plain = env.convert_byte_array(&plain).map_err(jni_error)?;
            String::from_utf8(plain)
                .map_err(|_| "android secrets: stored secret is not UTF-8".to_string())
        })
    }

    fn hex_encode(bytes: &[u8]) -> String {
        const DIGITS: &[u8; 16] = b"0123456789abcdef";
        let mut out = String::with_capacity(bytes.len() * 2);
        for byte in bytes {
            out.push(DIGITS[(byte >> 4) as usize] as char);
            out.push(DIGITS[(byte & 0x0f) as usize] as char);
        }
        out
    }

    fn hex_decode(text: &str) -> Result<Vec<u8>, String> {
        if text.len() % 2 != 0 {
            return Err("android secrets: malformed secret".to_string());
        }
        let mut out = Vec::with_capacity(text.len() / 2);
        for pair in text.as_bytes().chunks_exact(2) {
            let hi = hex_digit(pair[0])?;
            let lo = hex_digit(pair[1])?;
            out.push((hi << 4) | lo);
        }
        Ok(out)
    }

    fn hex_digit(byte: u8) -> Result<u8, String> {
        match byte {
            b'0'..=b'9' => Ok(byte - b'0'),
            b'a'..=b'f' => Ok(byte - b'a' + 10),
            b'A'..=b'F' => Ok(byte - b'A' + 10),
            _ => Err("android secrets: malformed secret".to_string()),
        }
    }

    fn read_store(path: &Path) -> Result<BTreeMap<String, String>, String> {
        match fs::read_to_string(path) {
            Ok(text) => {
                serde_json::from_str(&text).map_err(|error| format!("android secrets: {error}"))
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(BTreeMap::new()),
            Err(error) => Err(format!("android secrets: {error}")),
        }
    }

    fn write_store(path: &Path, entries: &BTreeMap<String, String>) -> Result<(), String> {
        let parent = path
            .parent()
            .ok_or_else(|| "android secrets: no folder".to_string())?;
        fs::create_dir_all(parent).map_err(|error| format!("android secrets: {error}"))?;
        let text =
            serde_json::to_string(entries).map_err(|error| format!("android secrets: {error}"))?;
        let temporary = path.with_extension("tmp");
        fs::write(&temporary, text).map_err(|error| format!("android secrets: {error}"))?;
        if let Err(error) = fs::rename(&temporary, path) {
            let _ = fs::remove_file(&temporary);
            return Err(format!("android secrets: {error}"));
        }
        Ok(())
    }
}
