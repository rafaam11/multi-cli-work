package com.rafaam11.multicliwork.mobile.ui.flow

import com.rafaam11.multicliwork.mobile.notify.HostLink
import com.rafaam11.multicliwork.mobile.remote.HostView
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class FlowScreenTest {
    private fun host(id: String, link: HostLink.State, caps: Set<String> = emptySet()) =
        HostView(id, id, link, caps, emptyList(), false, 0)

    @Test
    fun picksExplicitSelectionThenOpenFlowCapableThenOpenThenFirst() {
        assertNull(pickFlowHost(emptyList(), null))

        val hosts = listOf(
            host("old", HostLink.State.OPEN, emptySet()),
            host("capable", HostLink.State.OPEN, setOf(FLOW_CAPABILITY)),
            host("offline", HostLink.State.RETRYING, setOf(FLOW_CAPABILITY)),
        )
        assertEquals("capable", pickFlowHost(hosts, null)?.hostId)
        assertEquals("old", pickFlowHost(hosts, "old")?.hostId)
        assertEquals("capable", pickFlowHost(hosts, "removed")?.hostId)

        val onlyOffline = listOf(host("offline", HostLink.State.RETRYING))
        assertEquals("offline", pickFlowHost(onlyOffline, null)?.hostId)
    }
}
