package com.rafaam11.multicliwork.mobile.ui.turn

import com.rafaam11.multicliwork.mobile.AnswerState

/** How long an answered session's result stays on 내 차례 after it stops waiting. */
const val ANSWERED_SHOWN_MS = 2 * 60_000L

/** One answered session under the cards, with its list key. */
data class AnsweredRow(val key: String, val state: AnswerState)

/** Answers whose session no longer waits, shown a while so the result can be read. */
fun recentlyAnswered(
    answers: Map<String, AnswerState>,
    waitingKeys: Set<String>,
    nowMs: Long,
    hostFilter: String? = null,
): List<AnsweredRow> =
    answers.filter { (key, state) ->
        val rowHostId = state.hostId.ifEmpty { key.substringBefore("/") }
        (hostFilter == null || rowHostId == hostFilter) &&
            key !in waitingKeys &&
            !state.sending &&
            nowMs - state.atMs < ANSWERED_SHOWN_MS
    }
        // Keyed by the wait it answered: unique, where PC, project and time are not.
        .map { (key, state) -> AnsweredRow("answered/$key", state) }
