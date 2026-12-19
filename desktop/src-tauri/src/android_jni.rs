//! Android JNI helpers shared by the mobile secret store and the share sheet.

use std::path::Path;

use jni::objects::{JObject, JString, JValue};
use jni::{JNIEnv, JavaVM};

pub fn jni_error(error: jni::errors::Error) -> String {
    format!("android: {error}")
}

/// Attaches the current thread and runs `f`, clearing any Java exception left behind.
pub fn with_env<T>(f: impl FnOnce(&mut JNIEnv<'_>) -> Result<T, String>) -> Result<T, String> {
    let context = ndk_context::android_context();
    let vm = unsafe { JavaVM::from_raw(context.vm().cast()) }.map_err(jni_error)?;
    let mut env = vm.attach_current_thread().map_err(jni_error)?;
    let result = f(&mut env);
    if env.exception_check().unwrap_or(false) {
        let _ = env.exception_clear();
        if result.is_ok() {
            return Err("android: Java exception".to_string());
        }
    }
    result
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
        let context = unsafe { JObject::from_raw(ndk_context::android_context().context().cast()) };
        let package = env
            .call_method(&context, "getPackageName", "()Ljava/lang/String;", &[])
            .map_err(jni_error)?
            .l()
            .map_err(jni_error)?;
        let package: String = env
            .get_string(&JString::from(package))
            .map_err(jni_error)?
            .into();
        let path = env.new_string(path).map_err(jni_error)?;
        let file = env
            .new_object(
                "java/io/File",
                "(Ljava/lang/String;)V",
                &[JValue::Object(&path)],
            )
            .map_err(jni_error)?;
        let authority = env
            .new_string(format!("{package}.fileprovider"))
            .map_err(jni_error)?;
        let uri = env
            .call_static_method(
                "androidx/core/content/FileProvider",
                "getUriForFile",
                "(Landroid/content/Context;Ljava/lang/String;Ljava/io/File;)Landroid/net/Uri;",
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
                "android/content/Intent",
                "(Ljava/lang/String;)V",
                &[JValue::Object(&action)],
            )
            .map_err(jni_error)?;
        let mime = env.new_string(mime).map_err(jni_error)?;
        let intent = env
            .call_method(
                &intent,
                "setType",
                "(Ljava/lang/String;)Landroid/content/Intent;",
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
                "putExtra",
                "(Ljava/lang/String;Landroid/os/Parcelable;)Landroid/content/Intent;",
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
                "addFlags",
                "(I)Landroid/content/Intent;",
                &[JValue::Int(SHARE_FLAGS as i32)],
            )
            .map_err(jni_error)?
            .l()
            .map_err(jni_error)?;
        let title = env.new_string("Share support bundle").map_err(jni_error)?;
        let chooser = env
            .call_static_method(
                "android/content/Intent",
                "createChooser",
                "(Landroid/content/Intent;Ljava/lang/CharSequence;)Landroid/content/Intent;",
                &[JValue::Object(&intent), JValue::Object(&title)],
            )
            .map_err(jni_error)?
            .l()
            .map_err(jni_error)?;
        let chooser = env
            .call_method(
                &chooser,
                "addFlags",
                "(I)Landroid/content/Intent;",
                &[JValue::Int(SHARE_FLAGS as i32)],
            )
            .map_err(jni_error)?
            .l()
            .map_err(jni_error)?;
        env.call_method(
            &context,
            "startActivity",
            "(Landroid/content/Intent;)V",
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
        let context = unsafe { JObject::from_raw(ndk_context::android_context().context().cast()) };
        let action = env
            .new_string("android.intent.action.VIEW")
            .map_err(jni_error)?;
        let intent = env
            .new_object(
                "android/content/Intent",
                "(Ljava/lang/String;)V",
                &[JValue::Object(&action)],
            )
            .map_err(jni_error)?;
        let text = env.new_string(url).map_err(jni_error)?;
        let uri = env
            .call_static_method(
                "android/net/Uri",
                "parse",
                "(Ljava/lang/String;)Landroid/net/Uri;",
                &[JValue::Object(&text)],
            )
            .map_err(jni_error)?
            .l()
            .map_err(jni_error)?;
        let intent = env
            .call_method(
                &intent,
                "setData",
                "(Landroid/net/Uri;)Landroid/content/Intent;",
                &[JValue::Object(&uri)],
            )
            .map_err(jni_error)?
            .l()
            .map_err(jni_error)?;
        // FLAG_ACTIVITY_NEW_TASK is required when starting from the application context.
        let intent = env
            .call_method(
                &intent,
                "addFlags",
                "(I)Landroid/content/Intent;",
                &[JValue::Int(0x1000_0000)],
            )
            .map_err(jni_error)?
            .l()
            .map_err(jni_error)?;
        env.call_method(
            &context,
            "startActivity",
            "(Landroid/content/Intent;)V",
            &[JValue::Object(&intent)],
        )
        .map_err(jni_error)?;
        Ok(())
    })
}
