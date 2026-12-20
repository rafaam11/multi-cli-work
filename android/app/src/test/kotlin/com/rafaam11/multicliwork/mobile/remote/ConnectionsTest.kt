package com.rafaam11.multicliwork.mobile.remote

import com.rafaam11.multicliwork.mobile.data.Host
import com.rafaam11.multicliwork.mobile.data.KeyValueStore
import com.rafaam11.multicliwork.mobile.notify.FakeFactory
import com.rafaam11.multicliwork.mobile.notify.FakeScheduler
import com.rafaam11.multicliwork.mobile.notify.HostLink
import com.rafaam11.multicliwork.mobile.notify.SessionNotice
import com.rafaam11.multicliwork.mobile.notify.StatusTracker
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class ConnectionsTest {
    private class MemoryStore : KeyValueStore {
        val values = mutableMapOf<String, String>()
        override fun get(key: String) = values[key]
        override fun put(key: String, value: String?) { if (value == null) values.remove(key) else values[key] = value }
    }

    private class RecordingNotifier : Notifier {
        val notices = mutableListOf<SessionNotice>()
        override fun allowed(host: Host, sessionId: String, status: String, presence: String?) = true
        override fun notice(host: Host, notice: SessionNotice): Boolean { notices += notice; return true }
        override fun resolved(host: Host, sessionId: String) = Unit
        override fun revoked(host: Host) = Unit
        override fun changed() = Unit
    }

    private var hosts = listOf(Host("work", "회사", "100.1.1.1:1", "d", "t"), Host("home", "집", "100.1.1.2:1", "d", "t"))
    private val factory = FakeFactory()
    private val scheduler = FakeScheduler()
    private val store = MemoryStore()
    private val notifier = RecordingNotifier()
    private fun connections() = Connections({ hosts }, factory, scheduler, SessionCache(store) { 100 }, notifier, { StatusTracker() }, nowMs = { 100 })

    private fun welcome(index: Int, hostId: String, sessions: String = "[]") {
        val events = factory.sockets[index].events
        events.opened()
        events.message("""{"type":"welcome","hostId":"$hostId","hostName":"$hostId","capabilities":["answer-v1"]}""")
        events.message("""{"type":"sessions","sessions":$sessions}""")
    }

    @Test
    fun connectsOnlyWhileSomeoneHoldsTheConnections() {
        val connections = connections()
        assertTrue(factory.sockets.isEmpty())
        connections.acquire("ui")
        connections.acquire("service")
        assertEquals(2, factory.sockets.size)
        connections.release("ui")
        assertTrue(factory.sockets.all { it.closedWith == null })
        connections.release("service")
        // The last owner let go: the links close after a short wait.
        assertTrue(factory.sockets.all { it.closedWith == null })
        scheduler.advance(Connections.RELEASE_GRACE_MS)
        assertTrue(factory.sockets.all { it.closedWith == 1000 })
    }

    @Test
    fun keepsTheLinksWhenTheScreenComesRightBack() {
        // Folding the phone recreates the screen: it lets go and takes the connections again at once.
        val connections = connections()
        connections.acquire("ui")
        welcome(0, "work")
        connections.release("ui")
        connections.hostsChanged()   // the new screen reads the PC list before it takes the connections
        connections.acquire("ui")
        scheduler.advance(Connections.RELEASE_GRACE_MS * 2)
        assertEquals(2, factory.sockets.size)
        assertTrue(factory.sockets.all { it.closedWith == null })
        assertEquals(HostLink.State.OPEN, connections.board.value.host("work")!!.link)
    }

    @Test
    fun putsEveryPcsSessionsOnTheBoardAndSavesTheList() {
        val connections = connections()
        connections.acquire("ui")
        welcome(0, "work", """[{"id":"w1","label":"리팩터","status":"awaiting-approval","updatedAt":"2026-12-20T00:00:00Z"}]""")
        val board = connections.board.value
        assertEquals(HostLink.State.OPEN, board.host("work")!!.link)
        assertEquals(HostLink.State.CONNECTING, board.host("home")!!.link)
        assertEquals(listOf("w1"), board.waiting().map { it.session.id })
        assertEquals(setOf("answer-v1"), board.host("work")!!.capabilities)
        // The next start shows the saved list before any PC answers.
        val restarted = connections()
        assertTrue(restarted.board.value.host("work")!!.fromCache)
        assertEquals(listOf("w1"), restarted.board.value.host("work")!!.sessions.map { it.id })
    }

    @Test
    fun notifiesThroughTheNotifier() {
        val connections = connections()
        connections.acquire("service")
        welcome(0, "work", """[{"id":"w1","label":"리팩터","status":"working"}]""")
        factory.sockets[0].events.message("""{"type":"status","sessionId":"w1","status":"awaiting-input"}""")
        assertEquals(listOf("w1"), notifier.notices.map { it.sessionId })
    }

    @Test
    fun followsTheHostListAndSendsToOpenLinks() {
        val connections = connections()
        connections.acquire("ui")
        welcome(0, "work")
        assertTrue(connections.send("work", kotlinx.serialization.json.buildJsonObject { }))
        hosts = hosts.take(1)
        connections.hostsChanged()
        assertEquals(1000, factory.sockets[1].closedWith)
        assertEquals(listOf("work"), connections.board.value.hosts.map { it.hostId })
        assertEquals(false, connections.send("home", kotlinx.serialization.json.buildJsonObject { }))
    }

    @Test
    fun passesTheAppReturningToEveryLink() {
        val connections = connections()
        connections.acquire("ui")
        welcome(0, "work")
        connections.foregrounded()
        assertEquals("list", kotlinx.serialization.json.Json.parseToJsonElement(factory.sockets[0].sent.last())
            .let { (it as kotlinx.serialization.json.JsonObject)["type"].toString().trim('"') })
    }

    @Test
    fun markSeenSendsMarkSeenMessageWhenHostAdvertisesMarkSeenV1() {
        val connections = connections()
        connections.acquire("ui")
        val events = factory.sockets[0].events
        events.opened()
        events.message("""{"type":"welcome","hostId":"work","hostName":"회사","capabilities":["session-seen-v1","mark-seen-v1"]}""")
        assertTrue(connections.markSeen("work", "s1", 3L))
        val sent = kotlinx.serialization.json.Json.parseToJsonElement(factory.sockets[0].sent.last()) as kotlinx.serialization.json.JsonObject
        assertEquals("mark-seen", sent["type"].toString().trim('"'))
        assertEquals("s1", sent["sessionId"].toString().trim('"'))
        assertEquals("3", sent["generation"].toString())

        // Without mark-seen-v1, markSeen does not send a wire message.
        welcome(1, "home")
        val beforeHome = factory.sockets[1].sent.size
        assertEquals(false, connections.markSeen("home", "s2", 1L))
        assertEquals(beforeHome, factory.sockets[1].sent.size)
    }
}
