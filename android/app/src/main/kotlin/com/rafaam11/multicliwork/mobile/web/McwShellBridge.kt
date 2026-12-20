package com.rafaam11.multicliwork.mobile.web

import android.webkit.JavascriptInterface
import com.rafaam11.multicliwork.mobile.data.Host
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** 모바일 웹 UI(src/renderer/src/mobile/shell-bridge.ts)가 `window.McwShell`로 부르는 것. */
class McwShellBridge(
    private val host: Host,
    private val onUnpaired: () -> Unit,
    private val onBack: () -> Unit,
    private val foreground: () -> Boolean = { false },
    private val onViewing: (String, Long?) -> Unit = { _, _ -> },
    private val onLegacyViewing: (String, String) -> Unit = { _, _ -> },
    /** 끼워 넣은 터미널(`?ui=embed`)의 세션이 사라졌다 — 네이티브 화면으로 돌아간다. */
    private val onLeaveTerminal: () -> Unit = onBack,
    /** 끼워 넣은 흐름 보기(`?ui=flow`)에서 세션 노드를 눌렀다 — 네이티브 읽기 화면을 연다. */
    private val onOpenSession: (String) -> Unit = {},
) {
    @JavascriptInterface
    fun bridgeVersion(): Int = BRIDGE_VERSION

    @JavascriptInterface
    fun pairingJson(): String = buildJsonObject {
        put("token", host.token)
        put("deviceId", host.deviceId)
        put("hostName", host.name)
    }.toString()

    @JavascriptInterface
    fun unpaired() = onUnpaired()

    @JavascriptInterface
    fun backToHosts() = onBack()

    @JavascriptInterface
    fun leaveTerminal() = onLeaveTerminal()

    @JavascriptInterface
    fun openSession(sessionId: String) = onOpenSession(sessionId)

    @JavascriptInterface
    fun isForeground(): Boolean = foreground()

    @JavascriptInterface
    fun viewingSession(sessionId: String, generation: Long) = onViewing(sessionId, generation.takeIf { it >= 0 })

    @JavascriptInterface
    fun legacyViewingSession(sessionId: String, status: String) = onLegacyViewing(sessionId, status)

    companion object {
        /** 4: openSession(셸 0.5.0). */
        const val BRIDGE_VERSION = 4
    }
}
