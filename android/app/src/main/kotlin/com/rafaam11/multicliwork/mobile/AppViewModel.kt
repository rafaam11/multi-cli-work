package com.rafaam11.multicliwork.mobile

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.rafaam11.multicliwork.mobile.remote.AnswerResult
import com.rafaam11.multicliwork.mobile.remote.Connections
import com.rafaam11.multicliwork.mobile.remote.WaitingItem
import com.rafaam11.multicliwork.mobile.ui.cards.ChoiceDraft
import com.rafaam11.multicliwork.mobile.ui.nav.AppNav
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject

/** A card answer on its way or done. Kept by wait (generation), so a new wait of the same session starts clean. */
data class AnswerState(
    val hostName: String,
    val title: String,
    val sending: Boolean,
    val result: AnswerResult?,
    val atMs: Long,
    val hostId: String = "",
)

fun answerKey(hostId: String, sessionId: String, generation: Long?) = "$hostId/$sessionId/${generation ?: 0}"

fun choiceDraftKey(hostId: String, sessionId: String, pendingId: Long) = "$hostId/$sessionId/$pendingId"

/** Survives folding and unfolding, which recreate the activity: navigation, filters, drafts, sheets, and answers. */
class AppViewModel : ViewModel() {
    val nav = AppNav()
    val hostFilter = MutableStateFlow<String?>(null)
    val flowHostId = MutableStateFlow<String?>(null)
    val newSessionOpen = MutableStateFlow(false)
    private val choiceDraftsState = MutableStateFlow<Map<String, ChoiceDraft>>(emptyMap())
    val choiceDrafts: StateFlow<Map<String, ChoiceDraft>> = choiceDraftsState
    private val answerStates = MutableStateFlow<Map<String, AnswerState>>(emptyMap())
    val answers: StateFlow<Map<String, AnswerState>> = answerStates

    fun updateChoiceDraft(key: String, draft: ChoiceDraft) {
        choiceDraftsState.update { it + (key to draft) }
    }

    fun clearChoiceDraft(key: String) {
        choiceDraftsState.update { it - key }
    }

    /** One answer per wait at a time; the result stays on the card. */
    fun answer(connections: Connections, item: WaitingItem, body: JsonObject) {
        val key = answerKey(item.host.hostId, item.session.id, item.session.attention?.generation)
        if (answerStates.value[key]?.sending == true) return
        val title = item.session.projectName ?: item.session.label
        val hostId = item.host.hostId
        answerStates.update { it + (key to AnswerState(item.host.name, title, sending = true, result = null, atMs = System.currentTimeMillis(), hostId = hostId)) }
        viewModelScope.launch {
            val result = connections.requests.answer(hostId, body)
            answerStates.update { it + (key to AnswerState(item.host.name, title, sending = false, result = result, atMs = System.currentTimeMillis(), hostId = hostId)) }
            if (result == AnswerResult.Sent) {
                item.session.pending?.id?.let { clearChoiceDraft(choiceDraftKey(hostId, item.session.id, it)) }
            }
        }
    }
}
