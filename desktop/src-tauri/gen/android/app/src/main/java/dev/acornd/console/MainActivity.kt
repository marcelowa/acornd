package dev.acornd.console

import android.os.Bundle
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.WebView
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException

class MainActivity : TauriActivity() {
  private var cookieManager: CookieManager? = null
  // One daemon worker serializes disk flushes off the UI thread; lifecycle calls only enqueue.
  private val cookieFlushes: ExecutorService = Executors.newSingleThreadExecutor { runnable ->
    Thread(runnable, "acornd-cookie-flush").apply { isDaemon = true }
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    // Gateway sessions live in the WebView cookie store. Accept cookies
    // and flush pending writes on every pause/stop/destroy so a close keeps the browser signed in.
    val cookies = CookieManager.getInstance()
    cookieManager = cookies
    cookies.setAcceptCookie(true)
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
  }

  private fun flushCookies() {
    val cookies = cookieManager ?: return
    try {
      // CookieManager.flush writes the cookie database to disk; keep it off the UI thread.
      cookieFlushes.execute { cookies.flush() }
    } catch (_: RejectedExecutionException) {
      // The activity is already destroyed; no later lifecycle event remains to persist cookies.
    }
  }

  override fun onPause() {
    super.onPause()
    flushCookies()
  }

  override fun onStop() {
    super.onStop()
    flushCookies()
  }

  override fun onDestroy() {
    super.onDestroy()
    flushCookies()
    // Let already queued flushes finish; no new lifecycle event needs the worker afterwards.
    cookieFlushes.shutdown()
  }

  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    // Edge-to-edge keeps the window full screen when the IME opens, so the keyboard
    // overlays the WebView and the composer stays behind it. Shrink the WebView to the
    // area above the IME instead: the viewport (and window.visualViewport.height) then
    // changes, and the web composer handles the rest. Top and side insets stay with the
    // web safe-area CSS so notches keep their padding.
    ViewCompat.setOnApplyWindowInsetsListener(webView) { view, insets ->
      val bars = insets.getInsets(
        WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
      )
      val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
      val bottom = if (insets.isVisible(WindowInsetsCompat.Type.ime())) {
        maxOf(ime.bottom, bars.bottom)
      } else {
        0
      }
      val params = view.layoutParams as? ViewGroup.MarginLayoutParams
      if (params != null && params.bottomMargin != bottom) {
        params.bottomMargin = bottom
        view.layoutParams = params
      }
      // Let WebView see the insets too so its own safe-area handling is unchanged.
      ViewCompat.onApplyWindowInsets(view, insets)
    }
  }
}
