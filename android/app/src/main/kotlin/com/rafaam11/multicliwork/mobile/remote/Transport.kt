package com.rafaam11.multicliwork.mobile.remote

import android.os.Handler
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import java.util.concurrent.TimeUnit

/** Where a host link runs its work. The app uses the main looper; tests move a fake clock. */
interface Scheduler {
    fun post(task: Runnable)
    fun postDelayed(task: Runnable, delayMs: Long)
    fun cancel(task: Runnable)
}

/** What a socket reports. A null code means it failed without a close frame. */
interface SocketEvents {
    fun opened()
    fun message(text: String)
    fun closed(code: Int?)
}

interface RemoteSocket {
    fun send(text: String): Boolean
    fun close(code: Int)
}

fun interface SocketFactory {
    fun open(url: String, events: SocketEvents): RemoteSocket
}

class HandlerScheduler(private val handler: Handler) : Scheduler {
    override fun post(task: Runnable) {
        handler.post(task)
    }

    override fun postDelayed(task: Runnable, delayMs: Long) {
        handler.postDelayed(task, delayMs)
    }

    override fun cancel(task: Runnable) = handler.removeCallbacks(task)
}

/**
 * OkHttp WebSocket. The host pings every 30 s; this side pings every 45 s to notice a connection that died
 * quietly (after Doze). Reads never time out: a quiet PC is not a dead one.
 */
class OkHttpSocketFactory(
    private val client: OkHttpClient = OkHttpClient.Builder().pingInterval(45, TimeUnit.SECONDS).readTimeout(0, TimeUnit.MILLISECONDS).build(),
) : SocketFactory {
    override fun open(url: String, events: SocketEvents): RemoteSocket {
        val socket = client.newWebSocket(Request.Builder().url(url).build(), object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) = events.opened()
            override fun onMessage(webSocket: WebSocket, text: String) = events.message(text)
            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                webSocket.close(1000, null)
                events.closed(code)
            }
            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) = events.closed(code)
            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) = events.closed(null)
        })
        return object : RemoteSocket {
            override fun send(text: String) = socket.send(text)
            override fun close(code: Int) {
                socket.close(code, null)
            }
        }
    }

    fun shutdown() = client.dispatcher.executorService.shutdown()
}
