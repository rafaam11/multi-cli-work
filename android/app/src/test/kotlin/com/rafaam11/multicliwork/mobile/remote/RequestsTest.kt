package com.rafaam11.multicliwork.mobile.remote

import com.rafaam11.multicliwork.mobile.notify.FakeScheduler
import com.rafaam11.multicliwork.mobile.notify.StatusMessage
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class RequestsTest {
    private val scheduler = FakeScheduler()
    private val sent = mutableListOf<Pair<String, JsonObject>>()
    private var open = true
    private var nextId = 0
    private val requests = Requests({ host, message -> if (open) { sent += host to message; true } else false }, scheduler) { "req-${++nextId}-abcdefgh" }
    private val approve = buildJsonObject { put("sessionId", "s1"); put("generation", 2); put("action", "approve"); put("pendingId", 7) }

    private fun JsonObject.text(key: String) = this[key]!!.jsonPrimitive.content

    @Test
    fun sendsAnAnswerWithARequestIdAndReturnsThePcsResult() = runTest(UnconfinedTestDispatcher()) {
        val result = async { requests.answer("h1", approve) }
        val (host, message) = sent.single()
        assertEquals("h1", host)
        assertEquals("answer", message.text("type"))
        assertEquals("req-1-abcdefgh", message.text("requestId"))
        assertEquals("7", message.text("pendingId"))
        requests.received("h1", StatusMessage.Answered("req-1-abcdefgh", "s1", "sent", null))
        assertEquals(AnswerResult.Sent, result.await())
    }

    @Test
    fun mapsEveryResult() = runTest(UnconfinedTestDispatcher()) {
        val expected = mapOf("stale" to AnswerResult.Stale, "unsupported" to AnswerResult.Unsupported, "failed" to AnswerResult.Failed("pty gone"))
        for ((wire, result) in expected) {
            val pending = async { requests.answer("h1", approve) }
            val id = sent.last().second.text("requestId")
            requests.received("h1", StatusMessage.Answered(id, "s1", wire, "pty gone".takeIf { wire == "failed" }))
            assertEquals(result, pending.await())
        }
    }

    @Test
    fun resendsTheSameRequestAfterReconnectingAndGivesUpAfterThirtySeconds() = runTest(UnconfinedTestDispatcher()) {
        open = false
        val result = async { requests.answer("h1", approve) }
        assertTrue(sent.isEmpty())
        open = true
        requests.reconnected("h1")
        requests.reconnected("h1")
        assertEquals(listOf("req-1-abcdefgh", "req-1-abcdefgh"), sent.map { it.second.text("requestId") })
        requests.reconnected("h2")
        assertEquals(2, sent.size)
        scheduler.advance(29_999)
        assertTrue(result.isActive)
        scheduler.advance(1)
        assertEquals(AnswerResult.Unknown, result.await())
        // A late answer for a request already given up is ignored.
        requests.received("h1", StatusMessage.Answered("req-1-abcdefgh", "s1", "sent", null))
    }

    @Test
    fun fetchesATurnOrGivesUp() = runTest(UnconfinedTestDispatcher()) {
        val turn = Turn(TurnText("요청", "t", false), null)
        val first = async { requests.turn("h1", "s1") }
        assertEquals("turn", sent.single().second.text("type"))
        requests.received("h1", StatusMessage.TurnReply("s2", Turn(null, null)))
        assertTrue(first.isActive)
        requests.received("h1", StatusMessage.TurnReply("s1", turn))
        assertEquals(turn, first.await())
        val second = async { requests.turn("h1", "s1") }
        scheduler.advance(10_000)
        assertNull(second.await())
        open = false
        assertNull(requests.turn("h1", "s1"))
    }

    @Test
    fun createsASessionAndReportsARefusal() = runTest(UnconfinedTestDispatcher()) {
        val created = async { requests.create("h1", "p1", "claude") }
        val message = sent.single().second
        assertEquals("create", message.text("type"))
        assertEquals("p1", message.text("projectId"))
        requests.received("h1", StatusMessage.Started("s9"))
        assertEquals(CreateResult("s9", null), created.await())
        val refused = async { requests.create("h1", "p1", "claude") }
        requests.received("h1", StatusMessage.Error("failed", "폴더가 없습니다"))
        assertEquals(CreateResult(null, "폴더가 없습니다"), refused.await())
    }

    @Test
    fun fetchesTheCatalog() = runTest(UnconfinedTestDispatcher()) {
        val catalog = async { requests.catalog("h1") }
        assertEquals("catalog", sent.single().second.text("type"))
        val reply = StatusMessage.Catalog(listOf("p1" to "mcw"), listOf("claude" to "Claude Code"))
        requests.received("h1", reply)
        assertEquals(reply, catalog.await())
    }
}
