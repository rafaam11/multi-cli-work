package com.rafaam11.multicliwork.mobile.notify

import com.rafaam11.multicliwork.mobile.data.Host
import com.rafaam11.multicliwork.mobile.remote.RemoteSocket
import com.rafaam11.multicliwork.mobile.remote.Scheduler
import com.rafaam11.multicliwork.mobile.remote.SocketEvents
import com.rafaam11.multicliwork.mobile.remote.SocketFactory
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** 호스트가 쓰는 WS close 코드(src/shared/remote-types.ts의 REMOTE_CLOSE). */
private const val CLOSE_PROTOCOL = 4400
private const val CLOSE_UNAUTHORIZED = 4401
private const val CLOSE_REVOKED = 4403

/** 상태 연결이 보내는 hello 버전. 앱이 올라가도 올리지 않는다 — 구버전 호스트에도 붙어야 한다. */
private const val STATUS_PROTOCOL_VERSION = 1

/** 앱으로 돌아왔을 때 열린 연결이 살아 있는지 이만큼 답을 기다린다. */
const val WAKE_CHECK_MS = 5_000L

/**
 * PC(호스트) 하나와 유지하는 연결. hello만 하고 어떤 세션에도 붙지 않는다 — 호스트는 세션 목록과 상태 변화를
 * 인증된 모든 연결에 보내고 터미널 출력은 붙은 세션에만 보내므로, 출력 없이 상태만 받는다. 알림 판단은
 * [tracker]가, 화면은 [Listener.onMessage]로 받은 메시지를 쓴다. 상태와 콜백은 모두 [scheduler]에서 다룬다.
 */
