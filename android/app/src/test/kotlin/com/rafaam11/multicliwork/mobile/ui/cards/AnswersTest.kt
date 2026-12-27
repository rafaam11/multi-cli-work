package com.rafaam11.multicliwork.mobile.ui.cards

import com.rafaam11.multicliwork.mobile.notify.Attention
import com.rafaam11.multicliwork.mobile.notify.SessionSummary
import com.rafaam11.multicliwork.mobile.remote.AnswerResult
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Test

class AnswersTest {
    private val session = SessionSummary("s1", "L", "awaiting-approval", attention = Attention(5, 4))

    @Test
    fun buildsEachAnswerWithTheWaitItAnswers() {
        assertEquals("""{"sessionId":"s1","generation":5,"action":"approve","pendingId":7}""", Answers.permission(session, 7, approve = true).toString())
        assertEquals("""{"sessionId":"s1","generation":5,"action":"deny","pendingId":7}""", Answers.permission(session, 7, approve = false).toString())
        val choices = JsonArray(listOf(buildJsonObject { put("picks", JsonArray(listOf(JsonPrimitive(2)))) }))
        assertEquals("""{"sessionId":"s1","generation":5,"action":"choose","pendingId":7,"choices":[{"picks":[2]}]}""", Answers.choose(session, 7, choices).toString())
        assertEquals("""{"sessionId":"s1","generation":5,"action":"plan","pendingId":7,"choice":2}""", Answers.plan(session, 7, 2, null).toString())
        assertEquals("""{"sessionId":"s1","generation":5,"action":"plan","pendingId":7,"choice":3,"text":"짧게"}""", Answers.plan(session, 7, 3, "짧게").toString())
        assertEquals("""{"sessionId":"s1","generation":5,"action":"text","text":"A로"}""", Answers.reply(session, "A로").toString())
    }

    @Test
    fun usesGenerationZeroWithoutAnAttentionClock() {
        assertEquals("0", Answers.reply(SessionSummary("s1", "L", "awaiting-input"), "x")["generation"].toString())
    }

    @Test
    fun saysWhatHappenedInPlainWords() {
        assertEquals("보냈습니다", resultText(AnswerResult.Sent))
        assertEquals("그사이 바뀌었습니다 — 터미널에서 확인하세요", resultText(AnswerResult.Stale))
        assertEquals("여기서 답할 수 없는 창입니다 — 터미널에서 확인하세요", resultText(AnswerResult.Unsupported))
        assertEquals("넣지 못했습니다: pty gone", resultText(AnswerResult.Failed("pty gone")))
        assertEquals("넣지 못했습니다", resultText(AnswerResult.Failed(null)))
        assertEquals("들어갔는지 확인하지 못했습니다 — 터미널에서 확인하세요", resultText(AnswerResult.Unknown))
    }

    @Test
    fun saysHowLongAgo() {
        val minute = 60_000L
        assertEquals("방금", ago(0, 30_000))
        assertEquals("2분", ago(0, 2 * minute))
        assertEquals("3시간", ago(0, 3 * 60 * minute))
        assertEquals("어제", ago(0, 30 * 60 * minute))
        assertEquals("3일", ago(0, 3 * 24 * 60 * minute))
    }
}
