package com.rafaam11.multicliwork.mobile

import android.Manifest
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.PowerManager
import android.provider.Settings
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.viewModels
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.repeatOnLifecycle
import com.google.mlkit.vision.codescanner.GmsBarcodeScanning
import com.rafaam11.multicliwork.mobile.assistants.NEW_ROOM
import com.rafaam11.multicliwork.mobile.data.Host
import com.rafaam11.multicliwork.mobile.data.NotifySettings
import com.rafaam11.multicliwork.mobile.notify.Notifications
import com.rafaam11.multicliwork.mobile.notify.StatusService
import com.rafaam11.multicliwork.mobile.ui.AppScaffold
import com.rafaam11.multicliwork.mobile.ui.MoreMenu
import com.rafaam11.multicliwork.mobile.ui.assistants.AssistantsScreen
import com.rafaam11.multicliwork.mobile.ui.assistants.ComposeScreen
import com.rafaam11.multicliwork.mobile.ui.assistants.MailDetailScreen
import com.rafaam11.multicliwork.mobile.ui.assistants.RoomScreen
import com.rafaam11.multicliwork.mobile.ui.flow.FlowScreen
import com.rafaam11.multicliwork.mobile.ui.read.ReadScreen
import com.rafaam11.multicliwork.mobile.ui.terminal.TerminalScreen
import com.rafaam11.multicliwork.mobile.ui.linkText
import com.rafaam11.multicliwork.mobile.ui.pcs.PcsScreen
import com.rafaam11.multicliwork.mobile.ui.sessions.NewSessionSheet
import com.rafaam11.multicliwork.mobile.ui.sessions.SessionsScreen
import com.rafaam11.multicliwork.mobile.ui.turn.TurnScreen
import com.rafaam11.multicliwork.mobile.ui.nav.AppTab
import com.rafaam11.multicliwork.mobile.ui.nav.Route
import com.rafaam11.multicliwork.mobile.ui.theme.McwTheme
import com.rafaam11.multicliwork.mobile.ui.NotifyState
import com.rafaam11.multicliwork.mobile.ui.PairDialog
import com.rafaam11.multicliwork.mobile.ui.pcs.UpdateBanner
import com.rafaam11.multicliwork.mobile.update.ApkInstaller
import com.rafaam11.multicliwork.mobile.update.ApkVerifier
import com.rafaam11.multicliwork.mobile.update.Candidate
import com.rafaam11.multicliwork.mobile.update.UpdateCheck
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File

