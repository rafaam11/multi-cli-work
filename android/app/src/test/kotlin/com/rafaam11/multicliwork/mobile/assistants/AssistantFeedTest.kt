package com.rafaam11.multicliwork.mobile.assistants

import com.rafaam11.multicliwork.mobile.notify.FakeScheduler
import com.rafaam11.multicliwork.mobile.notify.HostLink
import com.rafaam11.multicliwork.mobile.remote.HostView
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AssistantFeedTest {
    private var hosts = listOf(
        HostView("work", "회사", HostLink.State.OPEN, setOf(ASSISTANTS_CAPABILITY), emptyList(), false, 0),
        HostView("home", "집", HostLink.State.OPEN, setOf(ASSISTANTS_CAPABILITY), emptyList(), false, 0),
    )
    private val sent = mutableListOf<Pair<String, JsonObject>>()
    private val scheduler = FakeScheduler()
    private var seq = 0
    private val feed = AssistantFeed(
        hosts = { hosts },
        send = { hostId, msg ->
            if (hosts.firstOrNull { it.hostId == hostId }?.link != HostLink.State.OPEN) false
            else {
                sent += hostId to msg
                true
            }
        },
        scheduler = scheduler,
        newId = { "req00000${++seq}" },
    )

    private fun readySnapshot(run: String = "run-1") = RemoteAssistantSnapshot(
        state = MailboxState.READY,
        writable = true,
        checkedAt = "2026-12-20T01:00:00Z",
        mails = emptyList(),
        broken = 0,
        run = run,
    )

    @Test
    fun subscribesToOneCapableHostAndFailsOverOnDisconnect() {
        feed.acquire("ui")
        assertEquals(listOf("work" to "assistants-subscribe"), sent.map { it.first to it.second["type"]!!.jsonPrimitive.content })
        assertFalse(feed.feed.value.ready)

        feed.onSnapshot("work", readySnapshot("r1"))
        assertTrue(feed.feed.value.ready)
        assertEquals("work", feed.feed.value.activeHostId)

        // Work drops: automatically fails over to home without double-subscribing.
        hosts = listOf(
            hosts[0].copy(link = HostLink.State.RETRYING),
            hosts[1],
        )
        feed.onHostsUpdated()
        assertEquals("home", feed.feed.value.activeHostId)
        assertFalse(feed.feed.value.ready)
        assertEquals("home" to "assistants-subscribe", sent.last().first to sent.last().second["type"]!!.jsonPrimitive.content)

        // Folding releases and immediately re-acquires: no unsubscribe sent.
        feed.onSnapshot("home", readySnapshot("r2"))
        val countBeforeFold = sent.size
        feed.release("ui")
        feed.acquire("ui")
        scheduler.advance(ASSISTANTS_RELEASE_GRACE_MS * 2)
        assertEquals(countBeforeFold, sent.size)

        // Real release unsubscribes after grace period.
        feed.release("ui")
        scheduler.advance(ASSISTANTS_RELEASE_GRACE_MS)
        assertEquals("home" to "assistants-unsubscribe", sent.last().first to sent.last().second["type"]!!.jsonPrimitive.content)
    }

    @Test
    fun reusesRequestIdAndHostOnRetryAndPreventsCrossHostDuplicate() {
        feed.acquire("ui")
        feed.onSnapshot("work", readySnapshot("r1"))
        feed.editDraft(NEW_ROOM) { it.copy(to = listOf(AssistantId.DUET), title = "점검", message = "확인 부탁") }

        assertTrue(feed.sendDraft(NEW_ROOM))
        val firstWire = sent.last()
        assertEquals("work", firstWire.first)
        assertEquals("assistants-send", firstWire.second["type"]!!.jsonPrimitive.content)
        val firstReqId = firstWire.second["requestId"]!!.jsonPrimitive.content
        assertEquals("r1", firstWire.second["run"]!!.jsonPrimitive.content)

        // Timeout moves request into lost state.
        scheduler.advance(MAIL_SEND_TIMEOUT_MS)
        assertFalse(feed.compose.value.sending)
        assertEquals(NOTICE_LOST, feed.compose.value.noticeFor(NEW_ROOM))

        // Work drops and feed fails over to home: retrying unchanged draft MUST NOT duplicate to home!
        hosts = listOf(hosts[0].copy(link = HostLink.State.RETRYING), hosts[1])
        feed.onHostsUpdated()
        feed.onSnapshot("home", readySnapshot("r2"))
        val beforeBlockedRetry = sent.size
        assertFalse(feed.sendDraft(NEW_ROOM))
        assertEquals(beforeBlockedRetry, sent.size)
        assertEquals(NOTICE_NOT_SENT, feed.compose.value.slot(NEW_ROOM).error)

        // Work comes back open: retry targets work with the exact original requestId and run!
        hosts = listOf(hosts[0].copy(link = HostLink.State.OPEN), hosts[1])
        feed.onHostsUpdated()
        assertTrue(feed.sendDraft(NEW_ROOM))
        val retryWire = sent.last()
        assertEquals("work", retryWire.first)
        assertEquals(firstReqId, retryWire.second["requestId"]!!.jsonPrimitive.content)
        assertEquals("r1", retryWire.second["run"]!!.jsonPrimitive.content)

        // Success clears draft and fires onSent.
        var sentGroup: String? = null
        feed.onSent = { _, group -> sentGroup = group }
        feed.onSentResult(
            "work",
            firstReqId,
            RemoteSendResult.Ok(SendMailOutcome("20261220-160000", listOf(SendMailResult(AssistantId.DUET, "f.md", null)))),
        )
        assertEquals("20261220-160000", sentGroup)
        assertEquals(ComposeDraft(), feed.compose.value.slot(NEW_ROOM).draft)
        assertNull(feed.compose.value.noticeFor(NEW_ROOM))
    }

    @Test
    fun showsEditedWarningAndEarlierOutcomeOnLateReply() {
        feed.acquire("ui")
        feed.onSnapshot("work", readySnapshot("r1"))
        feed.editDraft("20261220-100000") {
            it.copy(to = listOf(AssistantId.DUET), title = "방", message = "첫 글", shared = true)
        }
        assertTrue(feed.sendDraft("20261220-100000"))
        val reqId = sent.last().second["requestId"]!!.jsonPrimitive.content

        scheduler.advance(MAIL_SEND_TIMEOUT_MS)
        assertEquals(NOTICE_LOST, feed.compose.value.noticeFor("20261220-100000"))

        // User edits the message: notice warns about possible duplicate.
        feed.editDraft("20261220-100000") { it.copy(message = "고친 글") }
        assertEquals(NOTICE_LOST_EDITED, feed.compose.value.noticeFor("20261220-100000"))

        // Late success arrives for the earlier send: keeps edited draft and reports EARLIER_OK.
        feed.onSentResult(
            "work",
            reqId,
            RemoteSendResult.Ok(SendMailOutcome("20261220-160500", listOf(SendMailResult(AssistantId.DUET, "f.md", null)))),
        )
        assertEquals("고친 글", feed.compose.value.slot("20261220-100000").draft.message)
        assertEquals(NOTICE_EARLIER_OK, feed.compose.value.noticeFor("20261220-100000"))
    }
}
