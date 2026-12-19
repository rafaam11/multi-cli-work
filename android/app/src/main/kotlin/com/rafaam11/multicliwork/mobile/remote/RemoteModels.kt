package com.rafaam11.multicliwork.mobile.remote

/**
 * What a PC tells a paired phone about a session beyond its status (src/shared/remote-types.ts,
 * turns-v1 / pending-v1 / answer-v1). Older PCs send none of it; every field here is optional on the wire.
 */

/** The dialog behind an approval wait. A PC before kinds existed only had permission dialogs. */
enum class PendingKind { PERMISSION, QUESTION, PLAN }

data class QuestionOption(val label: String, val description: String)

data class Question(val question: String, val header: String, val multiSelect: Boolean, val options: List<QuestionOption>)

/**
 * The request a session waits on. [id] is what a card answer names (pendingId); an older PC sends none,
 * and then the card can only open the terminal. [answerable] is the PC's call, not the phone's.
 */
data class Pending(
    val id: Long?,
    val kind: PendingKind,
    val tool: String?,
    val summary: String?,
    val questions: List<Question>,
    val plan: String?,
    val answerable: Boolean,
    val truncated: Boolean,
)

/** The start of the last prompt and reply, as the session list carries it. */
data class TurnPreview(val prompt: String?, val promptAt: String?, val reply: String?, val replyAt: String?)

data class TurnText(val text: String, val at: String, val truncated: Boolean)

/** The whole last prompt and reply, from a turn request. */
data class Turn(val prompt: TurnText?, val reply: TurnText?)

/** A status message's pending field: absent, null (the wait is over), or the new request. */
sealed interface PendingUpdate {
    data object Unchanged : PendingUpdate
    data object Cleared : PendingUpdate
    data class Set(val pending: Pending) : PendingUpdate
}
