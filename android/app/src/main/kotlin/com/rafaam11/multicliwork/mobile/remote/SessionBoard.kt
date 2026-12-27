package com.rafaam11.multicliwork.mobile.remote

import com.rafaam11.multicliwork.mobile.data.Host
import com.rafaam11.multicliwork.mobile.notify.HostLink
import com.rafaam11.multicliwork.mobile.notify.SessionSummary
import com.rafaam11.multicliwork.mobile.notify.StatusMessage
import com.rafaam11.multicliwork.mobile.notify.isWaiting
import java.time.Instant

/**
 * One paired PC as the screens see it. [sessions] stay when the link drops — they are the last list, and
 * [receivedAtMs] says when it arrived. [fromCache] is true until the PC answers after the app starts.
 */
data class HostView(
    val hostId: String,
    val name: String,
    val link: HostLink.State,
    val capabilities: Set<String>,
    val sessions: List<SessionSummary>,
    val fromCache: Boolean,
    val receivedAtMs: Long?,
    /** When each waiting session started waiting, as this phone saw it. */
    val waitingSinceMs: Map<String, Long> = emptyMap(),
)

data class WaitingItem(val host: HostView, val session: SessionSummary, val sinceMs: Long)

data class Board(val hosts: List<HostView>) {
    /** Sessions waiting for approval or input on every PC (or one), longest waiting first. Hidden ones stay out. */
    fun waiting(hostFilter: String? = null): List<WaitingItem> =
        hosts.filter { hostFilter == null || it.hostId == hostFilter }
            .flatMap { host ->
                host.sessions.filter { isWaiting(it.status) && !it.hidden }
                    .map { WaitingItem(host, it, host.waitingSinceMs[it.id] ?: epochMs(it.updatedAt) ?: Long.MAX_VALUE) }
            }
            .sortedBy { it.sinceMs }

    fun host(hostId: String): HostView? = hosts.firstOrNull { it.hostId == hostId }

    fun session(hostId: String, sessionId: String): SessionSummary? = host(hostId)?.sessions?.firstOrNull { it.id == sessionId }
}

private fun epochMs(iso: String?): Long? = iso?.let { runCatching { Instant.parse(it).toEpochMilli() }.getOrNull() }

/** Pure updates of the board. The connections call these on the main thread and publish the result. */
object SessionBoard {
    fun withHosts(board: Board, hosts: List<Host>, cached: Map<String, CachedHost>): Board {
        val known = board.hosts.associateBy { it.hostId }
        return Board(hosts.map { host ->
            known[host.hostId]?.copy(name = host.name) ?: cached[host.hostId].let { last ->
                HostView(host.hostId, host.name, HostLink.State.CONNECTING, emptySet(), last?.sessions ?: emptyList(),
                    fromCache = last != null, receivedAtMs = last?.savedAtMs)
            }
        })
    }

    fun linkChanged(board: Board, hostId: String, link: HostLink.State): Board = update(board, hostId) { it.copy(link = link) }

    fun apply(board: Board, hostId: String, message: StatusMessage, nowMs: Long): Board = update(board, hostId) { view ->
        val live = view.copy(receivedAtMs = nowMs)
        when (message) {
            is StatusMessage.Welcome -> live.copy(capabilities = message.capabilities)
            is StatusMessage.Sessions -> live.copy(
                sessions = message.sessions,
                fromCache = false,
                waitingSinceMs = view.waitingSinceMs.filterKeys { id -> message.sessions.any { it.id == id && isWaiting(it.status) } },
            )
            is StatusMessage.Created -> live.copy(sessions = view.sessions.filterNot { it.id == message.session.id } + message.session)
            is StatusMessage.Status -> {
                val before = view.sessions.firstOrNull { it.id == message.sessionId }
                val since = when {
                    !isWaiting(message.status) -> view.waitingSinceMs - message.sessionId
                    before == null || !isWaiting(before.status) -> view.waitingSinceMs + (message.sessionId to nowMs)
                    else -> view.waitingSinceMs
                }
                live.copy(waitingSinceMs = since, sessions = view.sessions.map { session ->
                    if (session.id != message.sessionId) session
                    else session.copy(
                        status = message.status,
                        attention = message.attention ?: session.attention,
                        pending = when (val update = message.pending) {
                            PendingUpdate.Unchanged -> session.pending
                            PendingUpdate.Cleared -> null
                            is PendingUpdate.Set -> update.pending
                        },
                    )
                })
            }
            is StatusMessage.Title -> live.copy(sessions = view.sessions.map { if (it.id == message.sessionId) it.copy(label = message.title) else it })
            is StatusMessage.Exit -> live.copy(
                sessions = view.sessions.map { if (it.id == message.sessionId) it.copy(status = "exited") else it },
                waitingSinceMs = view.waitingSinceMs - message.sessionId,
            )
            is StatusMessage.Removed -> live.copy(
                sessions = view.sessions.filterNot { it.id == message.sessionId },
                waitingSinceMs = view.waitingSinceMs - message.sessionId,
            )
            is StatusMessage.Seen -> live.copy(sessions = view.sessions.map { if (it.id == message.sessionId) it.copy(attention = message.attention) else it })
            is StatusMessage.TurnReply, is StatusMessage.ConversationUpdate, is StatusMessage.Answered, is StatusMessage.Catalog, is StatusMessage.Started,
            is StatusMessage.Assistants, is StatusMessage.AssistantsSent, is StatusMessage.Error -> live
        }
    }

    private fun update(board: Board, hostId: String, change: (HostView) -> HostView): Board =
        Board(board.hosts.map { if (it.hostId == hostId) change(it) else it })
}
