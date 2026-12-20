package com.rafaam11.multicliwork.mobile.ui.flow

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Color
import android.os.Handler
import android.os.Looper
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import com.rafaam11.multicliwork.mobile.data.Host
import com.rafaam11.multicliwork.mobile.web.HostOrigin
import com.rafaam11.multicliwork.mobile.web.McwShellBridge

/**
 * Keeps one `?ui=flow` WebView per PC while the Flow tab is active so folding/unfolding never reloads the
 * graph, and unloads to `about:blank` after [RELEASE_GRACE_MS] off-screen so background tabs don't keep a
 * flow WebSocket subscription open. Call everything on the main thread.
 */
class FlowViews(private val app: Context) {
    private class Entry(val host: Host, val view: WebView) {
        var loaded = false
        var visible = false
        var releaseTask: Runnable? = null
    }

    private val entries = mutableMapOf<String, Entry>()
    private val main = Handler(Looper.getMainLooper())
    private var appForeground = true

    var onOpenSession: (Host, String) -> Unit = { _, _ -> }
    var onUnpaired: (Host) -> Unit = {}

    fun viewFor(host: Host): WebView {
        val old = entries[host.hostId]
        if (old != null && old.host != host) {
            cancelRelease(old)
            entries.remove(host.hostId)
            old.view.destroy()
        }
        val entry = entries.getOrPut(host.hostId) { Entry(host, create(host)) }
        ensureLoaded(entry)
        return entry.view
    }

    fun setOnScreen(hostId: String, onScreen: Boolean) {
        val entry = entries[hostId] ?: return
        entry.visible = onScreen
        if (onScreen) {
            cancelRelease(entry)
            ensureLoaded(entry)
        } else {
            scheduleRelease(entry)
        }
    }

    fun appForegroundChanged(foreground: Boolean) {
        appForeground = foreground
        for (entry in entries.values) {
            if (foreground && entry.visible) {
                cancelRelease(entry)
                ensureLoaded(entry)
            } else if (!foreground) {
                scheduleRelease(entry)
            }
        }
    }

    fun keep(hostIds: Set<String>) {
        for (hostId in entries.keys.filter { it !in hostIds }) {
            entries.remove(hostId)?.let {
                cancelRelease(it)
                it.view.destroy()
            }
        }
    }

    private fun ensureLoaded(entry: Entry) {
        if (!entry.loaded && appForeground) {
            entry.loaded = true
            entry.view.loadUrl(HostOrigin.flowUrl(entry.host.address))
        }
    }

    private fun scheduleRelease(entry: Entry) {
        cancelRelease(entry)
        val task = Runnable {
            entry.releaseTask = null
            if (!entry.visible || !appForeground) {
                entry.loaded = false
                entry.view.loadUrl("about:blank")
            }
        }
        entry.releaseTask = task
        main.postDelayed(task, RELEASE_GRACE_MS)
    }

    private fun cancelRelease(entry: Entry) {
        entry.releaseTask?.let(main::removeCallbacks)
        entry.releaseTask = null
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun create(host: Host): WebView {
        val view = WebView(app)
        view.setBackgroundColor(Color.parseColor("#161918"))
        view.settings.javaScriptEnabled = true
        view.settings.domStorageEnabled = true
        view.addJavascriptInterface(
            McwShellBridge(
                host = host,
                onUnpaired = { main.post { onUnpaired(host) } },
                onBack = {},
                foreground = { entries[host.hostId]?.visible == true && appForeground },
                onOpenSession = { sessionId ->
                    if (sessionId.isNotEmpty()) main.post { onOpenSession(host, sessionId) }
                },
            ),
            "McwShell",
        )
        view.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean =
                !HostOrigin.isInside(host.address, request.url.toString())

            override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                if (request.isForMainFrame) entries[host.hostId]?.loaded = false
            }

            override fun onReceivedHttpError(view: WebView, request: WebResourceRequest, errorResponse: WebResourceResponse) {
                if (request.isForMainFrame) entries[host.hostId]?.loaded = false
            }
        }
        return view
    }

    companion object {
        const val RELEASE_GRACE_MS = 5_000L
    }
}
