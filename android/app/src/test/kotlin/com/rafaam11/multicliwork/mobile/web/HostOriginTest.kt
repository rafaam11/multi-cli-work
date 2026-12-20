package com.rafaam11.multicliwork.mobile.web

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class HostOriginTest {
    @Test
    fun keepsTheWebViewOnTheHost() {
        val address = "100.64.0.1:47821"
        assertEquals("http://100.64.0.1:47821/mobile/", HostOrigin.startUrl(address))
        assertTrue(HostOrigin.isInside(address, "http://100.64.0.1:47821/mobile/"))
        assertTrue(HostOrigin.isInside(address, "http://100.64.0.1:47821/install"))
        assertFalse(HostOrigin.isInside(address, "http://100.64.0.1:47822/mobile/"))
        assertFalse(HostOrigin.isInside(address, "http://100.64.0.1:47821.evil.example/"))
        assertFalse(HostOrigin.isInside(address, "https://github.com/"))
        assertFalse(HostOrigin.isInside(address, "javascript:alert(1)"))
    }

    @Test
    fun linksToOneSessionSoATappedNotificationOpensIt() {
        assertEquals(
            "http://100.64.0.1:47821/mobile/#session=s%201&n=7",
            HostOrigin.sessionUrl("100.64.0.1:47821", "s 1", 7),
        )
    }

    @Test
    fun embedsOneSessionsTerminal() {
        assertEquals("http://100.1.2.3:47821/mobile/?ui=embed#session=s1", HostOrigin.embedUrl("100.1.2.3:47821", "s1"))
        assertEquals("http://100.1.2.3:47821/mobile/?ui=embed#session=a%20b%2Fc", HostOrigin.embedUrl("100.1.2.3:47821", "a b/c"))
    }

    @Test
    fun buildsEmbeddedFlowTabUrl() {
        assertEquals("http://100.1.2.3:47821/mobile/?ui=flow", HostOrigin.flowUrl("100.1.2.3:47821"))
    }
}
