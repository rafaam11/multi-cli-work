package com.rafaam11.multicliwork.mobile.terminal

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
import com.rafaam11.multicliwork.mobile.ShellGraph
import com.rafaam11.multicliwork.mobile.data.Host
import com.rafaam11.multicliwork.mobile.notify.ForegroundTracker
import com.rafaam11.multicliwork.mobile.remote.HandlerScheduler
import com.rafaam11.multicliwork.mobile.web.HostOrigin
import com.rafaam11.multicliwork.mobile.web.McwShellBridge
import org.json.JSONObject

/**
 * One WebView per PC showing that PC's embed page (`?ui=embed`), kept for the life of the process: opening
 * another session of the same PC only moves the hash, and folding the phone (which recreates the activity)
 * does not reload the terminal. [TerminalHold] decides when a page holds its session and when it loads again.
 * The page asks [McwShellBridge.isForeground]; that is true only while the terminal is on screen and the app is
 * in front, so a hidden terminal does not count as viewed. Call it on the main thread.
 */
class TerminalViews(private val app: Context) {
    private class Entry(val host: Host, val view: WebView)

    private val entries = mutableMapOf<String, Entry>()
    private val main = Handler(Looper.getMainLooper())
    private val hold = TerminalHold(HandlerScheduler(main), object : TerminalPages {
        override fun load(hostId: String, sessionId: String) {
            val entry = entries[hostId] ?: return
            entry.view.loadUrl(HostOrigin.embedUrl(entry.host.address, sessionId))
        }

        override fun point(hostId: String, sessionId: String?) {
            val entry = entries[hostId] ?: return
            val hash = sessionId?.let { "#" + HostOrigin.embedUrl(entry.host.address, it).substringAfter('#') } ?: ""
            entry.view.evaluateJavascript("location.hash = ${JSONObject.quote(hash)}", null)
        }
    })

    /** Set by the activity: this PC's page gave the screen back (its session went away, or it asked). */
    var onLeave: (Host) -> Unit = {}
    /** Set by the activity: the PC dropped this phone. */
    var onUnpaired: (Host) -> Unit = {}

    fun viewFor(host: Host, sessionId: String): WebView {
        val old = entries[host.hostId]
        if (old != null && old.host != host) {
            entries.remove(host.hostId)
            hold.forget(host.hostId)
            old.view.destroy()
        }
        val entry = entries.getOrPut(host.hostId) { Entry(host, create(host)) }
        hold.show(host.hostId, sessionId)
        return entry.view
    }

    /** The terminal of this PC came on screen or left it. */
    fun setOnScreen(hostId: String, onScreen: Boolean) {
        hold.setOnScreen(hostId, onScreen)
        if (!onScreen) ForegroundTracker.clear(hostId)
        announce()
    }

    fun appForegroundChanged(foreground: Boolean) {
        hold.appForegroundChanged(foreground)
        if (!foreground) entries.keys.forEach(ForegroundTracker::clear)
        announce()
    }

    /** Drops the terminals of PCs no longer paired. */
    fun keep(hostIds: Set<String>) {
        for (hostId in entries.keys.filter { it !in hostIds }) {
            hold.forget(hostId)
            entries.remove(hostId)?.view?.destroy()
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun create(host: Host): WebView {
        val view = WebView(app)
        view.setBackgroundColor(Color.parseColor("#101214"))
        view.settings.javaScriptEnabled = true
        view.settings.domStorageEnabled = true
        view.addJavascriptInterface(
            McwShellBridge(
                host = host,
                onUnpaired = { main.post { onUnpaired(host) } },
                onBack = { main.post { onLeave(host) } },
                foreground = { hold.isVisible(host.hostId) },
                onViewing = { viewing, generation -> main.post { viewing(host, viewing, generation) } },
                onLegacyViewing = { viewing, _ -> main.post { if (viewing.isEmpty()) ForegroundTracker.clear(host.hostId) } },
                onLeaveTerminal = { main.post { onLeave(host) } },
            ),
            "McwShell",
        )
        view.webViewClient = object : WebViewClient() {
            override fun onPageStarted(view: WebView, url: String?, favicon: android.graphics.Bitmap?) = ForegroundTracker.clear(host.hostId)

            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean =
                !HostOrigin.isInside(host.address, request.url.toString())

            // The PC was out of reach: the next time this terminal is shown, the page loads again.
            override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                if (request.isForMainFrame) hold.failed(host.hostId)
            }

            override fun onReceivedHttpError(view: WebView, request: WebResourceRequest, errorResponse: WebResourceResponse) {
                if (request.isForMainFrame) hold.failed(host.hostId)
            }
        }
        return view
    }

    private fun viewing(host: Host, sessionId: String, generation: Long?) {
        if (hold.isVisible(host.hostId) && sessionId.isNotEmpty()) {
            ForegroundTracker.viewingHostId = host.hostId
            ForegroundTracker.viewingSessionId = sessionId
            val listener = ForegroundTracker.onViewed
            if (listener != null) listener(host.hostId, sessionId, generation) else ShellGraph.attention(app, host.hostId).localSeen(sessionId, generation)
        } else {
            ForegroundTracker.clear(host.hostId)
        }
    }

    /** The page re-reads isForeground on this event (useSessionViewing). */
    private fun announce() {
        entries.values.forEach { it.view.evaluateJavascript("window.dispatchEvent(new Event('mcw-foreground'))", null) }
    }
}
