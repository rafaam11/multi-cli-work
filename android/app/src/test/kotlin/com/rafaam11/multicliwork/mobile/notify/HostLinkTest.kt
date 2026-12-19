package com.rafaam11.multicliwork.mobile.notify

import com.rafaam11.multicliwork.mobile.data.Host
import com.rafaam11.multicliwork.mobile.remote.RemoteSocket
import com.rafaam11.multicliwork.mobile.remote.Scheduler
import com.rafaam11.multicliwork.mobile.remote.SocketEvents
import com.rafaam11.multicliwork.mobile.remote.SocketFactory
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Runs posted work at once and delayed work when the test moves the clock. */
class FakeScheduler : Scheduler {
    var now = 0L
    private val delayed = mutableListOf<Pair<Long, Runnable>>()
    override fun post(task: Runnable) = task.run()
    override fun postDelayed(task: Runnable, delayMs: Long) { delayed += (now + delayMs) to task }
    override fun cancel(task: Runnable) { delayed.removeAll { it.second === task } }
    fun advance(ms: Long) {
        val until = now + ms
        while (true) {
            val next = delayed.filter { it.first <= until }.minByOrNull { it.first } ?: break
            delayed.remove(next)
            now = next.first
            next.second.run()
        }
        now = until
    }
}

class FakeSocket(val url: String, val events: SocketEvents) : RemoteSocket {
    val sent = mutableListOf<String>()
    var closedWith: Int? = null
    override fun send(text: String): Boolean { sent += text; return closedWith == null }
    override fun close(code: Int) { closedWith = code }
}

class FakeFactory : SocketFactory {
    val sockets = mutableListOf<FakeSocket>()
    val last get() = sockets.last()
    override fun open(url: String, events: SocketEvents): RemoteSocket = FakeSocket(url, events).also(sockets::add)
}

class HostLinkTest {
    private val host = Host("h1", "회사", "100.1.2.3:47821", "d1", "secret")
    private val factory = FakeFactory()
    private val scheduler = FakeScheduler()
    private val revoked = mutableListOf<String>()
    private val messages = mutableListOf<StatusMessage>()
    private val listener = object : HostLink.Listener {
        override fun allowed(host: Host, sessionId: String, status: String, presence: String?) = false
        override fun onNotice(host: Host, notice: SessionNotice) = false
        override fun onResolved(host: Host, sessionId: String) = Unit
        override fun onChanged() = Unit
        override fun onRevoked(host: Host) { revoked += host.hostId }
        override fun onMessage(host: Host, message: StatusMessage) { messages += message }
    }
    private val link = HostLink(host, factory, scheduler, listener, StatusTracker())
    private val welcome = """{"type":"welcome","hostId":"h1","hostName":"회사","capabilities":["answer-v1"]}"""

    private fun openLink(): FakeSocket {
        link.start()
        factory.last.events.opened()
        factory.last.events.message(welcome)
        return factory.last
    }

    @Test
    fun saysHelloAndOpensOnWelcome() {
        link.start()
        assertEquals("ws://100.1.2.3:47821/ws", factory.last.url)
        factory.last.events.opened()
        val hello = Json.parseToJsonElement(factory.last.sent.single()).jsonObject
        assertEquals("hello", hello["type"]!!.jsonPrimitive.content)
        assertEquals("secret", hello["token"]!!.jsonPrimitive.content)
        assertEquals("1", hello["protocolVersion"]!!.jsonPrimitive.content)
        assertEquals("ui", hello["mode"]!!.jsonPrimitive.content)
        assertEquals(HostLink.State.CONNECTING, link.state)
        factory.last.events.message(welcome)
        assertEquals(HostLink.State.OPEN, link.state)
        assertTrue(messages.single() is StatusMessage.Welcome)
    }

    @Test
    fun retriesAfterTheBackoffAndStopsWhenRevoked() {
        openLink().events.closed(1006)
        assertEquals(HostLink.State.RETRYING, link.state)
        scheduler.advance(999)
        assertEquals(1, factory.sockets.size)
        scheduler.advance(1)
        assertEquals(2, factory.sockets.size)
        factory.last.events.closed(4401)
        assertEquals(HostLink.State.STOPPED, link.state)
        assertEquals(listOf("h1"), revoked)
    }

    @Test
    fun reconnectsAtOnceWhenTheAppComesBackWhileRetrying() {
        openLink().events.closed(null)
        scheduler.advance(1000)
        factory.last.events.closed(null)   // second try fails too: the next wait is 2 s
        link.foregrounded()
        assertEquals(3, factory.sockets.size)
        assertEquals(HostLink.State.CONNECTING, link.state)
    }

    @Test
    fun replacesAConnectionThatDiedWhileThePhoneSlept() {
        val socket = openLink()
        link.foregrounded()
        assertEquals("list", Json.parseToJsonElement(socket.sent.last()).jsonObject["type"]!!.jsonPrimitive.content)
        scheduler.advance(4999)
        assertEquals(1, factory.sockets.size)
        scheduler.advance(1)
        assertEquals(1000, socket.closedWith)
        assertEquals(2, factory.sockets.size)
        assertEquals(HostLink.State.CONNECTING, link.state)
    }

    @Test
    fun checksAnOpenConnectionWhenTheNetworkChanges() {
        // Wi-Fi to mobile data while the app is open: the old socket can look open and be dead.
        val socket = openLink()
        link.networkAvailable()
        assertEquals("list", Json.parseToJsonElement(socket.sent.last()).jsonObject["type"]!!.jsonPrimitive.content)
        scheduler.advance(5000)
        assertEquals(1000, socket.closedWith)
        assertEquals(2, factory.sockets.size)
    }

    @Test
    fun keepsALiveConnectionThatAnswers() {
        val socket = openLink()
        link.foregrounded()
        scheduler.advance(1000)
        socket.events.message("""{"type":"sessions","sessions":[]}""")
        scheduler.advance(10_000)
        assertEquals(1, factory.sockets.size)
        assertEquals(null, socket.closedWith)
        assertEquals(HostLink.State.OPEN, link.state)
    }

    @Test
    fun ignoresLateEventsFromAReplacedSocket() {
        val old = openLink()
        old.events.closed(null)
        scheduler.advance(1000)
        val current = factory.last
        old.events.message(welcome)
        old.events.closed(4401)
        assertEquals(HostLink.State.CONNECTING, link.state)
        assertTrue(revoked.isEmpty())
        current.events.opened()
        assertEquals(1, current.sent.size)
    }

    @Test
    fun sendsOnlyWhileOpen() {
        val message = buildJsonObject { put("type", "turn"); put("sessionId", "s1") }
        link.start()
        assertFalse(link.send(message))
        factory.last.events.opened()
        factory.last.events.message(welcome)
        assertTrue(link.send(message))
        assertEquals(message.toString(), factory.last.sent.last())
    }
}
