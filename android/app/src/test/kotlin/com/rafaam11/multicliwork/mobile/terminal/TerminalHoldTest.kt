package com.rafaam11.multicliwork.mobile.terminal

import com.rafaam11.multicliwork.mobile.notify.FakeScheduler
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class TerminalHoldTest {
    private val calls = mutableListOf<String>()
    private val pages = object : TerminalPages {
        override fun load(hostId: String, sessionId: String) { calls += "load $hostId $sessionId" }
        override fun point(hostId: String, sessionId: String?) { calls += "point $hostId ${sessionId ?: "-"}" }
    }
    private val scheduler = FakeScheduler()
    private val hold = TerminalHold(scheduler, pages)

    /** The terminal of [sessionId] on screen with the app in front. */
    private fun open(sessionId: String = "s1") {
        hold.show("h1", sessionId)
        hold.setOnScreen("h1", true)
        hold.appForegroundChanged(true)
    }

    @Test
    fun loadsThePageOnceAndMovesTheHashBetweenSessions() {
        open("s1")
        hold.setOnScreen("h1", false)
        open("s2")
        assertEquals(listOf("load h1 s1", "point h1 s2"), calls)
        assertTrue(hold.isVisible("h1"))
    }

    @Test
    fun letsGoOfTheSessionAWhileAfterLeavingTheTerminal() {
        open()
        hold.setOnScreen("h1", false)
        assertFalse(hold.isVisible("h1"))
        scheduler.advance(TerminalHold.RELEASE_DELAY_MS - 1)
        assertEquals(listOf("load h1 s1"), calls)
        scheduler.advance(1)
        // The page detaches: the PC gets its pane size back and stops streaming to it.
        assertEquals(listOf("load h1 s1", "point h1 -"), calls)
        open()
        assertEquals("point h1 s1", calls.last())
    }

    @Test
    fun keepsTheSessionThroughAFold() {
        open()
        // Folding recreates the screen: off screen and the app paused for a moment, then back.
        hold.setOnScreen("h1", false)
        hold.appForegroundChanged(false)
        hold.appForegroundChanged(true)
        hold.show("h1", "s1")
        hold.setOnScreen("h1", true)
        scheduler.advance(TerminalHold.RELEASE_DELAY_MS * 3)
        assertEquals(listOf("load h1 s1"), calls)
    }

    @Test
    fun letsGoInTheBackgroundAndTakesTheSessionBackOnReturn() {
        open()
        hold.appForegroundChanged(false)
        scheduler.advance(TerminalHold.RELEASE_DELAY_MS)
        assertEquals("point h1 -", calls.last())
        hold.appForegroundChanged(true)
        assertEquals("point h1 s1", calls.last())
    }

    @Test
    fun loadsAgainAPageThatFailedToLoad() {
        open()
        hold.failed("h1")
        hold.setOnScreen("h1", false)
        open()
        assertEquals(listOf("load h1 s1", "load h1 s1"), calls)
    }

    @Test
    fun loadsAgainAFailedPageWhenTheAppComesBack() {
        open()
        hold.failed("h1")
        hold.appForegroundChanged(false)
        hold.appForegroundChanged(true)
        assertEquals(listOf("load h1 s1", "load h1 s1"), calls)
    }

    @Test
    fun startsOverForAForgottenPc() {
        open()
        hold.forget("h1")
        scheduler.advance(TerminalHold.RELEASE_DELAY_MS)
        open()
        assertEquals(listOf("load h1 s1", "load h1 s1"), calls)
    }
}