class MainActivity : ComponentActivity() {
    private var hosts by mutableStateOf(emptyList<Host>())
    private val pairing: PairViewModel by viewModels()
    private val app: AppViewModel by viewModels()
    private val connections get() = ShellGraph.connections(this)
    private val terminals get() = ShellGraph.terminals(this)
    private val flows get() = ShellGraph.flows(this)
    internal var update by mutableStateOf<UpdateBanner?>(null)
    private var candidate: Candidate? = null
    private var updating = false
    private var notify by mutableStateOf(NotifyState(NotifySettings(), blocked = false, batteryRestricted = false))
    private var uiStarted by mutableStateOf(false)
    /** 알림 권한은 앱을 띄울 때 한 번만 묻는다. 거절하면 카드의 "알림 허용"으로 다시 묻는다. */
    private var askedForNotifications = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        connections.assistants.onSent = { draftKey, _ ->
            if (draftKey == NEW_ROOM && app.nav.route.value is Route.AssistantCompose) {
                app.nav.back()
            }
        }
        // 터미널 페이지가 화면을 돌려주면(세션이 사라짐) 탭으로, PC가 이 폰을 해제하면 그 PC를 지운다.
        // 화면에 없는 PC의 페이지가 알려 오면 무시한다 — 열려 있는 다른 화면을 닫지 않게.
        val showing = { hostId: String -> (app.nav.route.value as? Route.Terminal)?.hostId == hostId }
        terminals.onLeave = { host -> if (showing(host.hostId)) app.nav.back() }
        terminals.onUnpaired = { host ->
            ShellGraph.hosts(this).remove(host.hostId)
            reload()
            StatusService.refresh(this)
            Toast.makeText(this, "${host.name}에서 이 기기를 해제했습니다. 다시 페어링하세요.", Toast.LENGTH_LONG).show()
            if (showing(host.hostId)) app.nav.back()
        }
        flows.onOpenSession = { host, sessionId ->
            if (app.nav.tab == AppTab.FLOW) app.nav.open(Route.Read(host.hostId, sessionId))
        }
        flows.onUnpaired = { host ->
            ShellGraph.hosts(this).remove(host.hostId)
            reload()
            StatusService.refresh(this)
            Toast.makeText(this, "${host.name}에서 이 기기를 해제했습니다. 다시 페어링하세요.", Toast.LENGTH_LONG).show()
        }
        if (savedInstanceState == null) {
            openTarget(intent)
            handlePairIntent(intent)
        } else if (pairing.pending == null) {
            // 프로세스가 죽었다 살아난 경우 — 저장해 둔 페어링 요청을 다시 확인 창으로 띄운다.
            savedInstanceState.getString(STATE_PENDING_PAIR)?.let(pairing::accept)
        }
        // 페어링은 ViewModel에서 끝난다 — 화면이 보일 때 완료된 호스트를 한 번만 연다.
        lifecycleScope.launch {
            repeatOnLifecycle(Lifecycle.State.RESUMED) {
                snapshotFlow { pairing.completedHostId }.collect { hostId ->
                    if (hostId != null) {
                        pairing.consumeCompleted()
                        reload()
                        StatusService.refresh(this@MainActivity)
                        app.nav.open(Route.Tab(AppTab.TURN))
                    }
                }
            }
        }
        setContent {
            McwTheme {
                val board by connections.board.collectAsState()
                val route by app.nav.route.collectAsState()
                val filter by app.hostFilter.collectAsState()
                val flowHostId by app.flowHostId.collectAsState()
                val answers by app.answers.collectAsState()
                val choiceDrafts by app.choiceDrafts.collectAsState()
                val newSession by app.newSessionOpen.collectAsState()
                val assistantFeed by connections.assistants.feed.collectAsState()
                val assistantCompose by connections.assistants.compose.collectAsState()
                val wantsAssistants = uiStarted && (
                    app.nav.tab == AppTab.ASSISTANTS ||
                        route is Route.AssistantRoom ||
                        route is Route.AssistantMail ||
                        route is Route.AssistantCompose
                    )
                DisposableEffect(wantsAssistants) {
                    if (wantsAssistants) connections.assistants.acquire("ui")
                    onDispose { if (wantsAssistants) connections.assistants.release("ui") }
                }
                val nowMs by produceState(System.currentTimeMillis()) {
                    while (true) {
                        delay(30_000)
                        value = System.currentTimeMillis()
                    }
                }
                val menu = @Composable {
                    MoreMenu(board.hosts, onPcs = { app.nav.open(Route.Pcs) }, onOldScreen = { startActivity(SessionActivity.intent(this, it)) })
                }
                val selected = (route as? Route.Read)?.let { it.hostId to it.sessionId }
                // 대화는 화면에 보이는 동안만 받는다. 알림 서비스가 연결을 쥐고 있어도 앱을 나가면 끊는다.
                val conversation by connections.conversations.view.collectAsState()
                DisposableEffect(selected, uiStarted) {
                    if (uiStarted) selected?.let { (hostId, sessionId) -> connections.conversations.open(hostId, sessionId) }
                    onDispose { selected?.let { (hostId, sessionId) -> connections.conversations.close(hostId, sessionId) } }
                }
                AppScaffold(
                    nav = app.nav,
                    waitingCount = board.waiting().size,
                    tab = { tab, wide ->
                        when (tab) {
                            AppTab.TURN -> TurnScreen(
                                board = board,
                                hostFilter = filter,
                                onFilter = { app.hostFilter.value = it },
                                answers = answers,
                                nowMs = nowMs,
                                selected = selected,
                                onOpen = { app.nav.open(Route.Read(it.host.hostId, it.session.id)) },
                                menu = menu,
                            )
                            AppTab.SESSIONS -> SessionsScreen(
                                board = board,
                                hostFilter = filter,
                                onFilter = { app.hostFilter.value = it },
                                nowMs = nowMs,
                                wide = wide,
                                selected = selected,
                                onOpen = { hostId, sessionId -> app.nav.open(Route.Read(hostId, sessionId)) },
                                onNew = { app.newSessionOpen.value = true },
                                menu = menu,
                            )
                            AppTab.ASSISTANTS -> AssistantsScreen(
                                feed = assistantFeed,
                                compose = assistantCompose,
                                nowMs = nowMs,
                                selectedRoomId = (route as? Route.AssistantRoom)?.roomId,
                                selectedMailFile = (route as? Route.AssistantMail)?.file,
                                onCompose = { app.nav.open(Route.AssistantCompose) },
                                onOpenRoom = { app.nav.open(Route.AssistantRoom(it)) },
                                onOpenMail = { app.nav.open(Route.AssistantMail(it, fromRoomId = null)) },
                                onToggleGroup = connections.assistants::toggleGroup,
                                onCopy = ::copyToClipboard,
                                menu = menu,
                            )
                            AppTab.FLOW -> FlowScreen(
                                board = board,
                                hosts = hosts,
                                selectedHostId = flowHostId,
                                onSelectHost = { app.flowHostId.value = it },
                                views = flows,
                                menu = menu,
                            )
                        }
                    },
                    layer = { layer, wide ->
                        when (layer) {
                            is Route.Pcs -> PcsScreen(
                                onBack = { app.nav.back() },
                                linkTexts = board.hosts.associate { it.hostId to linkText(it) },
                                versionName = BuildConfig.VERSION_NAME,
                                hosts = hosts,
                                update = update,
                                onOpen = { startActivity(SessionActivity.intent(this, it.hostId)) },
                                onRemove = { ShellGraph.hosts(this).remove(it.hostId); reload(); StatusService.refresh(this) },
                                onScan = ::scan,
                                onPaste = ::acceptPairText,
                                onUpdate = ::runUpdate,
                                notify = notify,
                                onNotifyChange = ::changeNotify,
                                onFixNotifyPermission = ::fixNotifyPermission,
                                onBatterySettings = { startActivity(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)) },
                            )
                            is Route.Read -> ReadScreen(
                                board = board,
                                hostId = layer.hostId,
                                sessionId = layer.sessionId,
                                requests = connections.requests,
                                conversation = conversation?.takeIf { it.hostId == layer.hostId && it.sessionId == layer.sessionId },
                                nowMs = nowMs,
                                answers = answers,
                                choiceDrafts = choiceDrafts,
                                onChoiceDraft = app::updateChoiceDraft,
                                onMarkSeen = { hostId, sessionId, generation -> connections.markSeen(hostId, sessionId, generation) },
                                wide = wide && app.nav.tab != AppTab.FLOW,
                                onBack = { app.nav.back() },
                                onTerminal = { app.nav.open(Route.Terminal(layer.hostId, layer.sessionId)) },
                                onSend = { item, body -> app.answer(connections, item, body) },
                            )
                            is Route.Terminal -> TerminalScreen(hosts.firstOrNull { it.hostId == layer.hostId }, layer.sessionId, terminals)
                            is Route.AssistantRoom -> RoomScreen(
                                roomId = layer.roomId,
                                feed = assistantFeed,
                                compose = assistantCompose,
                                nowMs = nowMs,
                                wide = wide,
                                onBack = { app.nav.back() },
                                onStartRoomDraft = connections.assistants::startRoomDraft,
                                onEdit = { transform -> connections.assistants.editDraft(layer.roomId, transform) },
                                onSend = { connections.assistants.sendDraft(layer.roomId) },
                                onOpenMail = { file -> app.nav.open(Route.AssistantMail(file, fromRoomId = layer.roomId)) },
                                onCopy = ::copyToClipboard,
                            )
                            is Route.AssistantMail -> MailDetailScreen(
                                file = layer.file,
                                fromRoomId = layer.fromRoomId,
                                feed = assistantFeed,
                                nowMs = nowMs,
                                wide = wide,
                                onBack = { app.nav.back() },
                            )
                            is Route.AssistantCompose -> ComposeScreen(
                                feed = assistantFeed,
                                compose = assistantCompose,
                                wide = wide,
                                onBack = { app.nav.back() },
                                onEdit = { transform -> connections.assistants.editDraft(NEW_ROOM, transform) },
                                onSend = { connections.assistants.sendDraft(NEW_ROOM) },
                            )
                            is Route.Tab -> Unit
                        }
                    },
                )
                if (newSession) {
                    NewSessionSheet(
                        board = board,
                        requests = connections.requests,
                        onCreated = { hostId, sessionId ->
                            app.newSessionOpen.value = false
                            app.nav.open(Route.Terminal(hostId, sessionId))
                        },
                        onDismiss = { app.newSessionOpen.value = false },
                    )
                }
                pairing.pending?.let { request ->
                    PairDialog(
                        request = request,
                        defaultDeviceName = Build.MODEL ?: "내 폰",
                        busy = pairing.busy,
                        error = pairing.error,
                        onConfirm = { name -> pairing.pair(request, name) },
                        onDismiss = pairing::dismiss,
                    )
                }
            }
        }
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        pairing.pendingRaw?.let { outState.putString(STATE_PENDING_PAIR, it) }
    }

    override fun onStart() {
        super.onStart()
        uiStarted = true
        // 화면이 보이는 동안은 알림 설정과 상관없이 모든 PC에 붙어 있는다. 돌아올 때는 죽은 연결부터 확인한다.
        connections.acquire("ui")
        connections.foregrounded()
    }

    override fun onStop() {
        uiStarted = false
        connections.release("ui")
        super.onStop()
    }

    private fun copyToClipboard(text: String) {
        val clipboard = getSystemService(ClipboardManager::class.java)
        clipboard?.setPrimaryClip(ClipData.newPlainText("mcw-assistant", text))
        Toast.makeText(this, "문구를 복사했습니다", Toast.LENGTH_SHORT).show()
    }

    override fun onResume() {
        super.onResume()
        terminals.appForegroundChanged(true)
        flows.appForegroundChanged(true)
        reload()
        refreshNotify()
        // 페어링·삭제·설정 변경 말고도, 끊겼던 서비스를 앱을 열 때 다시 띄운다.
        StatusService.refresh(this)
        checkForUpdate()
        if (!askedForNotifications && notify.settings.enabled && hosts.isNotEmpty() && notify.blocked) {
            askedForNotifications = true
            requestNotificationPermission()
        }
    }

    private fun refreshNotify() {
        val power = getSystemService(PowerManager::class.java)
        notify = NotifyState(
            settings = ShellGraph.notifyPrefs(this).load(),
            blocked = Notifications.blocked(this),
            batteryRestricted = !power.isIgnoringBatteryOptimizations(packageName),
        )
    }

    private fun changeNotify(next: NotifySettings) {
        ShellGraph.notifyPrefs(this).save(next)
        refreshNotify()
        StatusService.refresh(this)
        if (next.enabled && notify.blocked) requestNotificationPermission()
    }

    private fun fixNotifyPermission() {
        // 두 번 거절하면 시스템이 더 묻지 않는다 — 그때는 앱 알림 설정을 연다.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            shouldShowRequestPermissionRationale(Manifest.permission.POST_NOTIFICATIONS)
        ) {
            requestNotificationPermission()
            return
        }
        startActivity(Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, packageName))
    }

    /** 결과는 따로 받지 않는다 — 권한 창이 닫히면 onResume이 상태를 다시 읽는다. */
    private fun requestNotificationPermission() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), REQUEST_NOTIFICATIONS)
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        openTarget(intent)
        handlePairIntent(intent)
    }

    /** 세션 알림을 눌러 왔으면 그 세션의 읽기 화면을 연다. 한 번 쓴 대상은 지운다. */
    private fun openTarget(intent: Intent?) {
        val route = OpenTarget.route(intent?.getStringExtra(OpenTarget.EXTRA_HOST_ID), intent?.getStringExtra(OpenTarget.EXTRA_SESSION_ID)) ?: return
        intent?.removeExtra(OpenTarget.EXTRA_HOST_ID)
        intent?.removeExtra(OpenTarget.EXTRA_SESSION_ID)
        app.nav.open(route)
    }

    override fun onPause() {
        terminals.appForegroundChanged(false)
        flows.appForegroundChanged(false)
        super.onPause()
    }

    private fun reload() {
        hosts = ShellGraph.hosts(this).list()
        connections.hostsChanged()
        val ids = hosts.map { it.hostId }.toSet()
        terminals.keep(ids)
        flows.keep(ids)
    }


    private fun checkForUpdate() {
        // 개발판은 서명이 달라 PC가 나눠 주는 정식판으로 바뀔 수 없다.
        if (BuildConfig.DEBUG) return
        val known = ShellGraph.hosts(this).list()
        lifecycleScope.launch {
            val found = withContext(Dispatchers.IO) { UpdateCheck(ShellGraph.api::shellRelease).find(BuildConfig.VERSION_CODE, known) }
            if (updating) return@launch
            candidate = found
            update = found?.let { UpdateBanner(it.release, busy = false, message = null) }
        }
    }

    private fun runUpdate() {
        if (updating) return
        val found = candidate ?: return
        if (!packageManager.canRequestPackageInstalls()) {
            update = update?.copy(message = "먼저 '이 출처의 앱 설치 허용'을 켜 주세요")
            startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:$packageName")))
            return
        }
        updating = true
        update = update?.copy(busy = true, message = null)
        lifecycleScope.launch {
            var apk: File? = null
            try {
                // 시도마다 고유한 임시 파일 — 겹친 실행이 검증과 설치 사이의 파일을 덮어쓰지 못하게 한다.
                // 만들기 자체가 실패(디스크 가득)해도 앱이 죽지 않도록 try 안에서 만든다.
                val file = File.createTempFile("shell-update", ".apk", cacheDir)
                apk = file
                val problem = withContext(Dispatchers.IO) {
                    ShellGraph.api.downloadApk(found.host.address, file)
                    val archiveVersion = ApkVerifier.archiveVersionCode(this@MainActivity, file)
                    when {
                        !ApkVerifier.sha256Matches(file, found.release.sha256) -> "파일이 손상됐습니다(sha256 불일치)"
                        !ApkVerifier.sameSigner(this@MainActivity, file) -> "서명이 설치본과 달라 설치하지 않습니다"
                        archiveVersion == null ||
                            !ApkVerifier.versionAcceptable(archiveVersion, found.release.versionCode, BuildConfig.VERSION_CODE) ->
                            "PC가 알린 버전과 파일 버전이 다릅니다"
                        else -> {
                            ApkInstaller.install(this@MainActivity, file)
                            null
                        }
                    }
                }
                if (problem != null) file.delete()
                update = update?.copy(busy = false, message = problem ?: "설치를 시작했습니다")
            } catch (error: CancellationException) {
                apk?.delete()
                throw error
            } catch (error: Exception) {
                apk?.delete()
                update = update?.copy(busy = false, message = "업데이트에 실패했습니다: ${error.message ?: error.javaClass.simpleName}")
            } finally {
                updating = false
            }
        }
    }

    private fun handlePairIntent(intent: Intent?) {
        // Recents에서 다시 열린 태스크는 최초 인텐트(이미 쓴 mcw://pair)를 되풀이한다 — 무시한다.
        if (intent != null && (intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0) return
        val data = intent?.data ?: return
        // 한 번 쓴 페어링 코드가 액티비티 재생성 때 다시 열리지 않도록 소비한 인텐트의 data를 지운다.
        setIntent(Intent(intent).setData(null))
        acceptPairText(data.toString())
    }

    private fun acceptPairText(text: String) {
        if (!pairing.accept(text)) {
            Toast.makeText(this, "멀티 터미널 페어링 QR이 아닙니다", Toast.LENGTH_SHORT).show()
        }
    }

    private fun scan() {
        GmsBarcodeScanning.getClient(this).startScan()
            .addOnSuccessListener { barcode -> barcode.rawValue?.let(::acceptPairText) }
            .addOnFailureListener { Toast.makeText(this, "스캐너를 열지 못했습니다: ${it.message}", Toast.LENGTH_SHORT).show() }
    }

    private companion object {
        const val STATE_PENDING_PAIR = "pendingPair"
        const val REQUEST_NOTIFICATIONS = 1
    }
}
