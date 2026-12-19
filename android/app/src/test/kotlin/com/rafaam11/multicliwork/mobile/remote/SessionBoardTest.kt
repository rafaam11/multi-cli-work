package com.rafaam11.multicliwork.mobile.remote

import com.rafaam11.multicliwork.mobile.data.Host
import com.rafaam11.multicliwork.mobile.notify.HostLink
import com.rafaam11.multicliwork.mobile.notify.SessionSummary
import com.rafaam11.multicliwork.mobile.notify.StatusMessage
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SessionBoardTest {
    private val work = Host("work", "회사", "100.1.1.1:1", "d", "t")
    private val home = Host("home", "집", "100.1.1.2:1", "d", "t")
    private val bash = Pending(1, PendingKind.PERMISSION, "Bash", "npm test", emptyList(), null, answerable = true, truncated = false)

    private fun session(id: String, status: String, updatedAt: String, hidden: Boolean = false) =
        SessionSummary(id, id, status, updatedAt = updatedAt, hidden = hidden)

    private fun board(): Board {
        var board = SessionBoard.withHosts(Board(emptyList()), listOf(work, home), emptyMap())
        board = SessionBoard.apply(board, "work", StatusMessage.Sessions(listOf(
            session("w1", "awaiting-approval", "2026-12-20T01:00:00Z"),
            session("w2", "working", "2026-12-20T00:00:00Z"),
            session("w3", "awaiting-input", "2026-12-20T00:30:00Z", hidden = true),
        )), nowMs = 0)
        board = SessionBoard.apply(board, "home", StatusMessage.Sessions(listOf(
            session("h1", "awaiting-input", "2026-12-20T00:10:00Z"),
        )), nowMs = 0)
        return board
    }

    @Test
    fun listsEveryPcsWaitingSessionsOldestFirstWithoutHiddenOnes() {
        assertEquals(listOf("h1", "w1"), board().waiting().map { it.session.id })
        assertEquals(listOf("w1"), board().waiting("work").map { it.session.id })
        assertEquals("집", board().waiting().first().host.name)
    }

    @Test
    fun startsTheWaitClockWhenAStatusMessageArrives() {
        // w2 starts waiting now, after h1 and w1 whose waits began earlier.
        val now = java.time.Instant.parse("2026-12-20T02:00:00Z").toEpochMilli()
        val next = SessionBoard.apply(board(), "work", StatusMessage.Status("w2", "awaiting-input", null), nowMs = now)
        assertEquals(listOf("h1", "w1", "w2"), next.waiting().map { it.session.id })
    }

    @Test
    fun keepsAPcsSessionsWhenItDisconnects() {
        val next = SessionBoard.linkChanged(board(), "home", HostLink.State.RETRYING)
        assertEquals(HostLink.State.RETRYING, next.hosts.first { it.hostId == "home" }.link)
        assertEquals(listOf("h1"), next.hosts.first { it.hostId == "home" }.sessions.map { it.id })
        assertEquals(2, next.waiting().size)
    }

    @Test
    fun startsFromTheLastListAndDropsTheMarkWhenThePcAnswers() {
        val cached = mapOf("home" to CachedHost(savedAtMs = 5, sessions = listOf(session("h1", "awaiting-input", "2026-12-20T00:10:00Z"))))
        val start = SessionBoard.withHosts(Board(emptyList()), listOf(work, home), cached)
        val homeView = start.hosts.first { it.hostId == "home" }
        assertTrue(homeView.fromCache)
        assertEquals(5L, homeView.receivedAtMs)
        assertEquals(HostLink.State.CONNECTING, homeView.link)
        val live = SessionBoard.apply(start, "home", StatusMessage.Sessions(emptyList()), nowMs = 9)
        assertFalse(live.hosts.first { it.hostId == "home" }.fromCache)
        assertEquals(9L, live.hosts.first { it.hostId == "home" }.receivedAtMs)
    }

    @Test
    fun appliesPendingUpdatesFromStatusMessages() {
        var next = SessionBoard.apply(board(), "work", StatusMessage.Status("w1", "awaiting-approval", null, pending = PendingUpdate.Set(bash)), nowMs = 1)
        assertEquals(bash, next.session("work", "w1")!!.pending)
        next = SessionBoard.apply(next, "work", StatusMessage.Status("w1", "awaiting-approval", null), nowMs = 2)
        assertEquals(bash, next.session("work", "w1")!!.pending)
        next = SessionBoard.apply(next, "work", StatusMessage.Status("w1", "working", null, pending = PendingUpdate.Cleared), nowMs = 3)
        assertNull(next.session("work", "w1")!!.pending)
        assertEquals("working", next.session("work", "w1")!!.status)
    }

    @Test
    fun followsCreatedRenamedExitedAndRemovedSessions() {
        var next = SessionBoard.apply(board(), "work", StatusMessage.Created(session("w9", "starting", "2026-12-20T03:00:00Z")), nowMs = 1)
        assertEquals("starting", next.session("work", "w9")!!.status)
        next = SessionBoard.apply(next, "work", StatusMessage.Title("w9", "새 이름"), nowMs = 2)
        assertEquals("새 이름", next.session("work", "w9")!!.label)
        next = SessionBoard.apply(next, "work", StatusMessage.Exit("w9"), nowMs = 3)
        assertEquals("exited", next.session("work", "w9")!!.status)
        next = SessionBoard.apply(next, "work", StatusMessage.Removed("w9"), nowMs = 4)
        assertNull(next.session("work", "w9"))
    }

    @Test
    fun recordsWhatThePcCanDo() {
        val next = SessionBoard.apply(board(), "work", StatusMessage.Welcome("회사", "work", setOf("answer-v1")), nowMs = 1)
        assertEquals(setOf("answer-v1"), next.hosts.first { it.hostId == "work" }.capabilities)
    }

    @Test
    fun keepsKnownPcsAndDropsRemovedOnesWhenTheHostListChanges() {
        val next = SessionBoard.withHosts(board(), listOf(home), emptyMap())
        assertEquals(listOf("home"), next.hosts.map { it.hostId })
        assertEquals(listOf("h1"), next.hosts.single().sessions.map { it.id })
    }
}
