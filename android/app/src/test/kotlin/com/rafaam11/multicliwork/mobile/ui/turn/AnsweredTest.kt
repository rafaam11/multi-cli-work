package com.rafaam11.multicliwork.mobile.ui.turn

import com.rafaam11.multicliwork.mobile.AnswerState
import com.rafaam11.multicliwork.mobile.remote.AnswerResult
import org.junit.Assert.assertEquals
import org.junit.Test

class AnsweredTest {
    private fun sent(atMs: Long) = AnswerState("회사", "multi-cli-work", sending = false, result = AnswerResult.Sent, atMs = atMs)

    @Test
    fun twoSessionsOfOneProjectAnsweredAtOnceGetTheirOwnRows() {
        // Both answers were resent on reconnect and their results came back in the same millisecond.
        val rows = recentlyAnswered(mapOf("work/s1/3" to sent(1000), "work/s2/5" to sent(1000)), emptySet(), nowMs = 2000)
        assertEquals(2, rows.map { it.key }.toSet().size)
    }

    @Test
    fun showsOnlyFinishedAnswersOfSessionsThatStoppedWaitingInTheLastTwoMinutes() {
        val answers = mapOf(
            "work/s1/3" to sent(1000),
            "work/s2/5" to sent(1000),
            "work/s3/1" to sent(1000).copy(sending = true),
            "work/s4/1" to sent(1000 - ANSWERED_SHOWN_MS),
        )
        val rows = recentlyAnswered(answers, waitingKeys = setOf("work/s2/5"), nowMs = 1000)
        assertEquals(listOf("multi-cli-work"), rows.map { it.state.title })
        assertEquals(1, rows.size)
    }

    @Test
    fun respectsHostFilterOnAnsweredRows() {
        val answers = mapOf(
            "work/s1/1" to AnswerState("회사", "mcw", sending = false, result = AnswerResult.Sent, atMs = 1000, hostId = "work"),
            "home/s2/1" to AnswerState("집", "bolt", sending = false, result = AnswerResult.Sent, atMs = 1000, hostId = "home"),
        )
        assertEquals(listOf("mcw"), recentlyAnswered(answers, emptySet(), nowMs = 2000, hostFilter = "work").map { it.state.title })
        assertEquals(2, recentlyAnswered(answers, emptySet(), nowMs = 2000, hostFilter = null).size)
    }
}
