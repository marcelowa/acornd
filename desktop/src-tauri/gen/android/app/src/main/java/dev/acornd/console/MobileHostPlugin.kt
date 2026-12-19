package dev.acornd.console

import android.app.Activity
import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.webkit.WebView
import androidx.activity.OnBackPressedCallback
import androidx.appcompat.app.AppCompatActivity
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin

@TauriPlugin
class MobileHostPlugin(private val hostActivity: Activity) : Plugin(hostActivity) {
  private val hostCompatActivity = hostActivity as AppCompatActivity
  private var webView: WebView? = null
  private var networkRegistered = false
  private var lastOnline: Boolean? = null

  private val backCallback = object : OnBackPressedCallback(false) {
    override fun handleOnBackPressed() {
      if (hasListener(BACK_EVENT)) {
        trigger(BACK_EVENT, JSObject())
        return
      }
      if (webView?.canGoBack() == true) {
        webView?.goBack()
        return
      }
      isEnabled = false
      hostCompatActivity.onBackPressedDispatcher.onBackPressed()
      updateBackCallback()
    }
  }

  private val networkCallback = object : ConnectivityManager.NetworkCallback() {
    override fun onAvailable(network: Network) {
      reportNetwork()
    }

    override fun onLost(network: Network) {
      reportNetwork()
    }

    override fun onCapabilitiesChanged(network: Network, capabilities: NetworkCapabilities) {
      reportNetwork()
    }
  }

  init {
    hostCompatActivity.onBackPressedDispatcher.addCallback(hostCompatActivity, backCallback)
  }

  override fun load(webView: WebView) {
    super.load(webView)
    this.webView = webView
    updateBackCallback()
  }

  override fun onWebViewHistoryChanged(webView: WebView) {
    super.onWebViewHistoryChanged(webView)
    updateBackCallback()
  }

  override fun registerListener(invoke: Invoke) {
    val event = invoke.getArgs().getString("event", "") ?: ""
    super.registerListener(invoke)
    if (event == BACK_EVENT) {
      updateBackCallback()
    } else if (event == NETWORK_EVENT) {
      startNetworkMonitor()
      reportNetwork(force = true)
    }
  }

  override fun removeListener(invoke: Invoke) {
    val event = invoke.getArgs().getString("event", "") ?: ""
    super.removeListener(invoke)
    if (event == BACK_EVENT) {
      updateBackCallback()
    } else if (event == NETWORK_EVENT && !hasListener(NETWORK_EVENT)) {
      stopNetworkMonitor()
    }
  }

  private fun updateBackCallback() {
    hostActivity.runOnUiThread {
      backCallback.isEnabled = hasListener(BACK_EVENT) || webView?.canGoBack() == true
    }
  }

  @Synchronized
  private fun startNetworkMonitor() {
    if (networkRegistered) return
    val manager =
      hostActivity.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return
    try {
      manager.registerDefaultNetworkCallback(networkCallback)
      networkRegistered = true
    } catch (_: Exception) {
      // Refused by the platform or missing ACCESS_NETWORK_STATE: leave network state unchanged.
    }
  }

  @Synchronized
  private fun stopNetworkMonitor() {
    if (!networkRegistered) return
    val manager =
      hostActivity.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
    if (manager != null) {
      try {
        manager.unregisterNetworkCallback(networkCallback)
      } catch (_: Exception) {
        // The callback may already be gone with the activity.
      }
    }
    networkRegistered = false
    lastOnline = null
  }

  private fun currentOnline(): Boolean? {
    val manager =
      hostActivity.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
      ?: return null
    return try {
      val network = manager.activeNetwork ?: return false
      val capabilities = manager.getNetworkCapabilities(network) ?: return false
      capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
    } catch (_: SecurityException) {
      null
    } catch (_: Exception) {
      null
    }
  }

  @Synchronized
  private fun reportNetwork(force: Boolean = false) {
    val online = currentOnline() ?: return
    if (!force && online == lastOnline) return
    lastOnline = online
    if (!hasListener(NETWORK_EVENT)) return
    hostActivity.runOnUiThread {
      val payload = JSObject()
      payload.put("online", online)
      trigger(NETWORK_EVENT, payload)
    }
  }

  companion object {
    private const val BACK_EVENT = "back"
    private const val NETWORK_EVENT = "network"
  }
}
