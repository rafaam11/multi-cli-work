package com.rafaam11.multicliwork.mobile.ui.cards

import com.rafaam11.multicliwork.mobile.notify.SessionSummary
import com.rafaam11.multicliwork.mobile.remote.AnswerResult
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/**
 * The bodies of card answers (answer-v1 without `type` and `requestId`, which [com.rafaam11.multicliwork.mobile.remote.Requests]
 * adds). Each names the wait it answers: the session's attention generation, and for an approval the request id.
 */
object Answers {
    fun permission(session: SessionSummary, pendingId: Long, approve: Boolean): JsonObject =
        base(session, if (approve) "approve" else "deny") { put("pendingId", pendingId) }

    fun choose(session: SessionSummary, pendingId: Long, choices: JsonArray): JsonObject =
        base(session, "choose") { put("pendingId", pendingId); put("choices", choices) }

    fun plan(session: SessionSummary, pendingId: Long, choice: Int, text: String?): JsonObject =
        base(session, "plan") { put("pendingId", pendingId); put("choice", choice); if (text != null) put("text", text) }

    fun reply(session: SessionSummary, text: String): JsonObject = base(session, "text") { put("text", text) }

    private fun base(session: SessionSummary, action: String, rest: kotlinx.serialization.json.JsonObjectBuilder.() -> Unit) = buildJsonObject {
        put("sessionId", session.id)
        put("generation", session.attention?.generation ?: 0)
        put("action", action)
        rest()
    }
}

/** What the card says after an answer. */
fun resultText(result: AnswerResult): String = when (result) {
    AnswerResult.Sent -> "보냈습니다"
    AnswerResult.Stale -> "그사이 바뀌었습니다 — 터미널에서 확인하세요"
    AnswerResult.Unsupported -> "여기서 답할 수 없는 창입니다 — 터미널에서 확인하세요"
    is AnswerResult.Failed -> if (result.message.isNullOrBlank()) "넣지 못했습니다" else "넣지 못했습니다: ${result.message}"
    AnswerResult.Unknown -> "들어갔는지 확인하지 못했습니다 — 터미널에서 확인하세요"
}

/** How long ago, in the PC app's short words. */
fun ago(thenMs: Long, nowMs: Long): String {
    val minutes = (nowMs - thenMs).coerceAtLeast(0) / 60_000
    return when {
        minutes < 1 -> "방금"
        minutes < 60 -> "${minutes}분"
        minutes < 24 * 60 -> "${minutes / 60}시간"
        minutes < 48 * 60 -> "어제"
        else -> "${minutes / (24 * 60)}일"
    }
}
