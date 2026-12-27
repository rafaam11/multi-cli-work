package com.rafaam11.multicliwork.mobile.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.rafaam11.multicliwork.mobile.remote.HostView
import com.rafaam11.multicliwork.mobile.ui.nav.AppNav
import com.rafaam11.multicliwork.mobile.ui.nav.AppTab
import com.rafaam11.multicliwork.mobile.ui.nav.Route
import com.rafaam11.multicliwork.mobile.ui.theme.Mcw
import com.rafaam11.multicliwork.mobile.ui.theme.McwIcons
import com.rafaam11.multicliwork.mobile.ui.theme.McwSize

private data class TabSpec(val tab: AppTab, val label: String, val icon: ImageVector)

private val TABS = listOf(
    TabSpec(AppTab.TURN, "내 차례", McwIcons.Inbox),
    TabSpec(AppTab.SESSIONS, "세션", McwIcons.Terminal),
    TabSpec(AppTab.FLOW, "흐름", McwIcons.Flow),
)

private fun Route.isDetailPane(): Boolean =
    this is Route.Read || this is Route.AssistantRoom || this is Route.AssistantMail || this is Route.AssistantCompose

/**
 * The app's frame. Narrow (the closed fold): the tab's screen over a 48dp tab bar, and a reading screen takes the
 * tab's place. Wide (600dp and up, the open fold): a 56dp rail, the tab's list at 38% (at least 260dp), and the
 * reading screen beside it. The terminal and the PC list cover everything, tabs included. Back closes one layer.
 */
@Composable
fun AppScaffold(
    nav: AppNav,
    waitingCount: Int,
    tab: @Composable (tab: AppTab, wide: Boolean) -> Unit,
    layer: @Composable (route: Route, wide: Boolean) -> Unit,
) {
    val route by nav.route.collectAsState()
    val wide = LocalConfiguration.current.screenWidthDp >= McwSize.WIDE_DP
    BackHandler(enabled = route !is Route.Tab) { nav.back() }
    Box(Modifier.fillMaxSize().background(Mcw.colors.bg).windowInsetsPadding(WindowInsets.safeDrawing)) {
        when {
            route is Route.Terminal || route is Route.Pcs -> layer(route, wide)
            wide -> Row(Modifier.fillMaxSize()) {
                NavRail(nav.tab, waitingCount) { nav.open(Route.Tab(it)) }
                Divider(vertical = true)
                if (nav.tab == AppTab.FLOW) {
                    Box(Modifier.weight(1f).fillMaxHeight()) {
                        if (route.isDetailPane()) layer(route, true) else tab(AppTab.FLOW, true)
                    }
                } else {
                    BoxWithConstraints(Modifier.fillMaxHeight().weight(1f)) {
                        val listWidth = (maxWidth * 0.38f).coerceAtLeast(McwSize.listMin)
                        Row(Modifier.fillMaxSize()) {
                            Box(Modifier.width(listWidth).fillMaxHeight()) { tab(nav.tab, true) }
                            Divider(vertical = true)
                            Box(Modifier.weight(1f).fillMaxHeight()) {
                                if (route.isDetailPane()) layer(route, true) else EmptyDetail()
                            }
                        }
                    }
                }
            }
            else -> Column(Modifier.fillMaxSize()) {
                Box(Modifier.weight(1f).fillMaxWidth()) { if (route.isDetailPane()) layer(route, false) else tab(nav.tab, false) }
                Divider(vertical = false)
                TabBar(nav.tab, waitingCount) { nav.open(Route.Tab(it)) }
            }
        }
    }
}

@Composable
private fun TabBar(current: AppTab, waitingCount: Int, onSelect: (AppTab) -> Unit) {
    Row(Modifier.fillMaxWidth().height(McwSize.tabBar).background(Mcw.colors.header)) {
        for (spec in TABS) TabButton(spec, spec.tab == current, if (spec.tab == AppTab.TURN) waitingCount else 0, Modifier.weight(1f).fillMaxHeight()) { onSelect(spec.tab) }
    }
}

@Composable
private fun NavRail(current: AppTab, waitingCount: Int, onSelect: (AppTab) -> Unit) {
    Column(Modifier.width(McwSize.rail).fillMaxHeight().background(Mcw.colors.header).padding(vertical = 6.dp)) {
        for (spec in TABS) TabButton(spec, spec.tab == current, if (spec.tab == AppTab.TURN) waitingCount else 0, Modifier.fillMaxWidth().height(52.dp)) { onSelect(spec.tab) }
    }
}

