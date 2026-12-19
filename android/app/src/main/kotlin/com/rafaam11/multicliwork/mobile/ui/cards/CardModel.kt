package com.rafaam11.multicliwork.mobile.ui.cards

import com.rafaam11.multicliwork.mobile.notify.SessionSummary
import com.rafaam11.multicliwork.mobile.remote.PendingKind
import com.rafaam11.multicliwork.mobile.remote.Question

/** What a waiting session's card offers. Everything not listed here opens the terminal. */
sealed interface CardActions {
    data object TerminalOnly : CardActions
    data class Permission(val pendingId: Long) : CardActions
    data class Choose(val pendingId: Long, val questions: List<Question>) : CardActions
    data class Plan(val pendingId: Long, val plan: String) : CardActions
    data object Reply : CardActions
}

/** Agents whose prompt box takes a typed answer (their hooks tell the PC when it is open). */
private val REPLY_AGENTS = setOf("claude", "codex")

/**
 * The card's buttons follow the PC: it must know answer-v1, and for an approval it must have numbered the
 * request and judged it answerable. A question card needs its questions and a plan card its plan.
 */
fun cardActions(session: SessionSummary, capabilities: Set<String>): CardActions {
    if ("answer-v1" !in capabilities) return CardActions.TerminalOnly
    return when (session.status) {
        "awaiting-input" -> if (session.kind in REPLY_AGENTS) CardActions.Reply else CardActions.TerminalOnly
        "awaiting-approval" -> {
            val pending = session.pending ?: return CardActions.TerminalOnly
            val id = pending.id ?: return CardActions.TerminalOnly
            if (!pending.answerable) return CardActions.TerminalOnly
            when (pending.kind) {
                PendingKind.PERMISSION -> CardActions.Permission(id)
                PendingKind.QUESTION -> if (pending.questions.isEmpty()) CardActions.TerminalOnly else CardActions.Choose(id, pending.questions)
                PendingKind.PLAN -> pending.plan?.let { CardActions.Plan(id, it) } ?: CardActions.TerminalOnly
            }
        }
        else -> CardActions.TerminalOnly
    }
}