class HostLink(
    val host: Host,
    private val factory: SocketFactory,
    private val scheduler: Scheduler,
    private val listener: Listener,
    private val tracker: StatusTracker,
) {
    interface Listener {
        fun allowed(host: Host, sessionId: String, status: String, presence: String?): Boolean
        fun onNotice(host: Host, notice: SessionNotice): Boolean
        /** 그 세션이 더 기다리지 않는다(풀렸거나 지워졌다) — 떠 있는 알림을 내린다. */
        fun onResolved(host: Host, sessionId: String)
        fun onChanged()
        /** 호스트가 이 기기의 토큰을 거절했다(연결 해제). 더 붙지 않는다. */
        fun onRevoked(host: Host)
        /** 해석한 호스트 메시지 전부. 화면이 세션 상태와 요청의 답을 여기서 받는다. */
        fun onMessage(host: Host, message: StatusMessage) = Unit
    }

    enum class State { CONNECTING, OPEN, RETRYING, STOPPED }

    var state = State.CONNECTING
        private set
    val awaiting: Int get() = if (state == State.OPEN) tracker.awaiting else 0

    var seenSync = false
        private set

    fun viewed(sessionId: String, generation: Long?) {
        if (tracker.viewed(sessionId, generation)) listener.onResolved(host, sessionId)
    }
    fun viewedLegacy(sessionId: String, status: String) {
        if (!seenSync && tracker.viewedLegacy(sessionId, status)) listener.onResolved(host, sessionId)
    }
    private val backoff = Backoff()
    private var socket: RemoteSocket? = null
    private var stopped = false
    /** 소켓마다 올린다 — 이미 버린 소켓의 늦은 콜백을 무시하려고. */
    private var generation = 0
    private val retry = Runnable { connect() }
    /** 받은 메시지 수. 깨우기 확인이 그사이 답이 왔는지 본다. */
    private var received = 0L
    private var wakeMark: Long? = null
    private val wakeCheck = Runnable {
        val mark = wakeMark
        wakeMark = null
        if (state == State.OPEN && mark != null && received == mark) reconnectNow()
    }

    fun start() = connect()

    fun stop() {
        stopped = true
        generation++
        scheduler.cancel(retry)
        scheduler.cancel(wakeCheck)
        socket?.close(1000)
        socket = null
        state = State.STOPPED
    }

    /** 네트워크(Tailscale 포함)가 다시 잡혔다. 기다리던 재연결을 당겨 바로 붙는다. */
    /** 통신망이 (다시) 생겼다. 기다리던 재연결은 당기고, 열린 연결은 옛 망에서 죽었을 수 있어 확인한다. */
    fun networkAvailable() {
        when (state) {
            State.RETRYING -> {
                scheduler.cancel(retry)
                backoff.reset()
                connect()
            }
            State.OPEN -> checkAlive()
            State.CONNECTING, State.STOPPED -> Unit
        }
    }

    /**
     * 앱이 앞으로 왔다. 기다리던 재연결은 당기고, 열린 연결은 목록을 다시 청해 [WAKE_CHECK_MS] 안에 답이
     * 없으면 잠든 사이 죽은 것으로 보고 새로 붙는다.
     */
    fun foregrounded() {
        when (state) {
            State.RETRYING -> networkAvailable()
            State.OPEN -> checkAlive()
            State.CONNECTING, State.STOPPED -> Unit
        }
    }

    /** 목록을 다시 청해 [WAKE_CHECK_MS] 안에 답이 없으면 죽은 연결로 보고 새로 붙는다. */
    private fun checkAlive() {
        if (wakeMark != null) return
        wakeMark = received
        send(buildJsonObject { put("type", "list") })
        scheduler.postDelayed(wakeCheck, WAKE_CHECK_MS)
    }

    /** 열린 연결로만 보낸다. 보내지 못하면 false. */
    fun send(message: JsonObject): Boolean {
        if (state != State.OPEN) return false
        return socket?.send(message.toString()) ?: false
    }

    private fun connect() {
        if (stopped) return
        val current = ++generation
        setState(State.CONNECTING)
        socket = factory.open("ws://${host.address}/ws", object : SocketEvents {
            override fun opened() {
                scheduler.post { sayHello(current) }
            }

            override fun message(text: String) {
                scheduler.post { if (current == generation) receive(text) }
            }

            override fun closed(code: Int?) {
                scheduler.post { if (current == generation) this@HostLink.closed(code) }
            }
        })
    }

    private fun sayHello(current: Int) {
        if (current != generation) return
        socket?.send(
            buildJsonObject {
                put("type", "hello")
                put("token", host.token)
                put("protocolVersion", STATUS_PROTOCOL_VERSION)
                put("mode", "ui")
            }.toString(),
        )
    }

    private fun reconnectNow() {
        generation++
        socket?.close(1000)
        socket = null
        tracker.disconnected()
        backoff.reset()
        connect()
    }

    private fun receive(text: String) {
        received++
        val message = StatusMessages.parse(text) ?: return
        if (message is StatusMessage.Welcome) {
            seenSync = message.seenSync
            backoff.reset()
            state = State.OPEN
        }
        val notice = tracker.receive(message) { status, presence -> listener.allowed(host, (message as? StatusMessage.Status)?.sessionId ?: "", status, presence) }
        tracker.resolved.forEach { listener.onResolved(host, it) }
        if (notice != null && listener.onNotice(host, notice)) tracker.posted(notice)
        listener.onMessage(host, message)
        listener.onChanged()
    }

    private fun closed(code: Int?) {
        // 같은 소켓의 onClosing·onClosed가 둘 다 와도 한 번만 처리한다.
        generation++
        socket = null
        scheduler.cancel(wakeCheck)
        wakeMark = null
        tracker.disconnected()
        when (code) {
            CLOSE_UNAUTHORIZED, CLOSE_REVOKED -> {
                stopped = true
                setState(State.STOPPED)
                listener.onRevoked(host)
            }
            // 이 셸이 모르는 프로토콜의 호스트다. 셸을 업데이트할 때까지 두드리지 않는다.
            CLOSE_PROTOCOL -> {
                stopped = true
                setState(State.STOPPED)
            }
            else -> {
                setState(State.RETRYING)
                scheduler.postDelayed(retry, backoff.next())
            }
        }
    }

    private fun setState(next: State) {
        state = next
        listener.onChanged()
    }
}
