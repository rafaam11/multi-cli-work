package com.rafaam11.multicliwork.mobile.remote

import com.rafaam11.multicliwork.mobile.assistants.AssistantFeed
import com.rafaam11.multicliwork.mobile.data.Host
import com.rafaam11.multicliwork.mobile.notify.HostLink
import com.rafaam11.multicliwork.mobile.notify.SessionNotice
import com.rafaam11.multicliwork.mobile.notify.StatusMessage
import com.rafaam11.multicliwork.mobile.notify.StatusTracker
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.util.UUID

/** How the connections reach the phone's notifications. The app's version checks settings and permissions. */
interface Notifier {
    fun allowed(host: Host, sessionId: String, status: String, presence: String?): Boolean
    fun notice(host: Host, notice: SessionNotice): Boolean
    fun resolved(host: Host, sessionId: String)
    fun revoked(host: Host)
    /** A link's state or a waiting count changed — the status bar text may need to follow. */
    fun changed()
}

fun newRequestId(): String = UUID.randomUUID().toString().replace("-", "").take(16)

/**
 * The phone's connections to every paired PC, one per PC, shared by the screens and the notification service.
 * They run while anyone holds them ([acquire] "ui" while the app is on screen, "service" while notifications
 * are on) and close when the last one lets go. Every message lands on [board]; replies to requests go to
 * [requests]; the last session list of each PC is saved so the next start shows it at once.
 * Call everything on the [scheduler]'s thread.
 */
