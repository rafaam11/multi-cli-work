package com.rafaam11.multicliwork.mobile.notify

import android.content.Context
import com.rafaam11.multicliwork.mobile.ShellGraph
import com.rafaam11.multicliwork.mobile.data.Host
import com.rafaam11.multicliwork.mobile.remote.Notifier

/**
 * The connections' way into the phone's notifications: the user's notification settings, the Android
 * permission, and the session already on screen decide; [Notifications] posts. The ongoing text follows only
 * while the notification service runs.
 */
class AppNotifier(private val context: Context, private val summary: () -> String) : Notifier {
    private var ongoing: String? = null

    override fun allowed(host: Host, sessionId: String, status: String, presence: String?): Boolean =
        !Notifications.blocked(context) && NotifyPolicy.allowed(ShellGraph.notifyPrefs(context).load(), host.hostId, status, presence,
            ForegroundTracker.viewingHostId, sessionId, ForegroundTracker.viewingSessionId)

    override fun notice(host: Host, notice: SessionNotice) = Notifications.session(context, host, notice)

    override fun resolved(host: Host, sessionId: String) = Notifications.resolve(context, host, sessionId)

    override fun revoked(host: Host) = Notifications.revoked(context, host)

    override fun changed() {
        if (!StatusService.running) {
            ongoing = null
            return
        }
        val text = summary()
        if (text == ongoing) return
        ongoing = text
        Notifications.updateOngoing(context, text)
    }
}
