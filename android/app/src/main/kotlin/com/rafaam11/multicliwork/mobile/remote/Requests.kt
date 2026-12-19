package com.rafaam11.multicliwork.mobile.remote

import com.rafaam11.multicliwork.mobile.notify.StatusMessage
import kotlinx.coroutines.CompletableDeferred
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** What happened to a card answer, from the PC's `answered` message — or [Unknown] when it never came. */
sealed interface AnswerResult {
    data object Sent : AnswerResult
    data object Stale : AnswerResult
    data object Unsupported : AnswerResult
    data class Failed(val message: String?) : AnswerResult
    data object Unknown : AnswerResult
}

data class CreateResult(val sessionId: String?, val error: String?)

const val ANSWER_TIMEOUT_MS = 30_000L
const val TURN_TIMEOUT_MS = 10_000L
const val CREATE_TIMEOUT_MS = 30_000L

/**
 * Requests to a PC that wait for its reply: card answers, a session's whole last turn, the folders and agents
 * for a new session, and the new session itself. Everything runs on the [scheduler]'s thread (the main thread
 * in the app). A card answer keeps its requestId and goes again each time the PC's connection opens, because
 * the PC answers the same requestId only once; after [ANSWER_TIMEOUT_MS] it is [AnswerResult.Unknown].
 */
class Requests(
    private val send: (hostId: String, message: JsonObject) -> Boolean,
    private val scheduler: Scheduler,
    private val newId: () -> String,
) {
    private class Waiting<T>(val hostId: String, val key: String?, val result: CompletableDeferred<T>, val timeout: Runnable)
    private class OpenAnswer(val hostId: String, val message: JsonObject, val result: CompletableDeferred<AnswerResult>, val timeout: Runnable)

    private val answers = linkedMapOf<String, OpenAnswer>()
    private val turns = mutableListOf<Waiting<Turn?>>()
    private val catalogs = mutableListOf<Waiting<StatusMessage.Catalog?>>()
    private val creates = mutableListOf<Waiting<CreateResult>>()

    /** [body] holds everything but `type` and `requestId`: sessionId, generation, action, pendingId and the answer. */
    suspend fun answer(hostId: String, body: JsonObject): AnswerResult {
        val requestId = newId()
        val message = JsonObject(body + mapOf("type" to JsonPrimitive("answer"), "requestId" to JsonPrimitive(requestId)))
        val result = CompletableDeferred<AnswerResult>()
        val timeout = Runnable { if (answers.remove(requestId) != null) result.complete(AnswerResult.Unknown) }
        answers[requestId] = OpenAnswer(hostId, message, result, timeout)
        scheduler.postDelayed(timeout, ANSWER_TIMEOUT_MS)
        send(hostId, message)
        return result.await()
    }

    suspend fun turn(hostId: String, sessionId: String): Turn? =
        wait(turns, hostId, sessionId, TURN_TIMEOUT_MS, null) { buildJsonObject { put("type", "turn"); put("sessionId", sessionId) } }

    suspend fun catalog(hostId: String): StatusMessage.Catalog? =
        wait(catalogs, hostId, null, TURN_TIMEOUT_MS, null) { buildJsonObject { put("type", "catalog") } }

    suspend fun create(hostId: String, projectId: String, kind: String): CreateResult =
        wait(creates, hostId, null, CREATE_TIMEOUT_MS, CreateResult(null, "PC가 답하지 않았습니다")) {
            buildJsonObject { put("type", "create"); put("projectId", projectId); put("kind", kind) }
        }

    /** The connections pass every message from [hostId] here. */
    fun received(hostId: String, message: StatusMessage) {
        when (message) {
            is StatusMessage.Answered -> {
                val open = answers[message.requestId]?.takeIf { it.hostId == hostId } ?: return
                answers.remove(message.requestId)
                scheduler.cancel(open.timeout)
                open.result.complete(
                    when (message.result) {
                        "sent" -> AnswerResult.Sent
                        "stale" -> AnswerResult.Stale
                        "unsupported" -> AnswerResult.Unsupported
                        else -> AnswerResult.Failed(message.message)
                    },
                )
            }
            is StatusMessage.TurnReply -> settle(turns, hostId, message.sessionId, all = true, value = message.turn)
            is StatusMessage.Catalog -> settle(catalogs, hostId, null, all = false, value = message)
            is StatusMessage.Started -> settle(creates, hostId, null, all = false, value = CreateResult(message.sessionId, null))
            // The PC refuses a new session with an error to the connection that asked.
            is StatusMessage.Error -> settle(creates, hostId, null, all = false, value = CreateResult(null, message.message))
            else -> Unit
        }
    }

    /** The PC's connection opened again: answers still without a result go again with the same requestId. */
    fun reconnected(hostId: String) {
        answers.values.filter { it.hostId == hostId }.forEach { send(hostId, it.message) }
    }

    private suspend fun <T> wait(list: MutableList<Waiting<T>>, hostId: String, key: String?, timeoutMs: Long, onTimeout: T, message: () -> JsonObject): T {
        val result = CompletableDeferred<T>()
        lateinit var waiting: Waiting<T>
        val timeout = Runnable { if (list.remove(waiting)) result.complete(onTimeout) }
        waiting = Waiting(hostId, key, result, timeout)
        if (!send(hostId, message())) return onTimeout
        list += waiting
        scheduler.postDelayed(timeout, timeoutMs)
        return try {
            result.await()
        } finally {
            if (list.remove(waiting)) scheduler.cancel(timeout)
        }
    }

    private fun <T> settle(list: MutableList<Waiting<T>>, hostId: String, key: String?, all: Boolean, value: T) {
        val matching = list.filter { it.hostId == hostId && (key == null || it.key == key) }
        for (waiting in if (all) matching else matching.take(1)) {
            list.remove(waiting)
            scheduler.cancel(waiting.timeout)
            waiting.result.complete(value)
        }
    }
}
