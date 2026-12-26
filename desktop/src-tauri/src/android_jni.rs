//! Android JNI helpers shared by the mobile secret store and the share sheet.

use std::path::Path;

use jni::objects::{JObject, JString, JValue};
use jni::vm::JavaVM;
use jni::{jni_sig, jni_str, Env};

pub fn jni_error(error: jni::errors::Error) -> String {
    format!("android: {error}")
}

/// Attaches the current thread and runs `f`, clearing any Java exception left behind.
pub fn with_env<T>(f: impl FnOnce(&mut Env<'_>) -> Result<T, String>) -> Result<T, String> {
    let context = ndk_context::android_context();
    let vm = unsafe { JavaVM::from_raw(context.vm().cast()) };
    let result = vm
        .attach_current_thread(|env| -> jni::errors::Result<Result<T, String>> {
            let result = f(env);
            if env.exception_check() {
                let _ = env.exception_clear();
                if result.is_ok() {
                    return Ok(Err("android: Java exception".to_string()));
                }
            }
            Ok(result)
        })
        .map_err(jni_error)?;
    result
}

/// Give rustls the JVM context and class loader it needs for Android's system certificate
/// verifier before any HTTPS request runs.
pub fn init_platform_tls_verifier() -> Result<(), String> {
    let context = ndk_context::android_context();
    let vm = unsafe { JavaVM::from_raw(context.vm().cast()) };
    vm.attach_current_thread(|env| {
        let context = unsafe { JObject::from_raw(env, context.context().cast()) };
        rustls_platform_verifier::android::init_with_env(env, context)
    })
    .map_err(|error| format!("android: tls verifier: {error}"))
}

/// Opens the Android share sheet for one private cache file through the app's FileProvider.
///
/// Device audit: the generated Android manifest must declare a FileProvider with authority
/// `<applicationId>.fileprovider` and a cache-path covering the app cache folder, and the
/// receiving app must get read permission for the shared URI.
pub fn share_file(path: &Path, mime: &str) -> Result<(), String> {
    let path = path
        .to_str()
        .ok_or_else(|| "share sheet: path is not UTF-8".to_string())?
        .to_string();
    with_env(move |env| {
        let context =
            unsafe { JObject::from_raw(env, ndk_context::android_context().context().cast()) };
        let package = env
            .call_method(
                &context,
                jni_str!("getPackageName"),
                jni_sig!("()Ljava/lang/String;"),
                &[],
            )
            .map_err(jni_error)?
            .l()
            .map_err(jni_error)?;
        let package = env.cast_local::<JString>(package).map_err(jni_error)?;
        let package = package.try_to_string(env).map_err(jni_error)?;
        let path = env.new_string(path).map_err(jni_error)?;
        let file = env
            .new_object(
                jni_str!("java/io/File"),
                jni_sig!("(Ljava/lang/String;)V"),
                &[JValue::Object(&path)],
            )
            .map_err(jni_error)?;
        let authority = env
            .new_string(format!("{package}.fileprovider"))
            .map_err(jni_error)?;
        let uri = env
            .call_static_method(
                jni_str!("androidx/core/content/FileProvider"),
                jni_str!("getUriForFile"),
                jni_sig!(
                    "(Landroid/content/Context;Ljava/lang/String;Ljava/io/File;)Landroid/net/Uri;"
                ),
                &[
                    JValue::Object(&context),
                    JValue::Object(&authority),
                    JValue::Object(&file),
                ],
            )
            .map_err(jni_error)?
            .l()
            .map_err(jni_error)?;
        let action = env
            .new_string("android.intent.action.SEND")
            .map_err(jni_error)?;
        let intent = env
            .new_object(
                jni_str!("android/content/Intent"),
                jni_sig!("(Ljava/lang/String;)V"),
                &[JValue::Object(&action)],
            )
            .map_err(jni_error)?;
        let mime = env.new_string(mime).map_err(jni_error)?;
        let intent = env
            .call_method(
                &intent,
                jni_str!("setType"),
                jni_sig!("(Ljava/lang/String;)Landroid/content/Intent;"),
                &[JValue::Object(&mime)],
            )
            .map_err(jni_error)?
            .l()
            .map_err(jni_error)?;
        let extra_stream = env
            .new_string("android.intent.extra.STREAM")
            .map_err(jni_error)?;
        let intent = env
            .call_method(
                &intent,
                jni_str!("putExtra"),
                jni_sig!("(Ljava/lang/String;Landroid/os/Parcelable;)Landroid/content/Intent;"),
                &[JValue::Object(&extra_stream), JValue::Object(&uri)],
            )
            .map_err(jni_error)?
            .l()
            .map_err(jni_error)?;
        // FLAG_ACTIVITY_NEW_TASK is required from the application context; the read flag
        // grants the receiving app access to the FileProvider URI.
        const SHARE_FLAGS: i32 = 0x1000_0000 | 0x0000_0001;
        let intent = env
            .call_method(
                &intent,
                jni_str!("addFlags"),
                jni_sig!("(I)Landroid/content/Intent;"),
                &[JValue::Int(SHARE_FLAGS as i32)],
            )
            .map_err(jni_error)?
            .l()
            .map_err(jni_error)?;
        let title = env.new_string("Share support bundle").map_err(jni_error)?;
        let chooser = env
            .call_static_method(
                jni_str!("android/content/Intent"),
                jni_str!("createChooser"),
                jni_sig!(
                    "(Landroid/content/Intent;Ljava/lang/CharSequence;)Landroid/content/Intent;"
                ),
                &[JValue::Object(&intent), JValue::Object(&title)],
            )
            .map_err(jni_error)?
            .l()
            .map_err(jni_error)?;
        let chooser = env
            .call_method(
                &chooser,
                jni_str!("addFlags"),
                jni_sig!("(I)Landroid/content/Intent;"),
                &[JValue::Int(SHARE_FLAGS as i32)],
            )
            .map_err(jni_error)?
            .l()
            .map_err(jni_error)?;
        env.call_method(
            &context,
            jni_str!("startActivity"),
            jni_sig!("(Landroid/content/Intent;)V"),
            &[JValue::Object(&chooser)],
        )
        .map_err(jni_error)?;
        Ok(())
    })
}

/// Opens an http(s) URL with the Android system handler.
pub fn open_url(url: &str) -> Result<(), String> {
    let url = url.to_string();
    with_env(move |env| {
        let context =
            unsafe { JObject::from_raw(env, ndk_context::android_context().context().cast()) };
        let action = env
            .new_string("android.intent.action.VIEW")
            .map_err(jni_error)?;
        let intent = env
            .new_object(
                jni_str!("android/content/Intent"),
                jni_sig!("(Ljava/lang/String;)V"),
                &[JValue::Object(&action)],
            )
            .map_err(jni_error)?;
        let text = env.new_string(url).map_err(jni_error)?;
        let uri = env
            .call_static_method(
                jni_str!("android/net/Uri"),
                jni_str!("parse"),
                jni_sig!("(Ljava/lang/String;)Landroid/net/Uri;"),
                &[JValue::Object(&text)],
            )
            .map_err(jni_error)?
            .l()
            .map_err(jni_error)?;
        let intent = env
            .call_method(
                &intent,
                jni_str!("setData"),
                jni_sig!("(Landroid/net/Uri;)Landroid/content/Intent;"),
                &[JValue::Object(&uri)],
            )
            .map_err(jni_error)?
            .l()
            .map_err(jni_error)?;
        // FLAG_ACTIVITY_NEW_TASK is required when starting from the application context.
        let intent = env
            .call_method(
                &intent,
                jni_str!("addFlags"),
                jni_sig!("(I)Landroid/content/Intent;"),
                &[JValue::Int(0x1000_0000)],
            )
            .map_err(jni_error)?
            .l()
            .map_err(jni_error)?;
        env.call_method(
            &context,
            jni_str!("startActivity"),
            jni_sig!("(Landroid/content/Intent;)V"),
            &[JValue::Object(&intent)],
        )
        .map_err(jni_error)?;
        Ok(())
    })
}
