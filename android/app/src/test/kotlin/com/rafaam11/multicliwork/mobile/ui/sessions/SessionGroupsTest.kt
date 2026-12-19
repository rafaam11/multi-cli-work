package com.rafaam11.multicliwork.mobile.ui.sessions

import com.rafaam11.multicliwork.mobile.notify.HostLink
import com.rafaam11.multicliwork.mobile.notify.SessionSummary
import com.rafaam11.multicliwork.mobile.remote.Board
import com.rafaam11.multicliwork.mobile.remote.HostView
import org.junit.Assert.assertEquals
import org.junit.Test

class SessionGroupsTest {
    private fun host(id: String, vararg sessions: SessionSummary) =
        HostView(id, id, HostLink.State.OPEN, emptySet(), sessions.toList(), fromCache = false, receivedAtMs = 0)

    private val board = Board(listOf(
        host("work",
            SessionSummary("a", "a", "working", projectName = "mcw"),
            SessionSummary("b", "b", "idle", projectName = null),
            SessionSummary("c", "c", "working", projectName = "bolt"),
            SessionSummary("d", "d", "idle", projectName = "mcw", hidden = true),
            SessionSummary("e", "e", "idle", projectName = "Alpha"),
        ),
        host("home", SessionSummary("h", "h", "idle", projectName = "deck")),
    ))

    @Test
    fun groupsByPcInPairingOrderThenProjectByName() {
        val sections = sessionSections(board, null)
        assertEquals(listOf("work", "home"), sections.map { it.host.hostId })
        assertEquals(listOf("Alpha", "bolt", "mcw", "프로젝트 없음", "숨김"), sections[0].groups.map { it.title })
        assertEquals(listOf(listOf("e"), listOf("c"), listOf("a"), listOf("b"), listOf("d")), sections[0].groups.map { g -> g.sessions.map { it.id } })
    }

    @Test
    fun showsOnePcWhenFiltered() {
        assertEquals(listOf("home"), sessionSections(board, "home").map { it.host.hostId })
    }
}