class Connections(
    private val hosts: () -> List<Host>,
    private val factory: SocketFactory,
    private val scheduler: Scheduler,
    private val cache: SessionCache,
    private val notifier: Notifier,
    private val trackerFor: (hostId: String) -> StatusTracker,
    private val nowMs: () -> Long = System::currentTimeMillis,
    newId: () -> String = ::newRequestId,
) {
    private val owners = mutableSetOf<String>()
    /** The last owner let go less than [RELEASE_GRACE_MS] ago; the links stay until then. */
    private var lingering = false
    private val letGo = Runnable {
        lingering = false
        sync()
    }
    private val links = mutableMapOf<String, HostLink>()
    private val state = MutableStateFlow(SessionBoard.withHosts(Board(emptyList()), hosts(), cache.load()))
    val board: StateFlow<Board> = state
    val requests = Requests({ hostId, message -> send(hostId, message) }, scheduler, newId)
    val conversations = ConversationWatch({ state.value.host(it)?.capabilities ?: emptySet() }, { hostId, message -> send(hostId, message) })
    val assistants = AssistantFeed({ state.value.hosts }, { hostId, message -> send(hostId, message) }, scheduler, newId)

    private val listener = object : HostLink.Listener {
        override fun allowed(host: Host, sessionId: String, status: String, presence: String?) = notifier.allowed(host, sessionId, status, presence)
        override fun onNotice(host: Host, notice: SessionNotice) = notifier.notice(host, notice)
        override fun onResolved(host: Host, sessionId: String) = notifier.resolved(host, sessionId)
        override fun onRevoked(host: Host) {
            assistants.onRevoked(host.hostId)
            notifier.revoked(host)
        }

        override fun onChanged() {
            publishLinks()
            assistants.onHostsUpdated()
            notifier.changed()
        }

        override fun onMessage(host: Host, message: StatusMessage) {
            state.value = SessionBoard.apply(state.value, host.hostId, message, nowMs())
            when (message) {
                is StatusMessage.Welcome -> {
                    publishLinks()
                    requests.reconnected(host.hostId)
                    conversations.onWelcome(host.hostId)
                    assistants.onWelcome(host.hostId, message.capabilities)
                }
                is StatusMessage.ConversationUpdate -> conversations.received(host.hostId, message)
                is StatusMessage.Assistants -> assistants.onSnapshot(host.hostId, message.snapshot)
                is StatusMessage.AssistantsSent -> assistants.onSentResult(host.hostId, message.requestId, message.result)
                else -> Unit
            }
            requests.received(host.hostId, message)
            if (message is StatusMessage.Sessions || message is StatusMessage.Created || message is StatusMessage.Removed ||
                message is StatusMessage.Status || message is StatusMessage.Title || message is StatusMessage.Exit
            ) {
                state.value.host(host.hostId)?.let { cache.save(host.hostId, it.sessions) }
            }
        }
    }

    fun acquire(owner: String) {
        scheduler.cancel(letGo)
        lingering = false
        owners += owner
        sync()
    }

    fun release(owner: String) {
        if (!owners.remove(owner) || owners.isNotEmpty()) return
        lingering = true
        scheduler.cancel(letGo)
        scheduler.postDelayed(letGo, RELEASE_GRACE_MS)
    }

    /** Pairing or removal changed the PC list. */
    fun hostsChanged() {
        val list = hosts()
        val ids = list.map { it.hostId }.toSet()
        cache.load().keys.filter { it !in ids }.forEach(cache::remove)
        state.value = SessionBoard.withHosts(state.value, list, cache.load())
        sync()
        assistants.onHostsUpdated()
    }

    fun foregrounded() = links.values.forEach(HostLink::foregrounded)

    fun networkAvailable() = links.values.forEach(HostLink::networkAvailable)

    fun send(hostId: String, message: JsonObject): Boolean = links[hostId]?.send(message) ?: false

    /**
     * Marks a session seen from a native screen (ReadScreen) without attaching a terminal: updates local
     * notification tracking and, when the host advertises `mark-seen-v1`, notifies the PC so desktop unread
     * badges clear too.
     */
    fun markSeen(hostId: String, sessionId: String, generation: Long?): Boolean {
        viewed(hostId, sessionId, generation)
        val host = state.value.host(hostId) ?: return false
        if (host.link != HostLink.State.OPEN || "mark-seen-v1" !in host.capabilities) return false
        return send(hostId, buildJsonObject {
            put("type", "mark-seen")
            put("sessionId", sessionId)
            if (generation != null) put("generation", generation)
        })
    }

    /** The phone showed this session; false when that PC has no link, so the caller records it itself. */
    fun viewed(hostId: String, sessionId: String, generation: Long?): Boolean {
        val link = links[hostId] ?: return false
        link.viewed(sessionId, generation)
        return true
    }

    fun viewedLegacy(hostId: String, sessionId: String, status: String): Boolean {
        val link = links[hostId] ?: return false
        link.viewedLegacy(sessionId, status)
        return true
    }

    /** The text of the notification service's ongoing notification. */
    fun summary(): String {
        if (links.isEmpty()) return "PC에 연결하는 중…"
        val open = links.values.count { it.state == HostLink.State.OPEN }
        val awaiting = links.values.sumOf { it.awaiting }
        val connected = if (open == 0) "PC에 연결하는 중…" else "PC ${open}대 연결됨"
        val text = if (awaiting > 0) "$connected · 대기 $awaiting" else connected
        return if (links.values.any { it.state == HostLink.State.OPEN && !it.seenSync }) "$text · PC 확인 동기화는 PC 업데이트 필요" else text
    }

    companion object {
        /** How long the links outlive their last owner: folding the phone lets go and takes them again at once. */
        const val RELEASE_GRACE_MS = 5_000L
    }

    private fun sync() {
        val wanted = if (owners.isEmpty() && !lingering) emptyMap() else hosts().associateBy { it.hostId }
        // A removed PC, or one paired again with a new address or token, gets a new link.
        for ((hostId, link) in links.toMap()) {
            if (wanted[hostId] != link.host) {
                link.stop()
                links.remove(hostId)
            }
        }
        for ((hostId, host) in wanted) {
            if (hostId !in links) links[hostId] = HostLink(host, factory, scheduler, listener, trackerFor(hostId)).also(HostLink::start)
        }
        publishLinks()
    }

    private fun publishLinks() {
        var board = state.value
        for (view in board.hosts) board = SessionBoard.linkChanged(board, view.hostId, links[view.hostId]?.state ?: HostLink.State.STOPPED)
        state.value = board
    }
}
