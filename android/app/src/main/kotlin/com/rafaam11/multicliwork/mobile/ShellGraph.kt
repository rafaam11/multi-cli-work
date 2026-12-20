package com.rafaam11.multicliwork.mobile

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.os.Handler
import android.os.Looper
import com.rafaam11.multicliwork.mobile.data.HostRepository
import com.rafaam11.multicliwork.mobile.data.KeystoreTokenSealer
import com.rafaam11.multicliwork.mobile.data.NotifyPrefs
import com.rafaam11.multicliwork.mobile.data.PrefsStore
import com.rafaam11.multicliwork.mobile.net.HostApi
import com.rafaam11.multicliwork.mobile.notify.AppNotifier
import com.rafaam11.multicliwork.mobile.notify.AttentionLedger
import com.rafaam11.multicliwork.mobile.notify.ForegroundTracker
import com.rafaam11.multicliwork.mobile.notify.StatusTracker
import com.rafaam11.multicliwork.mobile.remote.Connections
import com.rafaam11.multicliwork.mobile.remote.HandlerScheduler
import com.rafaam11.multicliwork.mobile.remote.OkHttpSocketFactory
import com.rafaam11.multicliwork.mobile.remote.SessionCache
import com.rafaam11.multicliwork.mobile.terminal.TerminalViews
import com.rafaam11.multicliwork.mobile.ui.flow.FlowViews

/** 앱 전역에서 하나씩만 쓰는 것들. */
object ShellGraph {
    val api = HostApi()
    private val sealer = KeystoreTokenSealer()
    fun hosts(context: Context) = HostRepository(PrefsStore(context), sealer)
    fun notifyPrefs(context: Context) = NotifyPrefs(PrefsStore(context, "mcw-notify"), defaultEnabled = !BuildConfig.DEBUG)
    fun attention(context: Context, hostId: String) = AttentionLedger(PrefsStore(context, "mcw-attention", durable = true), hostId)

    @Volatile private var connections: Connections? = null
    @Volatile private var terminals: TerminalViews? = null
    @Volatile private var flows: FlowViews? = null

    /** PC마다 하나씩 살려 두는 터미널 WebView. 폴드를 접고 펴도 다시 로드하지 않는다. 메인 스레드에서 쓴다. */
    fun terminals(context: Context): TerminalViews = terminals ?: synchronized(this) {
        terminals ?: TerminalViews(context.applicationContext).also { terminals = it }
    }

    /** 흐름 탭에서 쓰는 WebView. 폴드를 접고 펴도 다시 로드하지 않는다. 메인 스레드에서 쓴다. */
    fun flows(context: Context): FlowViews = flows ?: synchronized(this) {
        flows ?: FlowViews(context.applicationContext).also { flows = it }
    }

    /**
     * 화면과 알림 서비스가 함께 쓰는 PC 연결. 프로세스에 하나만 만들고 메인 스레드에서 쓴다. 네트워크가
     * 다시 잡히면 기다리던 재연결을 당기고, 웹 화면이 보고 있는 세션을 알림 판단에 넘긴다.
     */
    fun connections(context: Context): Connections = connections ?: synchronized(this) {
        connections ?: build(context.applicationContext).also { connections = it }
    }

    private fun build(app: Context): Connections {
        val handler = Handler(Looper.getMainLooper())
        lateinit var built: Connections
        built = Connections(
            hosts = { hosts(app).list() },
            factory = OkHttpSocketFactory(),
            scheduler = HandlerScheduler(handler),
            cache = SessionCache(PrefsStore(app, "mcw-cache")) { System.currentTimeMillis() },
            notifier = AppNotifier(app) { built.summary() },
            trackerFor = { hostId -> StatusTracker(attention(app, hostId)) },
        )
        app.getSystemService(ConnectivityManager::class.java).registerDefaultNetworkCallback(object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) {
                handler.post { built.networkAvailable() }
            }
        })
        ForegroundTracker.onViewed = { hostId, sessionId, generation ->
            if (!built.viewed(hostId, sessionId, generation)) attention(app, hostId).localSeen(sessionId, generation)
        }
        ForegroundTracker.onLegacyViewed = { hostId, sessionId, status ->
            if (!built.viewedLegacy(hostId, sessionId, status)) attention(app, hostId).legacySeen(sessionId, status)
        }
        return built
    }
}