@Composable
private fun TabButton(spec: TabSpec, selected: Boolean, count: Int, modifier: Modifier, onClick: () -> Unit) {
    val color = if (selected) Mcw.colors.accent else Mcw.colors.quiet
    Box(modifier.clickable(role = Role.Tab, onClick = onClick), contentAlignment = Alignment.Center) {
        Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Icon(spec.icon, contentDescription = null, tint = color, modifier = Modifier.size(20.dp))
            Text(spec.label, style = Mcw.type.captionStrong, color = color)
        }
        if (count > 0) {
            Box(
                Modifier.align(Alignment.Center).offset(x = 12.dp, y = (-14).dp)
                    .background(Mcw.colors.amber, RoundedCornerShape(8.dp)).padding(horizontal = 4.dp),
            ) { Text(count.toString(), style = Mcw.type.captionStrong, color = Mcw.colors.onAccent) }
        }
    }
}

@Composable
private fun EmptyDetail() {
    Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
        Text("왼쪽에서 고르세요", style = Mcw.type.ui, color = Mcw.colors.quiet)
    }
}

@Composable
fun Divider(vertical: Boolean) {
    Box(if (vertical) Modifier.width(1.dp).fillMaxHeight().background(Mcw.colors.line) else Modifier.height(1.dp).fillMaxWidth().background(Mcw.colors.line))
}

/** A 44dp header: title, then the screen's own actions, then the ⋯ menu. [stacked] puts the subtitle under a long title. */
@Composable
fun ScreenHeader(title: String, subtitle: String? = null, stacked: Boolean = false, onBack: (() -> Unit)? = null, actions: @Composable RowScope.() -> Unit = {}) {
    Row(
        Modifier.fillMaxWidth().height(McwSize.header).background(Mcw.colors.header).padding(start = if (onBack == null) 14.dp else 2.dp, end = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        if (onBack != null) IconAction(McwIcons.Back, "뒤로", onBack)
        if (stacked) Column(Modifier.weight(1f)) {
            Text(title, style = Mcw.type.panel, color = Mcw.colors.text, maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (subtitle != null) Text(subtitle, style = Mcw.type.caption, color = Mcw.colors.muted, maxLines = 1, overflow = TextOverflow.Ellipsis)
        } else Row(Modifier.weight(1f), verticalAlignment = Alignment.CenterVertically) {
            Text(title, style = Mcw.type.title, color = Mcw.colors.text, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
            if (subtitle != null) {
                Spacer(Modifier.width(6.dp))
                Text(subtitle, style = Mcw.type.secondary, color = Mcw.colors.muted, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
        actions()
    }
    Divider(vertical = false)
}

@Composable
fun IconAction(icon: ImageVector, description: String, onClick: () -> Unit) {
    Box(Modifier.size(40.dp).clickable(role = Role.Button, onClickLabel = description, onClick = onClick), contentAlignment = Alignment.Center) {
        Icon(icon, contentDescription = description, tint = Mcw.colors.muted, modifier = Modifier.size(18.dp))
    }
}

/** The ⋯ menu every tab carries: the PC list (pairing, notifications, update) and, until phases 3 and 4, the old web screen per PC. */
@Composable
fun MoreMenu(hosts: List<HostView>, onPcs: () -> Unit, onOldScreen: (hostId: String) -> Unit) {
    var open by remember { mutableStateOf(false) }
    var picking by remember { mutableStateOf(false) }
    Box {
        IconAction(McwIcons.More, "메뉴") { open = true }
        DropdownMenu(expanded = open, onDismissRequest = { open = false; picking = false }) {
            if (!picking) {
                DropdownMenuItem(text = { Text("PC 관리") }, onClick = { open = false; onPcs() })
                if (hosts.isNotEmpty()) {
                    DropdownMenuItem(text = { Text("예전 웹 화면") }, onClick = {
                        if (hosts.size == 1) { open = false; onOldScreen(hosts.single().hostId) } else picking = true
                    })
                }
            } else {
                for (host in hosts) DropdownMenuItem(text = { Text(host.name) }, onClick = { open = false; picking = false; onOldScreen(host.hostId) })
            }
        }
    }
}

/** A tab or layer whose screen arrives in a later task. */
@Composable
fun Placeholder(text: String) {
    Box(Modifier.fillMaxSize().widthIn(max = 480.dp), contentAlignment = Alignment.Center) {
        Text(text, style = Mcw.type.ui, color = Mcw.colors.quiet)
    }
}
