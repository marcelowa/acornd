package dev.acornd.console

import android.os.Bundle
import android.view.ViewGroup
import android.webkit.WebView
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat

class MainActivity : TauriActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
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
