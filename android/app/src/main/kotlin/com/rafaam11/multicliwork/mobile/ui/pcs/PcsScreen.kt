package com.rafaam11.multicliwork.mobile.ui.pcs

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.rafaam11.multicliwork.mobile.core.ShellRelease
import com.rafaam11.multicliwork.mobile.data.Host
import com.rafaam11.multicliwork.mobile.data.NotifySettings
import com.rafaam11.multicliwork.mobile.ui.NotifyCard
import com.rafaam11.multicliwork.mobile.ui.NotifyState
import com.rafaam11.multicliwork.mobile.ui.ScreenHeader

data class UpdateBanner(val release: ShellRelease, val busy: Boolean, val message: String?)

/**
 * PC 관리(⋯ 메뉴): 페어링한 PC와 연결 상태, QR·주소로 추가, 알림 설정, 앱 업데이트. PC를 누르면 그 PC의
 * 예전 웹 화면이 열린다(비서·흐름은 3·4단계까지 거기 있다).
 */
@Composable
fun PcsScreen(
    onBack: () -> Unit,
    /** hostId → "연결됨" 같은 연결 상태. */
    linkTexts: Map<String, String>,
    versionName: String,
    hosts: List<Host>,
    update: UpdateBanner?,
    onOpen: (Host) -> Unit,
    onRemove: (Host) -> Unit,
    onScan: () -> Unit,
    onPaste: (String) -> Unit,
    onUpdate: () -> Unit,
    notify: NotifyState,
    onNotifyChange: (NotifySettings) -> Unit,
    onFixNotifyPermission: () -> Unit,
    onBatterySettings: () -> Unit,
) {
    var pasting by remember { mutableStateOf(false) }
    var removing by remember { mutableStateOf<Host?>(null) }
    Column(Modifier.fillMaxSize()) {
    ScreenHeader("PC 관리", onBack = onBack)
    Column(Modifier.fillMaxSize().padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        if (update != null) {
            Card(Modifier.fillMaxWidth()) {
                Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text("새 버전 v${update.release.versionName}이 있습니다 (지금 v$versionName)")
                    if (update.message != null) Text(update.message)
                    Button(enabled = !update.busy, onClick = onUpdate) { Text(if (update.busy) "받는 중…" else "업데이트") }
                }
            }
        }
        if (hosts.isEmpty()) Text("등록된 PC가 없습니다. PC의 설정 ▸ 원격 ▸ 기기 추가 QR을 찍으세요.")
        LazyColumn(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            items(hosts, key = { it.hostId }) { host ->
                Card(Modifier.fillMaxWidth().clickable { onOpen(host) }) {
                    Row(Modifier.padding(16.dp), verticalAlignment = Alignment.CenterVertically) {
                        Column(Modifier.weight(1f)) {
                            Text(host.name, style = MaterialTheme.typography.titleMedium)
                            Text(listOfNotNull(host.address, linkTexts[host.hostId]).joinToString(" · "), style = MaterialTheme.typography.bodySmall)
                        }
                        if (notify.settings.enabled) {
                            val muted = host.hostId in notify.settings.mutedHosts
                            Switch(
                                checked = !muted,
                                onCheckedChange = { on ->
                                    val hosts = notify.settings.mutedHosts
                                    onNotifyChange(notify.settings.copy(mutedHosts = if (on) hosts - host.hostId else hosts + host.hostId))
                                },
                            )
                        }
                        TextButton(onClick = { removing = host }) { Text("삭제") }
                    }
                }
            }
        }
        if (hosts.isNotEmpty()) NotifyCard(notify, onNotifyChange, onFixNotifyPermission, onBatterySettings)
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Button(onClick = onScan) { Text("QR로 PC 추가") }
            OutlinedButton(onClick = { pasting = true }) { Text("주소 붙여넣기") }
        }
        Text("v$versionName", style = MaterialTheme.typography.bodySmall)
    }
    }
    if (pasting) {
        var text by remember { mutableStateOf("") }
        AlertDialog(
            onDismissRequest = { pasting = false },
            title = { Text("페어링 주소") },
            text = { OutlinedTextField(value = text, onValueChange = { text = it }, label = { Text("mcw://pair?…") }) },
            confirmButton = { TextButton(onClick = { pasting = false; onPaste(text) }) { Text("확인") } },
            dismissButton = { TextButton(onClick = { pasting = false }) { Text("취소") } },
        )
    }
    removing?.let { host ->
        AlertDialog(
            onDismissRequest = { removing = null },
            title = { Text("${host.name} 삭제") },
            text = { Text("이 폰에서만 지웁니다. PC 쪽 기기 목록에서도 연결 해제하세요.") },
            confirmButton = { TextButton(onClick = { removing = null; onRemove(host) }) { Text("삭제") } },
            dismissButton = { TextButton(onClick = { removing = null }) { Text("취소") } },
        )
    }
}
