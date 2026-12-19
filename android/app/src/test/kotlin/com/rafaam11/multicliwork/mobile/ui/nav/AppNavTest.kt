package com.rafaam11.multicliwork.mobile.ui.nav

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AppNavTest {
    @Test
    fun startsOnMyTurnAndSwitchesTabs() {
        val nav = AppNav()
        assertEquals(Route.Tab(AppTab.TURN), nav.route.value)
        nav.open(Route.Tab(AppTab.SESSIONS))
        assertEquals(Route.Tab(AppTab.SESSIONS), nav.route.value)
        assertFalse(nav.back())
    }

    @Test
    fun closesOneLayerWithOneBack() {
        val nav = AppNav()
        nav.open(Route.Tab(AppTab.SESSIONS))
        nav.open(Route.Read("h1", "s1"))
        nav.open(Route.Terminal("h1", "s1"))
        // The terminal replaced the reading screen: one back lands on the tab it came from.
        assertTrue(nav.back())
        assertEquals(Route.Tab(AppTab.SESSIONS), nav.route.value)
        nav.open(Route.Pcs)
        assertTrue(nav.back())
        assertEquals(Route.Tab(AppTab.SESSIONS), nav.route.value)
        assertFalse(nav.back())
    }

    @Test
    fun remembersTheTabUnderAnOverlay() {
        val nav = AppNav()
        nav.open(Route.Read("h1", "s1"))
        assertEquals(AppTab.TURN, nav.tab)
        nav.open(Route.Tab(AppTab.SESSIONS))
        assertEquals(Route.Tab(AppTab.SESSIONS), nav.route.value)
    }
}
