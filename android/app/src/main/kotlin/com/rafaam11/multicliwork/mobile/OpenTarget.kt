package com.rafaam11.multicliwork.mobile

import com.rafaam11.multicliwork.mobile.ui.nav.Route

/** What a tapped session notification opens in the app: that session's reading screen. */
object OpenTarget {
    const val EXTRA_HOST_ID = "openHostId"
    const val EXTRA_SESSION_ID = "openSessionId"

    fun route(hostId: String?, sessionId: String?): Route? =
        if (!hostId.isNullOrEmpty() && !sessionId.isNullOrEmpty()) Route.Read(hostId, sessionId) else null
}
