package com.rafaam11.multicliwork.mobile.remote

import com.rafaam11.multicliwork.mobile.notify.StatusMessage
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

const val CONVERSATION_CAPABILITY = "conversation-v1"

data class ToolUse(val name: String, val target: String?)

/** One entry of a session's talk. [Tools] stands for the tool calls between two texts, folded together. */
sealed interface TalkItem {
    val id: String

    data class Said(override val id: String, val mine: Boolean, val text: String, val truncated: Boolean = false) : TalkItem
    data class Tools(override val id: String, val count: Int, val tools: List<ToolUse>) : TalkItem
}

data class RunningTool(val name: String, val target: String?, val at: String?)

/** A session's recent talk, oldest first. [more]: earlier talk exists that only the terminal shows. */
data class Conversation(val items: List<TalkItem>, val running: RunningTool?, val more: Boolean)

/** [received] with a null [conversation]: the PC has no transcript it can read for this session. */
data class ConversationView(val hostId: String, val sessionId: String, val received: Boolean, val conversation: Conversation?)

/**
 * The conversation on screen, one at a time as the PC allows per connection. It lives in memory only and is never
 * written to the phone. The last one stays after [close], so folding the phone does not blank the screen.
 */
class ConversationWatch(
    private val capabilities: (hostId: String) -> Set<String>,
    private val send: (hostId: String, message: JsonObject) -> Boolean,
) {
    private val state = MutableStateFlow<ConversationView?>(null)
    val view: StateFlow<ConversationView?> = state
    private var open: Pair<String, String>? = null

    fun open(hostId: String, sessionId: String) {
        if (open == hostId to sessionId) return
        open?.let { (host, _) -> if (host != hostId) unsubscribe(host) }
        open = hostId to sessionId
        if (state.value?.let { it.hostId == hostId && it.sessionId == sessionId } != true) {
            state.value = ConversationView(hostId, sessionId, received = false, conversation = null)
        }
        subscribe()
    }

    fun close(hostId: String, sessionId: String) {
        if (open != hostId to sessionId) return
        open = null
        unsubscribe(hostId)
    }

    /** The PC's connection opened again, and with it the subscription was lost. */
    fun onWelcome(hostId: String) {
        if (open?.first == hostId) subscribe()
    }

    fun received(hostId: String, message: StatusMessage.ConversationUpdate) {
        if (open == hostId to message.sessionId) {
            state.value = ConversationView(hostId, message.sessionId, received = true, conversation = message.conversation)
        }
    }

    private fun subscribe() {
        val (hostId, sessionId) = open ?: return
        if (CONVERSATION_CAPABILITY !in capabilities(hostId)) return
        send(hostId, buildJsonObject { put("type", "conversation-subscribe"); put("sessionId", sessionId) })
    }

    private fun unsubscribe(hostId: String) {
        if (CONVERSATION_CAPABILITY in capabilities(hostId)) send(hostId, buildJsonObject { put("type", "conversation-unsubscribe") })
    }
}
