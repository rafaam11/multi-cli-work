package com.rafaam11.multicliwork.mobile.notify

import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import com.rafaam11.multicliwork.mobile.ShellGraph

/**
 * 폰이 잠겨 있어도 PC 세션의 입력·승인 대기를 알리는 포그라운드 서비스. PC 연결은 앱 전역의
 * [com.rafaam11.multicliwork.mobile.remote.Connections]가 갖고, 이 서비스는 떠 있는 동안 그것을 붙잡아
 * 둔다("service"). 알림이 꺼졌거나 등록된 PC가 없으면 스스로 멈춘다.
 *
 * 서비스 타입은 specialUse다. dataSync는 Android 15부터 하루 6시간으로 제한되어 상시 연결에 쓸 수 없고,
 * 이 앱은 Play 스토어가 아니라 PC 설치본이 나눠 주는 APK라 심사 대상도 아니다.
 */
class StatusService : Service() {
    private val connections get() = ShellGraph.connections(this)

    override fun onCreate() {
        super.onCreate()
        Notifications.ensureChannels(this)
        running = true
        connections.acquire("service")
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        // startForegroundService 뒤에는 곧바로 startForeground를 불러야 한다 — 멈출 때도 먼저 부른다.
        ServiceCompat.startForeground(
            this,
            Notifications.ONGOING_ID,
            Notifications.ongoing(this, connections.summary()),
            // specialUse는 Android 14에 생긴 타입이다. 그 전에는 매니페스트에 적힌 타입을 그대로 쓴다.
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE
            } else {
                ServiceInfo.FOREGROUND_SERVICE_TYPE_MANIFEST
            },
        )
        sync()
        return START_STICKY
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onDestroy() {
        running = false
        connections.release("service")
        super.onDestroy()
    }

    /** 저장된 PC 목록과 설정에 맞춘다. 페어링·삭제·설정 변경 뒤 [refresh]가 다시 부른다. */
    private fun sync() {
        if (!ShellGraph.notifyPrefs(this).load().enabled || ShellGraph.hosts(this).list().isEmpty()) {
            stopSelf()
            return
        }
        connections.hostsChanged()
        Notifications.updateOngoing(this, connections.summary())
    }

    companion object {
        /** 서비스가 떠 있는 동안 true. 상주 알림 문구를 이때만 고친다. */
        @Volatile var running = false
            private set

        /** 알림이 켜져 있고 등록된 PC가 있으면 서비스를 띄우거나 다시 맞추고, 아니면 멈춘다. */
        fun refresh(context: Context) {
            val intent = Intent(context, StatusService::class.java)
            val wanted = ShellGraph.notifyPrefs(context).load().enabled && ShellGraph.hosts(context).list().isNotEmpty()
            if (!wanted) {
                context.stopService(intent)
                return
            }
            try {
                ContextCompat.startForegroundService(context, intent)
            } catch (_: IllegalStateException) {
                // 백그라운드에서 시작이 막혔다(ForegroundServiceStartNotAllowedException). 앱을 열면 다시 시도한다.
            }
        }
    }
}
