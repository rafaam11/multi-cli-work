package com.rafaam11.multicliwork.mobile

import com.rafaam11.multicliwork.mobile.ui.nav.Route
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class OpenTargetTest {
    @Test
    fun aNotificationOpensTheSessionsReadingScreen() {
        assertEquals(Route.Read("h1", "s1"), OpenTarget.route("h1", "s1"))
    }

    @Test
    fun anythingElseOpensNothing() {
        assertNull(OpenTarget.route(null, "s1"))
        assertNull(OpenTarget.route("h1", null))
        assertNull(OpenTarget.route("", "s1"))
    }
}
